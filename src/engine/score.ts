import type { Settings } from '../config/settings.js';
import { alphaBeta, annualized, median, percentileRank, rankToPercentile, sharpe } from './stats.js';
import { isAltGroup } from './classify.js';
import type { StyleFrame } from './style-consistency.js';
import { dayWords, monthWords } from './date-words.js';
import type { ZeroWhy } from '../data/filed-zero.js';

export type Scoring = Settings['scoring'];

/** Everything the score needs for one share class, already aligned to the scoring month. */
export interface ScoreInput {
  classId: string;
  seriesId: string;
  groupCode: string;
  isRegistered: boolean;
  historyMonths: number; // months of returns available (including extended months)
  hasOwnReturns?: boolean;
  /** why the class's returns can't be relied on (data/doubtful-returns.ts): no score, and no place in the group's ranks */
  doubtfulReturns?: string | null;
  /** the class has returns from before a missing month inside the 60 months */
  fiveYearGap?: boolean;
  inceptionAfterMonth?: string | null;
  missingMonths?: string[];
  /** of the missing months, those for which the fund reported a zero that is not a return, each with why (data/filed-zero.ts) */
  missingZeros?: Record<string, ZeroWhy>;
  /** set when the fund reported a zero for the scoring month that is not a return */
  zeroNow?: { month: string; why: ZeroWhy } | null;
  returns: number[]; // trailing monthly returns, oldest first, up to 60 months (last = scoring month)
  benchmark: number[] | null; // the newest of the same months: the stand-in fund of the broad index alpha is measured against
  /** the name of that benchmark, kept with the alpha criterion */
  alphaBenchmark?: string | null;
  alphaAlternative?: boolean;
  riskFree: number[]; // same months, monthly risk-free rate
  netExpenseRatio: number | null;
  netAssets: number | null; // series net assets, USD
  managerTenureYears: number | null; // longest-serving current manager; null if unknown
  managerTenureUnclear?: boolean;
  managerTenureAllLeft?: boolean;
  expensePeer?: boolean;
  compositionApplies?: boolean;
  outsideAssetClassPct: number | null; // share of assets outside the group's asset class; null if unknown
  compositionNote?: string | null;
  styleConsistent: boolean | null; // null if unknown
  /** what the style measure found, in words (engine/style-consistency.ts); printed as the criterion's note */
  styleNote?: string | null;
  styleBorderline?: boolean;
  styleFrame?: StyleFrame;
}

export interface CriterionResult {
  key: string;
  label: string;
  points: number;
  pass: boolean | null; // null = not evaluated (data missing); points may still apply (alpha/Sharpe "not calculated")
  value: number | null;
  rank: number | null; // percentile rank within the group where relevant
  note: string;
  /** the alpha criterion: the benchmark it was measured against */
  benchmark?: string;
  /**
   * the alpha criterion: 'alternative' when that index is the public method's index for alternative funds, set only with
   * the switch on
   */
  basis?: 'alternative';
  /**
   * the expense criterion: the median net expense ratio of the peer group, so the screen can compare with the median
   * itself
   */
  peerMedian?: number | null;
  /** the style criterion: "borderline style", for information only */
  borderline?: boolean;
  /** the style criterion: what its note is about, for the report's sentence; absent on every criterion before it */
  frame?: StyleFrame;
}

export interface Measures {
  ret1y: number | null;
  ret3y: number | null;
  ret5y: number | null;
  alpha3y: number | null;
  sharpe3y: number | null;
}

export interface ScoreResult {
  classId: string;
  seriesId: string;
  groupCode: string;
  scored: boolean;
  unscoredReason: string | null;
  points: number;
  score: number | null; // 0 when no points; else percentile 1..100 within the group
  scoreExact?: number | null;
  criteria: CriterionResult[];
  measures: Measures;
}

