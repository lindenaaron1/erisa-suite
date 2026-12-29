import type { Settings } from '../config/settings.js';
import { median } from './stats.js';

/** A reference index fund's stock holding (Form N-PORT asset category EC or EP), by the fund's series. */
export interface IntlRefHolding { series: string; isin: string | null; v: number }
/** The reference index funds' series, by role (settings peers.intlReferenceFunds, found by ticker). */
export interface IntlRefSets { standard: string[]; small: string[]; value: string[]; growth: string[] }
/**
 * Each reference stock's place on the size scale (0 the largest), and its tilt (-1 only in the value fund, +1 only in
 * the growth fund).
 */
export interface IntlScale { size: Map<string, number>; tilt: Map<string, number> }
/** A fund's foreign stock holding. */
export interface IntlForeignHolding { v: number; isin: string | null }
export interface IntlReadingFigures { size_percentile: number | null; size_coverage_pct: number; style_tilt: number | null; style_coverage_pct: number; foreign_equity_value: number }
/** One report's reading, as the history table and the profile hold them. */
export interface IntlPoint { as_of: string; size_percentile: number | null; size_coverage_pct: number | null; style_tilt: number | null; style_coverage_pct: number | null }
export interface IntlPositionRule { lookbackMonths: number; minReports: number; minCoveragePct: number; maxGapMonths: number }
/**
 * The three-year position: the middle size and tilt, the number of reports each rests on, and the first and last report.
 */
export interface IntlPosition { size: number; tilt: number | null; reports: number; styleReports: number; from: string; to: string }

/** The ISINs the profile reads on the reference side: two letters, then ten letters or digits. */
const ISIN = /^[A-Z]{2}[A-Z0-9]{10}$/;
/** Ascending as PostgreSQL's ORDER BY on these ISINs gives (letters and digits only, so code-unit order). */
const byIsin = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Pure: the reference scale of one quarter, as internationalMeasures builds it. Null when the standard, the value or the
 * growth fund holds nothing. Holdings with no ISIN of the reference form, or a value of 0 or less, are left out, as the
 * profile's ref_h leaves them out. Each reference fund's holdings of one stock are added up first.
 */
export function intlReferenceScale(holdings: IntlRefHolding[], sets: IntlRefSets, shares: { standardPct: number; smallPct: number }): IntlScale | null {
  // ref_h: by series and ISIN
  const refH = new Map<string, Map<string, number>>();
  const all = new Set([...sets.standard, ...sets.small, ...sets.value, ...sets.growth]);
  for (const h of holdings) {
    if (!all.has(h.series) || !h.isin || !ISIN.test(h.isin) || !(h.v > 0)) continue;
    let m = refH.get(h.series); if (!m) { m = new Map(); refH.set(h.series, m); }
    m.set(h.isin, (m.get(h.isin) ?? 0) + h.v);
  }
  const sumOver = (series: string[]) => { const out = new Map<string, number>(); for (const s of series) for (const [isin, v] of refH.get(s) ?? []) out.set(isin, (out.get(isin) ?? 0) + v); return out; };
  const stdh = sumOver(sets.standard);
  const vw = sumOver(sets.value);
  const gw = sumOver(sets.growth);
  if (!stdh.size || !vw.size || !gw.size) return null;
  const size = new Map<string, number>();
  const std = [...stdh].sort((a, b) => b[1] - a[1] || byIsin(a[0], b[0]));
  const stdTotal = std.reduce((x, [, v]) => x + v, 0);
  let run = 0;
  for (const [isin, v] of std) { run += v; size.set(isin, (shares.standardPct * (run - v / 2)) / stdTotal); }
  const smallPlaces = new Map<string, number[]>();
  for (const s of sets.small) {
    const rows = [...(refH.get(s) ?? [])].filter(([isin]) => !stdh.has(isin)).sort((a, b) => b[1] - a[1] || byIsin(a[0], b[0]));
    const total = rows.reduce((x, [, v]) => x + v, 0);
    let r = 0;
    for (const [isin, v] of rows) { r += v; const l = smallPlaces.get(isin) ?? []; l.push(shares.standardPct + (shares.smallPct * (r - v / 2)) / total); smallPlaces.set(isin, l); }
  }
  for (const [isin, ps] of smallPlaces) size.set(isin, ps.reduce((x, y) => x + y, 0) / ps.length);
  // ref_style: each stock's weight in the growth fund less its weight in the value fund, over their sum
  const vTotal = [...vw.values()].reduce((x, y) => x + y, 0);
  const gTotal = [...gw.values()].reduce((x, y) => x + y, 0);
  const tilt = new Map<string, number>();
  for (const isin of new Set([...vw.keys(), ...gw.keys()])) {
    const v = (vw.get(isin) ?? 0) / vTotal; const g = (gw.get(isin) ?? 0) / gTotal;
    tilt.set(isin, (g - v) / (g + v));
  }
  return { size, tilt };
}

/**
 * Pure: one fund's reading of one report, as internationalMeasures makes it (its j, ranked, med and agg): the
 * value-weighted middle place of its matched foreign stocks on the size scale (the first stock, from the smallest place
 * up, at which the running value reaches half the matched value), the share of its foreign stock value matched for size,
 * the value-weighted tilt of the stocks matched for style and that share. Null when it holds no foreign stock of a value
 * above 0.
 */
