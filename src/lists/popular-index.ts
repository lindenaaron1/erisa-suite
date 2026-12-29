// The Popular Index Funds list: for each widely used index, the one fund that tracked its own index best, with the next
// three beside it.
import { fundName } from '../funds/fund-name.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { query, withTransaction, type Queryable } from '../db/pool.js';
import { isInternalClass, isLeveragedOrInverse, monthLabel } from './best-funds.js';
import { monthWords } from '../engine/date-words.js';

export const POPULAR_INDEX_LIST_NAME = 'Popular Index Funds';
export const POPULAR_INDEX_PURPOSE = 'popular_index';
/** How many runners-up are kept beside each pick. */
export const RUNNERS_UP = 3;
/** A fund smaller than this is not a widely used index fund, and its tracking figures are noisier. */
export const MIN_FUND_ASSETS_USD = 1_000_000_000;

/** What kind of market the index covers: it decides how finely tracking can be compared. */
export type IndexKind = 'us_stock' | 'foreign_stock' | 'bond';

/**
 * How tracking is compared for each kind. - shortfallBand: shortfalls are compared in whole steps of this many
 * percentage points a year (0 to 0.05 is one step, 0.05 to 0.10 the next); two funds in the same step are level. The
 * yearly figures move by a few hundredths of a point from year to year for the same fund, so anything finer would rank
 * funds on noise. - errorBand: tracking errors are compared in whole steps of this; null means not compared at all. The
 * steps are wide because families do not report the figure alike (bond funds priced at a different hour than their index
 * report about one point whichever family runs them, and some families round to a whole percent), so only a clearly
 * unsteady fund falls behind on it. - maxDiff, maxError: a reported yearly figure beyond these is not believable for the
 * kind and is left out. Foreign stock funds price their holdings at fair value when U.S. markets move after the foreign
 * close, while the index uses the local close: the daily differences run to several percent a year for funds that do
 * this and near zero for funds that do not, and the yearly difference swings by half a point or more either way on the
 * last day of the fiscal year (the Vanguard emerging markets fund reported -0.04, -1.53 and +0.56 in three successive
 * years). So their shortfall is compared in steps of half a point and their tracking error is shown but not compared.
 */
export const KIND_RULES: Record<IndexKind, { shortfallBand: number; errorBand: number | null; maxDiff: number; maxError: number }> = {
  us_stock: { shortfallBand: 0.05, errorBand: 0.5, maxDiff: 0.75, maxError: 1.5 },
  bond: { shortfallBand: 0.05, errorBand: 2, maxDiff: 0.75, maxError: 5 },
  foreign_stock: { shortfallBand: 0.5, errorBand: null, maxDiff: 3, maxError: 30 },
};

export interface IndexCategory {
  key: string; label: string; kind: IndexKind;
  added?: string;
  /** the fund's name must match this */
  match: RegExp;
  not: RegExp;
}

// words that mark a fund as something other than the plain index
const TILT = 'equal|low vol|min(imum)? vol|dividend|momentum|quality|\\besg\\b|social|sustain|screened|buffer|covered|hedged|enhanced|factor|fundamental|\\brafi\\b|revenue|\\bpure\\b|(high|low) beta|aware|leaders|catholic|fossil|carbon|climate|strategy|premium|option|managed|defensive|sharia|islamic|laddered|accelerat|outcome|collar|rotation|efficient|select sector|\\bactive|focused|opportunit|\\bgarp\\b|cash cows|target|\\b[23]x\\b|\\bII\\b|\\bplus\\b';
const STYLE = 'value|growth';
const ABROAD = 'international|\\bintl\\b|global|world|emerging|\\beafe\\b|developed|europe|pacific|asia|japan|china|india|korea|taiwan|brazil|canada|foreign';
const EX = '\\bex[- ]';
const re = (s: string) => new RegExp(s, 'i');