/** Trailing n-month slice of a series ending at the last element, or null if too short. */
function tail(xs: number[], n: number): number[] | null {
  return xs.length >= n ? xs.slice(xs.length - n) : null;
}

/** Pure: the raw performance measures for one class. Exported for tests. */
export function computeMeasures(inp: ScoreInput, s: Scoring): Measures {
  const r12 = tail(inp.returns, 12);
  const r36 = tail(inp.returns, 36);
  const r60 = tail(inp.returns, 60);
  const look = Math.min(s.lookbackMonths, inp.returns.length);
  const rl = look >= 12 ? tail(inp.returns, look) : null;
  const bl = rl && inp.benchmark && inp.benchmark.length >= look ? tail(inp.benchmark, look) : null;
  const fl = rl && inp.riskFree.length >= look ? tail(inp.riskFree, look) : null;
  const ab = rl && bl && fl ? alphaBeta(rl, bl, fl) : null;
  return {
    ret1y: r12 ? annualized(r12) : null,
    ret3y: r36 ? annualized(r36) : null,
    ret5y: r60 ? annualized(r60) : null,
    alpha3y: ab ? ab.alpha : null,
    sharpe3y: rl && fl ? sharpe(rl, fl) : null,
  };
}

/** Points for a percentile rank under a 3-step ladder: (50,75] -> p[0], (75,90] -> p[1], (90,100] -> p[2]. */
export function ladderPoints(rank: number | null, ladder: number[], notCalculated: number): { points: number; note: string } {
  if (rank === null) return { points: notCalculated, note: 'not calculated' };
  if (rank <= 50) return { points: 0, note: 'top half of peers' };
  if (rank <= 75) return { points: ladder[0] ?? 0, note: 'third quartile' };
  if (rank <= 90) return { points: ladder[1] ?? 0, note: 'fourth quartile' };
  return { points: ladder[2] ?? 0, note: 'bottom decile' };
}

/**
 * Score every class of one peer group as of one month. Ranks are computed within the group among classes that are
 * scored. Returns one result per input.
 */
/**
 * Pure: a peer group scored with some of its funds as an overlay. The overlay funds (hand-entered funds such as
 * collective trusts) are left out when every other fund is ranked, so adding or changing one never moves another fund's
 * score; each overlay fund is then ranked on its own against those other funds.
 */
export const NO_OWN_RETURNS = 'No returns of its own on file';
export const MISSING_MONTH_REASON = 'Monthly return missing';
export const FIVE_YEAR_GAP_NOTE = 'the 5-year record has a gap';

/** Why a zero the fund reported is not taken for a return, as the second half of a sentence. */
const ZERO_WHY: Record<ZeroWhy, string> = {
  later: 'a zero counts as a return once a later report of the fund gives this share class a return other than zero',
  earlier: 'a zero does not count as a return while no earlier report of the fund gives this share class a return other than zero',
  sister: 'the zero does not count as a return, because another share class of the fund reported a return far from zero for the same month',
  vendor: 'the zero does not count as a return, because the price vendor has a return far from zero for the same month',
  'money-market': 'a money market fund is judged by the yields of its monthly Form N-MFP reports',
};

/** Pure: the unscored reason when the fund reported a zero for the scoring month and the zero is not a return. */
export function reportedZeroReason(month: string, why: ZeroWhy): string {
  return `The fund reported a return of exactly 0.00% for ${monthWords(month)}; ${ZERO_WHY[why]}`;
}

/**
 * Pure: the unscored reason naming the missing months (at most three named). `zeros`: the months among them for which
 * the fund reported a zero that is not a return, each with why.
 */
