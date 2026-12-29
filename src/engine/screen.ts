import { SCORE_NAME } from '../config/names.js';
import type { Settings } from '../config/settings.js';
import { median } from './stats.js';
import { dayWords, monthWords } from './date-words.js';

/** The screening limits. */
export type Screening = Settings['screening'] & { scoreMax?: number | null; indexScoreReview?: boolean };

/**
 * The popular index exception: the score limit does not apply to an index fund that tracks one of the indexes on the
 * Popular Index Funds list, as long as it passes its index tracking and expense tests; never a leveraged or inverse
 * fund. Its score is shown for information with this label.
 */
export const POPULAR_INDEX_LABEL = 'score limit does not apply: popular index fund';
export const POPULAR_INDEX_FLAG = 'Score limit does not apply';

/** Which of the three index tracking limits applies to an index fund, by the kind of index it follows. */
export type IndexLimitKind = 'us' | 'international' | 'emerging';
export const INDEX_LIMIT_WORDS: Record<IndexLimitKind, string> = { us: 'U.S. index fund limit', international: 'international and all-world index fund limit', emerging: 'emerging-market index fund limit' };

/** Pure: the limit on how far an index fund may trail its index, in percentage points a year, and which limit it is. */
export function indexReturnLimit(kind: IndexLimitKind | null | undefined, s: Settings['screening']): { pct: number; kind: IndexLimitKind; words: string } {
  const k: IndexLimitKind = kind === 'international' || kind === 'emerging' ? kind : 'us';
  const pct = k === 'emerging' ? s.indexTrailingMaxPctPerYearEmerging : k === 'international' ? s.indexTrailingMaxPctPerYearInternational : s.indexTrailingMaxPctPerYear;
  return { pct, kind: k, words: INDEX_LIMIT_WORDS[k] };
}

export function trackingLimitOf(tests: Array<{ key: string; limit: number | null; limitKind?: string }> | null | undefined): { pct: number; words: string; text: string } | null {
  const t = (tests ?? []).find((x) => x.key === 'shortfall' || x.key === 'suite_shortfall');
  if (!t || t.limit === null || !t.limitKind) return null;
  const words = INDEX_LIMIT_WORDS[t.limitKind as IndexLimitKind] ?? t.limitKind;
  const pct = Math.abs(t.limit);
  return { pct, words, text: `${pct.toFixed(2)}% a year (${words})` };
}

/**
 * Pure: the label to show beside a score whose limit does not apply (a popular index fund that passes its tests); null
 * otherwise.
 */
export function scoreLimitNoteOf(tests: Array<{ key: string; exempt?: boolean }> | null | undefined): string | null {
  return (tests ?? []).some((t) => t.key === 'score' && t.exempt === true) ? POPULAR_INDEX_LABEL : null;
}

export type IndexScoreTreatment = 'fail' | 'review';

export type TriggerSetKey = 'score_limit' | 'no_score_limit';
export const TRIGGER_SETS: Record<TriggerSetKey, { key: TriggerSetKey; label: string; scoreTest: boolean; what: string }> = {
  score_limit: { key: 'score_limit', label: 'Tests with a score limit', scoreTest: true, what: 'The tests for each fund type plus the score limit; a target-date series is judged on fees and the score.' },
  no_score_limit: { key: 'no_score_limit', label: 'Tests without a score limit', scoreTest: false, what: 'The tests for each fund type without a score test; a target-date series is judged on fees plus one of 3-year rank or score.' },
};

/** Which tests apply: from the settings. */
export interface ScreeningTerms { triggerSet: TriggerSetKey; scoreLimit: number | null; /* index funds above the score limit */ indexScoreTreatment: IndexScoreTreatment; popularIndexException: boolean }

/** Pure: the treatment of an index fund above the limit. */
export function defaultIndexScoreTreatment(s: Settings['screening']): IndexScoreTreatment {
  return s.indexScoreAboveLimit === 'fail' ? 'fail' : 'review';
}

/** Pure: the terms the settings give. */
export function defaultTerms(s: Settings['screening']): ScreeningTerms {
  const set = s.defaultTriggerSet === 'no_score_limit' ? 'no_score_limit' : 'score_limit';
  return { triggerSet: set, scoreLimit: TRIGGER_SETS[set].scoreTest ? s.scoreLimit : null, indexScoreTreatment: defaultIndexScoreTreatment(s), popularIndexException: s.popularIndexException !== false };
}

/** Pure: the limits with the terms applied. */
export function screeningFor(s: Settings['screening'], terms: ScreeningTerms): Screening {
  return { ...s, scoreMax: TRIGGER_SETS[terms.triggerSet].scoreTest ? (terms.scoreLimit ?? s.scoreLimit) : null, indexScoreReview: terms.indexScoreTreatment === 'review', popularIndexException: terms.popularIndexException };
}

/** Pure: the score limit in force, or null when the trigger set has no score test. */
export function scoreLimitOf(s: Screening): number | null {
  if (s.scoreMax !== undefined) return s.scoreMax;
  return defaultTerms(s).scoreLimit;
}

