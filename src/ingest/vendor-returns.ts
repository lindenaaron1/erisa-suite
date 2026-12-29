// Daily prices and month-end returns from Tiingo for the funds the person works with, compared with the returns the
// funds reported to the SEC. Funds are asked for in the order of PRICE_ORDER, so a small plan's requests go where they
// matter most; at a limit the job stops and the scheduler goes on later.
import { localDate, localTimeZone } from '../engine/business-days.js';
import { bulkInsert, query, type Queryable } from '../db/pool.js';
import { FIRST_RETURN_MONTH_SQL, VENDOR_BEFORE_START_SQL } from '../data/returns.js';
import { tickerClassOrder } from '../data/ticker-class.js';
import { BudgetReached, inPriceOrder, limitNote, OPENED_DAYS, type PriceReason } from '../vendors/budget.js';
import { KeyRefused } from '../vendors/tiingo.js';
import { lastCompletedMonthEnd, monthlyReturnsFromBars, vendorLoadFailure } from './vendor-universe.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam, withPartial } from '../jobs/types.js';

export interface PriceTarget { ticker: string; class_id: string | null; reason: PriceReason }

/** A fund asked for within this many hours is not asked for again. */
export const FRESH_HOURS = 18;
/** Days of prices a daily run asks for once the years before are on file. */
export const RECENT_DAYS = 300;

/** Every fund whose prices are kept, in the order in which the plan's requests are used. */
export async function priceTargets(db: Queryable): Promise<PriceTarget[]> {
  // a ticker that a fund since closed still carries is the active fund's
  // the price of a money market fund is always $1 and says nothing; its returns come from Form N-MFP
  const rows = await query<PriceTarget>(
    `WITH wanted AS (
       SELECT pf.class_id, 'plan' AS reason, 0 AS n FROM plan_funds pf WHERE pf.to_date IS NULL OR pf.to_date > CURRENT_DATE
       UNION ALL SELECT w.class_id, 'watchlist', 0 FROM watchlist w WHERE w.status = 'watch'
       UNION ALL SELECT w.class_id, 'watchlist', 0 FROM fund_watch w WHERE w.enabled
       UNION ALL SELECT o.class_id, 'opened', EXTRACT(EPOCH FROM now() - o.opened_at)::int FROM opened_funds o WHERE o.opened_at > now() - make_interval(days => $1)
       UNION ALL SELECT i.class_id, 'list', 0 FROM fund_list_items i JOIN fund_lists fl ON fl.id = i.list_id WHERE fl.archived_at IS NULL)
     SELECT ticker, class_id, reason FROM (
       SELECT sc.ticker, sc.class_id, w.reason, w.n FROM wanted w JOIN share_classes sc ON sc.class_id = w.class_id JOIN funds f ON f.series_id = sc.series_id
         WHERE sc.ticker IS NOT NULL AND sc.ticker <> 'N/A' AND f.is_manual = false AND f.is_money_market IS NOT TRUE
       UNION ALL SELECT b.etf_ticker, b.class_id, 'benchmark', 0 FROM benchmarks b WHERE b.etf_ticker IS NOT NULL
       UNION ALL SELECT p.ticker, sc.class_id, 'plan-benchmark', 0 FROM (
           SELECT unnest(ARRAY[f.index_proxy_ticker, gb.etf_ticker]) AS ticker FROM wanted w JOIN share_classes s ON s.class_id = w.class_id JOIN funds f ON f.series_id = s.series_id
             LEFT JOIN peer_groups g ON g.code = f.peer_group_code LEFT JOIN benchmarks gb ON gb.code = g.benchmark_code WHERE w.reason = 'plan') p
         LEFT JOIN LATERAL (SELECT c.class_id FROM share_classes c LEFT JOIN funds cf ON cf.series_id = c.series_id WHERE c.ticker = p.ticker ORDER BY ${tickerClassOrder('cf', 'c')} LIMIT 1) sc ON true WHERE p.ticker IS NOT NULL
       UNION ALL SELECT p.ticker, sc.class_id, 'benchmark', 1 FROM (
           SELECT f.index_proxy_ticker AS ticker FROM wanted w JOIN share_classes s ON s.class_id = w.class_id JOIN funds f ON f.series_id = s.series_id WHERE f.index_proxy_ticker IS NOT NULL) p
         LEFT JOIN LATERAL (SELECT c.class_id FROM share_classes c LEFT JOIN funds cf ON cf.series_id = c.series_id WHERE c.ticker = p.ticker ORDER BY ${tickerClassOrder('cf', 'c')} LIMIT 1) sc ON true) x
     ORDER BY n, ticker, class_id`, [OPENED_DAYS], db);
  return inPriceOrder(rows);
}

