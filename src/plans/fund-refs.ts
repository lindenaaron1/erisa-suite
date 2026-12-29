// Finding funds by what a person typed or pasted, and where a fund is held.
import { tickerClassOrder } from '../data/ticker-class.js';
import { query, type Queryable } from '../db/pool.js';
import { parseVintage } from '../engine/classify.js';
import { inferFundType, suiteNameOf, type FundType, type ParsedToken } from '../engine/tickers.js';

export interface ClassRef {
  class_id: string; series_id: string; ticker: string | null; name: string | null; class_name: string | null;
  is_target_date: boolean | null; is_money_market: boolean | null; is_index: boolean | null; is_manual: boolean; vehicle: string | null;
  manual_fund_type: string | null; index_tracked: string | null; index_proxy_ticker: string | null; peer_group_code: string | null; status: string;
}

const CLASS_SELECT = `SELECT sc.class_id, sc.series_id, sc.ticker, f.name, sc.class_name, f.is_target_date, f.is_money_market, f.is_index, f.is_manual, f.vehicle, mf.fund_type AS manual_fund_type, f.index_tracked, f.index_proxy_ticker, f.peer_group_code, f.status
  FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id LEFT JOIN manual_funds mf ON mf.class_id = sc.class_id`;

/** A share class by its ID or its ticker; among several with one ticker, the fund still active comes first. */
export async function resolveClass(db: Queryable, ref: { class_id?: string | null; ticker?: string | null }): Promise<ClassRef | null> {
  if (ref.class_id) return (await query<ClassRef>(`${CLASS_SELECT} WHERE sc.class_id = $1`, [ref.class_id], db))[0] ?? null;
  if (ref.ticker) return (await query<ClassRef>(`${CLASS_SELECT} WHERE sc.ticker = $1 ORDER BY ${tickerClassOrder()} LIMIT 1`, [ref.ticker.trim().toUpperCase()], db))[0] ?? null;
  return null;
}

export interface ResolvedFund extends ClassRef { token: string; fund_type: FundType; suite: string | null; vintage: number | null }

/** Pasted tickers, class IDs and series IDs as share classes; what matches nothing is returned as written. */
export async function resolveTokens(db: Queryable, tokens: ParsedToken[]): Promise<{ matched: ResolvedFund[]; unmatched: string[] }> {
  const matched: ResolvedFund[] = [];
  const unmatched: string[] = [];
  const seen = new Set<string>();
  for (const t of tokens) {
    let c: ClassRef | null = null;
    if (t.kind === 'class') c = await resolveClass(db, { class_id: t.token });
    else if (t.kind === 'series') c = (await query<ClassRef>(`${CLASS_SELECT} WHERE sc.series_id = $1 ORDER BY (sc.ticker IS NOT NULL) DESC, sc.net_expense_ratio ASC NULLS LAST, sc.class_id LIMIT 1`, [t.token], db))[0] ?? null;
    else c = await resolveClass(db, { ticker: t.token });
    if (!c) { unmatched.push(t.token); continue; }
    if (seen.has(c.class_id)) continue;
    seen.add(c.class_id);
    matched.push(decorate(c, t.token));
  }
  return { matched, unmatched };
}

export function decorate(c: ClassRef, token = c.ticker ?? c.class_id): ResolvedFund {
  const fund_type = inferFundType(c);
  const targetDate = fund_type === 'target_date';
  return { ...c, token, fund_type, suite: targetDate ? suiteNameOf(c.name) : null, vintage: targetDate ? parseVintage(c.name) : null };
}

/**
 * Writes the type, series and year of each fund of the plan as its facts say them now. They are stored when a fund is
 * added, and facts come later: a fund added early in the first load has no name and no marks yet, a yearly report can
 * change its marks, and a person can correct a fund entered by hand.
 */
export async function refreshPlanTypes(db: Queryable): Promise<void> {
  const rows = await query<ClassRef & { stored_type: FundType; stored_suite: string | null; stored_vintage: number | null }>(
    `SELECT c.*, pf.fund_type AS stored_type, pf.suite AS stored_suite, pf.vintage AS stored_vintage FROM (${CLASS_SELECT}) c JOIN plan_funds pf ON pf.class_id = c.class_id`, [], db);
  for (const r of rows) {
    const now = decorate(r);
    if (now.fund_type === r.stored_type && now.suite === r.stored_suite && now.vintage === r.stored_vintage) continue;
    await query('UPDATE plan_funds SET fund_type = $2, suite = $3, vintage = $4 WHERE class_id = $1', [r.class_id, now.fund_type, now.suite, now.vintage], db);
  }
}

export interface Holder { kind: 'plan' | 'list'; id: number; name: string; row_id: number; class_id: string; ticker: string | null; same_class: boolean }

/** Where a fund is held now: the plan and the saved lists, with any share class of it. */
export async function holdersOf(db: Queryable, seriesIds: string[], classIds: string[] = []): Promise<Holder[]> {
  if (!seriesIds.length) return [];
  return query<Holder>(
    `SELECT 'plan' AS kind, p.id, p.name, pf.id AS row_id, pf.class_id, sc.ticker, pf.class_id = ANY($2) AS same_class
       FROM plan_funds pf CROSS JOIN plan p JOIN share_classes sc ON sc.class_id = pf.class_id
      WHERE pf.series_id = ANY($1) AND (pf.to_date IS NULL OR pf.to_date > CURRENT_DATE)
     UNION ALL
     SELECT 'list', l.id, l.name, i.id, i.class_id, i.ticker, i.class_id = ANY($2)
       FROM fund_list_items i JOIN fund_lists l ON l.id = i.list_id WHERE i.series_id = ANY($1) AND l.archived_at IS NULL
     ORDER BY 1 DESC, 3, 4`, [seriesIds, classIds], db);
}
