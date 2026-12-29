// Month-end returns from Tiingo for every active share class with a ticker; only with Tiingo's business plan. One
// request per ticker, and one row per ticker in vendor_loads, so a stopped run goes on where it was. Where Tiingo has no
// data the SEC returns stay; where both exist, both are kept and scoring picks one.
import { localDate, localTimeZone } from '../engine/business-days.js';
import { bulkInsert, query, type Queryable } from '../db/pool.js';
import { FIRST_RETURN_MONTH_SQL, VENDOR_BEFORE_START_SQL } from '../data/returns.js';
import { BudgetReached, limitNote } from '../vendors/budget.js';
import { KeyRefused } from '../vendors/tiingo.js';
import { monthlyReturnsFromPrices, type DailyPrice } from '../vendors/types.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam, withPartial } from '../jobs/types.js';

export function lastCompletedMonthEnd(today: string): string {
  const y = Number(today.slice(0, 4)); const m = Number(today.slice(5, 7));
  const d = new Date(Date.UTC(y, m - 1, 0));
  return d.toISOString().slice(0, 10);
}

/** Pure: month-end returns from monthly bars, dropping any bar for a month that has not ended. */
export function monthlyReturnsFromBars(bars: DailyPrice[], lastMonthEnd: string): Array<{ month: string; ret: number }> {
  const complete = bars.filter((b) => b.date <= lastMonthEnd);
  return monthlyReturnsFromPrices(complete);
}

/** Pure: the first day of the month a run must reach (the month of the last completed month end). */
export function targetMonthStart(lastMonthEnd: string): string {
  return `${lastMonthEnd.slice(0, 7)}-01`;
}

export const VENDOR_TARGETS_SQL = `SELECT DISTINCT ON (sc.ticker) sc.ticker, sc.class_id
       FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id
       LEFT JOIN vendor_loads v ON v.ticker = sc.ticker
       WHERE sc.ticker IS NOT NULL AND sc.ticker <> 'N/A' AND f.status = 'active' AND f.is_manual = false AND f.is_money_market IS NOT TRUE
         AND ($1::text[] = '{}' OR sc.ticker = ANY($1))
         AND ($2 OR v.ticker IS NULL
              OR COALESCE(v.status, '') NOT IN ('ok', 'none')
              OR (v.status = 'ok' AND COALESCE(v.latest_month, DATE '1900-01-01') < $5::date AND COALESCE(v.updated_at, v.last_loaded::timestamptz) < now() - interval '12 hours')
              OR (v.status = 'none' AND v.last_loaded < CURRENT_DATE - ($3 || ' days')::interval))
       ORDER BY sc.ticker, sc.class_id LIMIT $4`;

/**
 * How far the whole-universe price load has got for a month ($1, its first day): the tickers expected, those whose
 * prices reach the month, those the vendor has no data for, and those whose last download failed. For the Jobs page and
 * the data-freshness check.
 */
export const PRICE_COVERAGE_SQL = `SELECT COUNT(DISTINCT sc.ticker)::int AS expected,
         COUNT(DISTINCT sc.ticker) FILTER (WHERE v.latest_month >= $1::date)::int AS loaded,
         COUNT(DISTINCT sc.ticker) FILTER (WHERE v.status = 'none')::int AS no_data,
         COUNT(DISTINCT sc.ticker) FILTER (WHERE v.status = 'error')::int AS errors,
         COUNT(DISTINCT sc.ticker) FILTER (WHERE v.ticker IS NULL)::int AS never_loaded
       FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id LEFT JOIN vendor_loads v ON v.ticker = sc.ticker
       WHERE sc.ticker IS NOT NULL AND sc.ticker <> 'N/A' AND f.status = 'active' AND f.is_manual = false AND f.is_money_market IS NOT TRUE`;

export interface PriceCoverage { month: string; expected: number; loaded: number; no_data: number; errors: number; never_loaded: number }

/** The same for the followed funds only, which is what the free plan loads. */
export async function trackedPriceCoverage(db: Queryable, today: string, tickers: string[]): Promise<PriceCoverage> {
  const month = targetMonthStart(lastCompletedMonthEnd(today));
  const r = (await query<Omit<PriceCoverage, 'month'>>(
    `SELECT COUNT(*)::int AS expected, COUNT(*) FILTER (WHERE v.latest_month >= $1::date)::int AS loaded, COUNT(*) FILTER (WHERE v.status = 'none')::int AS no_data,
            COUNT(*) FILTER (WHERE v.status = 'error')::int AS errors, COUNT(*) FILTER (WHERE v.ticker IS NULL)::int AS never_loaded
     FROM (SELECT DISTINCT unnest($2::text[]) AS ticker) t LEFT JOIN vendor_loads v ON v.ticker = t.ticker`, [month, tickers], db))[0]!;
  return { month, ...r };
}

