// A backup holds what the person typed or decided: the plan, lists, the watch list, funds entered by hand, notes and
// settings. It leaves out what the program can load again, the Tiingo key, and the name and e-mail for the SEC.
import { z } from 'zod';
import { OUTCOMES } from '../alerts/outcomes.js';
import { PROGRAM_ID, PROGRAM_NAME, PROGRAM_VERSION } from '../config/names.js';
import { Refusal } from '../config/refusal.js';
import { buildSettings, listSettingPaths } from '../config/settings.js';
import { settingRangeProblem } from '../config/setting-ranges.js';
import { setPath } from '../config/settings-store.js';
import { query, withTransaction, type Queryable } from '../db/pool.js';
import { applyIndexChoices } from '../funds/index-choice.js';
import { manualIds, putManualFund } from '../manual/manual-funds.js';
import { readFromZip, zipOne } from './zip.js';

export const BACKUP_FORMAT = 1;
export const BACKUP_FILE = 'backup.json';
/** What the file may hold when it is unpacked: many times what a large plan with years of notes needs, and little enough to be read in memory. */
export const MAX_BYTES = 20 * 1024 * 1024;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const moment = z.string().max(40);
const text = z.string().max(100_000);
const fundType = z.enum(['active', 'index', 'cash', 'target_date']);
const fund = z.object({ class_id: z.string().min(1).max(40), series_id: z.string().min(1).max(40) });

const Backup = z.object({
  app: z.literal(PROGRAM_ID), format: z.literal(BACKUP_FORMAT), version: z.string(), madeAt: z.string(),
  plan: z.object({ name: z.string().min(1).max(120), notes: text.nullable(), funds: z.array(fund.extend({ fund_type: fundType, suite: text.nullable(), vintage: z.number().int().nullable(), from_date: day.nullable(), to_date: day.nullable(), note: text.nullable(), earlier: z.array(z.object({ from_date: day.nullable(), to_date: day })).default([]) })) }),
  lists: z.array(z.object({
    name: z.string().min(1).max(200), purpose: text.nullable(), description: text.nullable(), monitored: z.boolean(), created_at: moment, updated_at: moment,
    items: z.array(fund.extend({ ticker: z.string().max(20).nullable(), fund_type: fundType.nullable(), note: text.nullable(), added_at: moment })),
  })),
  watchlist: z.object({
    entries: z.array(fund.extend({
      opened_at: moment, opened_quarter: day, reason_opened: text, status: z.enum(['watch', 'retained', 'replaced', 'removed', 'withdrawn']), closed_at: moment.nullable(), closed_quarter: day.nullable(), closed_reason: text.nullable(),
      notes: z.array(z.object({ created_at: moment, quarter_end: day, decision: z.string().max(40), note: text, author: text.nullable(), replacement_class_id: z.string().max(40).nullable() })),
    })),
    funds: z.array(fund.extend({ enabled: z.boolean(), note: text.nullable() })),
  }),
  manualFunds: z.array(z.object({ id: z.number().int().positive(), series_id: z.string().max(40), class_id: z.string().max(40), input: z.record(z.string(), z.unknown()) }).refine((m) => { const own = manualIds(m.id); return m.series_id === own.series_id && m.class_id === own.class_id; })),
  notes: z.object({
    scoreReviews: z.array(fund.extend({ quarter_end: day, score: z.number(), score_limit: z.number(), status: z.string().max(20), decision: z.string().max(40).nullable(), decision_note: text.nullable(), decided_at: moment.nullable(), decided_by: text.nullable() })),
    alerts: z.array(z.object({
      alert_date: day, kind: z.string().max(60), severity: z.enum(['urgent', 'review']), series_id: z.string().max(40).nullable(), class_id: z.string().max(40).nullable(), ticker: z.string().max(20).nullable(), fund_name: text.nullable(), title: text, detail: text.nullable(), likely_event: text.nullable(),
      evidence: z.unknown(), dedupe_key: z.string().max(400), closed_at: moment.nullable(), outcome: z.enum(OUTCOMES).nullable(), note: text.nullable(), created_at: moment,
    })).optional(),
    indexes: z.array(z.object({ series_id: z.string().max(40), index_name: z.string().max(300), proxy_ticker: z.string().max(20).nullable(), note: text.nullable(), set_at: moment })),
    platforms: z.array(z.object({ series_id: z.string().max(40), platform: z.string().min(1).max(120), available: z.boolean().nullable(), class_id: z.string().max(40).nullable(), note: text.nullable(), updated_at: moment })).default([]),
    peerGroups: z.array(z.object({ series_id: z.string().max(40), group_code: z.string().max(60), reason: text, active: z.boolean(), created_at: moment })),
  }),
  settings: z.object({
    values: z.array(z.object({ key: z.string().max(200), value: z.unknown(), note: text.nullable() })),
    searches: z.array(z.object({ name: z.string().max(120), description: text.nullable(), filters: z.record(z.string(), z.unknown()), sort_key: z.string().nullable(), sort_dir: z.string().nullable() })),
  }),
});
export type BackupContent = z.infer<typeof Backup>;

