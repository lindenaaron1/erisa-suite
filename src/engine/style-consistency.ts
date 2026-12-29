import { sizeBucketFromPercentile, styleBucketFromScore, styleCentreFor, styleNamed, type SizeBucket, type StyleBucket } from './classify.js';

export type StyleFrame = 'intl' | 'intl-3y' | 'not-measured' | 'bond-info';

/** Pure: the style a fund's name rule reads. */
export function namedStyleOf(name: string | null | undefined, narrowIndex: string | null | undefined, trackedIndex: string | null | undefined): StyleBucket | null {
  return trackedIndex ? styleNamed(trackedIndex, name, narrowIndex) : styleNamed(name, narrowIndex);
}

/**
 * One holdings report's stock holdings as they are added up: total value, value matched to a company, the style sums,
 * and (percentile, value) pairs for the median.
 */
export interface StyleAccumulator { total: number; matched: number; styleNum: number; styleDen: number; caps: number[] }
export const newAccumulator = (): StyleAccumulator => ({ total: 0, matched: 0, styleNum: 0, styleDen: 0, caps: [] });

/**
 * Add one stock holding. `cap` and `style` are the company's size percentile and style score, or null when the company
 * is not matched.
 */
export function addHolding(acc: StyleAccumulator, valueUsd: number, cap: number | null, style: number | null): void {
  if (!(valueUsd > 0)) return;
  acc.total += valueUsd;
  if (cap !== null) { acc.matched += valueUsd; acc.caps.push(cap, valueUsd); }
  if (style !== null) { acc.styleNum += valueUsd * style; acc.styleDen += valueUsd; }
}

export interface StyleFigures { size_percentile: number | null; style_score: number | null; cap_coverage_pct: number | null; equity_value: number }

/**
 * The report's figures, calculated as the fund profile calculates them: the size percentile is that of the holding at
 * which the running total of matched value, counted from the largest company down, first reaches half; the style score
 * is the value-weighted average over holdings with a score; coverage is the share of stock value matched to a company.
 */
export function finishStyle(acc: StyleAccumulator): StyleFigures {
  if (!(acc.total > 0)) return { size_percentile: null, style_score: null, cap_coverage_pct: null, equity_value: 0 };
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < acc.caps.length; i += 2) pairs.push([acc.caps[i]!, acc.caps[i + 1]!]);
  pairs.sort((a, b) => a[0] - b[0]);
  let size: number | null = null; let cum = 0;
  for (const [cap, v] of pairs) { cum += v; if (cum >= acc.matched / 2) { size = cap; break; } }
  return { size_percentile: size, style_score: acc.styleDen > 0 ? acc.styleNum / acc.styleDen : null, cap_coverage_pct: (100 * acc.matched) / acc.total, equity_value: acc.total };
}

/** One report in a fund's history. */
export interface StylePoint { as_of: string; size_percentile: number | null; style_score: number | null; cap_coverage_pct: number | null }

export interface StyleRule {
  /** size cut-offs and the blend band, the same ones the peer groups use */
  sizeCutoffsPct: number[]; neutralBand: number;
  /** the middle of the blend range by company size; zero for every size when absent */
  styleCentres?: { large: number; mid: number; small: number } | null;
  /** reports are read over this many months up to the scoring month */
  lookbackMonths: number;
  maxAgeMonths: number; minReports: number;
  /** a report counts only when at least this share of its stock value was matched to a company */
  minCoveragePct: number;
  sizeTolerancePct: number; styleTolerance: number;
}

export interface StyleVerdict {
  /** true: still in its box; false: moved out of it; null: not measured */
  consistent: boolean | null;
  note: string;
  reports: number;
  latest?: { as_of: string; size: SizeBucket; style: StyleBucket; size_percentile: number; style_score: number | null };
  reference?: { size: SizeBucket; style: StyleBucket; size_percentile: number; style_score: number | null; from: string; to: string };
  borderline?: boolean;
  frame?: StyleFrame;
}

