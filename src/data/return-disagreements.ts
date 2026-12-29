import { query, type Queryable } from '../db/pool.js';

/**
 * Returns of one fund's share classes in one month may differ by this much beyond their expense difference (0.003 = 0.30
 * percentage points).
 */
export const SIBLING_GAP = 0.003;

/**
 * One row per fund and month, among months from $1 to $2, where the vendor's class returns are further apart than their
 * expenses explain by more than $3.
 */
const DISAGREE_SQL = `
  SELECT sc.series_id, r.month::text AS month,
         ((MAX(r.ret) - MIN(r.ret) - COALESCE((MAX(sc.net_expense_ratio) - MIN(sc.net_expense_ratio)) / 12, 0)) * 100)::float AS gap_pp,
         string_agg(COALESCE(sc.ticker, sc.class_id) || ' ' || to_char(r.ret * 100, 'FM990.00') || '%', ', ' ORDER BY r.ret) AS classes
  FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id JOIN funds f ON f.series_id = sc.series_id
  WHERE r.month >= $1::date AND r.month <= $2::date AND r.source = 'tiingo' AND r.extended_from IS NULL AND f.status = 'active'
  GROUP BY sc.series_id, r.month
  HAVING COUNT(*) >= 2 AND MAX(r.ret) - MIN(r.ret) - COALESCE((MAX(sc.net_expense_ratio) - MIN(sc.net_expense_ratio)) / 12, 0) > $3`;

export async function recordDisagreements(db: Queryable, fromMonth: string, toMonth: string): Promise<{ flagged: number; added: number; cleared: number }> {
  const added = await query<{ n: number }>(
    `WITH now_bad AS (${DISAGREE_SQL}),
     up AS (INSERT INTO return_disagreements (series_id, month, gap_pp, classes) SELECT series_id, month::date, gap_pp, classes FROM now_bad
            ON CONFLICT (series_id, month) DO UPDATE SET gap_pp = EXCLUDED.gap_pp, classes = EXCLUDED.classes, last_seen = now() RETURNING (xmax = 0) AS inserted)
     SELECT COUNT(*) FILTER (WHERE inserted)::int AS n FROM up`, [fromMonth, toMonth, SIBLING_GAP], db);
  const cleared = await query<{ n: number }>(
    `WITH now_bad AS (${DISAGREE_SQL}),
     gone AS (DELETE FROM return_disagreements d WHERE d.month >= $1::date AND d.month <= $2::date AND NOT EXISTS (SELECT 1 FROM now_bad b WHERE b.series_id = d.series_id AND b.month::date = d.month) RETURNING 1)
     SELECT COUNT(*)::int AS n FROM gone`, [fromMonth, toMonth, SIBLING_GAP], db);
  const flagged = (await query<{ n: number }>('SELECT COUNT(*)::int AS n FROM return_disagreements WHERE month >= $1::date AND month <= $2::date', [fromMonth, toMonth], db))[0]!.n;
  return { flagged, added: added[0]?.n ?? 0, cleared: cleared[0]?.n ?? 0 };
}

/**
 * For each share class, the months in which its fund is on the record: for those months the SEC figure outranks the
 * vendor's. Null class list = every class.
 */
export async function secFirstMonths(db: Queryable, classIds: string[] | null = null): Promise<Map<string, Set<string>>> {
  const rows = await query<{ class_id: string; month: string }>(
    `SELECT sc.class_id, d.month::text AS month FROM return_disagreements d JOIN share_classes sc ON sc.series_id = d.series_id WHERE ($1::text[] IS NULL OR sc.class_id = ANY($1))`, [classIds], db);
  const out = new Map<string, Set<string>>();
  for (const r of rows) { let s = out.get(r.class_id); if (!s) { s = new Set(); out.set(r.class_id, s); } s.add(r.month); }
  return out;
}