/** The coverage of the latest completed month as of a date (YYYY-MM-DD). */
export async function priceCoverage(db: Queryable, today: string): Promise<PriceCoverage> {
  const month = targetMonthStart(lastCompletedMonthEnd(today));
  const r = (await query<Omit<PriceCoverage, 'month'>>(PRICE_COVERAGE_SQL, [month], db))[0]!;
  return { month, ...r };
}

/**
 * Pure: why a price vendor load must fail, or null when it may finish. It fails when no key is set (nothing could be
 * loaded) and when more than `maxErrorPct` of the tickers it tried ended in an error, which is what a lapsed
 * subscription or a revoked key looks like. A failed load stops the steps that build on it.
 */
export function vendorLoadFailure(o: { configured: boolean; tried: number; errors: number; maxErrorPct: number; minErrors?: number; job: string; of?: string }): string | null {
  if (!o.configured) return `${o.job} needs a Tiingo key. No prices were loaded.`;
  const pct = o.tried > 0 ? (o.errors / o.tried) * 100 : 0;
  const enough = o.errors >= (o.minErrors ?? 1) || (o.tried > 0 && o.errors === o.tried);
  if (o.tried > 0 && pct > o.maxErrorPct && enough) return `${o.job}: ${o.errors} of ${o.tried} tickers${o.of ? ` ${o.of}` : ''} (${pct.toFixed(1)}%) ended in an error, more than the limit of ${o.maxErrorPct}%; check the Tiingo key and plan in Settings. What did load is kept.`;
  return null;
}

