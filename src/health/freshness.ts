// The daily check of how new each source is. The Jobs page shows it.
import { query, type Queryable } from '../db/pool.js';
import { localDate } from '../engine/business-days.js';
import { lastCompletedMonthEnd, targetMonthStart, trackedPriceCoverage, priceCoverage, type PriceCoverage } from '../ingest/vendor-universe.js';
import { priceTargets } from '../ingest/vendor-returns.js';
import type { Job, JobContext } from '../jobs/types.js';
import { scoringMonth } from '../universe/universe.js';
import { dayWords } from '../engine/date-words.js';

export type FreshStatus = 'pass' | 'warning' | 'fail';
export interface FreshnessItem { key: string; label: string; value: string | null; status: FreshStatus; detail: string }

export interface FreshnessFacts {
  /** YYYY-MM-DD */
  today: string;
  /** the latest month the funds are scored for */
  scoringMonth: string | null;
  /** how many prices reach the month the check expects; null without a Tiingo key */
  prices: PriceCoverage | null;
  /** the latest day of the 13-week bill rate */
  tbillLatest: string | null;
  /** the latest month of money market filings (Form N-MFP) */
  moneyMarketLatest: string | null;
  /** the latest month of returns from Form N-PORT */
  nportLatest: string | null;
  /** the latest fiscal year end on Form N-CEN */
  ncenLatest: string | null;
  /** when the peer groups were last built */
  peerRunLatest: string | null;
  listBuilds?: ListBuilds;
  universePartial?: { finished: string; message: string } | null;
  /**
   * False when Tiingo's prices do not reach every fund (no key, or the free plan): the scores then go as far as the
   * returns the funds report to the SEC. Left out: they reach every fund.
   */
  pricesForEveryFund?: boolean;
}
export interface ListRun { month: string | null; finished: string }
export interface ListBuilds { month: string | null; lastScore: { finished: string; bestFundsFailed: boolean; popularIndexFailed: boolean } | null; bestFunds: ListRun | null; popularIndex: ListRun | null }

/** The day of the month from which the latest completed month must be in: the monthly run starts on the 2nd. */
export const MONTH_DUE_DAY = 4;
/**
 * From the funds' reports alone, how many months before the newest reported month on file the scores may stand: the
 * two newest months on file are part filled, and one more month is left for a late report.
 */
export const REPORTED_MONTHS_BEHIND = 3;
/** The share of the expected tickers whose prices must reach the month. */
export const PRICE_MIN_SHARE = 0.8;

