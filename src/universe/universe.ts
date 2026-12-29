// Every share class with its latest score, ranks and test results, filtered and sorted for the Funds page and the lists.
import { fundNameSql } from '../funds/fund-name.js';
import { query, type Queryable } from '../db/pool.js';
import { loadSettings } from '../config/settings-store.js';
import { coverageNeeded } from '../scoring/coverage.js';
import { tiingoPlanOf } from '../setup/store.js';
import { leveragedOrInverseNamed } from '../engine/classify.js';
import { screenFund, secMarkCounts, NOT_EVALUATED_FLAG, type ScreenInput } from '../engine/screen.js';
import { inferFundType } from '../engine/tickers.js';
import { annualInceptionUsedSql, buildWhere, describeFilters, FUND_BEGAN_SQL, FUND_DATE_SQL, FUND_FROM_RECORD_SQL, launchDateSql, RECORD_BEFORE_DATE_SQL, sortRows, type SortKey, type UniverseFilters } from '../engine/universe-filters.js';
import { classIsEtfSql, classVehicleSql } from '../engine/vehicle.js';
import { popularIndexOf } from '../lists/popular-index.js';
import { manualScreenFacts } from '../manual/manual-funds.js';
import { indexLimitKindOfGroup, lastCompletedQuarterEnd, yearsBetween } from '../plans/screen-job.js';
import { moneyMarketFullMonth } from '../scoring/money-market-month.js';

export interface UniverseRow extends Record<string, unknown> {
  class_id: string; series_id: string; name: string | null; class_name: string | null; ticker: string | null; family: string | null; registrant_name: string | null;
  vehicle: string | null; is_etf: boolean | null; is_index: boolean | null; is_money_market: boolean | null; is_target_date: boolean | null; is_manual: boolean; status: string;
  peer_group_code: string | null; group_name: string | null; net_expense_ratio: number | null; gross_expense_ratio: number | null; fee_12b1: number | null; other_distribution_fee: number | null; is_lowest_cost: boolean | null;
  inception_date: string | null; latest_net_assets: number | null; latest_net_assets_date: string | null; history_months: number | null;
  score: number | null; score_exact?: number | null; scored: boolean | null; unscored_reason: string | null; as_of: string | null; ret1y: number | null; ret3y: number | null; ret5y: number | null; alpha3y: number | null; sharpe3y: number | null;
  rank1y: number | null; rank3y: number | null; rank5y: number | null; expense_rank: number | null; avg_36: number | null; manager_since_year: number | null; manager_names: string | null;
  index_tracked: string | null; index_proxy_ticker: string | null;
  inception_at_least?: boolean | null; published_first_year?: number | null;
  /**
   * No inception date is on file, or returns are on file from before it: the date shown is the first month of data.
   */
  inception_from_data?: boolean | null;
  /**
   * The share class has no inception date on file and the date shown is the earliest another share class of the fund
   * has: the fund began on that day or earlier.
   */
  inception_of_other_class?: boolean | null;
  /** The day the fund itself began, for the test of its age: the earliest date of its classes, or the first month on record. Not sent to the pages. */
  fund_began?: string | null; fund_began_from_record?: boolean | null; fund_date?: string | null;
  is_multi_inverse_index?: boolean | null;
  management: string; fund_type: string; years: number | null; manager_tenure_years: number | null; has_distribution_fee: boolean; ips_passed: boolean | null; ips_tests: unknown[]; ips_flags: string[];
}

export const KEPT_MS = 60 * 60_000;
export function keptValue<T>(make: () => Promise<T>, now: () => number = Date.now): { get: (opts?: { fresh?: boolean }) => Promise<T>; forget: () => void } {
  let kept: { at: number; value: T } | null = null;
  let working: Promise<T> | null = null;
  const work = (): Promise<T> => {
    if (working) return working;
    // a value whose work began before a change is handed out but not kept
    const mine: Promise<T> = make().then((value) => { if (working === mine) kept = { at: now(), value }; return value; }).finally(() => { if (working === mine) working = null; });
    working = mine;
    return mine;
  };
  return {
    get: async (opts = {}) => {
      if (!kept) return work();
      if (opts.fresh) return work();
      if (now() - kept.at >= KEPT_MS) void work().catch(() => undefined);
      return kept.value;
    },
    forget: () => { kept = null; working = null; },
  };
}