/** Pure: terms in a few words, for a report or a screen. */
export function termsLabel(t: ScreeningTerms): string {
  return `${TRIGGER_SETS[t.triggerSet].label}${t.scoreLimit !== null && TRIGGER_SETS[t.triggerSet].scoreTest ? ` (limit ${t.scoreLimit}; an index fund above it${t.indexScoreTreatment === 'review' ? ', other than a leveraged or inverse investment, is reviewed, not failed' : ' fails'}; ${t.popularIndexException === false ? 'no exception for popular index funds' : 'popular index funds exempt'})` : ''}`;
}
export type FundType = 'active' | 'index' | 'cash' | 'target_date';

export interface ScreenInput {
  classId: string;
  fundType: FundType;
  yearsSinceInception: number | null; // as of the quarter end
  inceptionOnRecordSince?: string | null;
  /** With inceptionOnRecordSince: the inception date on file, when returns are on record from before it. */
  inceptionDateTooLate?: string | null;
  inceptionFromPublishedYear?: number | null;
  /**
   * Set when the years are counted from an inception date that a fund's prospectus gives for one of its share classes
   * while another share class has none on file: the fund began on that day or earlier. Prospectuses give the date for
   * share classes younger than ten years, so an old fund with one young class has only the young class's date.
   */
  inceptionEarliestOnFile?: string | null;
  fiveYearRecordGap?: boolean;
  rank3y: number | null; // percentile within peer group, 1 = best
  rank5y: number | null;
  expensePercentile: number | null; // within peer group, lower = cheaper; 50 = median
  /**
   * the fund's net expense ratio and its peer group's median, as fractions (0.0045 = 0.45%). When both are known the
   * expense test compares them directly.
   */
  expenseRatio?: number | null;
  expensePeerMedian?: number | null;
  indexShortfallPerYear: number | null; // index funds: fund 3-year annualized minus index, in percentage points (negative = behind)
  trackingError3y: number | null; // index funds: annualized tracking error, percentage points
  noIndexFund?: string; // index funds: why there is no fund to measure the tracking error against, in words
  indexProxyMissing?: boolean; // index funds: no independent fund tracks the same index, so tracking cannot be measured
  /**
   * index funds: this screen does not measure tracking at all (the universe screen); the two index tests are shown as
   * not run and do not count, which is not the same as a figure that is missing
   */
  indexTestsNotRun?: boolean;
  /** index funds: which of the three tracking limits applies, by the kind of index; absent = the U.S. limit */
  indexLimitKind?: IndexLimitKind | null;
  /** index funds: the index on the Popular Index Funds list that the fund tracks, when it tracks one */
  popularIndex?: { key: string; label: string } | null;
  /**
   * index funds: where `indexShortfallPerYear` comes from. 'ncen3' = the fund's own Form N-CEN reports, the average
   * yearly difference from its index after fees over its three latest fiscal years; 'proxy' = the 3-year return against
   * an independent fund tracking the same index (used when the N-CEN figures are missing or not believable); 'ncen1' =
   * the latest N-CEN year alone (the last resort).
   */
  indexShortfallSource?: 'ncen3' | 'proxy' | 'ncen1';
  /** index funds: how many fiscal years the N-CEN figure covers, and the last of them */
  indexShortfallYears?: number | null;
  indexShortfallThrough?: string | null;
  /**
   * index funds: the independent comparison kept as a cross-check when N-CEN is the source: 3-year return minus that of
   * an independent fund tracking the same index
   */
  indexCrossCheck?: { value: number; label: string } | null;
  indexStandIn?: { label: string; shortfall: number | null; te: number | null } | null;
  ncenTrackingStddev?: number | null; // index funds: the registrant's one-year daily tracking deviation from Form N-CEN, shown for information when the three-year figure is unavailable
  ncenPeriodEnd?: string | null;
  score: number | null; // the Fund Score; null = unscored
  scoreExact?: number | null;
  hasDistributionFee: boolean | null; // 12b-1 or other distribution fee
  isLowestCostClass: boolean | null;
  /**
   * index funds: the words in the fund's name or index that mark it as leveraged or inverse ("Ultra", "2x", "inverse"),
   * or null.
   */
  leveragedOrInverse?: string | null;
  /**
   * index funds: the fund's latest Form N-CEN report marks it as seeking a multiple or the inverse of its index's return
   * (IS_MULTI_INVERSE_INDEX).
   */
  leveragedBySecMark?: boolean;
}

export const SEC_LEVERAGE_WHY = 'its Form N-CEN report marks it as seeking a multiple or the inverse of its index\'s return';

/**
 * Pure: whether the SEC's mark (Form N-CEN's IS_MULTI_INVERSE_INDEX, "seeks a multiple or the inverse of an index")
 * counts for the leveraged rule. It counts only when the same filing also ticks the index-fund box (IS_INDEX), or the
 * name rule (leveragedOrInverseNamed: the fund's name or the index it tracks) reads a leverage or inverse word. An
 * active fund whose census ticks the mark and leaves the index box blank points to a filing error, not a leveraged fund.
 * `censusIndex` is funds.is_index, which refreshFundFlags copies from the same newest census row as
 * funds.is_multi_inverse_index (hand-entered funds have no census row and no mark).
 */