const FUND = 'class_id, series_id';

export async function gatherBackup(db: Queryable, now = new Date()): Promise<BackupContent> {
  const all = <T>(sql: string) => query(sql, [], db) as unknown as Promise<T[]>;
  const plan = (await all<{ name: string; notes: string | null }>('SELECT name, notes FROM plan'))[0]!;
  type L = BackupContent['lists'][number] & { id: number };
  const lists = await all<L>('SELECT id, name, purpose, description, monitored, created_at::text, updated_at::text FROM fund_lists WHERE archived_at IS NULL ORDER BY id');
  const items = await all<L['items'][number] & { list_id: number }>(`SELECT list_id, ${FUND}, ticker, fund_type, note, added_at::text FROM fund_list_items ORDER BY id`);
  type W = BackupContent['watchlist']['entries'][number] & { id: number };
  const entries = await all<W>(`SELECT id, ${FUND}, opened_at::text, opened_quarter::text, reason_opened, status, closed_at::text, closed_quarter::text, closed_reason FROM watchlist ORDER BY id`);
  const notes = await all<W['notes'][number] & { watchlist_id: number }>('SELECT watchlist_id, created_at::text, quarter_end::text, decision, note, author, replacement_class_id FROM watchlist_notes ORDER BY id');
  const months = await all<{ class_id: string; month: string; ret: number }>(`SELECT class_id, month::text, ret FROM class_monthly_returns WHERE source = 'manual' ORDER BY class_id, month`);
  const manual = await all<Record<string, unknown> & { id: number; series_id: string; class_id: string }>(
    `SELECT id, series_id, class_id, vehicle, name, identifier, cusip, trustee, manager_firm, peer_group_code, fund_type, inception_date::text, net_expense_ratio, gross_expense_ratio, management_fee, other_fee, net_assets, net_assets_date::text, fact_sheet_date::text, fact_sheet_source,
            trailing_returns, calendar_returns, holdings_mix, managers, index_name, index_proxy_ticker, notes FROM manual_funds WHERE archived_at IS NULL ORDER BY id`);
  return {
    app: PROGRAM_ID, format: BACKUP_FORMAT, version: PROGRAM_VERSION, madeAt: now.toISOString(),
    plan: { ...plan, funds: await all(`SELECT ${FUND}, fund_type, suite, vintage, from_date::text, to_date::text, note,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('from_date', e.from_date, 'to_date', e.to_date) ORDER BY e.id) FROM plan_fund_periods e WHERE e.plan_fund_id = plan_funds.id), '[]'::jsonb) AS earlier FROM plan_funds ORDER BY id`) },
    lists: lists.map(({ id, ...l }) => ({ ...l, items: items.filter((i) => i.list_id === id).map(({ list_id: _l, ...i }) => i) })),
    watchlist: { entries: entries.map(({ id, ...w }) => ({ ...w, notes: notes.filter((n) => n.watchlist_id === id).map(({ watchlist_id: _w, ...n }) => n) })), funds: await all(`SELECT ${FUND}, enabled, note FROM fund_watch ORDER BY class_id`) },
    manualFunds: manual.map(({ id, series_id, class_id, ...input }) => ({ id, series_id, class_id, input: { ...input, monthly_returns: months.filter((m) => m.class_id === class_id).map(({ month, ret }) => ({ month, ret })) } })),
    notes: {
      scoreReviews: await all(`SELECT ${FUND}, quarter_end::text, score, score_limit, status, decision, decision_note, decided_at::text, decided_by FROM score_reviews ORDER BY id`),
      // the closed ones hold what the person decided; the open ones are found again
      alerts: await all(`SELECT alert_date::text, kind, severity, ${FUND}, ticker, fund_name, title, detail, likely_event, evidence, dedupe_key, closed_at::text, outcome, note, created_at::text FROM alerts WHERE status = 'closed' ORDER BY id`),
      indexes: await all('SELECT series_id, index_name, proxy_ticker, note, set_at::text FROM fund_index_choices ORDER BY series_id'),
      platforms: await all('SELECT series_id, platform, available, class_id, note, updated_at::text FROM platform_availability ORDER BY series_id, platform'),
      // the group of a fund entered by hand comes back with that fund
      peerGroups: await all('SELECT series_id, group_code, reason, active, created_at::text FROM peer_overrides o WHERE NOT EXISTS (SELECT 1 FROM manual_funds m WHERE m.series_id = o.series_id) ORDER BY series_id'),
    },
    settings: { values: await all('SELECT key, value, note FROM settings ORDER BY key'), searches: await all('SELECT name, description, filters, sort_key, sort_dir FROM saved_screens ORDER BY id') },
  };
}