const monthLabel = (m: string) => new Date(`${m.slice(0, 7)}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const monthEnd = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
const addMonths = (m: string, n: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);

/** Pure: the month that must be in by this day. */
export function expectedMonth(today: string): string {
  const last = targetMonthStart(lastCompletedMonthEnd(today));
  return Number(today.slice(8, 10)) >= MONTH_DUE_DAY ? last : addMonths(last, -1);
}

/**
 * Pure: why a list is behind, or null: its last build is for an earlier month than the scores, or the build after the
 * last scoring failed and none has finished since.
 */
export function listBehind(l: ListBuilds, run: ListRun | null, failed: boolean): string | null {
  if (!l.month) return null;
  if (!run) return 'it has never been built';
  if (!run.month || run.month < l.month) return `it was last built for ${run.month ? monthLabel(run.month) : 'no month'}, the scores are for ${monthLabel(l.month)}`;
  if (failed && l.lastScore && Date.parse(run.finished) < Date.parse(l.lastScore.finished)) return `the build after the scoring of ${dayWords(l.lastScore.finished)} failed, and it was last built on ${dayWords(run.finished)}`;
  return null;
}

/** Pure: each source judged against its limit. */
export function evaluateFreshness(f: FreshnessFacts): FreshnessItem[] {
  const want = expectedMonth(f.today);
  const items: FreshnessItem[] = [];
  if (f.pricesForEveryFund === false) {
    // no vendor month for the peers: the scores cannot be newer than the month most funds have reported
    const wantReported = f.nportLatest ? addMonths(f.nportLatest, -REPORTED_MONTHS_BEHIND) : null;
    const scored = !!f.scoringMonth && !!wantReported && f.scoringMonth >= wantReported;
    const onFile = f.nportLatest ? `The returns the funds report to the SEC are on file through ${monthLabel(f.nportLatest)}` : 'No returns the funds report to the SEC are on file';
    items.push({ key: 'scores', label: 'Fund scores', value: f.scoringMonth ? monthLabel(f.scoringMonth) : null, status: scored ? 'pass' : 'fail',
      detail: scored
        ? `Scored through ${monthLabel(f.scoringMonth!)}. ${onFile}, the newest two months for a part of the funds only; a month's reports arrive two to five months after it ends. With Tiingo's business plan, prices fill the months after that.`
        : `${onFile}${wantReported ? `, so scores for ${monthLabel(wantReported)} or later were expected` : ''}; ${f.scoringMonth ? `the latest scored month is ${monthLabel(f.scoringMonth)}` : 'nothing is scored'}. Look at the monthly run on the Jobs page.` });
  } else {
    const scored = !!f.scoringMonth && f.scoringMonth >= want;
    items.push({ key: 'scores', label: 'Fund scores', value: f.scoringMonth ? monthLabel(f.scoringMonth) : null, status: scored ? 'pass' : 'fail',
      detail: scored ? `Scored through ${monthLabel(f.scoringMonth!)}` : `Expected ${monthLabel(want)} by the ${MONTH_DUE_DAY}th; ${f.scoringMonth ? `the latest scored month is ${monthLabel(f.scoringMonth)}` : 'nothing is scored'}. Look at the monthly run on the Jobs page.` });
  }
  if (f.prices && f.prices.expected > 0) {
    const share = f.prices.loaded / f.prices.expected;
    const ok = share >= PRICE_MIN_SHARE;
    items.push({ key: 'prices', label: `Prices from Tiingo for ${monthLabel(f.prices.month)}`, value: `${f.prices.loaded} of ${f.prices.expected} tickers`, status: ok ? 'pass' : 'warning',
      detail: `${(share * 100).toFixed(1)}% of the expected tickers have the month; Tiingo has no data for ${f.prices.no_data}, and ${f.prices.errors} ended in an error${ok ? '' : '. With the free plan this can take a few days. If it stays, check the Tiingo key in Settings.'}` });
  }
  const tbillNeed = addDays(monthEnd(want), -7);
  const tbill = !!f.tbillLatest && f.tbillLatest >= tbillNeed;
  items.push({ key: 'tbill', label: '13-week Treasury bill rate', value: f.tbillLatest, status: tbill ? 'pass' : 'fail',
    detail: tbill ? `Rates through ${f.tbillLatest}` : `Expected a rate from ${tbillNeed} or later; the latest is ${f.tbillLatest ?? 'none'}.` });
  // the filings of a month arrive within a few business days; 45 days is late
  const mm = !!f.moneyMarketLatest && addDays(monthEnd(f.moneyMarketLatest), 45) >= f.today;
  items.push({ key: 'moneymarket', label: 'Money market filings (Form N-MFP)', value: f.moneyMarketLatest ? monthLabel(f.moneyMarketLatest) : null, status: mm ? 'pass' : 'fail',
    detail: mm ? `Filings through ${monthLabel(f.moneyMarketLatest!)}` : `The latest month on file is ${f.moneyMarketLatest ? monthLabel(f.moneyMarketLatest) : 'none'}, more than 45 days past its end.` });
  // the SEC's quarterly data sets arrive two to five months after a month ends
  const nportNeed = addMonths(f.today, -6);
  const nport = !!f.nportLatest && f.nportLatest >= nportNeed;
  items.push({ key: 'nport', label: 'Returns and holdings the funds report (Form N-PORT)', value: f.nportLatest ? monthLabel(f.nportLatest) : null, status: nport ? 'pass' : 'warning',
    detail: nport ? `Returns through ${monthLabel(f.nportLatest!)}` : `Expected ${monthLabel(nportNeed)} or later; the latest is ${f.nportLatest ? monthLabel(f.nportLatest) : 'none'}. The SEC posts each quarter's data in the following quarter.` });
  // a yearly form, read every quarter
  const ncenNeed = addMonths(f.today, -15);
  const ncen = !!f.ncenLatest && f.ncenLatest >= ncenNeed;
  items.push({ key: 'ncen', label: 'Yearly fund census (Form N-CEN)', value: f.ncenLatest, status: ncen ? 'pass' : 'warning',
    detail: ncen ? `Fiscal years through ${f.ncenLatest}` : `Expected a fiscal year ending ${ncenNeed} or later; the latest is ${f.ncenLatest ?? 'none'}.` });
  const peers = !!f.peerRunLatest && f.peerRunLatest.slice(0, 10) >= addDays(f.today, -40);
  items.push({ key: 'peers', label: 'Peer groups', value: f.peerRunLatest ? f.peerRunLatest.slice(0, 10) : null, status: peers ? 'pass' : 'warning',
    detail: peers ? 'Built in the last 40 days' : 'Not built in the last 40 days. Look at the monthly run on the Jobs page.' });
  if (f.listBuilds) {
    const ls = f.listBuilds.lastScore;
    for (const [key, label, run, failed] of [['best_funds', 'Best Funds list', f.listBuilds.bestFunds, !!ls?.bestFundsFailed], ['popular_index', 'Popular Index Funds list', f.listBuilds.popularIndex, !!ls?.popularIndexFailed]] as const) {
      const why = listBehind(f.listBuilds, run, failed);
      items.push({ key, label, value: run ? `${run.month ? monthLabel(run.month) : 'no month'}, built ${dayWords(run.finished)}` : null, status: why ? 'warning' : 'pass',
        detail: why ? `Behind the scores: ${why}. Build it again on the Lists page.` : 'Built from the latest scores' });
    }
  }
  if (f.universePartial) items.push({ key: 'profile_readings', label: 'Fund profiles', value: f.universePartial.finished.slice(0, 10), status: 'warning', detail: `${f.universePartial.message} The next quarterly run builds them again.` });
  return items;
}