const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
const median = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const SIZE_WORD: Record<SizeBucket, string> = { LARGE: 'large-cap', MID: 'mid-cap', SMALL: 'small-cap' };
const STYLE_WORD: Record<StyleBucket, string> = { VALUE: 'value', BLEND: 'blend', GROWTH: 'growth' };
export const boxName = (size: SizeBucket, style: StyleBucket): string => `${SIZE_WORD[size]} ${STYLE_WORD[style]}`;
const monthWord = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Whether a size percentile is inside a size box widened by the tolerance at each inner edge. */
export function withinSize(p: number, box: SizeBucket, cutoffs: number[], tol: number): boolean {
  const large = cutoffs[0] ?? 70; const mid = large + (cutoffs[1] ?? 20);
  if (box === 'LARGE') return p <= large + tol;
  if (box === 'MID') return p > large - tol && p <= mid + tol;
  return p > mid - tol;
}

/**
 * Whether a style score is inside a size and style square widened by the tolerance at each inner edge. An unknown score
 * is never outside.
 */
export function withinStyle(s: number | null, box: StyleBucket, band: number, tol: number, centre = 0): boolean {
  if (s === null || !Number.isFinite(s)) return true;
  if (box === 'VALUE') return s < centre - band + tol;
  if (box === 'GROWTH') return s > centre + band - tol;
  return s >= centre - band - tol && s <= centre + band + tol;
}

/** The middle of a peer group in one calendar quarter: the medians of its funds' size percentile and style score. */
export interface GroupMiddle { size: number; style: number | null }
/** A peer group's middles by calendar quarter ("2026Q2"). */
export type GroupTrend = Map<string, GroupMiddle>;
/** The calendar quarter a report belongs to: every fund reports its holdings once in each. */
export const quarterKey = (iso: string): string => `${iso.slice(0, 4)}Q${Math.ceil(Number(iso.slice(5, 7)) / 3)}`;

/**
 * Pure: the verdict for one fund as of a scoring month. Reports dated in the `lookbackMonths` up to the end of the
 * scoring month count, when enough of their stock value was matched.
 */