export async function makeBackup(db: Queryable, now = new Date()): Promise<Buffer> {
  return packBackup(await gatherBackup(db, now), now);
}

/** Pure: the file of a backup. One that could not be put back is not made. */
export function packBackup(content: BackupContent, now: Date): Buffer {
  const body = Buffer.from(JSON.stringify(content, null, 1), 'utf8');
  if (body.length > MAX_BYTES) throw new Refusal('The backup would be too large to be put back. Delete lists of funds you no longer need, then try again.', 413);
  return zipOne(BACKUP_FILE, body, now);
}

/** Reads and checks a backup file. What it says about itself is looked at first, so the answer fits the reason. */
export async function openBackup(file: Buffer): Promise<BackupContent> {
  const raw = await readFromZip(file, BACKUP_FILE, MAX_BYTES);
  let o: { app?: unknown; format?: unknown };
  try { o = JSON.parse(raw.toString('utf8')) as typeof o; } catch { throw new Refusal('This file is not a backup of ERISA Suite.'); }
  if (o === null || typeof o !== 'object' || o.app !== PROGRAM_ID) throw new Refusal(`This file is a backup of another program, not of ${PROGRAM_NAME}.`);
  if (typeof o.format === 'number' && o.format > BACKUP_FORMAT) throw new Refusal(`This backup was made by a newer version of ${PROGRAM_NAME}. Install that version first.`);
  const r = Backup.safeParse(o);
  if (!r.success) throw new Refusal('This backup is damaged. Nothing was changed.');
  return r.data;
}

/** Puts a backup in the place of what is there now: all of it, or nothing. */
export async function restoreBackup(backup: BackupContent): Promise<void> {
  try {
    await restoreChecked(backup);
  } catch (e) {
    // the database refused a row (the same fund twice, an entry without its fund): the transaction is undone
    const code = String((e as { code?: unknown }).code ?? '');
    if (/^22/.test(code)) throw new Refusal('This backup is damaged: it holds a date, a number or a sign that cannot be. Nothing was changed.');
    if (/^23/.test(code)) throw new Refusal('This backup is damaged: it names something twice, or two of its parts do not fit together. Nothing was changed.');
    throw e;
  }
}