/** Forgets everything worked out from the data: called when a job has ended. */
export function dataChanged(): void {
  for (const k of monthKept.values()) k.forget();
  mmKept = new WeakMap();
  forgetUniverseCache();
}

/**
 * The latest month with broad score coverage (same rule as the scoring job: the share coverageNeeded gives for the
 * setting and the Tiingo plan), or null before any scores exist.
 */
const monthKept = new Map<string, ReturnType<typeof keptValue<string | null>>>();
export async function scoringMonth(db: Queryable, minCoverage = 0.8, opts: { fresh?: boolean } = {}): Promise<string | null> {
  const k = String(minCoverage);
  let c = monthKept.get(k);
  if (!c) { c = keptValue(() => scoringMonthUncached(db, minCoverage)); monthKept.set(k, c); }
  return c.get(opts);
}
/** The month of each as_of with its scored count, counted once. */
async function scoringMonthUncached(db: Queryable, minCoverage: number): Promise<string | null> {
  const r = await query<{ as_of: string; n: number }>(`SELECT as_of::text AS as_of, COUNT(*) FILTER (WHERE scored)::int AS n FROM fund_scores GROUP BY as_of`, [], db);
  return scoringMonthOf(r.map((x) => ({ as_of: x.as_of, n: Number(x.n) })), coverageNeeded(minCoverage, await tiingoPlanOf(db)));
}
/** Pure: the newest month whose scored count is at least minCoverage of the largest month's. */
export function scoringMonthOf(rows: Array<{ as_of: string; n: number }>, minCoverage: number): string | null {
  if (!rows.length) return null;
  const best = Math.max(...rows.map((r) => r.n));
  const share = Math.round(minCoverage * 1e9);
  const ok = rows.filter((r) => r.n * 1e9 >= share * best).map((r) => r.as_of).sort();
  return ok.length ? ok[ok.length - 1]! : null;
}

/**
 * The universe screen's statement before its filters. $1 the universe month, $2 the reference date, $3 the money market
 * month.
 *
 * The managers are looked up for each fund of the list by itself, through the indexes on the fund. Read as one list of
 * every fund's managers and joined, the database could not tell how many funds the filters leave, and with a few
 * thousand it built that whole list again for every one of them.
 */