export const vendorReturnsJob: Job = {
  name: 'vendor-returns',
  description: 'Prices and month-end returns from Tiingo for the plan\'s funds, the watch list, opened funds, saved lists and the benchmarks, compared with the SEC filings. Params: tickers=A,B years=6 force=true',
  async run(ctx: JobContext, params: JobParams) {
    const missing = vendorLoadFailure({ configured: ctx.prices.configured(), tried: 0, errors: 0, maxErrorPct: ctx.settings.data.vendorMaxErrorPct, job: 'vendor-returns' });
    if (missing) throw new Error(missing);
    const years = intParam(params, 'years', 6);
    const wanted = listParam(params, 'tickers').map((t) => t.toUpperCase());
    let targets: PriceTarget[];
    if (wanted.length) {
      targets = await query<PriceTarget>(`SELECT DISTINCT ON (sc.ticker) sc.ticker, sc.class_id, 'opened' AS reason FROM share_classes sc LEFT JOIN funds f ON f.series_id = sc.series_id WHERE sc.ticker = ANY($1) ORDER BY sc.ticker, ${tickerClassOrder()}`, [wanted], ctx.db);
      for (const t of wanted) if (!targets.some((x) => x.ticker === t)) targets.push({ ticker: t, class_id: null, reason: 'opened' });
    } else targets = await priceTargets(ctx.db);
    const loads = new Map((await query<{ ticker: string; status: string | null; months: number | null; fresh: boolean }>(
      `SELECT ticker, status, months, updated_at > now() - make_interval(hours => $2) AND updated_at < now() + interval '10 minutes' AND status IN ('ok', 'none') AS fresh FROM vendor_loads WHERE ticker = ANY($1)`, [targets.map((t) => t.ticker), FRESH_HOURS], ctx.db)).map((r) => [r.ticker, r]));
    const force = flag(params, 'force', false) || wanted.length > 0;
    const todo = targets.filter((t) => force || !loads.get(t.ticker)?.fresh);
    const to = localDate();
    const longFrom = `${Number(to.slice(0, 4)) - years}-01-01`;
    const shortFrom = new Date(Date.parse(`${to}T00:00:00Z`) - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
    const tol = ctx.settings.data.returnCrossCheckTolerancePct / 100;
    const n = { prices: 0, months: 0, checks: 0, flagged: 0, errors: 0, asked: 0 };
    let reached: BudgetReached | null = null;
    let left = 0;
    for (const [i, t] of todo.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, todo.length, 'funds');
      const known = loads.get(t.ticker);
      const from = !force && known?.status === 'ok' && (known.months ?? 0) >= 12 ? shortFrom : longFrom;
      let daily;
      try {
        daily = await ctx.prices.dailyPrices(t.ticker, from, to);
        n.asked += 1;
      } catch (e) {
        if (e instanceof KeyRefused) throw e;
        if (e instanceof BudgetReached) {
          reached = e; left += 1;
          // a symbol already asked for this month may still be asked for again
          if (e.limit === 'symbols') continue;
          left = todo.length - i;
          break;
        }
        n.errors += 1; n.asked += 1;
        ctx.log(`${t.ticker}: ${(e as Error).message}`);
        await recordLoad(ctx.db, t, to, 'error', null, null, (e as Error).message);
        continue;
      }
      if (daily.length === 0) { await recordLoad(ctx.db, t, to, 'none', 0, null, 'no prices'); continue; }
      n.prices += await bulkInsert('daily_prices', { ticker: 'text', price_date: 'date', close: 'numeric', adj_close: 'numeric', volume: 'numeric', source: 'text' },
        daily.map((p) => ({ ticker: t.ticker, price_date: p.date, close: p.close, adj_close: p.adjClose, volume: p.volume, source: 'tiingo' })),
        '(ticker, price_date, source) DO UPDATE SET close = EXCLUDED.close, adj_close = EXCLUDED.adj_close, volume = EXCLUDED.volume, loaded_at = now()', ctx.db);
      const monthly = monthlyReturnsFromBars(daily, lastCompletedMonthEnd(to)); // no return for the month still under way
      await recordLoad(ctx.db, t, to, 'ok', Math.max(monthly.length, known?.months ?? 0), monthly.at(-1)?.month ?? null, null);
      if (!t.class_id) continue;
      n.months += await bulkInsert('class_monthly_returns', { class_id: 'text', month: 'date', source: 'text', ret: 'numeric' },
        monthly.map((m) => ({ class_id: t.class_id, month: m.month, source: 'tiingo', ret: m.ret })),
        '(class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret, loaded_at = now()', ctx.db);
      const filed = new Map((await query<{ month: string; ret: number }>(`SELECT month::text AS month, ret FROM class_monthly_returns WHERE class_id = $1 AND source = 'nport'`, [t.class_id], ctx.db)).map((r) => [r.month, Number(r.ret)]));
      const rows = monthly.filter((m) => filed.has(m.month)).map((m) => {
        const diff = m.ret - filed.get(m.month)!;
        return { class_id: t.class_id, month: m.month, nport_ret: filed.get(m.month), vendor_ret: m.ret, difference: Number(diff.toFixed(8)), flagged: Math.abs(diff) > tol };
      });
      n.flagged += rows.filter((r) => r.flagged).length;
      n.checks += await bulkInsert('return_source_checks', { class_id: 'text', month: 'date', nport_ret: 'numeric', vendor_ret: 'numeric', difference: 'numeric', flagged: 'boolean' }, rows,
        '(class_id, month) DO UPDATE SET nport_ret = EXCLUDED.nport_ret, vendor_ret = EXCLUDED.vendor_ret, difference = EXCLUDED.difference, flagged = EXCLUDED.flagged, checked_at = now()', ctx.db);
    }
    ctx.progress?.(todo.length - left, todo.length, 'funds');
    const glitches = await ctx.db.query(`DELETE FROM class_monthly_returns WHERE source = 'tiingo' AND abs(ret) > 1`);
    const early = await ctx.db.query(VENDOR_BEFORE_START_SQL);
    if (early.rowCount) ctx.log(`${early.rowCount} months from before a class began left out: its ticker belonged to another fund then`);
    // the first month with any return is the floor for "years since inception" when no inception date is on file
    await ctx.db.query(FIRST_RETURN_MONTH_SQL);
    ctx.log(`${todo.length} of ${targets.length} funds to ask for, ${n.asked} asked; ${n.flagged} months differ from the SEC filing by more than ${ctx.settings.data.returnCrossCheckTolerancePct} point (both are kept, scoring picks one)`);
    const failure = vendorLoadFailure({ configured: true, tried: n.asked, errors: n.errors, maxErrorPct: ctx.settings.data.vendorMaxErrorPct, minErrors: ctx.settings.data.vendorMinErrors, job: 'vendor-returns', of: 'tried' });
    if (failure) throw new Error(failure);
    const counts = { tickers: targets.length, asked: n.asked, left_for_later: left, errors: n.errors, daily_prices: n.prices, monthly_returns: n.months, cross_checks: n.checks, flagged: n.flagged, vendor_months_dropped: glitches.rowCount ?? 0 };
    return reached ? withPartial(counts, limitNote(reached, left, new Date(), localTimeZone()), reached.resumesAt) : counts;
  },
};

async function recordLoad(db: Queryable, t: PriceTarget, today: string, status: 'ok' | 'none' | 'error', months: number | null, latest: string | null, note: string | null): Promise<void> {
  await query(
    `INSERT INTO vendor_loads (ticker, class_id, last_loaded, status, months, note, latest_month) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (ticker) DO UPDATE SET class_id = COALESCE(EXCLUDED.class_id, vendor_loads.class_id), last_loaded = EXCLUDED.last_loaded, status = EXCLUDED.status, months = COALESCE(EXCLUDED.months, vendor_loads.months), note = EXCLUDED.note,
       latest_month = GREATEST(EXCLUDED.latest_month, vendor_loads.latest_month), updated_at = now()`, [t.ticker, t.class_id, today, status, months, note, latest], db);
}