/** The indexes, in the order the list shows them. */
export const INDEX_CATEGORIES: IndexCategory[] = [
  { key: 'sp500', label: 'S&P 500', kind: 'us_stock',
    match: /\bs&p ?500\b|\b500 index\b|\bindex 500\b|\bequity 500\b|\bequity index 500\b|^vanguard institutional index fund$|^stock index fund$/i,
    not: re(`${STYLE}|${TILT}|${ABROAD}|${EX}|top \\d+|income|risk|sector|bond|\\+`) },
  { key: 'total_us', label: 'Total U.S. stock market', kind: 'us_stock',
    match: /total (u\.?s\.? )?(stock )?market|total u\.?s\.? stock|u\.?s\.? total (stock )?market|\bbroad market\b|russell 3000|s&p (composite )?1500|composite stock market|wilshire 5000|^nuveen equity index fund$/i,
    not: re(`${STYLE}|${TILT}|${ABROAD}|${EX}|bond|extended|completion|institutional total|income|sector`) },
  { key: 'us_mid', label: 'U.S. mid cap', kind: 'us_stock',
    match: /mid[- ]?cap|s&p (mid ?cap )?400\b|mid ?cap 400/i,
    not: re(`${STYLE}|${TILT}|${ABROAD}|${EX}|extended|completion|small|bond|income|sector`) },
  { key: 'us_small', label: 'U.S. small cap', kind: 'us_stock',
    match: /small[- ]?cap|russell 2000|s&p (small ?cap )?600\b|small ?cap 600/i,
    not: re(`${STYLE}|${TILT}|${ABROAD}|${EX}|extended|completion|micro|mid|bond|income|sector`) },
  { key: 'nasdaq100', label: 'Nasdaq-100', kind: 'us_stock',
    match: /nasdaq[- ]?100|\bqqq\b/i,
    not: re(`${STYLE}|${TILT}|${ABROAD}|${EX}|next gen|top \\d+|income|sector|tech|ultra|bitcoin|bond`) },
  { key: 'total_intl', label: 'Total international stock', kind: 'foreign_stock',
    match: /total international|total intl|global ex[- ]?u\.?s|all[- ]world ex[- ]?u\.?s|acwi ex[- ]?u\.?s/i,
    not: re(`${STYLE}|${TILT}|bond|small|real estate|income|sector`) },
  { key: 'developed', label: 'Developed markets outside the U.S.', kind: 'foreign_stock',
    match: /developed markets?|developed (world )?ex[- ]?u\.?s|developed international|\beafe\b|world ex[- ]?u\.?s|international developed|international (equity )?index|^schwab international equity etf$/i,
    not: re(`${STYLE}|${TILT}|emerging|small|europe|pacific|asia|japan|china|total international|global ex|all[- ]world|acwi|bond|real estate|income|sector|high`) },
  { key: 'emerging', label: 'Emerging markets', kind: 'foreign_stock',
    match: /emerging markets?/i,
    not: re(`${STYLE}|${TILT}|bond|debt|small|${EX}|asia|europe|latin|china|sovereign|currency|local|income|internet|consumer|tech|high|state[- ]owned|sector`) },
  { key: 'total_world', label: 'Total world stock', kind: 'foreign_stock',
    match: /total world|msci acwi|all[- ]world|global stock market|global (equity|stock) index|world (equity|stock) index/i,
    not: re(`${STYLE}|${TILT}|${EX}|bond|small|real estate|infrastructure|income|sector|high`) },
  { key: 'us_agg', label: 'U.S. aggregate bond', kind: 'bond',
    match: /total bond market|bond market index|u\.?s\.? bond index|aggregate bond|u\.?s\.? aggregate|^(\S+ ){0,2}bond index fund$/i,
    not: re(`${TILT}|${ABROAD}|short|intermediate|long|corporate|muni|tax|exempt|securitized|inflation|universal|treasury|government|mortgage|high yield|ultra|floating|convertible|${EX}|year|green`) },
  { key: 'short_bond', label: 'Short-term bond', kind: 'bond',
    match: /short[- ]term (u\.?s\.? )?(investment[- ]grade )?bond|1-5 year (usd )?bond/i,
    not: re(`${TILT}|${ABROAD}|treasury|corporate|muni|inflation|ultra|high yield|mortgage|floating|income`) },
  { key: 'short_treasury', label: 'Short-term Treasury', kind: 'bond',
    match: /short[- ]term (u\.?s\.? )?(treasury|government)|1-3 (year|yr) (u\.?s\.? )?treasury|1-5 (year|yr) (u\.?s\.? )?treasury/i,
    not: re(`${TILT}|${ABROAD}|inflation|tips|floating|ultra|month|0-1 year|bill|muni|bear|inverse|income`) },
  { key: 'tips', label: 'Inflation-protected bonds (TIPS)', kind: 'bond',
    match: /inflation[- ](protected|linked|indexed)|treasury inflation|\btips\b/i,
    not: re(`${TILT}|${ABROAD}|short|limited|duration|\\d+-\\d+ ?(year|yr)|long|15\\+|muni|ultra|real return|rising|expectations|breakeven|floating|income`) },
  { key: 'reits', label: 'Real estate investment trusts (REITs)', kind: 'us_stock',
    match: /real estate|\breits?\b/i,
    not: re(`${STYLE}|${TILT}|${ABROAD}|${EX}|mortgage|residential|data|infrastructure|tech|tower|industrial|hotel|office|retail|health|bear|inverse|short|ultra|income|preferred|small|digital|net lease|timber|bond`) },
  { key: 'extended', label: 'U.S. extended market (the U.S. market outside the S&P 500)', kind: 'us_stock',
    added: 'Held beside an S&P 500 fund to complete the U.S. market; about $140 billion across the Vanguard and Fidelity funds.',
    match: /extended market/i,
    not: re(`${STYLE}|${TILT}|${ABROAD}|bond|income`) },
  { key: 'large_growth', label: 'U.S. large-cap growth', kind: 'us_stock',
    added: 'The largest style index funds: about $380 billion in the Vanguard Growth Index Fund alone, and over $100 billion in the Russell 1000 Growth ETF.',
    match: /^vanguard growth index|1000 growth|500 growth|large[- ]?cap growth|u\.?s\.? growth/i,
    not: re(`value|${TILT}|${ABROAD}|mid|small|mega|top \\d+|sector|tech|bond|income`) },
  { key: 'large_value', label: 'U.S. large-cap value', kind: 'us_stock',
    added: 'The counterpart of large-cap growth: about $250 billion in the Vanguard Value Index Fund and about $80 billion in the Russell 1000 Value ETF.',
    match: /^vanguard value index|1000 value|500 value|large[- ]?cap value|u\.?s\.? value/i,
    not: re(`growth|${TILT}|${ABROAD}|mid|small|mega|top \\d+|sector|high|bond|income`) },
  { key: 'intl_bond', label: 'Total international bond', kind: 'bond',
    added: 'The foreign bond holding of most target-date funds; over $120 billion in the Vanguard fund.',
    match: /total international bond|international aggregate bond|international bond index|global aggregate ex/i,
    not: re(`${TILT}|emerging|corporate|treasury|government|high yield|inflation|short`) },
];