export const BASE_SQL = `
  WITH rk AS (
    SELECT fs.class_id, fs.as_of,
      (SELECT (c->>'rank')::int FROM jsonb_array_elements(fs.criteria) c WHERE c->>'key' = 'ret1y') AS rank1y,
      (SELECT (c->>'rank')::int FROM jsonb_array_elements(fs.criteria) c WHERE c->>'key' = 'ret3y') AS rank3y,
      CASE WHEN fs.measures->>'ret5y' IS NOT NULL THEN (SELECT (c->>'rank')::int FROM jsonb_array_elements(fs.criteria) c WHERE c->>'key' = 'ret5y') END AS rank5y,
      (SELECT (c->>'rank')::int FROM jsonb_array_elements(fs.criteria) c WHERE c->>'key' = 'expense') AS expense_rank,
      (SELECT (c->>'peerMedian')::numeric FROM jsonb_array_elements(fs.criteria) c WHERE c->>'key' = 'expense') AS expense_median
    FROM fund_scores fs WHERE fs.as_of IN ($1::date, $3::date)
  )
  SELECT sc.class_id, sc.series_id, ${fundNameSql({ id: 'sc.class_id' })} AS name, sc.class_name, sc.ticker, COALESCE(f.adviser_name, r.name) AS family, r.name AS registrant_name,
         ${classVehicleSql()} AS vehicle, ${classIsEtfSql()} AS is_etf, f.is_index, f.is_money_market, f.is_target_date, f.is_manual, f.status,
         f.peer_group_code, g.name AS group_name, sc.net_expense_ratio, sc.gross_expense_ratio, sc.fee_12b1, sc.other_distribution_fee, sc.is_lowest_cost,
         ${launchDateSql(false)}::text AS inception_date,
         (COALESCE(sc.inception_date, f.inception_date) IS NULL OR ${RECORD_BEFORE_DATE_SQL}) AS inception_from_data,
         (sc.inception_date IS NULL AND f.inception_date IS NOT NULL AND NOT ${RECORD_BEFORE_DATE_SQL}) AS inception_of_other_class,
         ${FUND_BEGAN_SQL}::text AS fund_began,
         ${FUND_FROM_RECORD_SQL} AS fund_began_from_record,
         ${FUND_DATE_SQL}::text AS fund_date,
         f.latest_net_assets, f.latest_net_assets_date::text AS latest_net_assets_date, f.history_months,
         fs.score, fs.score_exact::float AS score_exact, fs.scored, fs.unscored_reason, fs.as_of::text AS as_of,
         (fs.measures->>'ret1y')::numeric AS ret1y, (fs.measures->>'ret3y')::numeric AS ret3y, (fs.measures->>'ret5y')::numeric AS ret5y, (fs.measures->>'alpha3y')::numeric AS alpha3y, (fs.measures->>'sharpe3y')::numeric AS sharpe3y,
         rk.rank1y, rk.rank3y, rk.rank5y, rk.expense_rank, rk.expense_median, ro.avg_36, mg.since_year AS manager_since_year, mg.names AS manager_names,
         f.index_tracked, f.index_proxy_ticker, f.is_multi_inverse_index
  FROM share_classes sc
  JOIN funds f ON f.series_id = sc.series_id
  LEFT JOIN registrants r ON r.cik = f.cik
  LEFT JOIN peer_groups g ON g.code = f.peer_group_code
  LEFT JOIN fund_scores fs ON fs.class_id = sc.class_id AND fs.as_of = CASE WHEN f.is_money_market THEN $3::date ELSE $1::date END
  LEFT JOIN rk ON rk.class_id = sc.class_id AND rk.as_of = fs.as_of
  LEFT JOIN score_rollups ro ON ro.class_id = sc.class_id AND ro.as_of = CASE WHEN f.is_money_market THEN $3::date ELSE $1::date END
  LEFT JOIN LATERAL (
    -- the fund's latest prospectus on file, whether it named managers or not
    SELECT u.accession
    FROM (SELECT accession, filed FROM manager_parses WHERE series_id = f.series_id UNION ALL SELECT accession, filed FROM managers WHERE series_id = f.series_id) u
    ORDER BY u.filed DESC NULLS LAST LIMIT 1
  ) la ON true
  LEFT JOIN LATERAL (
    -- the managers named in that prospectus only, those of one year in the order it names them; the tenure counts
    -- dated, well-supported rows
    SELECT MIN(m.start_year) FILTER (WHERE m.confidence >= 0.7) AS since_year, string_agg(m.name, '; ' ORDER BY m.start_year NULLS LAST, m.id) AS names
    FROM managers m
    WHERE m.series_id = f.series_id AND m.accession IS NOT DISTINCT FROM la.accession AND m.confidence >= 0.4
  ) mg ON true
  WHERE $2::date IS NOT NULL AND $3::date IS NOT NULL`;

/**
 * The universe screen's statement for the settings in force. Off (screening. launchFromPublishedYear, the default):
 * BASE_SQL itself.
 */