/** Pure: the worst status. */
export function overallOf(items: FreshnessItem[]): FreshStatus {
  return items.some((i) => i.status === 'fail') ? 'fail' : items.some((i) => i.status === 'warning') ? 'warning' : 'pass';
}

/** How many prices reach the last completed month: of every fund with the business plan, of the followed funds otherwise. */
export async function pricesNow(db: Queryable, source: { key: boolean; business: boolean }, today: string): Promise<PriceCoverage | null> {
  if (!source.key) return null;
  return source.business ? priceCoverage(db, today) : trackedPriceCoverage(db, today, (await priceTargets(db)).map((t) => t.ticker));
}

export async function gatherFreshness(db: Queryable, today: string, source: { key: boolean; business: boolean }): Promise<FreshnessFacts> {
  const one = async (sql: string) => (await query<{ v: string | null }>(sql, [], db))[0]?.v ?? null;
  return {
    today,
    scoringMonth: await scoringMonth(db, 0.8, { fresh: true }),
    prices: await pricesNow(db, source, addDays(monthEnd(expectedMonth(today)), 1)),
    tbillLatest: await one('SELECT MAX(rate_date)::text AS v FROM tbill_rates WHERE bill_13w IS NOT NULL'),
    moneyMarketLatest: await one('SELECT MAX(month)::text AS v FROM nmfp_class_months'),
    nportLatest: await one(`SELECT MAX(month)::text AS v FROM class_monthly_returns WHERE source = 'nport'`),
    ncenLatest: await one('SELECT MAX(period_end)::text AS v FROM ncen_facts'),
    peerRunLatest: await one('SELECT MAX(finished_at)::text AS v FROM peer_runs'),
    listBuilds: await listBuildsOf(db),
    universePartial: await universePartialOf(db),
    pricesForEveryFund: source.key && source.business,
  };
}

const UTC = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;

export async function listBuildsOf(db: Queryable): Promise<ListBuilds> {
  const month = await scoringMonth(db);
  const s = (await query<{ finished: string; bf: string | null; pi: string | null }>(`SELECT to_char(finished_at AT TIME ZONE 'UTC', ${UTC}) AS finished, row_counts->>'best_funds_failed' AS bf, row_counts->>'popular_index_failed' AS pi FROM ingest_runs WHERE job = 'score' AND status = 'ok' AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`, [], db))[0];
  const last = async (table: 'best_funds_runs' | 'popular_index_runs') => (await query<ListRun>(`SELECT as_of_month::text AS month, to_char(finished_at AT TIME ZONE 'UTC', ${UTC}) AS finished FROM ${table} WHERE finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`, [], db))[0] ?? null;
  return { month, lastScore: s ? { finished: s.finished, bestFundsFailed: s.bf === '1', popularIndexFailed: s.pi === '1' } : null, bestFunds: await last('best_funds_runs'), popularIndex: await last('popular_index_runs') };
}

/** The last build of the fund profiles, when it could not store every reading. */
export async function universePartialOf(db: Queryable): Promise<{ finished: string; message: string } | null> {
  const r = (await query<{ status: string; finished: string | null; message: string | null }>(`SELECT status, finished_at::text AS finished, message FROM ingest_runs WHERE job = 'universe' AND status IN ('ok', 'partial') AND row_counts ? 'fund_profiles' ORDER BY started_at DESC LIMIT 1`, [], db))[0];
  return r && r.status === 'partial' ? { finished: r.finished ?? '', message: r.message ?? 'Not every reading of the fund profiles was stored.' } : null;
}

export async function runFreshness(ctx: JobContext, now: Date = new Date()): Promise<{ items: FreshnessItem[]; overall: FreshStatus }> {
  const items = evaluateFreshness(await gatherFreshness(ctx.db, localDate(now), { key: ctx.prices.configured(), business: ctx.tiingoPlan === 'business' }));
  const overall = overallOf(items);
  for (const i of items) ctx.log(`${i.status} ${i.label}: ${i.value ?? 'none'}${i.status === 'pass' ? '' : `. ${i.detail}`}`);
  await query('INSERT INTO freshness_checks (overall, items) VALUES ($1, $2)', [overall, JSON.stringify(items)], ctx.db);
  return { items, overall };
}

export const freshnessJob: Job = {
  name: 'freshness',
  description: 'Checks how new each source is and records the result for the Jobs page',
  async run(ctx: JobContext) {
    const { items } = await runFreshness(ctx);
    const count = (s: FreshStatus) => items.filter((i) => i.status === s).length;
    return { pass: count('pass'), warnings: count('warning'), failures: count('fail') };
  },
};