export function intlReadingOf(holdings: IntlForeignHolding[], scale: IntlScale): IntlReadingFigures | null {
  const hs = holdings.filter((h) => h.v > 0);
  const total = hs.reduce((x, h) => x + h.v, 0);
  if (!(total > 0)) return null;
  const sized = hs.flatMap((h) => { const p = h.isin ? scale.size.get(h.isin) : undefined; return p === undefined ? [] : [{ v: h.v, p }]; }).sort((a, b) => a.p - b.p);
  const sizedTotal = sized.reduce((x, h) => x + h.v, 0);
  let sizeP: number | null = null;
  let cum = 0;
  for (const h of sized) { cum += h.v; if (cum >= sizedTotal / 2) { sizeP = h.p; break; } }
  let tv = 0; let tw = 0;
  for (const h of hs) { const t = h.isin ? scale.tilt.get(h.isin) : undefined; if (t === undefined) continue; tv += h.v; tw += h.v * t; }
  return { size_percentile: sizeP, size_coverage_pct: (100 * sizedTotal) / total, style_tilt: tv > 0 ? tw / tv : null, style_coverage_pct: (100 * tv) / total, foreign_equity_value: total };
}

export function intlPositionRuleOf(peers: Pick<Settings['peers'], 'intlMinCoveragePct'>, scoring: Pick<Settings['scoring'], 'styleMinReports' | 'styleMaxAgeMonths'>): IntlPositionRule {
  return { lookbackMonths: 36, minReports: Math.max(4, scoring.styleMinReports), minCoveragePct: peers.intlMinCoveragePct, maxGapMonths: scoring.styleMaxAgeMonths };
}

const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
const ok = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Pure: the three-year position. The size: the median of the readings of the reports with at least minCoveragePct of
 * their foreign stock value matched for size, in the lookbackMonths to the last such report; null with fewer than
 * minReports. The tilt: the median of the readings matched for style in the same span (none after the last size report);
 * null with fewer than minReports (the placement then reads the latest report's tilt, and its reason says so).
 */
export function intlLongerTermPosition(points: IntlPoint[], rule: IntlPositionRule): IntlPosition | null {
  return positionOf(points, rule)?.pos ?? null;
}

/** intlLongerTermPosition, and the date of the last report its tilt rests on, or null without a tilt. */
function positionOf(points: IntlPoint[], rule: IntlPositionRule): { pos: IntlPosition; styleTo: string | null } | null {
  const sizeOk = points.filter((p) => ok(p.size_percentile) && ok(p.size_coverage_pct) && p.size_coverage_pct >= rule.minCoveragePct).sort((a, b) => (a.as_of < b.as_of ? -1 : a.as_of > b.as_of ? 1 : 0));
  if (!sizeOk.length) return null;
  const last = sizeOk[sizeOk.length - 1]!;
  const inSpan = (p: IntlPoint) => p.as_of <= last.as_of && monthsBetween(p.as_of, last.as_of) < rule.lookbackMonths;
  const window = sizeOk.filter(inSpan);
  if (window.length < rule.minReports) return null;
  const styled = points.filter((p) => ok(p.style_tilt) && ok(p.style_coverage_pct) && p.style_coverage_pct >= rule.minCoveragePct && inSpan(p));
  const tilt = styled.length >= rule.minReports ? median(styled.map((p) => p.style_tilt as number)) : null;
  const styleTo = tilt === null ? null : styled.reduce((m, p) => (p.as_of > m ? p.as_of : m), styled[0]!.as_of);
  return { pos: { size: median(window.map((p) => p.size_percentile as number))!, tilt, reports: window.length, styleReports: styled.length, from: window[0]!.as_of, to: last.as_of }, styleTo };
}

/**
 * Pure: the three-year position of each fund the profile reads on the reference funds' scale (`latest`: the profile's
 * own reading of its latest report, as the placement reads it today), from that reading and the earlier reports of the
 * history. The profile's reading stands for the latest report even when the history job has not read that quarter yet.
 * Only funds with a position are in the map; not a fund whose last usable report is more than rule.maxGapMonths before
 * its latest report.
 */
export function intlPositionsFrom(history: Array<IntlPoint & { series_id: string }>, latest: Array<IntlPoint & { series_id: string }>, rule: IntlPositionRule): Map<string, IntlPosition> {
  const bySeries = new Map<string, IntlPoint[]>();
  for (const h of history) { let l = bySeries.get(h.series_id); if (!l) { l = []; bySeries.set(h.series_id, l); } l.push(h); }
  const out = new Map<string, IntlPosition>();
  for (const l of latest) {
    if (!l.as_of) continue;
    const earlier = (bySeries.get(l.series_id) ?? []).filter((h) => h.as_of < l.as_of);
    const p = positionOf([...earlier, l], rule);
    if (!p || monthsBetween(p.pos.to, l.as_of) > rule.maxGapMonths) continue;
    out.set(l.series_id, p.styleTo !== null && monthsBetween(p.styleTo, l.as_of) > rule.maxGapMonths ? { ...p.pos, tilt: null } : p.pos);
  }
  return out;
}