export function universeBaseSql(launchFromPublishedYear: boolean): string {
  if (!launchFromPublishedYear) return BASE_SQL;
  const before = `${launchDateSql(false)}::text AS inception_date,`;
  if (!BASE_SQL.includes(before)) throw new Error('universeBaseSql: the launch date expression of BASE_SQL has changed');
  const annualUsed = `COALESCE(${annualInceptionUsedSql()}, false)`;
  return BASE_SQL.replace(before, `${launchDateSql(true)}::text AS inception_date,
         (sc.inception_date IS NULL AND f.inception_date IS NULL AND NOT ${annualUsed} OR ${RECORD_BEFORE_DATE_SQL}) AS inception_at_least,
         (SELECT CASE WHEN sc.inception_date IS NULL AND f.inception_date IS NULL AND NOT ${annualUsed} AND make_date(MIN(a.year), 1, 1) < COALESCE(sc.first_return_month, f.first_nport_month, 'infinity'::date) THEN MIN(a.year) END FROM annual_returns a WHERE a.class_id = sc.class_id) AS published_first_year,`);
}

export function assertOneRowPerClass(rows: Array<{ class_id: string }>): void {
  const seen = new Set<string>();
  for (const r of rows) { if (seen.has(r.class_id)) throw new Error(`The universe query returned share class ${r.class_id} more than once; ranks must come from the same month as the score.`); seen.add(r.class_id); }
}

export interface UniverseResult { as_of_month: string | null; money_market_as_of: string | null; reference_date: string; total: number; rows: UniverseRow[]; filters: UniverseFilters; description: string; sort: { key: SortKey; dir: 'asc' | 'desc' }; limit: number; /* the first row's place in the whole list */ offset: number }

let mmKept = new WeakMap<Queryable, ReturnType<typeof keptValue<string | null>>>();
/**
 * The money market group's month for the whole-group views (the Universe page and the Best Funds list): their returns
 * come from Form N-MFP yields, which can run a month or more behind the universe.
 */
export async function moneyMarketMonth(db: Queryable, universeMonth: string | null, opts: { fresh?: boolean } = {}): Promise<string | null> {
  let c = mmKept.get(db);
  if (!c) { c = keptValue(() => moneyMarketFullMonth(db, null)); mmKept.set(db, c); }
  return (await c.get(opts)) ?? universeMonth;
}