/** A fund's name without trademark marks and stray spacing, as the rules read it. */
export function cleanName(name: string | null | undefined): string {
  return (name ?? '').replace(/\((R|TM|SM)\)|[®™℠]/gi, '').replace(/\s+/g, ' ').trim();
}

/** The popular index a fund tracks, as the screening rules carry it, or null. */
export function popularIndexOf(name: string | null | undefined): { key: string; label: string } | null {
  const c = categoryOf(name);
  return c ? { key: c.key, label: c.label } : null;
}

/** The index a fund belongs to by its name, or null. */
export function categoryOf(name: string | null | undefined): IndexCategory | null {
  const n = cleanName(name);
  if (!n) return null;
  return INDEX_CATEGORIES.find((c) => c.match.test(n) && !c.not.test(n)) ?? null;
}

export interface PopularClass {
  class_id: string; series_id: string; ticker: string | null; name: string | null; class_name: string | null; family: string | null; registrant_name: string | null;
  vehicle: string | null; net_expense_ratio: number | null; has_distribution_fee: boolean; net_assets: number | null; closed: boolean; index_tracked: string | null;
}

/**
 * An ETF share class: a fund that is only an ETF, or the ETF class of a mutual fund. The fund-level flag is also set on
 * a mutual fund that has an ETF class, so a five-letter ticker ending in X (a mutual fund symbol) is never an ETF class.
 */
export function isEtfClass(vehicle: string | null | undefined, className: string | null | undefined, ticker?: string | null): boolean {
  if (/^[A-Z]{4}X$/.test(ticker ?? '')) return false;
  return vehicle === 'etf' || /\bETF\b/i.test(className ?? '');
}

/**
 * Share classes reserved for very large institutions (minimums of $100 million and up), which a small plan cannot buy.
 */
export function isLargeInstitutionOnly(className: string | null | undefined): boolean {
  return /institutional\s+(plus|select|premium|premier)|\bselect shares\b/i.test(className ?? '');
}

/** Funds sold only inside insurance contracts, and master or feeder funds that exist to hold other funds' money. */
export function isInsuranceOrMasterFund(name: string | null | undefined, registrantName: string | null | undefined, family?: string | null): boolean {
  const n = cleanName(name); const r = `${registrantName ?? ''} | ${family ?? ''}`;
  if (/\bVIP\b|\bVIT\b|\bJNL\b|\bSIIT\b|\bvariable\b|\binsurance\b|\bannuity\b|\bAccount$|\bmaster (portfolio|fund|trust)\b|\bportfolio$/i.test(n)) return true;
  return /\bvariable\b|\binsurance\b|\bannuity\b|\bVALIC\b|\bmaster (investment )?portfolio\b/i.test(r);
}

/** Why a share class cannot be on the list, or null when it can. */
export function ineligibleReason(c: PopularClass, minAssetsUsd = MIN_FUND_ASSETS_USD): string | null {
  if (!c.ticker || !/^[A-Z]{2,5}$/.test(c.ticker)) return 'no ticker';
  if (c.net_expense_ratio === null || c.net_expense_ratio === undefined) return 'no expense ratio on file';
  if (c.has_distribution_fee) return 'carries a 12b-1 or other distribution fee';
  if (isInternalClass(c.name, c.class_name, c.net_expense_ratio)) return 'an internal share class';
  if (isInsuranceOrMasterFund(c.name, c.registrant_name, c.family)) return 'sold only inside insurance contracts or to other funds';
  if (isLargeInstitutionOnly(c.class_name)) return 'a class reserved for very large institutions';
  if (isLeveragedOrInverse(c.name, c.family)) return 'leveraged or inverse';
  if (c.closed) return 'closed to new investors';
  if (c.net_assets === null || Number(c.net_assets) < minAssetsUsd) return `fund assets under $${(minAssetsUsd / 1e9).toFixed(0)} billion`;
  return null;
}

/** An "Institutional" share class: a high stated minimum, which recordkeeping platforms usually waive for plans. */
export const isInstitutionalClass = (className: string | null | undefined): boolean => /institutional/i.test(className ?? '');

/** The share classes of each fund a plan can buy, cheapest first. */
export function buyableClasses(classes: PopularClass[], minAssetsUsd = MIN_FUND_ASSETS_USD): Map<string, PopularClass[]> {
  const order = (c: PopularClass) => (isEtfClass(c.vehicle, c.class_name, c.ticker) ? 1 : isInstitutionalClass(c.class_name) ? 2 : 0);
  const byFund = new Map<string, PopularClass[]>();
  for (const c of classes) if (!ineligibleReason(c, minAssetsUsd)) byFund.set(c.series_id, [...(byFund.get(c.series_id) ?? []), c]);
  for (const list of byFund.values()) list.sort((a, b) => Number(a.net_expense_ratio) - Number(b.net_expense_ratio) || order(a) - order(b) || String(a.ticker).localeCompare(String(b.ticker)));
  return byFund;
}

/**
 * One share class to stand for each fund: the cheapest class a plan can buy. Institutional classes count (plans
 * can buy them); only the classes reserved for very large institutions are out. The fund's other buyable classes
 * are listed beside it, for the reader whose platform carries a different one.
 */
export function representativeClasses(classes: PopularClass[], minAssetsUsd = MIN_FUND_ASSETS_USD): PopularClass[] {
  return [...buyableClasses(classes, minAssetsUsd).values()].map((list) => list[0]!);
}