export function secMarkCounts(mark: boolean | null | undefined, censusIndex: boolean | null | undefined, named: string | null | undefined): boolean {
  return mark === true && (censusIndex === true || !!named);
}

/** Pure: whether an index fund reads as leveraged or inverse, by its words or the SEC's mark. */
export function isLeveragedIndexInput(inp: Pick<ScreenInput, 'leveragedOrInverse' | 'leveragedBySecMark'>): boolean {
  return !!inp.leveragedOrInverse || inp.leveragedBySecMark === true;
}

/** Pure: what marked it, as the note and the flag print it: the words found, else the SEC's mark; null when neither. */
export function leveragedWhy(inp: Pick<ScreenInput, 'leveragedOrInverse' | 'leveragedBySecMark'>): string | null {
  if (inp.leveragedOrInverse) return `"${inp.leveragedOrInverse}" in its name or index`;
  return inp.leveragedBySecMark === true ? SEC_LEVERAGE_WHY : null;
}

export interface TestResult {
  key: string;
  label: string;
  pass: boolean;
  value: number | null;
  limit: number | null;
  /** the score test: the score before rounding, which is what the limit is tested against */
  exact?: number | null;
  note: string;
  informational?: boolean;
  dataMissing?: boolean; // the test could not be evaluated for lack of data
  byRule?: boolean;
  review?: boolean;
  /**
   * the score of a popular index fund that passes its tracking and expense tests: shown for information, the limit does
   * not apply
   */
  exempt?: boolean;
  /** the index return test: which of the three tracking limits it was judged under */
  limitKind?: IndexLimitKind;
  gapReview?: boolean;
}

export const FIVE_YEAR_GAP_FLAG = 'For review: 5-year record has a gap';

export interface ScreenResult {
  classId: string;
  fundType: FundType;
  /**
   * false also when a test failed only because its data is missing (a blank counts as a fail for those tests); the
   * "Not evaluated" flag then says so.
   */
  passed: boolean | null;
  tests: TestResult[];
  flags: string[];
}

/**
 * Pure: overall result from the tests. A test that could not be evaluated for lack of data counts as it does in the
 * watch list limits: a blank fails the 3-year rank, the expense rank, years since inception and the tracking
 * error, and passes the 5-year rank, the return against the index, the score and a target-date series' 3-year rank. So a
 * fund fails when any test that counts is not passed, whether on the merits or for a blank.
 */
export function overall(tests: TestResult[]): boolean | null {
  return tests.every((t) => t.pass || t.informational);
}

/** Pure: the tests that failed only because their data is missing. */
export function notEvaluatedTests(tests: Array<{ pass: boolean; informational?: boolean; dataMissing?: boolean; label: string }>): string[] {
  return tests.filter((t) => !t.pass && !t.informational && t.dataMissing).map((t) => t.label);
}

export const NOT_EVALUATED_FLAG = 'Not evaluated';
export const SCORE_REVIEW_FLAG = 'Score review';
export const NOT_LOWEST_COST_FLAG = 'Not the lowest-cost share class of this fund';
export const LEVERAGED_NO_REVIEW_FLAG = 'Leveraged or inverse fund';

export function reviewScoreWords(score: number, limit: number): string {
  return score <= limit ? `score ${score} (above ${limit} before rounding)` : `score ${score}`;
}

export function scoreReviewOf(tests: Array<{ key: string; review?: boolean; value: number | null; limit: number | null }>): { score: number; limit: number } | null {
  const t = tests.find((x) => x.review && x.value !== null && x.limit !== null);
  return t ? { score: t.value as number, limit: t.limit as number } : null;
}

function finish(classId: string, fundType: FundType, tests: TestResult[], flags: string[]): ScreenResult {
  const passed = overall(tests);
  const blank = notEvaluatedTests(tests);
  if (blank.length) flags.push(`${NOT_EVALUATED_FLAG}: ${blank.join('; ')}. The data is missing, so the test counts as failed`);
  if (tests.some((t) => t.gapReview)) flags.push(`${FIVE_YEAR_GAP_FLAG}: the fund is more than five years old, but its monthly returns on file have a gap inside the last five years, so the 5-year test was not evaluated. Look at this one yourself`);
  return { classId, fundType, passed, tests, flags };
}

/**
 * Pure: whether a score is above a limit, judged on the score before rounding when it is known, so that anything above
 * 25.0 is over a limit of 25 (a fund shown as 25 can be over it, and one at 24.6 shown as 25 is within it).
 */
export function overScoreLimit(inp: { score: number | null; scoreExact?: number | null }, limit: number): boolean {
  if (inp.score === null) return false;
  const v = inp.scoreExact !== null && inp.scoreExact !== undefined && Number.isFinite(Number(inp.scoreExact)) ? Number(inp.scoreExact) : inp.score;
  return v > limit + 1e-9;
}
/**
 * The score as a test note shows it: the whole number, with the unrounded figure where rounding hides which side of the
 * limit it is on.
 */
