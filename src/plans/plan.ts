// The person's own plan: one plan, its funds with the dates they joined and left, and its notes.
import { fundName } from '../funds/fund-name.js';
import { PROGRAM_NAME } from '../config/names.js';
import { Refusal } from '../config/refusal.js';
import { query, one, type Queryable } from '../db/pool.js';
import { isRealDate, localDate } from '../engine/business-days.js';
import { dayWords } from '../engine/date-words.js';
import type { FundType } from '../engine/tickers.js';
import { decorate, refreshPlanTypes, resolveClass } from './fund-refs.js';

export type PlanRole = 'core' | 'target-date' | 'other';
/** `earlier`: the times it was in the plan before, oldest first. `decisions`: how many decisions and notes the person wrote about it on the watch list and in score reviews. */
export interface PlanFund { classId: string; ticker: string | null; name: string; peerGroup: string | null; from: string | null; to: string | null; role: PlanRole; note: string | null; earlier: Array<{ from: string | null; to: string }>; decisions: number }
/** `today`: the day the program counts as today, by the clock and time zone of the computer it runs on (or of the TZ setting). A fund belongs to the plan from its first day on and no longer on the day it left. */
export interface Plan { id: number; name: string; notes: string | null; today: string; funds: PlanFund[] }

/** Pure: a fund's part in the plan: target-date funds, cash (money market and stable value), and everything else. */
export function roleOf(type: FundType): PlanRole {
  return type === 'target_date' ? 'target-date' : type === 'cash' ? 'other' : 'core';
}

/** SQL: whether plan_funds `alias` belongs to the plan on the date in `param`, now or in an earlier time. */
export function inPlanSql(alias: string, param: string): string {
  const on = (x: string) => `(${x}.from_date IS NULL OR ${x}.from_date <= ${param}::date) AND (${x}.to_date IS NULL OR ${x}.to_date > ${param}::date)`;
  return `((${on(alias)}) OR EXISTS (SELECT 1 FROM plan_fund_periods pfe WHERE pfe.plan_fund_id = ${alias}.id AND ${on('pfe')}))`;
}

/** SQL: how many decisions and notes the person wrote about plan_funds `pf`. What the program wrote itself doesn't count. */
const WRITTEN_SQL = `((SELECT COUNT(*) FROM watchlist w JOIN watchlist_notes n ON n.watchlist_id = w.id WHERE w.plan_fund_id = pf.id AND n.author IS DISTINCT FROM '${PROGRAM_NAME}')
  + (SELECT COUNT(*) FROM score_reviews r WHERE r.plan_fund_id = pf.id AND r.status = 'decided'))::int`;

export async function getPlan(db: Queryable): Promise<Plan> {
  await refreshPlanTypes(db);
  const p = await one<{ id: number; name: string; notes: string | null }>('SELECT id, name, notes FROM plan', [], db);
  if (!p) throw new Error('The plan is missing in the database.');
  const funds = await query<{ class_id: string; ticker: string | null; name: string | null; peer_group: string | null; from_date: string | null; to_date: string | null; fund_type: FundType; note: string | null; earlier: PlanFund['earlier']; decisions: number }>(
    `SELECT pf.class_id, sc.ticker, f.name, g.name AS peer_group, pf.from_date::text, pf.to_date::text, pf.fund_type, pf.note, ${WRITTEN_SQL} AS decisions,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('from', e.from_date, 'to', e.to_date) ORDER BY e.to_date, e.id) FROM plan_fund_periods e WHERE e.plan_fund_id = pf.id), '[]'::jsonb) AS earlier
     FROM plan_funds pf LEFT JOIN share_classes sc ON sc.class_id = pf.class_id LEFT JOIN funds f ON f.series_id = pf.series_id LEFT JOIN peer_groups g ON g.code = f.peer_group_code
     ORDER BY (pf.to_date IS NOT NULL AND pf.to_date <= CURRENT_DATE), CASE pf.fund_type WHEN 'target_date' THEN 1 WHEN 'cash' THEN 2 ELSE 0 END, pf.suite, pf.vintage, f.name, pf.id`, [], db);
  return { ...p, today: localDate(), funds: funds.map((f) => ({ classId: f.class_id, ticker: f.ticker, name: fundName(f.name, f.ticker, f.class_id), peerGroup: f.peer_group, from: f.from_date, to: f.to_date, role: roleOf(f.fund_type), note: f.note, earlier: f.earlier, decisions: f.decisions })) };
}

const text = (v: unknown, what: string, max: number): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new Refusal(`${what} must be text.`);
  if (v.length > max) throw new Refusal(`${what} is too long (${max.toLocaleString('en-US')} characters at most).`);
  return v.trim() || null;
};

const day = (v: unknown, what: string): string | null => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !isRealDate(v)) throw new Refusal(`${what} is not a date.`);
  return v;
};

export async function savePlan(db: Queryable, body: { name?: unknown; notes?: unknown }): Promise<Plan> {
  const name = body.name === undefined ? undefined : text(body.name, 'The name', 120);
  if (name === null) throw new Refusal('Give the plan a name.');
  const notes = body.notes === undefined ? undefined : text(body.notes, 'The notes', 10_000);
  await query('UPDATE plan SET name = CASE WHEN $1 THEN $2 ELSE name END, notes = CASE WHEN $3 THEN $4 ELSE notes END, updated_at = now()', [name !== undefined, name ?? null, notes !== undefined, notes ?? null], db);
  return getPlan(db);
}