/** One fiscal year's Form N-CEN index figures for a fund, in percentage points. */
export interface NcenYear { period_end: string; before: number | null; after: number | null; sd_before: number | null; sd_after: number | null }

export interface Tracking {
  /** average yearly difference, fund minus index, before expenses; null when it could not be measured */
  gross: number | null;
  /** average annualized standard deviation of the daily differences; null when not reported */
  error: number | null;
  /** fiscal years used, and the latest of them */
  years: number; latest: string | null; periods: string[];
  /** what was left out or adjusted, in words */
  notes: string[];
  /** why there is no measure, when gross is null */
  unmeasured?: string;
}

const round = (v: number, places: number) => { const f = 10 ** places; return Math.round(v * f) / f; };
const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));

/**
 * Pure: a fund's three-year tracking from its Form N-CEN reports. The three latest fiscal years are taken (the latest
 * must end within 24 months of the list's month, and all three within 48). For each year the before-expense difference
 * is used. The reports are not all clean, so: - a fund that reported the same figure before and after expenses reported
 * the after-expense figure twice; when it has one share class, the class's expense ratio is added back to get the
 * before-expense figure; - the same is done when the before-expense pair is not believable for the kind of index but the
 * after-expense pair is; - a year whose difference is still not believable (beyond `maxDiff`) is left out; two usable
 * years are required; - a standard deviation beyond `maxError` is left out (a reported zero stands: some families round
 * to a whole percent). `singleClassExpensePct` is the expense ratio (percentage points) when the fund has exactly one
 * share class, else null.
 */
export function trackingFromNcen(reports: NcenYear[], opts: { asOfMonth: string; maxDiff: number; maxError: number; singleClassExpensePct: number | null }): Tracking {
  const seen = new Set<string>();
  const sorted = [...reports].filter((r) => r.before !== null || r.after !== null).sort((a, b) => (a.period_end < b.period_end ? 1 : -1)).filter((r) => { const k = r.period_end.slice(0, 7); if (seen.has(k)) return false; seen.add(k); return true; });
  const none = (why: string): Tracking => ({ gross: null, error: null, years: 0, latest: sorted[0]?.period_end ?? null, periods: [], notes: [], unmeasured: why });
  if (!sorted.length) return none('no index tracking figures on Form N-CEN');
  if (monthsBetween(sorted[0]!.period_end, opts.asOfMonth) > 24) return none(`latest Form N-CEN tracking figures are for the year ended ${sorted[0]!.period_end}`);
  const recent = sorted.filter((r) => monthsBetween(r.period_end, opts.asOfMonth) <= 48).slice(0, 3);
  if (recent.length < 3) return none('fewer than three fiscal years of Form N-CEN tracking figures');
  const notes: string[] = []; const diffs: number[] = []; const errors: number[] = []; const periods: string[] = [];
  const same: string[] = []; const swapped: string[] = []; const dropped: string[] = []; const badError: string[] = [];
  const believable = (v: number | null, max: number) => v !== null && Math.abs(v) <= max;
  for (const r of recent) {
    const yr = r.period_end.slice(0, 7);
    const er = opts.singleClassExpensePct;
    let gross: number | null = r.before;
    let sd: number | null = r.sd_before ?? r.sd_after;
    const beforeBad = !believable(r.before, opts.maxDiff) || (r.sd_before !== null && r.sd_before > opts.maxError);
    const afterGood = believable(r.after, opts.maxDiff) && (r.sd_after === null || r.sd_after <= opts.maxError);
    if (er !== null && er > 0 && r.after !== null && r.before !== null && r.before === r.after && r.after !== 0) { gross = r.after + er; same.push(yr); }
    else if (beforeBad && afterGood && er !== null) { gross = (r.after as number) + er; sd = r.sd_after; swapped.push(yr); }
    if (!believable(gross, opts.maxDiff)) { dropped.push(`${yr} (${gross === null ? 'none reported' : gross.toFixed(2)})`); continue; }
    diffs.push(gross as number); periods.push(r.period_end);
    if (sd !== null && sd <= opts.maxError) errors.push(sd);
    else if (sd !== null) badError.push(`${yr} (${sd.toFixed(2)})`);
  }
  const list = (a: string[]) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
  if (same.length) notes.push(`for ${list(same)} the fund reported the same figure before and after expenses, so the expense ratio was added back`);
  if (swapped.length) notes.push(`for ${list(swapped)} the before-expense figures were not believable, so the after-expense figure was used with the expense ratio added back`);
  if (dropped.length) notes.push(`the reported difference for ${list(dropped)} was not believable and was left out`);
  if (badError.length) notes.push(`the reported tracking error for ${list(badError)} was not believable and was left out`);
  if (diffs.length < 2) return none(`the Form N-CEN tracking figures were not believable in two of the three latest years (${list(dropped)})`);
  const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
  return { gross: round(mean(diffs), 4), error: errors.length ? round(mean(errors), 4) : null, years: diffs.length, latest: periods[0]!, periods, notes };
}

export interface RankedFund extends PopularClass {
  is_etf: boolean;
  /**
   * percentage points a year: before expenses; after this class's expenses; how far short of the index (never negative)
   */
  gross_diff: number; tracking_diff: number; shortfall: number;
  tracking_error: number | null; years: number; latest_period: string; notes: string[];
  /** the same fund's other share classes a plan can buy, as "TICKER (class, 0.04%)" */
  other_classes?: string | null;
}

/**
 * Pure: a measured share class. The class's tracking difference is the fund's before-expense difference less the class's
 * expense ratio.
 */