export function scoreShown(inp: { score: number | null; scoreExact?: number | null }, limit: number): string {
  if (inp.score === null) return 'unscored';
  const e = inp.scoreExact;
  if (e === null || e === undefined || !Number.isFinite(Number(e))) return String(inp.score);
  const x = Number(e);
  return Math.abs(x - limit) < 1 && Math.abs(x - inp.score) > 1e-9 ? `${inp.score} (${x.toFixed(2)} before rounding)` : String(inp.score);
}

/**
 * The score test of the trigger set with the score limit; null when the set in force has none. A fund too new for a
 * score passes and is judged on its other tests.
 */
function scoreTest(inp: ScreenInput, s: Screening, review = false, noReviewWhy: string | null = null): TestResult | null {
  const limit = scoreLimitOf(s);
  if (limit === null) return null;
  const label = `${SCORE_NAME} ${limit} or better`;
  if (inp.score === null) return { key: 'score', label, pass: true, value: null, limit, note: 'Unscored; passes by rule', byRule: true };
  const over = overScoreLimit(inp, limit);
  const shown = scoreShown(inp, limit);
  if (review && over) return { key: 'score', label, pass: false, informational: true, review: true, value: inp.score, limit, exact: inp.scoreExact ?? null, note: `Score ${shown}, above the limit of ${limit}. With your settings, an index fund above the limit, other than a leveraged or inverse one, does not fail for its score alone: you decide, and write down why` };
  return { key: 'score', label, pass: !over, value: inp.score, limit, exact: inp.scoreExact ?? null, note: `Score ${shown}${over ? `, above the limit of ${limit}${noReviewWhy ? `. ${noReviewWhy}` : ''}` : ''}` };
}
const withScore = (tests: TestResult[], inp: ScreenInput, s: Screening): TestResult[] => { const t = scoreTest(inp, s); return t ? [...tests, t] : tests; };

/**
 * Pure: whether the popular index exception lifts the score limit for this result. The fund must track an index on the
 * Popular Index Funds list, the exception must be on, and it must pass its expense test and its index tracking tests:
 * the return test measured and passed, and the tracking error passed where there is a three-year figure to test (with no
 * independent fund there is none, and the test does not count). A screen that does not measure tracking at all (the
 * universe screen) needs the expense test only; tracking is measured when the fund is in the plan or on a list.
 */
export function popularIndexExempt(inp: ScreenInput, tests: TestResult[], s: Screening): boolean {
  if (s.popularIndexException === false || !inp.popularIndex) return false;
  if (isLeveragedIndexInput(inp)) return false;
  const of = (k: string) => tests.find((t) => t.key === k);
  if (!of('expense')?.pass) return false;
  if (inp.indexTestsNotRun) return true;
  const shortfall = of('shortfall'); const tracking = of('tracking');
  if (!shortfall || !shortfall.pass || shortfall.value === null) return false;
  if (!tracking) return false;
  return tracking.informational ? true : tracking.pass;
}

/**
 * An index fund's result: the score test under the popular index exception and the plan's treatment of index funds, with
 * the flag that applies.
 */
function finishIndex(inp: ScreenInput, tests: TestResult[], flags: string[], s: Screening): ScreenResult {
  const limit = scoreLimitOf(s);
  if (limit !== null && popularIndexExempt(inp, tests, s)) {
    const why = `it tracks the ${inp.popularIndex!.label} index and passes its ${inp.indexTestsNotRun ? 'expense test; index tracking is measured when the fund is added or held' : 'index tracking and expense tests'}`;
    flags.push(`${POPULAR_INDEX_FLAG}: popular index fund (${why})`);
    return finish(inp.classId, 'index', [...tests, { key: 'score', label: `${SCORE_NAME} ${limit} or better`, pass: true, informational: true, exempt: true, value: inp.score, limit, note: `${inp.score === null ? 'Unscored' : `Score ${inp.score}`}; ${POPULAR_INDEX_LABEL} (${why})` }], flags);
  }
  const lev = s.indexScoreReview === true ? leveragedWhy(inp) : null;
  const noReview = 'is not given the index-fund review; the score limit counts against it as for any other fund';
  const noReviewWhy = lev ? `A leveraged or inverse fund (${lev}) ${noReview}` : null;
  const t = scoreTest(inp, s, s.indexScoreReview === true && !inp.leveragedOrInverse && !inp.leveragedBySecMark, noReviewWhy);
  if (lev && t && !t.pass && t.limit !== null) flags.push(`${LEVERAGED_NO_REVIEW_FLAG} (${lev}): the score of ${scoreShown(inp, t.limit)} is above the limit of ${t.limit}. A leveraged or inverse fund ${noReview}`);
  if (t?.review && t.limit !== null) flags.push(`${SCORE_REVIEW_FLAG}: the score of ${scoreShown(inp, t.limit)} is above the limit of ${t.limit}. This is an index fund, other than a leveraged or inverse investment, so that is for your written decision, not an automatic failure`);
  return finish(inp.classId, 'index', t ? [...tests, t] : tests, flags);
}

const fmtRank = (r: number | null) => (r === null ? 'no rank' : `percentile ${r}`);