export async function runUniverse(db: Queryable, filters: UniverseFilters, sortKey: SortKey, dir: 'asc' | 'desc', limit: number, maxRows = 60_000, asOfOverride: string | null = null, offset = 0, /* the pages use the kept lists; a rebuild works afresh */ useCache = false, warm = false): Promise<UniverseResult> {
  const generation = universeGeneration;
  const settings = await loadSettings(db);
  const asOfMonth = asOfOverride ?? await scoringMonth(db, settings.scoring.minCoverage);
  const mmMonth = asOfOverride ?? await moneyMarketMonth(db, asOfMonth);
  const refDate = lastCompletedQuarterEnd();
  const cacheKey = JSON.stringify([filters, maxRows, asOfOverride, asOfMonth, mmMonth, refDate, settings.screening, settings.scoring]);
  const warmHit = useCache && !warm ? warmLists.get(cacheKey) : undefined;
  if (warmHit) return pageOf(inOrder(warmHit, sortKey, dir), offset, limit);
  const hit = universeCache.get(cacheKey);
  if (useCache && !warm && hit && Date.now() - hit.at < UNIVERSE_CACHE_MS) return pageOf(inOrder(hit.result, sortKey, dir), offset, limit);
  const running = useCache && !warm ? universeWorking.get(cacheKey) : undefined;
  if (running) return pageOf(inOrder(await running, sortKey, dir), offset, limit);
  const working = workUniverse();
  if (useCache) {
    universeWorking.set(cacheKey, working);
    void working.catch(() => undefined).finally(() => { if (universeWorking.get(cacheKey) === working) universeWorking.delete(cacheKey); });
  }
  return pageOf(inOrder(await working, sortKey, dir), offset, limit);

  async function workUniverse(): Promise<UniverseResult> {
  const launchOn = settings.screening.launchFromPublishedYear === true;
  const where = buildWhere(filters, 4, '$2', { launchFromPublishedYear: launchOn });
  const rows = await query<UniverseRow>(`${universeBaseSql(launchOn)}${where.sql} LIMIT ${maxRows}`, [asOfMonth ?? '1900-01-01', refDate, mmMonth ?? asOfMonth ?? '1900-01-01', ...where.params], db);
  assertOneRowPerClass(rows);
  // the funds with a share class that has no date of its own: such a fund may be older than the earliest date on file
  const open = launchOn || rows.length === 0 ? new Set<string>() : new Set((await query<{ series_id: string }>('SELECT DISTINCT series_id FROM share_classes WHERE inception_date IS NULL AND series_id = ANY($1)', [[...new Set(rows.map((r) => r.series_id))]], db)).map((x) => x.series_id));
  const nowY = Number(refDate.slice(0, 4)) + Number(refDate.slice(5, 7)) / 12;
  for (const r of rows) {
    const type = inferFundType({ is_target_date: r.is_target_date, is_money_market: r.is_money_market, is_index: r.is_index, name: r.name, vehicle: r.vehicle });
    r.fund_type = type;
    r.management = r.is_index ? 'index' : 'active';
    r.years = yearsBetween(r.inception_date, refDate);
    r.manager_tenure_years = r.manager_since_year ? Number((nowY - (Number(r.manager_since_year) + 0.5)).toFixed(1)) : null;
    r.has_distribution_fee = Number(r.fee_12b1 ?? 0) > 0 || Number(r.other_distribution_fee ?? 0) > 0;
    let rank3y = r.rank3y; let rank5y = r.ret5y !== null && r.ret5y !== undefined ? r.rank5y : null; let expensePct = r.expense_rank;
    const flags: string[] = [];
    if (r.is_manual && !r.scored && asOfMonth) {
      const m = await manualScreenFacts(db, r.class_id, asOfMonth);
      if (m) { rank3y = m.rank3y; rank5y = m.rank5y; expensePct = m.expensePercentile; r.rank3y = rank3y; r.rank5y = rank5y; r.expense_rank = expensePct; r.rank1y = m.rank1y; flags.push(m.note); }
    }
    const input: ScreenInput = { popularIndex: type === 'index' ? popularIndexOf(r.name as string | null) : null, classId: r.class_id, fundType: type, yearsSinceInception: launchOn ? r.years : yearsBetween(r.fund_began ?? null, refDate), rank3y, rank5y, expensePercentile: expensePct, expenseRatio: r.scored && r.net_expense_ratio !== null && r.net_expense_ratio !== undefined ? Number(r.net_expense_ratio) : null, expensePeerMedian: r.expense_median === null || r.expense_median === undefined ? null : Number(r.expense_median), indexShortfallPerYear: null, trackingError3y: null, indexTestsNotRun: type === 'index', indexLimitKind: type === 'index' ? indexLimitKindOfGroup(r.peer_group_code) : null, score: r.scored ? r.score : null, scoreExact: r.scored && r.score_exact !== null && r.score_exact !== undefined ? Number(r.score_exact) : null, hasDistributionFee: r.has_distribution_fee, isLowestCostClass: r.is_lowest_cost,
      leveragedOrInverse: type === 'index' ? leveragedOrInverseNamed(r.name as string | null, r.index_tracked) : null,
      leveragedBySecMark: type === 'index' && secMarkCounts(r.is_multi_inverse_index, r.is_index, leveragedOrInverseNamed(r.name as string | null, r.index_tracked)),
      // the age is the fund's, as in the screening of a plan: a new share class of an old fund has the fund's record behind it
      ...(!launchOn && r.fund_began ? (r.fund_began_from_record ? { inceptionOnRecordSince: r.fund_began, ...(r.fund_date ? { inceptionDateTooLate: r.fund_date } : {}) } : open.has(r.series_id) ? { inceptionEarliestOnFile: r.fund_began } : {}) : {}),
      ...(launchOn && r.inception_at_least === true && r.inception_date ? { inceptionOnRecordSince: r.inception_date, ...(r.published_first_year !== null && r.published_first_year !== undefined ? { inceptionFromPublishedYear: Number(r.published_first_year) } : {}) } : {}),
    };
    const res = screenFund(input, settings.screening);
    delete r.fund_began; delete r.fund_began_from_record; delete r.fund_date;
    r.ips_passed = res.passed;
    r.ips_tests = res.tests;
    r.ips_flags = [...flags, ...res.flags.filter((x) => !/benchmark mapping/.test(x)), ...(type === 'index' ? ['The index tests are measured when the fund is in your plan or on a list; here the expense and history tests apply'] : [])];
  }
  let out = rows;
  if (filters.ipsResult === 'pass') out = out.filter((r) => r.ips_passed === true);
  else if (filters.ipsResult === 'fail') out = out.filter((r) => r.ips_passed === false);
  else if (filters.ipsResult === 'not_evaluated') out = out.filter((r) => r.ips_passed === null || r.ips_flags.some((f) => f.startsWith(NOT_EVALUATED_FLAG)));
  const whole: UniverseResult = { as_of_month: asOfMonth, money_market_as_of: mmMonth, reference_date: refDate, total: out.length, rows: out, filters, description: describeFilters(filters), sort: { key: sortKey, dir }, limit, offset: 0 };
  if (!useCache || generation !== universeGeneration) return whole;
  if (warm) {
    warmLists.delete(cacheKey);
    warmLists.set(cacheKey, whole);
    while (warmLists.size > WARM_LISTS) warmLists.delete(warmLists.keys().next().value as string);
    universeCache.delete(cacheKey);
    return whole;
  }
  universeCache.delete(cacheKey);
  universeCache.set(cacheKey, { at: Date.now(), result: whole });
  while (universeCache.size > UNIVERSE_CACHE_ENTRIES) universeCache.delete(universeCache.keys().next().value as string);
  return whole;
  }
}