export function measured(c: PopularClass, t: Tracking): RankedFund | null {
  if (t.gross === null || t.latest === null || c.net_expense_ratio === null) return null;
  const td = round(t.gross - Number(c.net_expense_ratio) * 100, 4);
  return { ...c, is_etf: isEtfClass(c.vehicle, c.class_name, c.ticker), gross_diff: t.gross, tracking_diff: td, shortfall: td < 0 ? -td : 0, tracking_error: t.error, years: t.years, latest_period: t.latest, notes: t.notes };
}

/**
 * The steps a fund's tracking is compared in: [shortfall step, tracking-error step]; a tracking error that was not
 * reported ranks after one that was.
 */
export function trackingSteps(f: { shortfall: number; tracking_error: number | null }, kind: IndexKind): [number, number] {
  const k = KIND_RULES[kind];
  const s = Math.floor(f.shortfall / k.shortfallBand + 1e-9);
  const e = k.errorBand === null ? 0 : f.tracking_error === null ? Number.MAX_SAFE_INTEGER : Math.floor(f.tracking_error / k.errorBand + 1e-9);
  return [s, e];
}

/**
 * Pure: best first. Tracking (shortfall, then tracking error, each in steps), then net expense ratio, then fund assets,
 * then ticker.
 */
export function rankFunds(funds: RankedFund[], kind: IndexKind): RankedFund[] {
  return [...funds].sort((a, b) => {
    const [as, ae] = trackingSteps(a, kind); const [bs, be] = trackingSteps(b, kind);
    return as - bs || ae - be || Number(a.net_expense_ratio) - Number(b.net_expense_ratio) || Number(b.net_assets ?? 0) - Number(a.net_assets ?? 0) || String(a.ticker).localeCompare(String(b.ticker));
  });
}

/**
 * A tracking difference in percentage points, signed, to two places; a figure that rounds to zero prints as 0.00%
 * without a sign.
 */
export const pp = (v: number): string => { const r = Math.round(v * 100) / 100; return r === 0 ? '0.00%' : `${r > 0 ? '+' : ''}${r.toFixed(2)}%`; };
const erPct = (v: number | null) => `${(Number(v) * 100).toFixed(2)}%`;
const bn = (v: number | null) => (v === null ? 'assets not on file' : `$${(Number(v) / 1e9).toFixed(Number(v) >= 1e10 ? 0 : 1)} billion`);

/** Which rule separated two funds, in words: `a` ranks ahead of `b`. */
export function decidedBy(a: RankedFund, b: RankedFund, kind: IndexKind): string {
  const [as, ae] = trackingSteps(a, kind); const [bs, be] = trackingSteps(b, kind);
  if (as !== bs) return `closer to its index (${pp(a.tracking_diff)} a year against ${pp(b.tracking_diff)} for ${b.ticker})`;
  if (ae !== be) return b.tracking_error === null ? `a reported tracking error (${a.tracking_error?.toFixed(2)} percentage points) where ${b.ticker} reported none` : `steadier tracking (tracking error ${a.tracking_error?.toFixed(2)} percentage points against ${b.tracking_error.toFixed(2)} for ${b.ticker})`;
  if (Number(a.net_expense_ratio) !== Number(b.net_expense_ratio)) return `a lower net expense ratio (${erPct(a.net_expense_ratio)} against ${erPct(b.net_expense_ratio)} for ${b.ticker})`;
  if (Number(a.net_assets ?? 0) !== Number(b.net_assets ?? 0)) return `the larger fund (${bn(a.net_assets)} against ${bn(b.net_assets)} for ${b.ticker})`;
  return `ticker order (level with ${b.ticker} on every measure)`;
}

/** Pure: why this fund is the pick. */
export function pickReason(ranked: RankedFund[], kind: IndexKind): string {
  const p = ranked[0]!; const next = ranked[1];
  const te = p.tracking_error === null ? 'tracking error not reported' : `tracking error ${p.tracking_error.toFixed(2)} percentage points${KIND_RULES[kind].errorBand === null ? ' (shown, not compared: it mostly reflects fair-value pricing of foreign stocks)' : ''}`;
  const base = `Returned ${pp(p.tracking_diff)} a year against its index after expenses over ${p.years === 3 ? 'its three latest fiscal years' : `${p.years} of its three latest fiscal years`} (through ${monthWords(p.latest_period)}; ${pp(p.gross_diff)} before expenses, as reported on Form N-CEN), ${te}, net expense ${erPct(p.net_expense_ratio)}, fund assets ${bn(p.net_assets)}.`;
  const level = next && trackingSteps(p, kind).join() === trackingSteps(next, kind).join();
  const step = KIND_RULES[kind].shortfallBand;
  const versus = next ? ` ${level ? `Level with ${next.ticker} on tracking (shortfalls within the same ${step.toFixed(2)}-point step${kind === 'foreign_stock' ? '; fair-value pricing moves a foreign stock fund\'s yearly figure by more than that' : ''}); ahead` : 'Ahead'} of ${next.ticker} on ${decidedBy(p, next, kind)}.` : ' The only fund measured for this index.';
  return `${base}${versus}${p.notes.length ? ` Note: ${p.notes.join('; ')}.` : ''}`;
}

export interface IndexResult {
  category: IndexCategory;
  /**
   * share classes whose fund name fits the index; funds with a class a plan can buy; funds whose tracking was measured
   */
  classes: number; funds: number; measured: number;
  ranked: RankedFund[];
  /** funds a plan could buy that were not measured, with the reason */
  unmeasured: Array<{ ticker: string | null; series_id: string; why: string }>;
  reason: string;
}