function historyTest(inp: ScreenInput, minYears: number): TestResult {
  const y = inp.yearsSinceInception;
  if (y === null) return { key: 'history', label: `At least ${minYears} years since inception`, pass: false, value: null, limit: minYears, note: 'Inception date unknown', dataMissing: true };
  if (inp.inceptionOnRecordSince && inp.inceptionFromPublishedYear) return { key: 'history', label: `At least ${minYears} years since inception`, pass: y >= minYears, value: Number(y.toFixed(2)), limit: minYears, note: `At least ${y.toFixed(1)} years (a calendar-year return for ${inp.inceptionFromPublishedYear} is published in its prospectus; inception date not on file)` };
  if (inp.inceptionOnRecordSince) return { key: 'history', label: `At least ${minYears} years since inception`, pass: y >= minYears, value: Number(y.toFixed(2)), limit: minYears, note: `At least ${y.toFixed(1)} years (on record since ${monthWords(inp.inceptionOnRecordSince)}; ${inp.inceptionDateTooLate ? `the inception date on file, ${dayWords(inp.inceptionDateTooLate)}, is later than that` : 'inception date not on file'})` };
  if (inp.inceptionEarliestOnFile) return { key: 'history', label: `At least ${minYears} years since inception`, pass: y >= minYears, value: Number(y.toFixed(2)), limit: minYears, note: `At least ${y.toFixed(1)} years (counted from ${dayWords(inp.inceptionEarliestOnFile)}, the earliest inception date on file for a share class of the fund; not every share class has one, so the fund may be older)` };
  return { key: 'history', label: `At least ${minYears} years since inception`, pass: y >= minYears, value: Number(y.toFixed(2)), limit: minYears, note: `${y.toFixed(1)} years` };
}

/** Pure: whether the years since inception are a lower bound (the date they are counted from is the latest the fund can have begun). */
export function yearsAreAtLeast(inp: Pick<ScreenInput, 'inceptionOnRecordSince' | 'inceptionEarliestOnFile'>): boolean {
  return !!inp.inceptionOnRecordSince || !!inp.inceptionEarliestOnFile;
}


/**
 * Pure: two ratios as percentages side by side. Two decimals as a rule; one or two more when the figures differ and
 * would read the same, so that "0.69% against 0.69%" never stands for two different figures.
 */
export function percentPair(a: number, b: number): [string, string] {
  const shown = (places: number): [string, string] => [`${(a * 100).toFixed(places)}%`, `${(b * 100).toFixed(places)}%`];
  if (Math.abs(a - b) <= 1e-9) return shown(2);
  for (const places of [2, 3, 4]) { const [x, y] = shown(places); if (x !== y) return [x, y]; }
  return shown(2);
}

function expenseTest(inp: ScreenInput, s: Screening): TestResult {
  const p = inp.expensePercentile;
  // "At or below the median for its peer group": when the fund's expense ratio and the group's median are
  // both on hand they are compared directly, so a fund at the median passes whatever percentile formula is in use. The
  // percentile is still shown. The direct comparison applies only while the limit is the median (50).
  const er = inp.expenseRatio; const med = inp.expensePeerMedian;
  if (s.expenseRatioPeerPercentileMax === 50 && er !== null && er !== undefined && med !== null && med !== undefined && Number.isFinite(er) && Number.isFinite(med)) {
    const [own, middle] = percentPair(er, med);
    return { key: 'expense', label: 'Net expense ratio at or below the peer median', pass: er <= med + 1e-9, value: p, limit: s.expenseRatioPeerPercentileMax, note: `${own} against a peer median of ${middle}${p !== null ? ` (${fmtRank(p)}; lower is cheaper)` : ''}` };
  }
  if (p === null) return { key: 'expense', label: 'Net expense ratio at or below the peer median', pass: false, value: null, limit: s.expenseRatioPeerPercentileMax, note: 'Expense ratio or peer group unavailable', dataMissing: true };
  return { key: 'expense', label: 'Net expense ratio at or below the peer median', pass: p <= s.expenseRatioPeerPercentileMax, value: p, limit: s.expenseRatioPeerPercentileMax, note: `Expense ${fmtRank(p)} of peers (lower is cheaper)` };
}

function rankTest(key: string, label: string, rank: number | null, limit: number, passIfMissing: boolean, missingNote: string): TestResult {
  if (rank === null) return { key, label, pass: passIfMissing, value: null, limit, note: missingNote, dataMissing: !passIfMissing, ...(passIfMissing ? { byRule: true } : {}) };
  return { key, label, pass: rank <= limit, value: rank, limit, note: fmtRank(rank) };
}