async function restoreChecked(backup: BackupContent): Promise<void> {
  // settings of a program with other settings are left out; the rest must fit together
  const known = new Set(listSettingPaths().map((s) => s.path));
  const values = backup.settings.values.filter((v) => known.has(v.key));
  const trial: Record<string, unknown> = {};
  for (const v of values) setPath(trial, v.key, v.value);
  if (values.some((v) => settingRangeProblem(v.key, v.value) !== null)) throw new Refusal('The settings in this backup are not valid. Nothing was changed.');
  try { buildSettings(trial); } catch { throw new Refusal('The settings in this backup are not valid. Nothing was changed.'); }

  await withTransaction(async (tx) => {
    const run = (sql: string, params: unknown[] = []) => tx.query(sql, params);
    const idAfter = async (sql: string, params: unknown[]) => (await query<{ id: number }>(sql, params, tx))[0]!.id;

    await run('DELETE FROM plan_funds'); // with its results, watch list and reviews
    await run('DELETE FROM fund_lists');
    await run('DELETE FROM fund_watch');
    await run('DELETE FROM saved_screens');
    await run('DELETE FROM fund_index_choices');
    await run('DELETE FROM platform_availability');
    await run('DELETE FROM peer_overrides');
    if (backup.notes.alerts) await run(`DELETE FROM alerts WHERE status = 'closed'`);
    await run('DELETE FROM settings');
    await run(`DELETE FROM class_monthly_returns WHERE source = 'manual'`);
    await run('DELETE FROM share_classes WHERE series_id IN (SELECT series_id FROM funds WHERE is_manual)');
    await run('DELETE FROM funds WHERE is_manual'); // and what hangs on them
    await run('DELETE FROM manual_funds');

    for (const m of backup.manualFunds) await putManualFund(tx, m, m.input);
    if (backup.manualFunds.length) await run(`SELECT setval('manual_funds_id_seq', GREATEST((SELECT MAX(id) FROM manual_funds), (SELECT last_value FROM manual_funds_id_seq)))`);

    const { plan } = backup;
    await run('UPDATE plan SET name = $1, notes = $2, updated_at = now()', [plan.name, plan.notes]);
    const planFund = new Map<string, number>();
    for (const f of plan.funds) planFund.set(f.class_id, await idAfter('INSERT INTO plan_funds (class_id, series_id, fund_type, suite, vintage, from_date, to_date, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id', [f.class_id, f.series_id, f.fund_type, f.suite, f.vintage, f.from_date, f.to_date, f.note]));
    for (const f of plan.funds) for (const e of f.earlier) await run('INSERT INTO plan_fund_periods (plan_fund_id, from_date, to_date) VALUES ($1, $2, $3)', [planFund.get(f.class_id), e.from_date, e.to_date]);
    const held = (classId: string) => { const id = planFund.get(classId); if (!id) throw new Refusal('This backup is damaged: a watch list entry names a fund that is not in the plan. Nothing was changed.'); return id; };

    for (const l of backup.lists) {
      const id = await idAfter('INSERT INTO fund_lists (name, purpose, description, monitored, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [l.name, l.purpose, l.description, l.monitored, l.created_at, l.updated_at]);
      for (const i of l.items) await run('INSERT INTO fund_list_items (list_id, class_id, series_id, ticker, fund_type, note, added_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, i.class_id, i.series_id, i.ticker, i.fund_type, i.note, i.added_at]);
    }
    for (const w of backup.watchlist.entries) {
      const id = await idAfter('INSERT INTO watchlist (plan_fund_id, class_id, series_id, opened_at, opened_quarter, reason_opened, status, closed_at, closed_quarter, closed_reason) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id',
        [held(w.class_id), w.class_id, w.series_id, w.opened_at, w.opened_quarter, w.reason_opened, w.status, w.closed_at, w.closed_quarter, w.closed_reason]);
      for (const n of w.notes) await run('INSERT INTO watchlist_notes (watchlist_id, created_at, quarter_end, decision, note, author, replacement_class_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, n.created_at, n.quarter_end, n.decision, n.note, n.author, n.replacement_class_id]);
    }
    for (const f of backup.watchlist.funds) await run('INSERT INTO fund_watch (class_id, series_id, enabled, note) VALUES ($1, $2, $3, $4)', [f.class_id, f.series_id, f.enabled, f.note]);
    for (const r of backup.notes.scoreReviews) await run('INSERT INTO score_reviews (plan_fund_id, class_id, series_id, quarter_end, score, score_limit, status, decision, decision_note, decided_at, decided_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [held(r.class_id), r.class_id, r.series_id, r.quarter_end, r.score, r.score_limit, r.status, r.decision, r.decision_note, r.decided_at, r.decided_by]);
    for (const a of backup.notes.alerts ?? []) {
      await run(
        `INSERT INTO alerts (alert_date, kind, severity, series_id, class_id, ticker, fund_name, title, detail, likely_event, evidence, dedupe_key, status, closed_at, outcome, note, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'closed', $13, $14, $15, $16)
         ON CONFLICT (dedupe_key) DO UPDATE SET status = 'closed', closed_at = EXCLUDED.closed_at, outcome = EXCLUDED.outcome, note = EXCLUDED.note`,
        [a.alert_date, a.kind, a.severity, a.series_id, a.class_id, a.ticker, a.fund_name, a.title, a.detail, a.likely_event, a.evidence == null ? null : JSON.stringify(a.evidence), a.dedupe_key, a.closed_at, a.outcome, a.note, a.created_at]);
    }
    for (const c of backup.notes.indexes) await run('INSERT INTO fund_index_choices (series_id, index_name, proxy_ticker, note, set_at) VALUES ($1, $2, $3, $4, $5)', [c.series_id, c.index_name, c.proxy_ticker, c.note, c.set_at]);
    await applyIndexChoices(tx);
    for (const a of backup.notes.platforms) await run('INSERT INTO platform_availability (series_id, platform, available, class_id, note, updated_at) VALUES ($1, $2, $3, $4, $5, $6)', [a.series_id, a.platform, a.available, a.class_id, a.note, a.updated_at]);
    for (const o of backup.notes.peerGroups) await run('INSERT INTO peer_overrides (series_id, group_code, reason, active, created_at) VALUES ($1, $2, $3, $4, $5)', [o.series_id, o.group_code, o.reason, o.active, o.created_at]);
    for (const v of values) await run('INSERT INTO settings (key, value, note) VALUES ($1, $2, $3)', [v.key, JSON.stringify(v.value), v.note]);
    for (const s of backup.settings.searches) await run('INSERT INTO saved_screens (name, description, filters, sort_key, sort_dir) VALUES ($1, $2, $3, $4, $5)', [s.name, s.description, JSON.stringify(s.filters), s.sort_key, s.sort_dir]);
  });
}