/** Pure: one index from its share classes and their funds' Form N-CEN history. */
export function buildIndex(category: IndexCategory, classes: PopularClass[], ncen: Map<string, NcenYear[]>, classCount: Map<string, number>, asOfMonth: string, minAssetsUsd = MIN_FUND_ASSETS_USD): IndexResult {
  const rules = KIND_RULES[category.kind];
  const buyable = buyableClasses(classes, minAssetsUsd);
  const reps = representativeClasses(classes, minAssetsUsd);
  const ranked: RankedFund[] = []; const unmeasured: IndexResult['unmeasured'] = [];
  const others = (c: PopularClass) => (buyable.get(c.series_id) ?? []).filter((o) => o.class_id !== c.class_id).slice(0, 4).map((o) => `${o.ticker} (${isEtfClass(o.vehicle, o.class_name, o.ticker) ? 'ETF shares' : o.class_name ?? 'another class'}, ${erPct(o.net_expense_ratio)})`).join('; ') || null;
  for (const c of reps) {
    const single = (classCount.get(c.series_id) ?? 0) === 1 ? Number(c.net_expense_ratio) * 100 : null;
    const t = trackingFromNcen(ncen.get(c.series_id) ?? [], { asOfMonth, maxDiff: rules.maxDiff, maxError: rules.maxError, singleClassExpensePct: single });
    const m = measured(c, t);
    if (m) ranked.push({ ...m, other_classes: others(c) }); else unmeasured.push({ ticker: c.ticker, series_id: c.series_id, why: t.unmeasured ?? 'not measured' });
  }
  const sorted = rankFunds(ranked, category.kind);
  const reason = sorted.length ? pickReason(sorted, category.kind)
    : !classes.length ? 'No index fund in the database follows this index by name.'
    : !reps.length ? `None of the ${classes.length} share classes that follow this index is one a plan can buy (a ticker, no distribution fee, not internal, fund assets of $${(minAssetsUsd / 1e9).toFixed(0)} billion or more).`
    : `None of the ${reps.length} fund${reps.length === 1 ? '' : 's'} a plan can buy could be measured: ${unmeasured.slice(0, 4).map((u) => `${u.ticker}: ${u.why}`).join('; ')}.`;
  return { category, classes: classes.length, funds: reps.length, measured: sorted.length, ranked: sorted, unmeasured, reason };
}

const CLASSES_SQL = `
  SELECT sc.class_id, sc.series_id, sc.ticker, f.name, sc.class_name, COALESCE(f.adviser_name, r.name) AS family, r.name AS registrant_name, f.vehicle,
         sc.net_expense_ratio::float AS net_expense_ratio, (COALESCE(sc.fee_12b1, 0) > 0 OR COALESCE(sc.other_distribution_fee, 0) > 0) AS has_distribution_fee,
         f.latest_net_assets::float AS net_assets, COALESCE(f.closed_to_new_investors, false) AS closed, f.index_tracked
  FROM funds f JOIN share_classes sc ON sc.series_id = f.series_id LEFT JOIN registrants r ON r.cik = f.cik
  WHERE f.status = 'active' AND f.is_index IS TRUE AND COALESCE(f.is_manual, false) = false`;

/** Pure: what changed for one index since the previous rebuild, and why. */
export function describeChange(result: IndexResult, before: { class_id: string | null; ticker: string | null } | null, hadRun: boolean, all: PopularClass[]): { change: 'added' | 'kept' | 'replaced' | 'removed' | 'empty'; reason: string | null } {
  const pick = result.ranked[0] ?? null; const kind = result.category.kind;
  if (pick && !before?.class_id) return { change: 'added', reason: hadRun ? 'The index had no pick on the previous rebuild.' : 'First rebuild.' };
  if (pick && before?.class_id === pick.class_id) return { change: 'kept', reason: null };
  if (pick && before?.class_id) {
    const was = before.ticker ?? before.class_id;
    const oldClass = all.find((c) => c.class_id === before.class_id);
    if (oldClass && oldClass.series_id === pick.series_id) return { change: 'replaced', reason: `${pick.ticker} is now the cheapest share class of the same fund a plan can buy.` };
    const old = result.ranked.find((r) => r.class_id === before.class_id) ?? (oldClass ? result.ranked.find((r) => r.series_id === oldClass.series_id) : undefined);
    if (old) return { change: 'replaced', reason: `${pick.ticker} now ranks ahead of ${old.ticker}${old.class_id === before.class_id ? '' : ` (the same fund as ${was})`} on ${decidedBy(pick, old, kind)}.` };
    const why = !oldClass ? 'is no longer an active index fund in the database' : ineligibleReason(oldClass) ?? result.unmeasured.find((u) => u.series_id === oldClass.series_id)?.why ?? 'no longer follows this index by name';
    return { change: 'replaced', reason: `${was} dropped out: ${why}.` };
  }
  if (!pick && before?.class_id) return { change: 'removed', reason: result.reason };
  return { change: 'empty', reason: null };
}