function fiveYearTest(inp: ScreenInput, limit: number, s: Screening): TestResult {
  const y = inp.yearsSinceInception;
  const short = y !== null && y < s.fiveYearTestMinYears;
  if (!short && y !== null && inp.fiveYearRecordGap === true) {
    return { key: 'rank5y', label: '5-year return rank in the top half', pass: true, informational: true, gapReview: true, value: null, limit, note: `Not evaluated: the fund is ${yearsAreAtLeast(inp) ? 'at least ' : ''}${y.toFixed(1)} years old, but its 5-year record has a gap; flagged for your review${inp.rank3y !== null ? ` (3-year ${fmtRank(inp.rank3y)}, for information)` : ''}` };
  }
  if (short || inp.rank5y === null) {
    // judged on the 3-year record
    const why = short ? 'Under 5 years of history' : y !== null ? 'No 5-year rank: fewer than 5 years of monthly returns on file' : 'No 5-year rank and no inception date on file';
    if (inp.rank3y === null) return { key: 'rank5y', label: '5-year return rank in the top half', pass: false, value: null, limit, note: `${why} and no 3-year rank`, dataMissing: true };
    return { key: 'rank5y', label: '5-year return rank in the top half', pass: inp.rank3y <= limit, value: inp.rank3y, limit, note: `${why}; judged on the 3-year record (${fmtRank(inp.rank3y)})` };
  }
  return { key: 'rank5y', label: '5-year return rank in the top half', pass: inp.rank5y <= limit, value: inp.rank5y, limit, note: fmtRank(inp.rank5y) };
}

function commonFlags(inp: ScreenInput, s: Screening): string[] {
  const flags: string[] = [];
  if (s.flagDistributionFees && inp.hasDistributionFee) flags.push('Carries a 12b-1 or other distribution fee');
  if (inp.isLowestCostClass === false) flags.push(NOT_LOWEST_COST_FLAG);
  return flags;
}

export function screenActive(inp: ScreenInput, s: Screening): ScreenResult {
  const tests = [
    rankTest('rank3y', '3-year return rank in the top half', inp.rank3y, s.activeRank3yMax, false, 'No 3-year rank (under 3 years of history or no peer group)'),
    fiveYearTest(inp, s.activeRank5yMax, s),
    expenseTest(inp, s),
    historyTest(inp, s.activeMinYears),
  ];
  return finish(inp.classId, 'active', withScore(tests, inp, s), commonFlags(inp, s));
}