export function missingMonthsReason(months: string[], zeros: Record<string, ZeroWhy> = {}): string {
  const shown = months.slice(0, 3).map(monthWords).join(', ');
  const more = months.length > 3 ? ` and ${months.length - 3} more` : '';
  const zero = months.filter((m) => zeros[m] !== undefined);
  const whys = [...new Set(zero.map((m) => zeros[m]!))];
  const whyText = whys.length === 1 ? ZERO_WHY[whys[0]!] : 'such a zero does not count as a return here';
  const found = zero.length === 0 ? 'neither the SEC nor the price vendor has it'
    : zero.length === months.length ? `the fund reported exactly 0.00%, and ${whyText}; the price vendor has no figure`
      : `for ${zero.slice(0, 3).map(monthWords).join(', ')}${zero.length > 3 ? ` and ${zero.length - 3} more` : ''} the fund reported exactly 0.00%, and ${whyText}; for the rest neither the SEC nor the price vendor has a figure`;
  return `${MISSING_MONTH_REASON} for ${shown}${more} within the 36 months to the scoring month (${found})`;
}

export function scoreGroupWithOverlay(inputs: ScoreInput[], overlayClassIds: Set<string>, s: Scoring): ScoreResult[] {
  if (!overlayClassIds.size) return scoreGroup(inputs, s);
  const base = inputs.filter((i) => !overlayClassIds.has(i.classId));
  const out = scoreGroup(base, s);
  for (const o of inputs.filter((i) => overlayClassIds.has(i.classId))) {
    const own = scoreGroup([...base, o], s).find((r) => r.classId === o.classId);
    if (own) out.push(own);
  }
  return out;
}

/**
 * Pure: the share of a fund's holdings outside its peer group's asset class, in percent (the composition criterion).
 * Stock and real-asset groups: everything that is not stock. Bond and cash groups: everything that is neither bond nor
 * cash. For the U.S. stock groups foreign stocks count as outside too: the figure is then the larger of the non-stock
 * share and the foreign share, which is the least the fund can hold outside U.S. stocks given what the holdings profile
 * records.
 */
export interface CompositionFacts { equityPct: number | null; bondPct: number | null; cashPct: number | null; foreignPct?: number | null; emergingPct?: number | null; usEquityPct?: number | null; foreignEquityPct?: number | null; foreignBondPct?: number | null }

export function compositionOf(assetClass: string, groupCode: string, p: CompositionFacts): { pct: number; note: string } | null {
  if (p.equityPct === null) return null;
  const n = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  const pc = (v: number) => `${Math.max(0, v).toFixed(0)}%`;
  const eq = p.equityPct; const bd = n(p.bondPct) ?? 0; const cash = n(p.cashPct) ?? 0;
  const usEq = n(p.usEquityPct); const fgnEq = n(p.foreignEquityPct); const fgnBd = n(p.foreignBondPct);
  if (assetClass === 'equity' && groupCode.startsWith('US_') && usEq !== null) {
    const pct = Math.max(0, 100 - usEq);
    return { pct, note: `${pc(pct)} outside U.S. stocks: cash ${pc(cash)}, bonds ${pc(bd)}, foreign stocks ${pc(fgnEq ?? 0)}, other holdings ${pc(100 - usEq - cash - bd - (fgnEq ?? 0))}` };
  }
  if (assetClass === 'equity' && (groupCode.startsWith('INTL_') || groupCode === 'EMERGING') && fgnEq !== null) {
    const pct = Math.max(0, 100 - fgnEq);
    return { pct, note: `${pc(pct)} outside foreign stocks: cash ${pc(cash)}, bonds ${pc(bd)}, U.S. stocks ${pc(usEq ?? 0)}, other holdings ${pc(100 - fgnEq - cash - bd - (usEq ?? 0))}` };
  }
  if ((assetClass === 'fixed_income' || assetClass === 'cash') && fgnBd !== null && groupCode.startsWith('BOND_') && groupCode !== 'BOND_INTL') {
    const pct = Math.max(0, 100 - bd - cash + fgnBd);
    return { pct, note: `${pc(pct)} outside U.S. bonds and cash: bonds of foreign issuers ${pc(fgnBd)}, stocks ${pc(eq)}, other holdings ${pc(100 - bd - cash - eq)}` };
  }
  const old = outsideAssetClassPct(assetClass, groupCode, p);
  return old === null ? null : { pct: old, note: `${pc(old)} outside the asset class` };
}

