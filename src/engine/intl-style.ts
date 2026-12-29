import type { Settings } from '../config/settings.js';
import { peerGroupOf, type StyleBucket } from './classify.js';
import type { StyleFrame, StyleVerdict } from './style-consistency.js';

/** The groups this step judges. */
export const INTL_JUDGED_GROUPS = ['INTL_LARGE_VALUE', 'INTL_LARGE_BLEND', 'INTL_LARGE_GROWTH'] as const;
const JUDGED = new Set<string>(INTL_JUDGED_GROUPS);

export type IntlSize = 'LARGE' | 'SMALL_MID';

/** The latest report's readings, as fund_profile holds them (scoring/style-data.ts, loadIntlStyleReadings). */
export interface IntlReading {
  as_of: string | null; size_percentile: number | null; size_coverage_pct: number | null; style_tilt: number | null; style_coverage_pct: number | null;
  merged_from?: string | null;
  size_3y?: number | null;
  tilt_3y?: number | null;
  reports_3y?: number | null;
  style_reports_3y?: number | null;
  placed_reports_3y?: number | null;
  placed_style_reports_3y?: number | null;
  run_placement_on?: boolean | null;
  placed_by_hand?: boolean | null;
}
export interface IntlStyleRule {
  largeMaxPct: number; neutralBand: number; nameTolerance: number; minCoveragePct: number; maxAgeMonths: number;
  refs: { standard: string[]; small: string[]; value: string[]; growth: string[] };
  borderline: { sizePoints: number; tilt: number };
  longerTerm?: { minReports: number; sizeMargin: number; styleMargin: number; standardFunds: string[]; smallFunds: string[]; valueFunds: string[]; growthFunds: string[]; onThreeYearReading: boolean };
}

export function intlStyleRuleOf(peers: Settings['peers'], scoring: Pick<Settings['scoring'], 'styleMaxAgeMonths'> & Partial<Pick<Settings['scoring'], 'styleMinReports' | 'intlStyleOnThreeYearReading' | 'intlBorderlineSizePoints' | 'intlBorderlineTilt'>>): IntlStyleRule {
  const f = peers.intlReferenceFunds;
  const rule: IntlStyleRule = { largeMaxPct: peers.intlLargeMaxPct ?? 70, neutralBand: peers.intlStyleNeutralBand, nameTolerance: peers.intlStyleNameTolerance, minCoveragePct: peers.intlMinCoveragePct, maxAgeMonths: scoring.styleMaxAgeMonths,
    refs: { standard: [...f.standard], small: [...f.small], value: [...f.value], growth: [...f.growth] },
    borderline: { sizePoints: Math.max(0, scoring.intlBorderlineSizePoints ?? 0), tilt: Math.max(0, scoring.intlBorderlineTilt ?? 0) } };
  if (peers.intlLongerTermPlacement === true) {
    rule.longerTerm = { minReports: Math.max(4, scoring.styleMinReports ?? 4), sizeMargin: Math.max(0, peers.intlChangeMarginPoints ?? 0), styleMargin: Math.max(0, peers.intlChangeStyleMargin ?? 0),
      standardFunds: [...f.standard], smallFunds: [...f.small], valueFunds: [...f.value], growthFunds: [...f.growth], onThreeYearReading: scoring.intlStyleOnThreeYearReading === true };
  }
  return rule;
}

/** The reference funds named in a sentence: "ACWX, SCZ, VSS, EFV and EFG"; "SCZ and VSS". */
const names = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Pure: why a fund is not judged with the placement on, or null when the peer run in effect was made with the setting
 * and placed the fund by its rules on minReports or more reports for size and for style. Each reason is true of its own
 * case: no run made with the setting yet; a group set by hand; too few reports when the group was set.
 */