export function screenIndex(inp: ScreenInput, s: Screening): ScreenResult {
  const tests: TestResult[] = [];
  // the limit for this kind of index fund, and the label that says which
  const lim = indexReturnLimit(inp.indexLimitKind, s);
  const shortfallLabel = `3-year return no more than ${lim.pct}% a year behind its index (${lim.words})`;
  // No independent fund tracks the same index (or the only one is the fund itself): tracking cannot be measured, so the
  // option is judged on the peer return ranks used for actively managed options.
  if (inp.indexProxyMissing && inp.indexShortfallPerYear === null && inp.trackingError3y === null) {
    const rankTests: TestResult[] = [
      rankTest('rank3y', '3-year return rank in the top half (index tracking not measurable)', inp.rank3y, s.activeRank3yMax, false, 'No 3-year rank (under 3 years of history or no peer group)'),
      fiveYearTest(inp, s.activeRank5yMax, s),
      expenseTest(inp, s),
      historyTest(inp, s.indexMinYears),
    ];
    const f = commonFlags(inp, s);
    f.push('Index tracking not measurable: no independent fund tracks the same index, so the option is judged on peer return ranks like an actively managed option');
    return finishIndex(inp, rankTests, f, s);
  }
  if (inp.indexTestsNotRun) {
    tests.push({ key: 'shortfall', label: shortfallLabel, limitKind: lim.kind, pass: true, informational: true, value: null, limit: -lim.pct, note: 'Not measured in this screen; measured when the fund is in your plan or on a list' });
    tests.push({ key: 'tracking', label: `3-year tracking error of ${s.indexTrackingErrorMax} percentage points or less`, pass: true, informational: true, value: null, limit: s.indexTrackingErrorMax, note: 'Not measured in this screen; measured when the fund is in your plan or on a list' });
    tests.push(expenseTest(inp, s));
    tests.push(historyTest(inp, s.indexMinYears));
    if (s.indexPeerRankSecondary) tests.push({ key: 'rank3y', label: 'Peer rank (secondary check)', pass: true, value: inp.rank3y, limit: s.activeRank3yMax, note: `${fmtRank(inp.rank3y)}; informational for index funds`, informational: true });
    return finishIndex(inp, tests, commonFlags(inp, s), s);
  }
  let crossCheckFlag: string | null = null;
  if (inp.indexShortfallPerYear === null) tests.push({ key: 'shortfall', label: shortfallLabel, limitKind: lim.kind, pass: true, value: null, limit: -lim.pct, note: 'No index figure available; test passes by rule, flagged for review', byRule: true });
  else {
    const v = inp.indexShortfallPerYear;
    const signed = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`;
    const basis = inp.indexShortfallSource === 'ncen3' ? `against its index after fees, from the fund's Form N-CEN reports (${inp.indexShortfallYears ?? 3} fiscal years${inp.indexShortfallThrough ? ` through ${monthWords(inp.indexShortfallThrough)}` : ''})`
      : inp.indexShortfallSource === 'ncen1' ? `against its index after fees, from the fund's latest Form N-CEN year${inp.indexShortfallThrough ? ` (ending ${monthWords(inp.indexShortfallThrough)})` : ''}; three believable years are not on file`
      : 'versus the index proxy';
    const pass = v >= -lim.pct;
    tests.push({ key: 'shortfall', label: shortfallLabel, limitKind: lim.kind, pass, value: Number(v.toFixed(3)), limit: -lim.pct, note: `${signed(v)} a year ${basis}` });
    // the independent comparison, kept as a cross-check wherever one exists; it informs and does not decide
    const cc = inp.indexCrossCheck;
    if (cc && inp.indexShortfallSource !== 'proxy') {
      const ccPass = cc.value >= -lim.pct;
      tests.push({ key: 'shortfall_check', label: 'Cross-check: 3-year return against an independent fund tracking the same index', pass: ccPass, informational: true, value: Number(cc.value.toFixed(3)), limit: -lim.pct, note: `${signed(cc.value)} a year versus ${cc.label}${ccPass === pass ? '; agrees with the Form N-CEN figure' : '; DISAGREES with the Form N-CEN figure'}` });
      if (ccPass !== pass) crossCheckFlag = `Index cross-check disagrees: the fund's Form N-CEN reports put it ${signed(v)} a year from its index (${pass ? 'pass' : 'fail'}), the comparison with ${cc.label} puts it ${signed(cc.value)} (${ccPass ? 'pass' : 'fail'}). The Form N-CEN figure decides; review both`;
    }
  }
  if (inp.trackingError3y === null && inp.ncenTrackingStddev !== null && inp.ncenTrackingStddev !== undefined) tests.push({ key: 'tracking', label: `3-year tracking error of ${s.indexTrackingErrorMax} percentage points or less`, pass: true, informational: true, value: Number(Number(inp.ncenTrackingStddev).toFixed(3)), limit: s.indexTrackingErrorMax, note: `${inp.noIndexFund ? `${inp.noIndexFund}, so the three-year tracking error isn't measured. ` : ''}Information only: the fund's own Form N-CEN report gives a one-year daily tracking deviation of ${Number(inp.ncenTrackingStddev).toFixed(2)} percentage points (fiscal year ending ${inp.ncenPeriodEnd ? dayWords(inp.ncenPeriodEnd) : 'on a day not on file'}); a daily figure over one year is not comparable to the three-year monthly limit, and foreign holdings priced at fair value inflate it` });
  // nothing to measure against says nothing about the fund: it is told, and decides nothing
  else if (inp.trackingError3y === null && inp.noIndexFund) tests.push({ key: 'tracking', label: `3-year tracking error of ${s.indexTrackingErrorMax} percentage points or less`, pass: true, informational: true, value: null, limit: s.indexTrackingErrorMax, note: `Not measured: ${inp.noIndexFund.charAt(0).toLowerCase()}${inp.noIndexFund.slice(1)}. This decides nothing` });
  else if (inp.trackingError3y === null) tests.push({ key: 'tracking', label: `3-year tracking error of ${s.indexTrackingErrorMax} percentage points or less`, pass: false, dataMissing: true, value: null, limit: s.indexTrackingErrorMax, note: 'Tracking error not available' });
  else tests.push({ key: 'tracking', label: `3-year tracking error of ${s.indexTrackingErrorMax} percentage points or less`, pass: inp.trackingError3y <= s.indexTrackingErrorMax, value: Number(inp.trackingError3y.toFixed(3)), limit: s.indexTrackingErrorMax, note: `${inp.trackingError3y.toFixed(2)} percentage points annualized` });
  if (inp.indexStandIn) {
    const sd = inp.indexStandIn;
    tests.push({ key: 'standin_check', label: 'Comparison with a fund on a different index (information only)', pass: true, informational: true, value: sd.shortfall === null ? null : Number(sd.shortfall.toFixed(3)), limit: null, note: `Against ${sd.label}: ${sd.shortfall === null ? 'no three-year comparison' : `${sd.shortfall >= 0 ? '+' : ''}${sd.shortfall.toFixed(2)}% a year`}${sd.te === null ? '' : `, tracking error ${sd.te.toFixed(2)} percentage points`}. That fund follows a different index, so the figures measure the difference between the indexes as much as the fund, and decide nothing` });
  }
  tests.push(expenseTest(inp, s));
  tests.push(historyTest(inp, s.indexMinYears));
  if (s.indexPeerRankSecondary) tests.push({ key: 'rank3y', label: 'Peer rank (secondary check)', pass: true, value: inp.rank3y, limit: s.activeRank3yMax, note: `${fmtRank(inp.rank3y)}; informational for index funds`, informational: true });
  const flags = commonFlags(inp, s);
  if (crossCheckFlag) flags.push(crossCheckFlag);
  if (inp.noIndexFund && inp.trackingError3y === null) flags.push(`${inp.noIndexFund}, so the three-year tracking error isn't measured. If you know an ETF on the same index, enter it on the fund's page`);
  else if (inp.indexShortfallPerYear === null || (inp.trackingError3y === null && (inp.ncenTrackingStddev === null || inp.ncenTrackingStddev === undefined))) flags.push('Index comparison incomplete; review the benchmark mapping');
  return finishIndex(inp, tests, flags, s);
}

export function screenCash(inp: ScreenInput, s: Screening): ScreenResult {
  const tests = [
    expenseTest(inp, s),
    rankTest('rank3y', '3-year return rank 50 or better', inp.rank3y, s.cashRank3yMax, false, 'No 3-year rank'),
    fiveYearTest(inp, s.cashRank5yMax, s),
    historyTest(inp, s.cashMinYears),
  ];
  return finish(inp.classId, 'cash', withScore(tests, inp, s), commonFlags(inp, s));
}

/** One target-date vintage. */
export function screenTargetDateVintage(inp: ScreenInput, s: Screening): ScreenResult {
  const expense = expenseTest(inp, s);
  const newVintage = inp.yearsSinceInception !== null && inp.yearsSinceInception < 3;
  // a blank 3-year rank passes: a new vintage has no 3-year record
  const rank = rankTest('rank3y', '3-year return rank 50 or better', inp.rank3y, s.tdfRank3yMax, true, newVintage ? 'New vintage; passes by rule' : 'No 3-year rank; passes by rule');
  // with the score limit in force the series is judged on fees and the score; the 3-year rank is shown for information
  const limited = scoreTest(inp, s);
  if (limited) return finish(inp.classId, 'target_date', [expense, { ...rank, informational: true }, limited], commonFlags(inp, s));
  const score: TestResult = inp.score === null
    ? { key: 'score', label: `${SCORE_NAME} ${s.tdfScoreMax} or better`, pass: true, value: null, limit: s.tdfScoreMax, note: 'Unscored; passes by rule', byRule: true }
    : { key: 'score', label: `${SCORE_NAME} ${s.tdfScoreMax} or better`, pass: !overScoreLimit(inp, s.tdfScoreMax), value: inp.score, limit: s.tdfScoreMax, exact: inp.scoreExact ?? null, note: `Score ${scoreShown(inp, s.tdfScoreMax)}` };
  const oneOfTwo = s.tdfPassOneOfTwo ? rank.pass || score.pass : rank.pass && score.pass;
  const tests: TestResult[] = [expense, { ...rank, informational: true }, { ...score, informational: true }, { key: 'one_of_two', label: `Passes at least one of: 3-year rank, ${SCORE_NAME}`, pass: oneOfTwo, value: null, limit: null, note: oneOfTwo ? 'Met' : 'Neither met', dataMissing: rank.dataMissing && inp.score === null }];
  return finish(inp.classId, 'target_date', tests, commonFlags(inp, s));
}

/**
 * Pure: the score a target-date series is judged on: the plain average of its vintages' scores, to one decimal; null
 * when none is scored.
 */
export function seriesScore(scores: Array<number | null>): number | null {
  const s = scores.filter((v): v is number => v !== null);
  if (!s.length) return null;
  return Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 10) / 10;
}

/**
 * Pure: the plain average of the vintages' unrounded scores (their shown scores where none is recorded); null when none
 * is scored.
 */
export function seriesScoreExact(vintages: Array<{ score: number | null; scoreExact?: number | null }>): number | null {
  const s = vintages.filter((v) => v.score !== null).map((v) => (v.scoreExact !== null && v.scoreExact !== undefined && Number.isFinite(Number(v.scoreExact)) ? Number(v.scoreExact) : (v.score as number)));
  if (!s.length) return null;
  return Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 1000) / 1000;
}

export function screenTargetDateSeries(vintages: ScreenInput[], s: Screening): { suite: ScreenResult; vintages: ScreenResult[] } {
  const per = vintages.map((v) => screenTargetDateVintage(v, s));
  const med = (pick: (v: ScreenInput) => number | null) => median(vintages.map(pick).filter((x): x is number => x !== null));
  const agg: ScreenInput = {
    classId: vintages[0]?.classId ?? 'suite',
    fundType: 'target_date',
    yearsSinceInception: med((v) => v.yearsSinceInception),
    rank3y: med((v) => v.rank3y),
    rank5y: med((v) => v.rank5y),
    expensePercentile: med((v) => v.expensePercentile),
    indexShortfallPerYear: null,
    trackingError3y: null,
    score: seriesScore(vintages.map((v) => v.score)),
    scoreExact: seriesScoreExact(vintages),
    hasDistributionFee: vintages.some((v) => v.hasDistributionFee === true),
    isLowestCostClass: vintages.every((v) => v.isLowestCostClass !== false),
  };
  const suite = screenTargetDateVintage(agg, s);
  const failing = per.filter((p) => p.passed === false).length;
  suite.tests.push({ key: 'vintages', label: 'Vintages passing individually', pass: true, value: per.length - failing, limit: per.length, note: `${per.length - failing} of ${per.length} vintages pass on their own`, informational: true });
  if (failing > 0) suite.flags.push(`${failing} of ${per.length} vintages fail on their own; see details`);
  return { suite, vintages: per };
}

export function screenFund(inp: ScreenInput, s: Screening): ScreenResult {
  switch (inp.fundType) {
    case 'active': return screenActive(inp, s);
    case 'index': return screenIndex(inp, s);
    case 'cash': return screenCash(inp, s);
    case 'target_date': return screenTargetDateVintage(inp, s);
  }
}