export function styleConsistency(points: StylePoint[], asOfMonth: string, rule: StyleRule, trend?: GroupTrend): StyleVerdict {
  const middle = (p: StylePoint): GroupMiddle => (trend ? trend.get(quarterKey(p.as_of))! : { size: 0, style: 0 });
  const usable = points
    .filter((p) => p.size_percentile !== null && (p.cap_coverage_pct ?? 0) >= rule.minCoveragePct && p.as_of.slice(0, 7) <= asOfMonth.slice(0, 7) && monthsBetween(p.as_of, asOfMonth) <= rule.lookbackMonths)
    .filter((p) => !trend || trend.has(quarterKey(p.as_of)))
    .sort((a, b) => (a.as_of < b.as_of ? -1 : a.as_of > b.as_of ? 1 : 0));
  if (!usable.length) return { consistent: null, note: 'Not measured: no holdings report with enough stock value matched to companies', reports: 0 };
  const last = usable[usable.length - 1]!;
  if (monthsBetween(last.as_of, asOfMonth) > rule.maxAgeMonths) return { consistent: null, note: `Not measured: the latest holdings report on file is for ${monthWord(last.as_of)}`, reports: usable.length };
  if (usable.length < rule.minReports) return { consistent: null, note: `Not measured: ${usable.length} holdings report${usable.length === 1 ? '' : 's'} on file in the last ${rule.lookbackMonths / 12} years; ${rule.minReports} are needed`, reports: usable.length };
  const earlier = usable.slice(0, -1);
  const now = middle(last);
  // each earlier report's distance from its group's middle that quarter; the median distance, carried to the latest
  // quarter
  const refSize = Math.min(100, Math.max(0, now.size + median(earlier.map((p) => Number(p.size_percentile) - middle(p).size))));
  const styleGaps = earlier.filter((p) => p.style_score !== null && Number.isFinite(Number(p.style_score)) && middle(p).style !== null).map((p) => Number(p.style_score) - (middle(p).style as number));
  const refStyle = styleGaps.length && now.style !== null ? now.style + median(styleGaps) : null;
  // the blend range is centred for the company size: the reference box's centre is that of the reference size
  const refSizeBucket = sizeBucketFromPercentile(refSize, rule.sizeCutoffsPct);
  const refCentre = styleCentreFor(refSizeBucket, rule.styleCentres);
  const reference = { size: refSizeBucket, style: styleBucketFromScore(refStyle, rule.neutralBand, refCentre), size_percentile: refSize, style_score: refStyle, from: earlier[0]!.as_of, to: earlier[earlier.length - 1]!.as_of };
  const lp = Number(last.size_percentile); const ls = last.style_score === null ? null : Number(last.style_score);
  const latestSize = sizeBucketFromPercentile(lp, rule.sizeCutoffsPct);
  const latest = { as_of: last.as_of, size: latestSize, style: styleBucketFromScore(ls, rule.neutralBand, styleCentreFor(latestSize, rule.styleCentres)), size_percentile: lp, style_score: ls };
  const sizeOk = withinSize(lp, reference.size, rule.sizeCutoffsPct, rule.sizeTolerancePct);
  const styleOk = refStyle === null || withinStyle(ls, reference.style, rule.neutralBand, rule.styleTolerance, refCentre);
  const span = `${earlier.length} earlier reports, ${monthWord(reference.from)} to ${monthWord(reference.to)}`;
  if (sizeOk && styleOk) return { consistent: true, note: trend ? `Holdings for ${monthWord(last.as_of)} are ${boxName(latest.size, latest.style)}, where the fund's place among its peers over ${span} puts it` : `Holdings for ${monthWord(last.as_of)} are ${boxName(latest.size, latest.style)}, in line with the fund's ${boxName(reference.size, reference.style)} position over ${span}`, reports: usable.length, latest, reference };
  const against = trend ? 'expected' : 'a median of';
  const moved = [!sizeOk ? `size (percentile ${lp.toFixed(0)} against ${against} ${refSize.toFixed(0)})` : null, !styleOk ? `style (score ${(ls as number).toFixed(2)} against ${against} ${(refStyle as number).toFixed(2)})` : null].filter(Boolean).join(' and ');
  return { consistent: false, note: trend ? `Holdings for ${monthWord(last.as_of)} are ${boxName(latest.size, latest.style)}; the fund's place among its peers over ${span} would put it in ${boxName(reference.size, reference.style)}. Moved on ${moved}` : `Holdings for ${monthWord(last.as_of)} are ${boxName(latest.size, latest.style)}; the fund was ${boxName(reference.size, reference.style)} over ${span}. Moved on ${moved}`, reports: usable.length, latest, reference };
}

/**
 * The size percentiles and style scores of all U.S. stock funds' usable reports in each calendar quarter ("2026Q2"),
 * each list sorted from low to high. A report is read in today's terms through its rank among them.
 */
export type PooledDist = Map<string, { size: number[]; style: number[] }>;

/** Pure: where a value stands among sorted values, 0 to 1 (ties take the middle of their places). */
export function rankAmong(v: number, sorted: number[]): number {
  const n = sorted.length;
  if (!n) return 0.5;
  let lo = 0; let hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m]! < v) lo = m + 1; else hi = m; }
  const below = lo; let eq = 0; while (below + eq < n && sorted[below + eq] === v) eq += 1;
  return n === 1 ? 0.5 : Math.min(1, Math.max(0, (below + eq / 2 - 0.5) / (n - 1)));
}

/** Pure: the value at a place (0 to 1) among sorted values, interpolated between neighbours. */
export function valueAt(q: number, sorted: number[]): number {
  const n = sorted.length;
  if (n === 1) return sorted[0]!;
  const x = Math.min(1, Math.max(0, q)) * (n - 1); const i = Math.floor(x); const f = x - i;
  return i + 1 < n ? sorted[i]! * (1 - f) + sorted[i + 1]! * f : sorted[i]!;
}