export const vendorUniverseJob: Job = {
  name: 'vendor-universe',
  description: 'Month-end returns from Tiingo for every active share class with a ticker (Business plan only). Goes on where it stopped. Params: years=6 limit=N refreshDays=25 (tickers Tiingo has no data for) tickers=A,B force=true',
  async run(ctx: JobContext, params: JobParams) {
    if (ctx.tiingoPlan !== 'business') throw new Error('Prices for the whole universe need Tiingo\'s business plan.');
    const provider = ctx.prices;
    const notConfigured = vendorLoadFailure({ configured: provider.configured(), tried: 0, errors: 0, maxErrorPct: ctx.settings.data.vendorMaxErrorPct, job: 'vendor-universe' });
    if (notConfigured) throw new Error(notConfigured);
    const years = intParam(params, 'years', 6);
    const limit = intParam(params, 'limit', 100_000);
    const refreshDays = intParam(params, 'refreshDays', 25);
    const force = flag(params, 'force', false);
    const wanted = listParam(params, 'tickers').map((t) => t.toUpperCase());
    const today = localDate();
    const to = lastCompletedMonthEnd(today);
    const target = targetMonthStart(to);
    const from = `${Number(today.slice(0, 4)) - years}-01-01`;
    // every active, non-manual, non-money-market share class with a ticker whose prices do not yet reach the latest
    // completed month
    const targets = await query<{ ticker: string; class_id: string }>(VENDOR_TARGETS_SQL, [wanted, force, String(refreshDays), limit, target], ctx.db);
    ctx.log(`${targets.length} tickers to load (months through ${to})`);
    const counts: Record<string, number> = { tickers: 0, with_data: 0, none: 0, errors: 0, months: 0 };
    let batchReturns: Array<Record<string, unknown>> = [];
    let batchLoads: Array<Record<string, unknown>> = [];
    const flush = async () => {
      if (batchReturns.length) counts.months! += await bulkInsert('class_monthly_returns', { class_id: 'text', month: 'date', source: 'text', ret: 'numeric' }, batchReturns, '(class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret, loaded_at = now()', ctx.db);
      // latest_month: the newest month the vendor's prices reached; a failed or empty download keeps the month already
      // on file
      if (batchLoads.length) await bulkInsert('vendor_loads', { ticker: 'text', class_id: 'text', last_loaded: 'date', status: 'text', months: 'int', note: 'text', latest_month: 'date' }, batchLoads, '(ticker) DO UPDATE SET class_id = EXCLUDED.class_id, last_loaded = EXCLUDED.last_loaded, status = EXCLUDED.status, months = EXCLUDED.months, note = EXCLUDED.note, latest_month = COALESCE(EXCLUDED.latest_month, vendor_loads.latest_month), updated_at = now()', ctx.db);
      batchReturns = []; batchLoads = [];
    };
    const started = Date.now();
    let reached: BudgetReached | null = null;
    for (const t of targets) {
      ctx.signal?.throwIfAborted();
      if (counts.tickers! % 20 === 0) ctx.progress?.(counts.tickers!, targets.length, 'funds');
      let bars: DailyPrice[] | null = null; let note: string | null = null;
      try {
        bars = await provider.monthlyPrices(t.ticker, from, to);
      } catch (e) {
        if (e instanceof BudgetReached) { reached = e; break; }
        if (e instanceof KeyRefused) { await flush(); throw e; }
        note = (e as Error).message;
      }
      counts.tickers! += 1;
      if (bars === null) { counts.errors! += 1; batchLoads.push({ ticker: t.ticker, class_id: t.class_id, last_loaded: today, status: 'error', months: 0, note }); }
      else {
        const rets = monthlyReturnsFromBars(bars, to);
        if (rets.length === 0) { counts.none! += 1; batchLoads.push({ ticker: t.ticker, class_id: t.class_id, last_loaded: today, status: 'none', months: 0, note: bars.length ? 'bars without consecutive months' : 'no data at the vendor' }); }
        else {
          counts.with_data! += 1;
          for (const r of rets) batchReturns.push({ class_id: t.class_id, month: r.month, source: 'tiingo', ret: r.ret });
          const latest = rets.reduce((m, r) => (r.month > m ? r.month : m), rets[0]!.month);
          batchLoads.push({ ticker: t.ticker, class_id: t.class_id, last_loaded: today, status: 'ok', months: rets.length, note: null, latest_month: latest });
        }
      }
      if (batchLoads.length >= 100) await flush();
      if (counts.tickers % 500 === 0) {
        ctx.log(`${counts.tickers}/${targets.length} tickers, ${counts.with_data} with data; ${Math.round((Date.now() - started) / 60_000)} min; memory ${Math.round(process.memoryUsage().rss / 1_048_576)} MB`);
      }
    }
    await flush();
    // the cross-check against the SEC filing is recorded; both figures are kept and the figure used is chosen when
    // returns are read; vendor glitches dropped
    const tol = ctx.settings.data.returnCrossCheckTolerancePct / 100;
    const checks = await ctx.db.query(
      `INSERT INTO return_source_checks (class_id, month, nport_ret, vendor_ret, difference, flagged)
       SELECT a.class_id, a.month, a.ret, b.ret, b.ret - a.ret, abs(b.ret - a.ret) > $1
       FROM class_monthly_returns a JOIN class_monthly_returns b ON b.class_id = a.class_id AND b.month = a.month AND b.source = 'tiingo'
       WHERE a.source = 'nport' AND b.loaded_at > now() - interval '1 day'
       ON CONFLICT (class_id, month) DO UPDATE SET nport_ret = EXCLUDED.nport_ret, vendor_ret = EXCLUDED.vendor_ret, difference = EXCLUDED.difference, flagged = EXCLUDED.flagged, checked_at = now()`, [tol]);
    const glitches = await ctx.db.query(`DELETE FROM class_monthly_returns WHERE source = 'tiingo' AND abs(ret) > 1`);
    const early = await ctx.db.query(VENDOR_BEFORE_START_SQL);
    if (early.rowCount) ctx.log(`${early.rowCount} months from before a class began left out: its ticker belonged to another fund then`);
    await ctx.db.query(FIRST_RETURN_MONTH_SQL);
    const coverage = await query<{ month: string; n: number }>(`SELECT month::text, COUNT(DISTINCT class_id)::int n FROM class_monthly_returns WHERE source IN ('nport','tiingo','manual','nmfp') AND month >= $1::date - interval '6 months' GROUP BY month ORDER BY month`, [to, ], ctx.db);
    ctx.log(`cross-checked ${checks.rowCount ?? 0} months against N-PORT (both figures kept; scoring picks one); ${glitches.rowCount ?? 0} glitches dropped`);
    ctx.log(`classes with a return by month: ${coverage.map((c) => `${c.month.slice(0, 7)} ${c.n}`).join(', ')}`);
    const cov = (await query<{ expected: number; loaded: number; no_data: number; errors: number }>(PRICE_COVERAGE_SQL, [target], ctx.db))[0]!;
    ctx.log(`prices for ${target.slice(0, 7)}: ${cov.loaded} of ${cov.expected} tickers expected have the month; ${cov.no_data} have no data at the vendor; ${cov.errors} ended in an error`);
    ctx.log(`this run tried ${counts.tickers} tickers, ${counts.errors} ended in an error; ${cov.errors} of the ${cov.expected} tickers expected are in error now`);
    const failure = vendorLoadFailure({ configured: true, tried: cov.expected, errors: cov.errors, maxErrorPct: ctx.settings.data.vendorMaxErrorPct, minErrors: ctx.settings.data.vendorMinErrors, job: 'vendor-universe', of: 'the load expects' });
    if (failure) throw new Error(failure);
    const out: Record<string, number> = { ...counts, cross_checks: checks.rowCount ?? 0, glitches: glitches.rowCount ?? 0, expected_tickers: cov.expected, tickers_with_month: cov.loaded };
    return reached ? withPartial(out, limitNote(reached, targets.length - counts.tickers!, new Date(), localTimeZone()), reached.resumesAt) : out;
  },
};