const UNIVERSE_CACHE_MS = 10 * 60_000;
const UNIVERSE_CACHE_ENTRIES = 3;
/** The warmer's lists, kept apart from the three: the newest two. */
export const WARM_LISTS = 2;
const universeCache = new Map<string, { at: number; result: UniverseResult }>();
const warmLists = new Map<string, UniverseResult>();
const universeWorking = new Map<string, Promise<UniverseResult>>();
/** How many lists are kept (a test). */
export function keptListCount(): { lists: number; warm: number } { return { lists: universeCache.size, warm: warmLists.size }; }
/** Forget the kept lists (a test; a settings change already changes the key). */
let universeGeneration = 0;
/**
 * Any save that succeeds drops the kept lists, and a list being worked out across it is not kept. Jobs that
 * run elsewhere and rewrite the same month (a score re-run, the nightly load) can leave a list up to ten minutes old.
 */
export function forgetUniverseCache(): void { universeGeneration += 1; universeCache.clear(); warmLists.clear(); universeWorking.clear(); for (const l of forgetListeners) l(); }
/** Told after every forget (the warmer works its lists out again). */
const forgetListeners: Array<() => void> = [];
export function onUniverseForget(listener: () => void): void { forgetListeners.push(listener); }
const lastOrder = new WeakMap<UniverseResult, UniverseResult>();
function inOrder(whole: UniverseResult, key: SortKey, dir: 'asc' | 'desc'): UniverseResult {
  const last = lastOrder.get(whole);
  if (last && last.sort.key === key && last.sort.dir === dir) return last;
  const ordered: UniverseResult = { ...whole, rows: sortRows(whole.rows, key, dir), sort: { key, dir } };
  lastOrder.set(whole, ordered);
  return ordered;
}

/** One page of a worked-out list: rows offset to offset + limit. */
function pageOf(whole: UniverseResult, offset: number, limit: number): UniverseResult {
  const from = Math.max(0, Math.min(Math.floor(offset) || 0, whole.total));
  return { ...whole, rows: whole.rows.slice(from, from + limit), limit, offset: from };
}