/**
 * Pure: one holdings report's size and style in today's terms: its rank among all U.S. stock funds' reports of its own
 * quarter, read off as the value at the same rank in the latest quarter (`nowKey`). Under one set of company figures
 * every past portfolio reads smaller and more value-leaning than it was; ranking within each quarter takes that out, and
 * unlike a shift of the middle it leaves a fund at the edge of the range (the smallest companies) where it is.
 */
export function inTodaysTerms(p: { as_of: string; size_percentile: number; style_score: number | null }, pooled: PooledDist, nowKey: string): { size: number; style: number | null } {
  const then = pooled.get(quarterKey(p.as_of)); const now = pooled.get(nowKey);
  if (!then || !now || quarterKey(p.as_of) === nowKey) return { size: p.size_percentile, style: p.style_score };
  const size = then.size.length && now.size.length ? valueAt(rankAmong(p.size_percentile, then.size), now.size) : p.size_percentile;
  const style = p.style_score === null || !then.style.length || !now.style.length ? p.style_score : valueAt(rankAmong(p.style_score, then.style), now.style);
  return { size, style };
}

/**
 * Pure: a fund's longer-term size and style, the basis of its peer group as category assignment works (about three years
 * of holdings). Each usable report in the `lookbackMonths` up to the fund's latest report is read in today's terms
 * (inTodaysTerms); the medians are the fund's position. Null when fewer than `minReports` are usable.
 */
export function longerTermPosition(points: StylePoint[], pooled: PooledDist, nowKey: string, rule: { lookbackMonths: number; minReports: number; minCoveragePct: number }): { size: number; style: number | null; reports: number; from: string; to: string } | null {
  if (!pooled.has(nowKey)) return null;
  const usable = points
    .filter((p) => p.size_percentile !== null && (p.cap_coverage_pct ?? 0) >= rule.minCoveragePct && pooled.has(quarterKey(p.as_of)))
    .sort((a, b) => (a.as_of < b.as_of ? -1 : a.as_of > b.as_of ? 1 : 0));
  if (!usable.length) return null;
  const last = usable[usable.length - 1]!;
  const window = usable.filter((p) => monthsBetween(p.as_of, last.as_of) < rule.lookbackMonths);
  if (window.length < rule.minReports) return null;
  const today = window.map((p) => inTodaysTerms({ as_of: p.as_of, size_percentile: Number(p.size_percentile), style_score: p.style_score === null || !Number.isFinite(Number(p.style_score)) ? null : Number(p.style_score) }, pooled, nowKey));
  const styles = today.map((t) => t.style).filter((v): v is number => v !== null);
  return { size: median(today.map((t) => t.size)), style: styles.length ? median(styles) : null, reports: window.length, from: window[0]!.as_of, to: last.as_of };
}

/** The size and style a U.S. peer group stands for ("US_MID_GROWTH" is mid-cap growth); null for any other group. */
export function groupBox(code: string): { size: SizeBucket; style: StyleBucket } | null {
  const m = /^US_(LARGE|MID|SMALL)_(VALUE|BLEND|GROWTH)$/.exec(code);
  return m ? { size: m[1] as SizeBucket, style: m[2] as StyleBucket } : null;
}

