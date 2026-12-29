// The money market group's monthly scores while the month's Form N-MFP filings arrive. Money market funds file their
// monthly reports within five business days of month end, a few on the first or second day and most on the fourth or
// fifth.
import { query } from '../db/pool.js';
import type { JobContext } from '../jobs/types.js';
import { scoreMonth, rollups } from './score-job.js';
import { localDate, moneyMarketWindowEnd } from '../engine/business-days.js';

/**
 * At least this many scored funds outside the money market group show that the rest of the universe has been scored for
 * the month.
 */
export const UNIVERSE_SCORED_MIN = 1000;

/**
 * Pure: whether the group is scored again for a month: when filings arrived since it was last scored. After the filing
 * window that also needs the rest of the universe to be scored for the month, and it happens once: a month scored
 * after its window is final, and filings that come later change nothing.
 */
export function moneyMarketRescored(o: { today: string; windowEnd: string; newFilings: number; universeScored: boolean; scoredAfterWindow: boolean }): boolean {
  return o.newFilings > 0 && (o.today <= o.windowEnd || (o.universeScored && !o.scoredAfterWindow));
}

/** Whether the money market group's last scoring of the month was after the last day of the filing window. */
export async function scoredAfterWindow(ctx: JobContext, month: string, windowEnd: string): Promise<boolean> {
  const at = (await query<{ at: Date | null }>(
    `SELECT MAX(r.finished_at) AS at FROM fund_scores s JOIN score_runs r ON r.id = s.run_id WHERE s.as_of = $1::date AND s.group_code = 'MONEY_MARKET' AND r.finished_at IS NOT NULL`, [month], ctx.db))[0]?.at ?? null;
  return at !== null && localDate(new Date(at)) > windowEnd;
}

/**
 * The money market months the daily job looks at: those with filings on file, from three months back to the last
 * completed month.
 */
export async function recentMonths(ctx: JobContext, today: string): Promise<string[]> {
  return (await query<{ m: string }>(
    `SELECT DISTINCT n.month::text AS m FROM nmfp_class_months n
     WHERE n.month >= (date_trunc('month', $1::date) - interval '3 months')::date AND n.month < date_trunc('month', $1::date)::date
     ORDER BY 1`, [today], ctx.db)).map((r) => r.m);
}

/**
 * Filings (share class rows) for the month that arrived after the money market group was last scored for it; all of them
 * when it never was.
 */
export async function newFilingsSinceScored(ctx: JobContext, month: string): Promise<number> {
  return (await query<{ n: number }>(
    `WITH last AS (
       SELECT MAX(r.finished_at) AS at FROM fund_scores s JOIN score_runs r ON r.id = s.run_id
       WHERE s.as_of = $1::date AND s.group_code = 'MONEY_MARKET' AND r.finished_at IS NOT NULL)
     SELECT COUNT(*)::int AS n FROM nmfp_class_months n
     JOIN share_classes sc ON sc.class_id = n.class_id JOIN funds f ON f.series_id = sc.series_id
     WHERE n.month = $1::date AND f.peer_group_code = 'MONEY_MARKET'
       AND n.loaded_at > COALESCE((SELECT at FROM last), '-infinity'::timestamptz)`, [month], ctx.db))[0]!.n;
}

export async function universeScored(ctx: JobContext, month: string): Promise<boolean> {
  const n = (await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM fund_scores WHERE as_of = $1::date AND scored AND group_code <> 'MONEY_MARKET'`, [month], ctx.db))[0]!.n;
  return n >= UNIVERSE_SCORED_MIN;
}

/** The daily step: scores the group again for the months whose filings are still arriving. */
export async function updateMoneyMarketMonths(ctx: JobContext, now: Date = new Date()): Promise<{ rescored: number; months: string[] }> {
  const today = localDate(now);
  const days = ctx.settings.scoring.moneyMarketRescoreBusinessDays;
  let rescored = 0;
  const months: string[] = [];
  for (const m of await recentMonths(ctx, today)) {
    const windowEnd = moneyMarketWindowEnd(m, days);
    const newFilings = await newFilingsSinceScored(ctx, m);
    if (!moneyMarketRescored({ today, windowEnd, newFilings, universeScored: await universeScored(ctx, m), scoredAfterWindow: await scoredAfterWindow(ctx, m, windowEnd) })) continue;
    const r = await scoreMonth(ctx, m, ['MONEY_MARKET'], true);
    await rollups(ctx, m);
    rescored += Number(r.scored ?? 0);
    months.push(m);
    ctx.log(`money market group scored again for ${m.slice(0, 7)}: ${newFilings} new filing rows, ${r.scored} share classes scored`);
  }
  return { rescored, months };
}