/** Adds a fund, or brings back one that had left: the time it was in the plan before stays on file. */
export async function addPlanFund(db: Queryable, body: { classId?: unknown; ticker?: unknown; from?: unknown; note?: unknown }): Promise<Plan> {
  const ref = typeof body.classId === 'string' && body.classId.trim() ? { class_id: body.classId.trim() } : typeof body.ticker === 'string' && body.ticker.trim() ? { ticker: body.ticker } : null;
  if (!ref) throw new Refusal('Say which fund to add: its ticker, or pick it from the search.');
  const from = day(body.from, 'The date') ?? localDate();
  const note = text(body.note, 'The note', 2_000);
  const c = await resolveClass(db, ref);
  if (!c) throw new Refusal(ref.ticker ? `No fund with the ticker ${ref.ticker.trim().toUpperCase()} was found. Check it, or add the fund by hand on the page Manual funds.` : 'This fund was not found.', 404);
  const f = decorate(c);
  const have = await one<{ open: boolean }>('SELECT (to_date IS NULL OR to_date > CURRENT_DATE) AS open FROM plan_funds WHERE class_id = $1', [f.class_id], db);
  if (have?.open) throw new Refusal(`${f.ticker ?? f.name ?? 'This fund'} is already in your plan.`, 409);
  // The time a fund was in the plan before is kept. One that comes back on the day it left, or with a day before that, was never away; its first day stays behind the time before that one.
  await query(
    `WITH before AS (INSERT INTO plan_fund_periods (plan_fund_id, from_date, to_date) SELECT id, from_date, to_date FROM plan_funds WHERE class_id = $1 AND to_date < $6::date)
     INSERT INTO plan_funds (class_id, series_id, fund_type, suite, vintage, from_date, note) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (class_id) DO UPDATE SET from_date = CASE WHEN plan_funds.to_date < EXCLUDED.from_date THEN EXCLUDED.from_date WHEN plan_funds.from_date IS NULL THEN NULL WHEN EXISTS (SELECT 1 FROM plan_fund_periods e WHERE e.plan_fund_id = plan_funds.id AND e.to_date >= EXCLUDED.from_date) THEN plan_funds.from_date ELSE LEAST(plan_funds.from_date, EXCLUDED.from_date) END, to_date = NULL, fund_type = EXCLUDED.fund_type, suite = EXCLUDED.suite, vintage = EXCLUDED.vintage, note = COALESCE(EXCLUDED.note, plan_funds.note)`,
    [f.class_id, f.series_id, f.fund_type, f.suite, f.vintage, from, note], db);
  return getPlan(db);
}

export async function changePlanFund(db: Queryable, classId: string, body: { from?: unknown; to?: unknown; note?: unknown }): Promise<Plan> {
  const old = await one<{ from_date: string | null; to_date: string | null }>('SELECT from_date::text, to_date::text FROM plan_funds WHERE class_id = $1', [classId], db);
  if (!old) throw new Refusal('This fund is not in your plan.', 404);
  const from = body.from === undefined ? old.from_date : day(body.from, 'The first date');
  const to = body.to === undefined ? old.to_date : day(body.to, 'The last date');
  if (from && to && to < from) throw new Refusal('The fund cannot leave the plan before it joined.');
  const before = (await one<{ to_date: string | null }>('SELECT MAX(e.to_date)::text AS to_date FROM plan_fund_periods e JOIN plan_funds pf ON pf.id = e.plan_fund_id WHERE pf.class_id = $1', [classId], db))?.to_date;
  if (body.from !== undefined && before && (!from || from <= before)) throw new Refusal(`This fund was in your plan before, until ${dayWords(before)}. Its new first day must be after that.`);
  const note = body.note === undefined ? undefined : text(body.note, 'The note', 2_000);
  await query('UPDATE plan_funds SET from_date = $2, to_date = $3, note = CASE WHEN $4 THEN $5 ELSE note END WHERE class_id = $1', [classId, from, to, note !== undefined, note ?? null], db);
  return getPlan(db);
}

/**
 * Takes a fund out as if it had never been in the plan, with its results. To keep them, set the date it left instead.
 * A fund the person wrote decisions about can't be taken out: they are the record of why it stayed or left.
 */
export async function deletePlanFund(db: Queryable, classId: string): Promise<Plan> {
  const written = await one<{ decisions: number }>(`SELECT ${WRITTEN_SQL} AS decisions FROM plan_funds pf WHERE pf.class_id = $1`, [classId], db);
  if (written?.decisions) throw new Refusal('You wrote decisions or notes about this fund, and they are the record of your plan. Set the day it left the plan instead. Everything about it stays then.', 409);
  const r = await db.query('DELETE FROM plan_funds WHERE class_id = $1', [classId]);
  if (!r.rowCount) throw new Refusal('This fund is not in your plan.', 404);
  return getPlan(db);
}

/** At the start: there is always one plan. */
export async function ensurePlan(db: Queryable): Promise<void> {
  await query(`INSERT INTO plan (name) SELECT 'My plan' WHERE NOT EXISTS (SELECT 1 FROM plan)`, [], db);
}