export function outsideAssetClassPct(assetClass: string, groupCode: string, p: { equityPct: number | null; bondPct: number | null; cashPct: number | null; foreignPct?: number | null; emergingPct?: number | null }): number | null {
  if (p.equityPct === null) return null;
  if (isAltGroup(groupCode)) return null;
  if (groupCode === 'PREFERRED') return null;
  if (assetClass === 'equity' || assetClass === 'real_assets') {
    const nonStock = 100 - p.equityPct;
    if (assetClass === 'equity' && groupCode.startsWith('US_')) return Math.max(nonStock, p.foreignPct ?? 0);
    if (assetClass === 'equity' && (groupCode.startsWith('INTL_') || groupCode === 'EMERGING') && p.foreignPct !== null && p.foreignPct !== undefined) return Math.max(nonStock, 100 - p.foreignPct);
    return nonStock;
  }
  if (assetClass === 'fixed_income' || assetClass === 'cash') return 100 - (p.bondPct ?? 0) - (p.cashPct ?? 0);
  return null;
}

export function scoreGroup(inputs: ScoreInput[], s: Scoring): ScoreResult[] {
  const measures = new Map(inputs.map((i) => [i.classId, computeMeasures(i, s)]));
  const eligible = inputs.filter((i) => i.isRegistered && i.hasOwnReturns !== false && !i.doubtfulReturns && !i.inceptionAfterMonth && i.historyMonths >= s.minHistoryMonths && i.returns.length >= Math.min(36, s.minHistoryMonths));
  const peersOf = (pick: (m: Measures) => number | null): number[] => eligible.map((i) => pick(measures.get(i.classId)!)).filter((v): v is number => v !== null && Number.isFinite(v));
  const peers = {
    ret1y: peersOf((m) => m.ret1y),
    ret3y: peersOf((m) => m.ret3y),
    ret5y: peersOf((m) => m.ret5y),
    alpha: peersOf((m) => m.alpha3y),
    sharpe: peersOf((m) => m.sharpe3y),
    expense: inputs.filter((i) => i.isRegistered && i.historyMonths >= s.minHistoryMonths && (eligible.includes(i) || i.expensePeer === true)).map((i) => i.netExpenseRatio).filter((v): v is number => v !== null),
  };
  const rank = (v: number | null, arr: number[], higherIsBetter: boolean): number | null => (v === null || !Number.isFinite(v) || arr.length === 0 ? null : percentileRank(v, arr, higherIsBetter, s.tieMethod, s.criterionPercentileMethod ?? s.percentileMethod));
  const expenseMedian = median(peers.expense);
  const tenureKnown = eligible.filter((i) => i.managerTenureYears !== null).length;
  const tenureCoveragePct = eligible.length ? (tenureKnown / eligible.length) * 100 : 0;
  const tenureAlways = !!inputs[0] && (s.tenureAlwaysScoredGroups ?? []).includes(inputs[0].groupCode);
  const tenureScored = tenureAlways || tenureCoveragePct >= (s.tenureMinCoveragePct ?? 80);
  const tenureCoverageNote = `manager data on file for ${tenureKnown} of ${eligible.length} funds in the group (${tenureCoveragePct.toFixed(0)}%); the criterion costs points only at ${(s.tenureMinCoveragePct ?? 80)}% or more`;

  const results: ScoreResult[] = [];
  for (const inp of inputs) {
    const m = measures.get(inp.classId)!;
    const criteria: CriterionResult[] = [];
    if (!inp.isRegistered) {
      results.push({ classId: inp.classId, seriesId: inp.seriesId, groupCode: inp.groupCode, scored: false, unscoredReason: 'Not a registered investment company', points: 0, score: null, criteria, measures: m });
      continue;
    }
    if (inp.inceptionAfterMonth) {
      results.push({ classId: inp.classId, seriesId: inp.seriesId, groupCode: inp.groupCode, scored: false, unscoredReason: `Not yet launched in the scoring month (inception ${dayWords(inp.inceptionAfterMonth)})`, points: 0, score: null, criteria, measures: m });
      continue;
    }
    if (inp.hasOwnReturns === false) {
      results.push({ classId: inp.classId, seriesId: inp.seriesId, groupCode: inp.groupCode, scored: false, unscoredReason: NO_OWN_RETURNS, points: 0, score: null, criteria, measures: m });
      continue;
    }
    if (inp.historyMonths < s.minHistoryMonths || inp.returns.length < Math.min(36, s.minHistoryMonths)) {
      // no return for the scoring month: either none is on file, or the fund reported a zero that is not a return. With
      // a return for that month and no month missing after the class's first one, the class's own record is too short.
      const reason = inp.missingMonths && inp.missingMonths.length > 0 ? missingMonthsReason(inp.missingMonths, inp.missingZeros)
        : inp.historyMonths < s.minHistoryMonths ? `Less than ${s.minHistoryMonths} months of history`
          : inp.returns.length > 0 ? `Less than ${s.minHistoryMonths} months of returns on file for this share class (${inp.returns.length})`
            : inp.zeroNow ? reportedZeroReason(inp.zeroNow.month, inp.zeroNow.why) : 'Returns not yet reported through the scoring month';
      results.push({ classId: inp.classId, seriesId: inp.seriesId, groupCode: inp.groupCode, scored: false, unscoredReason: reason, points: 0, score: null, criteria, measures: m });
      continue;
    }
    if (inp.doubtfulReturns) {
      results.push({ classId: inp.classId, seriesId: inp.seriesId, groupCode: inp.groupCode, scored: false, unscoredReason: inp.doubtfulReturns, points: 0, score: null, criteria, measures: m });
      continue;
    }
    criteria.push({ key: 'regulatory', label: 'Regulatory oversight', points: 0, pass: true, value: null, rank: null, note: 'Registered investment company' });
    criteria.push({ key: 'history', label: 'Track record of at least 3 years', points: 0, pass: true, value: inp.historyMonths, rank: null, note: `${inp.historyMonths} months` });

    // manager tenure
    if (!tenureScored) {
      const shown = inp.managerTenureYears === null ? (inp.managerTenureAllLeft ? 'No manager the prospectus names is still on file' : inp.managerTenureUnclear ? 'Manager dates unclear in the prospectus' : 'Manager start date not on file') : `Longest-serving manager ${inp.managerTenureYears.toFixed(1)} years${inp.managerTenureYears < s.managerChange2yYears ? ` (under ${s.managerChange2yYears})` : ''}`;
      criteria.push({ key: 'tenure', label: 'Manager tenure', points: 0, pass: null, value: inp.managerTenureYears, rank: null, note: `${shown}. Shown for information, not scored: ${tenureCoverageNote}` });
    } else if (inp.managerTenureYears === null) {
      criteria.push({ key: 'tenure', label: 'Manager tenure', points: 0, pass: null, value: null, rank: null, note: `${inp.managerTenureAllLeft ? 'Unclear: no manager the prospectus names is still on file; not penalized' : inp.managerTenureUnclear ? 'Unclear in the prospectus: a manager is named without a start date, so the longest tenure cannot be told; not penalized' : 'Manager start date not found in the prospectus; not penalized'}` });
    } else if (inp.managerTenureYears < s.managerChange1yYears) {
      criteria.push({ key: 'tenure', label: 'Manager tenure', points: s.managerChange1yPoints, pass: false, value: inp.managerTenureYears, rank: null, note: `Longest-serving manager under ${s.managerChange1yYears} year` });
    } else if (inp.managerTenureYears < s.managerChange2yYears) {
      criteria.push({ key: 'tenure', label: 'Manager tenure', points: s.managerChange2yPoints, pass: false, value: inp.managerTenureYears, rank: null, note: `Longest-serving manager under ${s.managerChange2yYears} years` });
    } else {
      criteria.push({ key: 'tenure', label: 'Manager tenure', points: 0, pass: true, value: inp.managerTenureYears, rank: null, note: `${inp.managerTenureYears.toFixed(1)} years` });
    }

    if (inp.netAssets === null) criteria.push({ key: 'assets', label: 'Fund assets', points: 0, pass: null, value: null, rank: null, note: 'Net assets unknown' });
    else if (inp.netAssets < s.assetsThreshold50m) criteria.push({ key: 'assets', label: 'Fund assets', points: s.assetsUnder50mPoints, pass: false, value: inp.netAssets, rank: null, note: `Under $${(s.assetsThreshold50m / 1e6).toFixed(0)} million` });
    else if (inp.netAssets < s.assetsThreshold75m) criteria.push({ key: 'assets', label: 'Fund assets', points: s.assetsUnder75mPoints, pass: false, value: inp.netAssets, rank: null, note: `Under $${(s.assetsThreshold75m / 1e6).toFixed(0)} million` });
    else criteria.push({ key: 'assets', label: 'Fund assets', points: 0, pass: true, value: inp.netAssets, rank: null, note: inp.netAssets >= 999_500_000 ? `$${(inp.netAssets / 1e9).toFixed(1)} billion` : `$${(inp.netAssets / 1e6).toFixed(0)} million` });

    if (inp.compositionApplies === false) criteria.push({ key: 'composition', label: 'Composition', points: 0, pass: null, value: inp.outsideAssetClassPct, rank: null, note: `Not used for this peer group${inp.outsideAssetClassPct === null ? '' : ` (${inp.compositionNote ?? `${inp.outsideAssetClassPct.toFixed(0)}% outside the asset class`}, for information)`}` });
    else if (inp.outsideAssetClassPct === null) criteria.push({ key: 'composition', label: 'Composition', points: 0, pass: null, value: null, rank: null, note: 'Holdings not available' });
    else if (inp.outsideAssetClassPct > s.compositionMaxOutsidePct) criteria.push({ key: 'composition', label: 'Composition', points: s.compositionPoints, pass: false, value: inp.outsideAssetClassPct, rank: null, note: inp.compositionNote ?? `${inp.outsideAssetClassPct.toFixed(0)}% outside the asset class` });
    else criteria.push({ key: 'composition', label: 'Composition', points: 0, pass: true, value: inp.outsideAssetClassPct, rank: null, note: inp.compositionNote ?? `${inp.outsideAssetClassPct.toFixed(0)}% outside the asset class` });

    if (!(s.styleScored ?? true)) criteria.push({ key: 'style', label: 'Style consistency', points: 0, pass: null, value: null, rank: null, note: 'Not measured: switched off in the settings' });
    else if (inp.styleConsistent === null) criteria.push({ key: 'style', label: 'Style consistency', points: 0, pass: null, value: null, rank: null, note: inp.styleNote ?? 'Style not measured for this group', ...(inp.styleFrame ? { frame: inp.styleFrame } : {}) });
    else if (!inp.styleConsistent) criteria.push({ key: 'style', label: 'Style consistency', points: s.stylePoints, pass: false, value: null, rank: null, note: inp.styleNote ?? 'The latest holdings are of a different size or style than the fund\'s peer group', ...(inp.styleBorderline ? { borderline: true } : {}), ...(inp.styleFrame ? { frame: inp.styleFrame } : {}) });
    else criteria.push({ key: 'style', label: 'Style consistency', points: 0, pass: true, value: null, rank: null, note: inp.styleNote ?? 'The latest holdings are of the same size and style as the fund\'s peer group', ...(inp.styleBorderline ? { borderline: true } : {}), ...(inp.styleFrame ? { frame: inp.styleFrame } : {}) });

    // expense ratio: most expensive quartile
    if (inp.netExpenseRatio === null) criteria.push({ key: 'expense', label: 'Net expense ratio', points: 0, pass: null, value: null, rank: null, note: 'Expense ratio unknown' });
    else {
      const r = rank(inp.netExpenseRatio, peers.expense, false)!;
      const fail = r > 75;
      criteria.push({ key: 'expense', label: 'Net expense ratio', points: fail ? s.expenseTopQuartilePoints : 0, pass: !fail, value: inp.netExpenseRatio, rank: r, note: `${(inp.netExpenseRatio * 100).toFixed(2)}%, percentile ${r} (lower is cheaper)`, peerMedian: expenseMedian });
    }

    // alpha and Sharpe (alpha is not evaluated for money market groups: it says nothing about them)
    const alphaOff = (s.alphaNotEvaluatedGroups ?? []).includes(inp.groupCode);
    if (alphaOff) {
      criteria.push({ key: 'alpha', label: 'Alpha (3 years)', points: 0, pass: null, value: null, rank: null, note: 'Not evaluated for money market funds' });
      const rs = rank(m.sharpe3y, peers.sharpe, true);
      const ls = ladderPoints(rs, s.sharpePoints, s.sharpeNotCalculatedPoints);
      criteria.push({ key: 'sharpe', label: 'Sharpe ratio (3 years)', points: ls.points, pass: rs === null ? null : rs <= 50, value: m.sharpe3y, rank: rs, note: ls.note });
    } else if (s.alphaSharpeScoredSeparately) {
      const ra = rank(m.alpha3y, peers.alpha, true);
      const la = ladderPoints(ra, s.alphaPoints, s.alphaNotCalculatedPoints);
      criteria.push({ key: 'alpha', label: 'Alpha (3 years)', points: la.points, pass: ra === null ? null : ra <= 50, value: m.alpha3y, rank: ra, note: inp.alphaBenchmark && m.alpha3y !== null ? `${la.note}${la.note ? '; ' : ''}measured against ${inp.alphaBenchmark}` : la.note, ...(inp.alphaBenchmark ? { benchmark: inp.alphaBenchmark } : {}), ...(inp.alphaAlternative ? { basis: 'alternative' as const } : {}) });
      const rs = rank(m.sharpe3y, peers.sharpe, true);
      const ls = ladderPoints(rs, s.sharpePoints, s.sharpeNotCalculatedPoints);
      criteria.push({ key: 'sharpe', label: 'Sharpe ratio (3 years)', points: ls.points, pass: rs === null ? null : rs <= 50, value: m.sharpe3y, rank: rs, note: ls.note });
    } else {
      const ra = rank(m.alpha3y, peers.alpha, true);
      const rs = rank(m.sharpe3y, peers.sharpe, true);
      const worst = ra === null || rs === null ? null : Math.max(ra, rs);
      const l = ladderPoints(worst, s.alphaPoints, s.alphaNotCalculatedPoints);
      criteria.push({ key: 'risk_adjusted', label: 'Alpha and Sharpe (3 years)', points: l.points, pass: worst === null ? null : worst <= 50, value: m.alpha3y, rank: worst, note: l.note, ...(inp.alphaAlternative ? { basis: 'alternative' as const } : {}) });
    }

    const r1 = rank(m.ret1y, peers.ret1y, true);
    // (a return that is not calculated costs the same as the bottom decile; a scored fund has 36
    // months, so this is never reached for the 1- and 3-year returns)
    const worst = (ladder: number[]) => ladder[2] ?? 0;
    const l1 = ladderPoints(r1, s.return1yPoints, worst(s.return1yPoints));
    criteria.push({ key: 'ret1y', label: '1-year return', points: l1.points, pass: r1 === null ? null : r1 <= 50, value: m.ret1y, rank: r1, note: l1.note });
    const r3 = rank(m.ret3y, peers.ret3y, true);
    const l3 = ladderPoints(r3, s.return3yPoints, worst(s.return3yPoints));
    criteria.push({ key: 'ret3y', label: '3-year return', points: l3.points, pass: r3 === null ? null : r3 <= 50, value: m.ret3y, rank: r3, note: l3.note });
    if (m.ret5y !== null) {
      const r5 = rank(m.ret5y, peers.ret5y, true);
      const l5 = ladderPoints(r5, s.return5yPoints, worst(s.return5yPoints));
      criteria.push({ key: 'ret5y', label: '5-year return', points: l5.points, pass: r5 === null ? null : r5 <= 50, value: m.ret5y, rank: r5, note: l5.note });
    } else {
      // a fund without 5 years is scored on its 3-year result with the 5-year ladder.
      const l5 = ladderPoints(r3, s.return5yPoints, worst(s.return5yPoints));
      criteria.push({ key: 'ret5y', label: '5-year return', points: l5.points, pass: r3 === null ? null : r3 <= 50, value: m.ret3y, rank: r3, note: `${l5.note} (3-year result used; ${inp.fiveYearGap === true ? FIVE_YEAR_GAP_NOTE : 'under 5 years of history'})` });
    }

    const points = Number(criteria.reduce((a, c) => a + c.points, 0).toFixed(2));
    results.push({ classId: inp.classId, seriesId: inp.seriesId, groupCode: inp.groupCode, scored: true, unscoredReason: null, points, score: null, criteria, measures: m });
  }

  // points -> percentile within the group; 0 points scores 0
  const scored = results.filter((r) => r.scored);
  const allPoints = scored.map((r) => r.points);
  for (const r of scored) {
    if (r.points === 0) { r.score = 0; r.scoreExact = 0; continue; }
    r.score = pointsPercentile(r.points, allPoints, s);
    r.scoreExact = pointsPercentileExact(r.points, allPoints, s);
  }
  return results;
}