function notPlacedOnHistory(r: IntlReading, lt: NonNullable<IntlStyleRule['longerTerm']>, maxAgeMonths: number): string | null {
  if (r.run_placement_on !== true) return 'Not measured: no peer run that placed international funds on about three years of their holdings has run yet, so the fund\'s peer group was set from its latest holdings report alone';
  if (r.placed_by_hand === true) return 'Not measured: the fund was placed in its peer group by hand, not on about three years of its holdings';
  const enough = (n: number | null | undefined) => typeof n === 'number' && n >= lt.minReports;
  if (enough(r.placed_reports_3y) && enough(r.placed_style_reports_3y)) return null;
  return `Not measured: when its peer group was set, too few of the fund's holdings reports over about three years could be read on the reference index funds (${refNames(lt)}) for size and for style (${fewWords(lt, maxAgeMonths)}), so the group was set, in whole or in part, from its latest report alone`;
}
const refNames = (lt: NonNullable<IntlStyleRule['longerTerm']>) => names([...lt.standardFunds, ...lt.smallFunds, ...lt.valueFunds, ...lt.growthFunds]);
const fewWords = (lt: NonNullable<IntlStyleRule['longerTerm']>, maxAgeMonths: number) => `${lt.minReports} or more are needed, the last no more than ${maxAgeMonths} months before its latest report`;

/**
 * The size and style an international size-and-style group stands for ("INTL_LARGE_VALUE"); null for any other group.
 */
export function intlGroupBox(code: string | null | undefined): { size: IntlSize; style: StyleBucket } | null {
  const m = /^INTL_(LARGE|SMALL_MID)_(VALUE|BLEND|GROWTH)$/.exec(code ?? '');
  return m ? { size: m[1] as IntlSize, style: m[2] as StyleBucket } : null;
}

const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
const monthWord = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const boxWords = (size: IntlSize, style: StyleBucket) => `international ${size === 'LARGE' ? 'large-company' : 'small and mid-size company'} ${style.toLowerCase()}`;
const pct = (v: number | null) => (v === null ? 'none' : `${v.toFixed(1)}%`);
const fin = (v: number | null | undefined): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const fund = (xs: string[]) => xs.join(' and ');
/** A tilt to two places, never "-0.00". */
const t2 = (x: number) => (Math.abs(x) < 0.005 ? 0 : x).toFixed(2);
const tiltWords = (value: string[], growth: string[], band: number) => `each stock counts -1 if only the value index fund ${fund(value)} holds it, +1 if only the growth index fund ${fund(growth)} holds it, and in between if both hold it; blend within ${band.toFixed(2)} of zero`;

function figureWords(size: number, tilt: number, sizeCov: number, styleCov: number, rule: IntlStyleRule): string {
  return `size ${size.toFixed(1)} (0 is the largest company; large companies run up to ${rule.largeMaxPct}, on a scale made from the stocks of the index funds ${names([...rule.refs.standard, ...rule.refs.small])}) and style tilt ${t2(tilt)} (${tiltWords(rule.refs.value, rule.refs.growth, rule.neutralBand)}); ${sizeCov.toFixed(0)}% of its foreign stock value matched for size and ${styleCov.toFixed(0)}% for style`;
}

function byNameWords(named: StyleBucket, tilt: number, tolerance: number, which: string): string {
  const nm = named.toLowerCase(); const other = named === 'GROWTH' ? 'value' : 'growth';
  const ownSide = named === 'GROWTH' ? tilt >= 0 : tilt <= 0;
  const side = Math.abs(tilt) < 0.005 ? 'is within the blend range' : ownSide ? `is within the blend range on the ${nm} side of zero` : null;
  return side
    ? `; ${nm} by its own name or index: its ${which}, ${t2(tilt)}, ${side}, and the international placement takes such a name at its word, so it counts as ${nm}`
    : `; ${nm} by its own name or index: its ${which}, ${t2(tilt)}, is on the ${other} side of zero by no more than ${tolerance.toFixed(2)}, which the international placement allows a fund so named, so it counts as ${nm}`;
}

/**
 * Pure: the "borderline style" mark of one reading, or null: within the rule's points of the large-company line, or
 * within its tilt of either blend line. Information only.
 */