export async function rebuildPopularIndex(ctx: JobContext): Promise<Record<string, number>> {
  const db = ctx.db;
  const { scoringMonth } = await import('../universe/universe.js');
  const asOfMonth = (await scoringMonth(db)) ?? new Date().toISOString().slice(0, 8) + '01';
  const all = await query<PopularClass>(CLASSES_SQL, [], db);
  const classCount = new Map<string, number>();
  for (const c of all) classCount.set(c.series_id, (classCount.get(c.series_id) ?? 0) + 1);
  const byCategory = new Map<string, PopularClass[]>();
  for (const c of all) { const cat = categoryOf(c.name); if (cat) byCategory.set(cat.key, [...(byCategory.get(cat.key) ?? []), c]); }
  const series = [...new Set([...byCategory.values()].flat().map((c) => c.series_id))];
  const ncen = new Map<string, NcenYear[]>();
  // one row per fund and fiscal year; where a report was amended the later accession number stands
  for (const r of await query<NcenYear & { series_id: string }>(
    `SELECT DISTINCT ON (series_id, period_end) series_id, period_end::text AS period_end, index_return_diff_before::float AS before, index_return_diff_after::float AS after, index_stddev_before::float AS sd_before, index_stddev_after::float AS sd_after
     FROM ncen_facts WHERE series_id = ANY($1) AND period_end IS NOT NULL AND (index_return_diff_before IS NOT NULL OR index_return_diff_after IS NOT NULL)
     ORDER BY series_id, period_end DESC, right(accession, 9) DESC`, [series], db)) ncen.set(r.series_id, [...(ncen.get(r.series_id) ?? []), r]);
  const prevRun = (await query<{ id: number }>('SELECT id FROM popular_index_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1', [], db))[0] ?? null;
  const prev = new Map((prevRun ? await query<{ index_key: string; class_id: string | null; ticker: string | null }>('SELECT index_key, class_id, ticker FROM popular_index_picks WHERE run_id = $1 AND position = 0', [prevRun.id], db) : []).map((p) => [p.index_key, p]));
  const counts = { indexes: INDEX_CATEGORIES.length, picked: 0, empty_indexes: 0, added: 0, replaced: 0, removed: 0, kept: 0, funds_measured: 0 };
  const rows: Array<Record<string, unknown>> = [];
  INDEX_CATEGORIES.forEach((cat, i) => {
    const result = buildIndex(cat, byCategory.get(cat.key) ?? [], ncen, classCount, asOfMonth);
    const before = prev.get(cat.key) ?? null;
    const { change, reason: changeReason } = describeChange(result, before, prevRun !== null, all);
    counts[change === 'empty' ? 'empty_indexes' : change]++;
    if (change === 'removed') counts.empty_indexes++;
    counts.funds_measured += result.measured;
    const common = { index_key: cat.key, index_label: cat.label, sort_order: i, index_kind: cat.kind, added_note: cat.added ?? null, share_classes: result.classes, funds: result.funds, measured: result.measured };
    if (!result.ranked.length) { rows.push({ ...common, position: 0, reason: result.reason, change, prior_class_id: before?.class_id ?? null, prior_ticker: before?.ticker ?? null, change_reason: changeReason }); return; }
    counts.picked++;
    result.ranked.slice(0, RUNNERS_UP + 1).forEach((f, position) => rows.push({
      ...common, position, class_id: f.class_id, series_id: f.series_id, ticker: f.ticker, fund_name: fundName(cleanName(f.name), f.ticker, f.class_id), class_name: f.class_name, is_etf: f.is_etf, index_tracked: f.index_tracked,
      net_expense_ratio: f.net_expense_ratio, net_assets: f.net_assets, tracking_diff: f.tracking_diff, gross_diff: f.gross_diff, tracking_error: f.tracking_error, years_used: f.years, latest_period: f.latest_period, other_classes: f.other_classes ?? null,
      reason: position === 0 ? result.reason : `Behind ${result.ranked[position - 1]!.ticker} on ${decidedBy(result.ranked[position - 1]!, f, cat.kind)}.${f.notes.length ? ` Note: ${f.notes.join('; ')}.` : ''}`,
      change: position === 0 ? change : 'kept', prior_class_id: position === 0 ? before?.class_id ?? null : null, prior_ticker: position === 0 ? before?.ticker ?? null : null, change_reason: position === 0 ? changeReason : null,
    }));
  });
  await withTransaction(async (tx) => {
    let list = (await query<{ id: number }>('SELECT id FROM fund_lists WHERE name = $1 AND archived_at IS NULL', [POPULAR_INDEX_LIST_NAME], tx))[0];
    if (!list) list = (await query<{ id: number }>(`INSERT INTO fund_lists (name, purpose, description, monitored) VALUES ($1, $2, $3, false) RETURNING id`, [POPULAR_INDEX_LIST_NAME, POPULAR_INDEX_PURPOSE, 'Rebuilt after every scoring run: for each widely used index, the fund that tracked its own index best over three fiscal years, then the lowest net expense ratio, then the largest fund, among share classes a plan can buy with no 12b-1 fee.'], tx))[0]!;
    const runId = (await query<{ id: number }>('INSERT INTO popular_index_runs (list_id, as_of_month, indexes) VALUES ($1, $2, $3) RETURNING id', [list.id, asOfMonth, counts.indexes], tx))[0]!.id;
    for (const p of rows) await query(
      `INSERT INTO popular_index_picks (run_id, index_key, index_label, sort_order, index_kind, added_note, position, class_id, series_id, ticker, fund_name, class_name, is_etf, index_tracked, net_expense_ratio, net_assets, tracking_diff, gross_diff, tracking_error, years_used, latest_period, share_classes, funds, measured, reason, change, prior_class_id, prior_ticker, change_reason, other_classes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30)`,
      [runId, p.index_key, p.index_label, p.sort_order, p.index_kind, p.added_note, p.position, p.class_id ?? null, p.series_id ?? null, p.ticker ?? null, p.fund_name ?? null, p.class_name ?? null, p.is_etf ?? null, p.index_tracked ?? null, p.net_expense_ratio ?? null, p.net_assets ?? null, p.tracking_diff ?? null, p.gross_diff ?? null, p.tracking_error ?? null, p.years_used ?? null, p.latest_period ?? null, p.share_classes, p.funds, p.measured, p.reason, p.change, p.prior_class_id ?? null, p.prior_ticker ?? null, p.change_reason ?? null, p.other_classes ?? null], tx);
    await query('DELETE FROM fund_list_items WHERE list_id = $1', [list.id], tx);
    for (const p of rows) if (p.position === 0 && p.class_id) await query(`INSERT INTO fund_list_items (list_id, class_id, series_id, ticker, note) VALUES ($1, $2, $3, $4, $5)`, [list.id, p.class_id, p.series_id, p.ticker, `${p.index_label}: ${p.reason}`], tx);
    await query('UPDATE fund_lists SET updated_at = now() WHERE id = $1', [list.id], tx);
    await query('UPDATE popular_index_runs SET finished_at = now(), picked = $2, empty_indexes = $3, added = $4, replaced = $5, removed = $6, kept = $7, note = $8 WHERE id = $1',
      [runId, counts.picked, counts.empty_indexes, counts.added, counts.replaced, counts.removed, counts.kept, `Built for ${monthLabel(asOfMonth)}; ${counts.funds_measured} funds measured from their Form N-CEN reports`], tx);
  });
  ctx.log(`Popular Index Funds: ${counts.picked} picks for ${counts.indexes} indexes (${counts.empty_indexes} empty; ${counts.added} added, ${counts.replaced} replaced, ${counts.removed} removed, ${counts.kept} kept); ${counts.funds_measured} funds measured`);
  return counts;
}