export function pointsPercentile(points: number, all: number[], s: Scoring): number {
  const n = all.length;
  if (n === 0) return 100;
  const better = all.filter((p) => p < points).length;
  const equal = all.filter((p) => p === points).length;
  let rankValue: number;
  if (s.tieMethod === 'min') rankValue = better + 1;
  else if (s.tieMethod === 'max') rankValue = better + equal;
  else rankValue = better + (equal + 1) / 2;
  // the same definition as the criterion ranks (rank-fraction keeps a lone fund from scoring 100)
  return rankToPercentile(rankValue, n, s.percentileMethod);
}

/**
 * Pure: the same percentile as pointsPercentile before it is rounded to a whole number (three decimals), within 0..100.
 */
export function pointsPercentileExact(points: number, all: number[], s: Scoring): number {
  const n = all.length;
  if (n === 0) return 100;
  const better = all.filter((p) => p < points).length;
  const equal = all.filter((p) => p === points).length;
  const rankValue = s.tieMethod === 'min' ? better + 1 : s.tieMethod === 'max' ? better + equal : better + (equal + 1) / 2;
  const raw = s.percentileMethod === 'rank-min' ? (rankValue / n) * 100 : ((rankValue - 0.5) / n) * 100;
  return Math.max(0, Math.min(100, Math.round(raw * 1000) / 1000));
}

/** Pure: average of monthly scores over a window, ignoring missing months; null if fewer than 75% present. */
export function rollingAverage(scores: Array<number | null>, window: number): number | null {
  const w = scores.slice(-window);
  const present = w.filter((x): x is number => x !== null);
  if (w.length < window || present.length < Math.ceil(window * 0.75)) return null;
  return Number((present.reduce((a, b) => a + b, 0) / present.length).toFixed(2));
}