function intlBorderline(size: number, tilt: number, rule: IntlStyleRule): string | null {
  const bits: string[] = [];
  const { sizePoints, tilt: tm } = rule.borderline;
  if (sizePoints > 0 && Math.abs(size - rule.largeMaxPct) <= sizePoints + 1e-9) bits.push(`size ${size.toFixed(1)} is within ${sizePoints} point${sizePoints === 1 ? '' : 's'} of the large-company line at ${rule.largeMaxPct}`);
  if (tm > 0) {
    const near = ([[-rule.neutralBand, 'value and blend'], [rule.neutralBand, 'blend and growth']] as const).find(([line]) => Math.abs(tilt - line) <= tm + 1e-9);
    if (near) bits.push(`style tilt ${tilt.toFixed(2)} is within ${tm.toFixed(2)} of the ${near[1]} line at ${near[0].toFixed(2)}`);
  }
  return bits.length ? `Borderline style, for information only: ${bits.join('; ')}` : null;
}

/** Pure: the verdict for one fund as of a scoring month. */
export function intlStyleAgainstGroup(r: IntlReading | null, asOfMonth: string, groupCode: string, rule: IntlStyleRule, namedStyle: StyleBucket | null = null): StyleVerdict {
  const box = intlGroupBox(groupCode);
  if (!box || box.size !== 'LARGE') return { consistent: null, note: 'Style not measured for this group', reports: 0 };
  if (!r || !r.as_of) return { consistent: null, note: 'Not measured: no holdings report on file', reports: 0, frame: 'not-measured' };
  if (rule.longerTerm) {
    const why = notPlacedOnHistory(r, rule.longerTerm, rule.maxAgeMonths);
    if (why) return { consistent: null, note: why, reports: 1, frame: 'not-measured' };
    if (rule.longerTerm.onThreeYearReading) return intlStyleOnHistory(r, asOfMonth, box, rule, rule.longerTerm, namedStyle);
  }
  const asOf = r.as_of;
  // the readings are of the latest report only: a month scored again later must not be judged on a report from after it
  if (asOf.slice(0, 7) > asOfMonth.slice(0, 7)) return { consistent: null, note: `Not measured: the latest holdings report on file, for ${monthWord(asOf)}, is after the scoring month`, reports: 1, frame: 'not-measured' };
  if (monthsBetween(asOf, asOfMonth) > rule.maxAgeMonths) return { consistent: null, note: `Not measured: the latest holdings report on file is for ${monthWord(asOf)}`, reports: 1, frame: 'not-measured' };
  const size = fin(r.size_percentile); const tilt = fin(r.style_tilt);
  const sizeCov = fin(r.size_coverage_pct); const styleCov = fin(r.style_coverage_pct);
  if (size === null || tilt === null || sizeCov === null || styleCov === null || sizeCov < rule.minCoveragePct || styleCov < rule.minCoveragePct)
    return { consistent: null, note: `Not measured: too few of the foreign stock holdings in the report for ${monthWord(asOf)} were matched to the reference index funds ${names([...rule.refs.standard, ...rule.refs.small, ...rule.refs.value, ...rule.refs.growth])} (${pct(sizeCov)} for size, ${pct(styleCov)} for style; ${rule.minCoveragePct}% needed)`, reports: 1, frame: 'not-measured' };
  // the placement's own lines (classify.ts internationalGroup): large up to the line, blend within the band either side
  // of zero
  const sizeBox: IntlSize = size > rule.largeMaxPct ? 'SMALL_MID' : 'LARGE';
  let style: StyleBucket = tilt < -rule.neutralBand ? 'VALUE' : tilt > rule.neutralBand ? 'GROWTH' : 'BLEND';
  // The name rule: the international placement takes a value name at its word unless the tilt is more than its setting
  // peers.intlStyleNameTolerance (0.10) on the growth side of zero, and a growth name unless it is more than that on the
  // value side; this test does the same, so no fund fails on the very report that placed it.
  let byName = '';
  if (namedStyle && namedStyle !== 'BLEND' && namedStyle === box.style && sizeBox === box.size && style !== namedStyle && (namedStyle === 'GROWTH' ? tilt >= -rule.nameTolerance : tilt <= rule.nameTolerance)) {
    style = namedStyle; byName = byNameWords(namedStyle, tilt, rule.nameTolerance, 'style tilt');
  }
  const figures = figureWords(size, tilt, sizeCov, styleCov, rule);
  const bl = intlBorderline(size, tilt, rule);
  const tail = bl ? `. ${bl}` : '';
  if (sizeBox === box.size && style === box.style) return { consistent: true, note: `Holdings for ${monthWord(asOf)} read ${boxWords(sizeBox, style)}, the box of the fund's peer group: ${figures}${byName}${tail}`, reports: 1, frame: 'intl', borderline: !!bl };
  return { consistent: false, note: `Holdings for ${monthWord(asOf)} read ${boxWords(sizeBox, style)}; the fund's peer group is ${boxWords(box.size, box.style)}: ${figures}${tail}`, reports: 1, frame: 'intl', borderline: !!bl };
}

