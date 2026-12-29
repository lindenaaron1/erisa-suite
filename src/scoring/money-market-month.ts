import { query, type Queryable } from '../db/pool.js';

/** The share of the best month's scored classes a month needs before a whole-group view reads it. */
export const MONEY_MARKET_FULL_MONTH_SHARE = 0.8;

/**
 * Pure: of (month, scored classes) pairs, the newest month with at least the share of the best count; null for none.
 */
export function fullMonthOf(rows: Array<{ m: string; n: number }>, share = MONEY_MARKET_FULL_MONTH_SHARE): string | null {
  const best = Math.max(0, ...rows.map((r) => r.n));
  if (best === 0) return null;
  return [...rows].sort((a, b) => (a.m < b.m ? 1 : a.m > b.m ? -1 : 0)).find((r) => r.n >= best * share)?.m ?? null;
}

/**
 * The latest full money market month up to `upTo` (a month's first day), or up to the newest scored money market month
 * when `upTo` is null; looked at over the twelve months before it. Null when the group has no scores.
 */
export async function moneyMarketFullMonth(db: Queryable, upTo: string | null): Promise<string | null> {
  const rows = await query<{ m: string; n: number }>(
    `WITH top AS (SELECT COALESCE($1::date, (SELECT MAX(as_of) FROM fund_scores WHERE group_code = 'MONEY_MARKET' AND scored)) AS d)
     SELECT fs.as_of::text AS m, COUNT(*)::int AS n FROM fund_scores fs, top
      WHERE fs.group_code = 'MONEY_MARKET' AND fs.scored AND fs.as_of <= top.d AND fs.as_of > (top.d - interval '12 months')::date
      GROUP BY fs.as_of`, [upTo], db);
  return fullMonthOf(rows.map((r) => ({ m: r.m, n: Number(r.n) })));
}