export function styleAgainstGroup(points: StylePoint[], asOfMonth: string, groupCode: string, rule: Pick<StyleRule, 'sizeCutoffsPct' | 'neutralBand' | 'styleCentres' | 'maxAgeMonths' | 'minCoveragePct'>, pooled: PooledDist, nowKey: string | null, namedStyle: StyleBucket | null = null): StyleVerdict {
  const box = groupBox(groupCode);
  if (!box) return { consistent: null, note: 'Style not measured for this group', reports: 0 };
  const usable = points
    .filter((p) => p.size_percentile !== null && (p.cap_coverage_pct ?? 0) >= rule.minCoveragePct && p.as_of.slice(0, 7) <= asOfMonth.slice(0, 7))
    .sort((a, b) => (a.as_of < b.as_of ? -1 : a.as_of > b.as_of ? 1 : 0));
  if (!usable.length) return { consistent: null, note: 'Not measured: no holdings report with enough stock value matched to companies', reports: 0 };
  const last = usable[usable.length - 1]!;
  if (monthsBetween(last.as_of, asOfMonth) > rule.maxAgeMonths) return { consistent: null, note: `Not measured: the latest holdings report on file is for ${monthWord(last.as_of)}`, reports: usable.length };
  const asItStands = { size: Number(last.size_percentile), style: last.style_score === null ? null : Number(last.style_score) };
  const t = nowKey && quarterKey(last.as_of) < nowKey ? inTodaysTerms({ as_of: last.as_of, size_percentile: asItStands.size, style_score: asItStands.style }, pooled, nowKey) : asItStands;
  const size = sizeBucketFromPercentile(t.size, rule.sizeCutoffsPct);
  const centre = styleCentreFor(size, rule.styleCentres);
  let style = styleBucketFromScore(t.style, rule.neutralBand, centre);
  let byName = '';
  if (namedStyle && namedStyle === box.style && size === box.size && style === 'BLEND' && t.style !== null && (namedStyle === 'GROWTH' ? t.style >= centre : t.style <= centre)) {
    style = namedStyle; byName = `; within the blend range on the ${namedStyle.toLowerCase()} side of its centre (${centre.toFixed(3)}), and ${namedStyle.toLowerCase()} by its own name or index, so it counts as ${namedStyle.toLowerCase()}`;
  }
  const latest = { as_of: last.as_of, size, style, size_percentile: t.size, style_score: t.style };
  const figures = `size percentile ${t.size.toFixed(1)}, style score ${t.style === null ? 'unknown' : t.style.toFixed(3)}`;
  const bl = borderlineStyle(t.size, t.style, size, rule);
  const tail = bl ? `. ${bl}` : '';
  if (size === box.size && style === box.style) return { consistent: true, note: `Holdings for ${monthWord(last.as_of)} are ${boxName(size, style)} (${figures}${byName}), the box of the fund's peer group${tail}`, reports: usable.length, latest, borderline: !!bl };
  return { consistent: false, note: `Holdings for ${monthWord(last.as_of)} are ${boxName(size, style)} (${figures}); the fund's peer group is ${boxName(box.size, box.style)}${tail}`, reports: usable.length, latest, borderline: !!bl };
}

export const BORDERLINE_SIZE_POINTS = 2;
export const BORDERLINE_STYLE_UNITS = 0.02;

/** Pure: the "borderline style" mark, or null. */
export function borderlineStyle(sizePct: number, styleScore: number | null, sizeBox: SizeBucket, rule: Pick<StyleRule, 'sizeCutoffsPct' | 'neutralBand' | 'styleCentres'>): string | null {
  const large = rule.sizeCutoffsPct[0] ?? 70; const mid = large + (rule.sizeCutoffsPct[1] ?? 20);
  const bits: string[] = [];
  const nearSize = [[large, 'large/mid-size'], [mid, 'mid-size/small']].find(([line]) => Math.abs(sizePct - (line as number)) <= BORDERLINE_SIZE_POINTS + 1e-9);
  if (nearSize) bits.push(`size percentile ${sizePct.toFixed(1)} is within ${BORDERLINE_SIZE_POINTS} points of the ${nearSize[1]} line at ${(nearSize[0] as number).toFixed(1)}`);
  if (styleScore !== null && Number.isFinite(styleScore)) {
    const c = styleCentreFor(sizeBox, rule.styleCentres);
    const nearStyle = [[c - rule.neutralBand, 'value/blend'], [c + rule.neutralBand, 'blend/growth']].find(([line]) => Math.abs(styleScore - (line as number)) <= BORDERLINE_STYLE_UNITS + 1e-9);
    if (nearStyle) bits.push(`style score ${styleScore.toFixed(3)} is within ${BORDERLINE_STYLE_UNITS} of the ${nearStyle[1]} line at ${(nearStyle[0] as number).toFixed(2)}`);
  }
  return bits.length ? `Borderline style, for information only: ${bits.join('; ')}` : null;
}