/**
 * Pure: the variant, read only with peers.intlLongerTermPlacement and scoring.intlStyleOnThreeYearReading both on, for a
 * fund notPlacedOnHistory lets through.
 */
function intlStyleOnHistory(r: IntlReading, asOfMonth: string, box: { size: IntlSize; style: StyleBucket }, rule: IntlStyleRule, lt: NonNullable<IntlStyleRule['longerTerm']>, namedStyle: StyleBucket | null): StyleVerdict {
  const enough = (n: number | null | undefined) => typeof n === 'number' && n >= lt.minReports;
  const asOf = r.as_of!;
  if (asOf.slice(0, 7) > asOfMonth.slice(0, 7)) return { consistent: null, note: `Not measured: the latest holdings report on file, for ${monthWord(asOf)}, is after the scoring month`, reports: 1, frame: 'not-measured' };
  if (monthsBetween(asOf, asOfMonth) > rule.maxAgeMonths) return { consistent: null, note: `Not measured: the latest holdings report on file is for ${monthWord(asOf)}`, reports: 1, frame: 'not-measured' };
  const size = fin(r.size_3y); const tilt = fin(r.tilt_3y);
  if (size === null || tilt === null || !enough(r.reports_3y) || !enough(r.style_reports_3y))
    return { consistent: null, note: `Not measured: too few of the fund's holdings reports over about three years can be read on the reference index funds (${refNames(lt)}) for size and for style (${fewWords(lt, rule.maxAgeMonths)})`, reports: 1, frame: 'not-measured' };
  // the placement's lines with its margin around the fund's group (classify.ts internationalGroupOnHistory)
  const band = rule.neutralBand;
  const sizeBox: IntlSize = size > rule.largeMaxPct + (box.size === 'LARGE' ? lt.sizeMargin : -lt.sizeMargin) ? 'SMALL_MID' : 'LARGE';
  const plainSize: IntlSize = size > rule.largeMaxPct ? 'SMALL_MID' : 'LARGE';
  const plainStyle: StyleBucket = tilt < -band ? 'VALUE' : tilt > band ? 'GROWTH' : 'BLEND';
  let style: StyleBucket = plainStyle;
  if (sizeBox === box.size) {
    const v = -band + (box.style === 'VALUE' ? lt.styleMargin : box.style === 'BLEND' ? -lt.styleMargin : 0);
    const g = band + (box.style === 'GROWTH' ? -lt.styleMargin : box.style === 'BLEND' ? lt.styleMargin : 0);
    style = tilt < v - 1e-9 ? 'VALUE' : tilt > g + 1e-9 ? 'GROWTH' : 'BLEND';
  }
  // the name rule, as the placement reads it on the three-year tilt
  let byName = '';
  if (namedStyle && namedStyle !== 'BLEND' && namedStyle === box.style && sizeBox === box.size && style !== namedStyle && (namedStyle === 'GROWTH' ? tilt >= -rule.nameTolerance : tilt <= rule.nameTolerance)) {
    style = namedStyle; byName = byNameWords(namedStyle, tilt, rule.nameTolerance, 'three-year style tilt');
  }
  const lead = `Holdings over about three years (${r.reports_3y} reports to ${monthWord(asOf)}) read ${boxWords(sizeBox, style)}: the middle readings are size ${size.toFixed(1)} on the scale of the stocks of the reference index funds ${names([...lt.standardFunds, ...lt.smallFunds])} (0 the largest company; large up to ${rule.largeMaxPct}) and style tilt ${t2(tilt)} (${tiltWords(lt.valueFunds, lt.growthFunds, band)})${byName}`;
  if (sizeBox === box.size && style === box.style) {
    const held = !byName && (plainSize !== sizeBox || plainStyle !== style) ? `, within the margin before a group changes (${lt.sizeMargin} percentile point${lt.sizeMargin === 1 ? '' : 's'} of size, ${lt.styleMargin.toFixed(2)} of style tilt)` : '';
    return { consistent: true, note: `${lead}, the box of the fund's peer group${held}`, reports: r.reports_3y ?? 1, frame: 'intl-3y' };
  }
  return { consistent: false, note: `${lead}; the fund's peer group is ${boxWords(box.size, box.style)}`, reports: r.reports_3y ?? 1, frame: 'intl-3y' };
}