export const popularIndexJob: Job = {
  name: 'popular-index',
  description: 'Rebuild the Popular Index Funds list: for each widely used index, the fund that tracked it best (then lowest expense, then largest), with three runners-up. Runs after every scoring run.',
  async run(ctx: JobContext, _params: JobParams) { return rebuildPopularIndex(ctx); },
};

export interface PopularFundRow { position: number; class_id: string | null; ticker: string | null; fund_name: string | null; class_name: string | null; is_etf: boolean | null; index_tracked: string | null; net_expense_ratio: number | null; net_assets: number | null; tracking_diff: number | null; gross_diff: number | null; tracking_error: number | null; years_used: number | null; latest_period: string | null; other_classes: string | null; reason: string | null }
export interface PopularIndexRow { index_key: string; index_label: string; index_kind: IndexKind; added_note: string | null; share_classes: number; funds: number; measured: number; pick: PopularFundRow | null; runners_up: PopularFundRow[]; reason: string | null; change: string; prior_ticker: string | null; change_reason: string | null }

/** The latest rebuild for the API and the Lists page: each index with its pick, its runners-up and what changed. */
export async function latestPopularIndex(db: Queryable): Promise<{ run: Record<string, unknown> | null; indexes: PopularIndexRow[]; list_id: number | null }> {
  const run = (await query<Record<string, unknown> & { id: number; list_id: number | null }>('SELECT id, list_id, as_of_month::text, started_at::text, finished_at::text, indexes, picked, empty_indexes, added, replaced, removed, kept, note FROM popular_index_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1', [], db))[0] ?? null;
  if (!run) return { run: null, indexes: [], list_id: null };
  const rows = await query<PopularFundRow & { index_key: string; index_label: string; index_kind: IndexKind; added_note: string | null; share_classes: number; funds: number; measured: number; change: string; prior_ticker: string | null; change_reason: string | null }>(
    `SELECT index_key, index_label, index_kind, added_note, position, class_id, ticker, fund_name, class_name, is_etf, index_tracked, net_expense_ratio::float AS net_expense_ratio, net_assets::float AS net_assets, tracking_diff::float AS tracking_diff, gross_diff::float AS gross_diff,
            tracking_error::float AS tracking_error, years_used, latest_period::text AS latest_period, other_classes, share_classes, funds, measured, reason, change, prior_ticker, change_reason
     FROM popular_index_picks WHERE run_id = $1 ORDER BY sort_order, position`, [run.id], db);
  const indexes: PopularIndexRow[] = [];
  for (const r of rows) {
    const fund: PopularFundRow = { position: r.position, class_id: r.class_id, ticker: r.ticker, fund_name: r.fund_name, class_name: r.class_name, is_etf: r.is_etf, index_tracked: r.index_tracked, net_expense_ratio: r.net_expense_ratio, net_assets: r.net_assets, tracking_diff: r.tracking_diff, gross_diff: r.gross_diff, tracking_error: r.tracking_error, years_used: r.years_used, latest_period: r.latest_period, other_classes: r.other_classes, reason: r.reason };
    if (r.position === 0) indexes.push({ index_key: r.index_key, index_label: r.index_label, index_kind: r.index_kind, added_note: r.added_note, share_classes: r.share_classes, funds: r.funds, measured: r.measured, pick: r.class_id ? fund : null, runners_up: [], reason: r.reason, change: r.change, prior_ticker: r.prior_ticker, change_reason: r.change_reason });
    else indexes[indexes.length - 1]?.runners_up.push(fund);
  }
  return { run, indexes, list_id: run.list_id };
}