/**
 * Pure: what the score run puts into the style criterion for one fund from this step, or null to leave it as it is
 * (today: not measured, no note).
 */
export function intlStyleFor(scoring: { styleScored?: boolean; internationalStyleScored?: boolean }, groupCode: string, r: IntlReading | null, asOfMonth: string, rule: IntlStyleRule, namedStyle: StyleBucket | null): { consistent: boolean | null; note: string; frame?: StyleFrame; borderline?: boolean } | null {
  if (scoring.styleScored === false || scoring.internationalStyleScored !== true || !JUDGED.has(groupCode)) return null;
  if (r?.merged_from) return { consistent: null, note: `Not measured: the fund is in this peer group only because its own group, "${peerGroupOf(r.merged_from)?.name ?? r.merged_from}", has too few funds; it is not judged against a group of another size or style`, frame: 'not-measured', borderline: false };
  const v = intlStyleAgainstGroup(r, asOfMonth, groupCode, rule, namedStyle);
  return { consistent: v.consistent, note: v.note, ...(v.frame ? { frame: v.frame } : {}), borderline: v.borderline === true };
}

/** The style criterion's inputs for one share class, as the score run carries them. */
export interface ClassStyle { styleConsistent: boolean | null; styleNote: string | null; styleBorderline: boolean; styleFrame?: StyleFrame }

/**
 * Pure: the one step the score run takes for each share class after the U.S. criterion. It returns `current` (what the
 * U.S. criterion left: a verdict for the nine U.S. groups, nothing for any other) unchanged unless intlStyleFor gives a
 * verdict, which it does only with both settings on and for the three international large-company groups; the reading is
 * looked up by the fund's series (fund_profile is one row per series).
 */
export function styleWithInternational(current: ClassStyle, scoring: { styleScored?: boolean; internationalStyleScored?: boolean }, groupCode: string, seriesId: string, readings: ReadonlyMap<string, IntlReading>, asOfMonth: string, rule: IntlStyleRule, namedStyle: StyleBucket | null): ClassStyle {
  const intl = intlStyleFor(scoring, groupCode, readings.get(seriesId) ?? null, asOfMonth, rule, namedStyle);
  return intl ? { styleConsistent: intl.consistent, styleNote: intl.note, styleBorderline: intl.borderline === true, ...(intl.frame ? { styleFrame: intl.frame } : {}) } : current;
}
