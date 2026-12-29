// The person's own lists of funds, and the two lists the program makes: the best fund of each peer group and the best
// funds on well-known indexes.
import { launchDateSql } from '../../engine/universe-filters.js';
import { fundNameSql } from '../../funds/fund-name.js';
import { Refusal } from '../../config/refusal.js';
import { loadSettings } from '../../config/settings-store.js';
import { query } from '../../db/pool.js';
import { inferFundType, readTickerList } from '../../engine/tickers.js';
import { classVehicleSql } from '../../engine/vehicle.js';
import { buildWorkbook } from '../../export/xlsx.js';
import { latestBestFunds, rebuildBestFunds } from '../../lists/best-funds.js';
import { latestPopularIndex, rebuildPopularIndex } from '../../lists/popular-index.js';
import { popularIndexNoteOf, RULE_NOTE_COLUMNS, ruleNoteCells, type RuleTests } from '../../lists/rule-notes.js';
import { decorate, resolveClass, resolveTokens } from '../../plans/fund-refs.js';
import { lastCompletedQuarterEnd, screenQuarter } from '../../plans/screen-job.js';
import { b, idOf, p, sendFile, today, XLSX_TYPE, type RouteDeps } from '../deps.js';

export const ITEM_SQL = `
  SELECT i.id, i.list_id, i.class_id, i.series_id, COALESCE(sc.ticker, i.ticker) AS ticker, i.fund_type AS fund_type_override, i.note, i.added_at,
         ${fundNameSql({ id: 'i.class_id' })} AS name, sc.class_name, f.is_manual, ${classVehicleSql()} AS vehicle, f.is_index, f.is_target_date, f.is_money_market, f.status, f.peer_group_code, g.name AS group_name,
         sc.net_expense_ratio, sc.fee_12b1, sc.is_lowest_cost, f.latest_net_assets, ${launchDateSql(false)}::text AS inception_date,
         fs.score, fs.as_of::text AS score_as_of, (fs.measures->>'ret3y')::numeric AS ret3y,
         r.passed, r.flags, r.tests, r.quarter_end::text AS quarter_end, r.fund_type AS screened_as
  FROM fund_list_items i
  LEFT JOIN funds f ON f.series_id = i.series_id LEFT JOIN share_classes sc ON sc.class_id = i.class_id LEFT JOIN peer_groups g ON g.code = f.peer_group_code
  LEFT JOIN LATERAL (SELECT score, as_of, measures FROM fund_scores x WHERE x.class_id = i.class_id AND x.scored ORDER BY as_of DESC LIMIT 1) fs ON true
  LEFT JOIN LATERAL (SELECT passed, flags, tests, quarter_end, fund_type FROM screening_results x WHERE x.list_item_id = i.id ORDER BY x.quarter_end DESC, x.run_id DESC LIMIT 1) r ON true
  WHERE i.list_id = $1 ORDER BY f.name, i.id`;
const LIST_COLUMNS = 'id, name, purpose, description, monitored, created_at, updated_at';
const FUND_TYPES = ['active', 'index', 'cash', 'target_date'];

const optional = (v: unknown, what: string, max: number): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new Refusal(`${what} must be text.`);
  if (v.length > max) throw new Refusal(`${what} is too long (${max.toLocaleString('en-US')} characters at most).`);
  return v.trim();
};

export function registerListRoutes({ app, db, ctxOf, tasks }: RouteDeps): void {
  const listOf = async (raw: string | undefined) => {
    const l = (await query<{ id: number; name: string; purpose: string | null }>(`SELECT ${LIST_COLUMNS} FROM fund_lists WHERE id = $1 AND archived_at IS NULL`, [idOf(raw)], db))[0];
    if (!l) throw new Refusal('This list was not found.', 404);
    return l;
  };
  const nameFree = async (name: string, except: number) => {
    if ((await query('SELECT 1 FROM fund_lists WHERE lower(name) = lower($1) AND archived_at IS NULL AND id <> $2', [name, except], db)).length) throw new Refusal(`There is a list named "${name}" already.`, 409);
  };
  const touched = (id: number) => query('UPDATE fund_lists SET updated_at = now() WHERE id = $1', [id], db);

  async function addItems(listId: number, o: { class_ids?: unknown; text?: unknown }): Promise<{ added: string[]; already: string[]; unmatched: string[] }> {
    const out = { added: [] as string[], already: [] as string[], unmatched: [] as string[] };
    const found: Array<{ class_id: string; series_id: string; ticker: string | null }> = [];
    const text = optional(o.text, 'The text', 100_000);
    if (text) { const read = readTickerList(text); const r = await resolveTokens(db, read.tokens); found.push(...r.matched); out.unmatched.push(...r.unmatched, ...read.skipped); }
    for (const id of Array.isArray(o.class_ids) ? o.class_ids.map(String) : []) { const c = await resolveClass(db, { class_id: id }); if (c) found.push(decorate(c)); else out.unmatched.push(id); }
    for (const f of found) {
      const r = await db.query('INSERT INTO fund_list_items (list_id, class_id, series_id, ticker) VALUES ($1, $2, $3, $4) ON CONFLICT (list_id, class_id) DO NOTHING', [listId, f.class_id, f.series_id, f.ticker]);
      (r.rowCount ? out.added : out.already).push(f.ticker ?? f.class_id);
    }
    await touched(listId);
    return out;
  }

  app.get('/api/lists', () => query(
    `SELECT l.id, l.name, l.purpose, l.description, l.monitored, l.created_at, l.updated_at, (SELECT COUNT(*)::int FROM fund_list_items i WHERE i.list_id = l.id) AS items,
            (SELECT COUNT(*)::int FROM screening_results r WHERE r.list_id = l.id AND r.passed = false AND r.run_id = x.run_id AND EXISTS (SELECT 1 FROM fund_list_items i WHERE i.id = r.list_item_id)) AS failing, x.quarter_end::text AS last_screened_quarter
     FROM fund_lists l LEFT JOIN LATERAL (SELECT run_id, quarter_end FROM screening_results r WHERE r.list_id = l.id ORDER BY run_id DESC LIMIT 1) x ON true
     WHERE l.archived_at IS NULL ORDER BY lower(l.name)`, [], db));

  app.post('/api/lists', async (req) => {
    const o = b<{ name?: unknown; purpose?: unknown; description?: unknown; monitored?: unknown; text?: unknown; class_ids?: unknown }>(req);
    const name = optional(o.name, 'The name', 120);
    if (!name) throw new Refusal('Give the list a name.');
    await nameFree(name, 0);
    const id = (await query<{ id: number }>('INSERT INTO fund_lists (name, purpose, description, monitored) VALUES ($1, $2, $3, $4) RETURNING id', [name, optional(o.purpose, 'The purpose', 500), optional(o.description, 'The description', 2000), o.monitored !== false], db))[0]!.id;
    return { id, ...(o.text || o.class_ids ? await addItems(id, o) : {}) };
  });

  app.get('/api/lists/:id', async (req) => {
    const list = await listOf(p(req).id);
    const items = await query<{ quarter_end: string | null }>(ITEM_SQL, [list.id], db);
    return { list, items, last_screened_quarter: items.map((i) => i.quarter_end).filter(Boolean).sort().at(-1) ?? null };
  });

  app.put('/api/lists/:id', async (req) => {
    const list = await listOf(p(req).id);
    const o = b<{ name?: unknown; purpose?: unknown; description?: unknown; monitored?: unknown }>(req);
    const name = o.name === undefined ? null : optional(o.name, 'The name', 120);
    if (name === '') throw new Refusal('Give the list a name.');
    if (name) await nameFree(name, list.id);
    await query('UPDATE fund_lists SET name = COALESCE($2, name), purpose = COALESCE($3, purpose), description = COALESCE($4, description), monitored = COALESCE($5, monitored), updated_at = now() WHERE id = $1',
      [list.id, name, optional(o.purpose, 'The purpose', 500), optional(o.description, 'The description', 2000), typeof o.monitored === 'boolean' ? o.monitored : null], db);
    return { ok: true };
  });

  app.delete('/api/lists/:id', async (req) => {
    const list = await listOf(p(req).id);
    await query('UPDATE fund_lists SET archived_at = now(), monitored = false, updated_at = now() WHERE id = $1', [list.id], db);
    return { ok: true };
  });

  app.post('/api/lists/:id/items', async (req) => addItems((await listOf(p(req).id)).id, b(req)));

  app.put('/api/lists/:id/items/:itemId', async (req) => {
    const list = await listOf(p(req).id);
    const o = b<{ fund_type?: unknown; note?: unknown }>(req);
    if (o.fund_type !== undefined && o.fund_type !== null && o.fund_type !== '' && !FUND_TYPES.includes(String(o.fund_type))) throw new Refusal('Choose how the fund is tested from the list.');
    const r = await db.query('UPDATE fund_list_items SET fund_type = CASE WHEN $3 THEN $4 ELSE fund_type END, note = CASE WHEN $5 THEN $6 ELSE note END WHERE id = $1 AND list_id = $2',
      [idOf(p(req).itemId), list.id, o.fund_type !== undefined, o.fund_type || null, o.note !== undefined, optional(o.note, 'The note', 2000)]);
    if (!r.rowCount) throw new Refusal('This fund is not on the list.', 404);
    await touched(list.id);
    return { ok: true };
  });

  app.delete('/api/lists/:id/items/:itemId', async (req) => {
    const list = await listOf(p(req).id);
    await query('DELETE FROM fund_list_items WHERE id = $1 AND list_id = $2', [idOf(p(req).itemId), list.id], db);
    await touched(list.id);
    return { ok: true };
  });

  app.post('/api/lists/:id/screen', async (req, reply) => {
    const list = await listOf(p(req).id);
    return reply.code(202).send(await tasks.start({ kind: 'screen', key: `list ${list.id}`, label: `Screening "${list.name}"` }, async () => screenQuarter(await ctxOf(), lastCompletedQuarterEnd(), { plan: false, listIds: [list.id] })));
  });

  app.get('/api/lists/:id/export.xlsx', async (req, reply) => {
    const list = await listOf(p(req).id);
    const items = await query<Record<string, unknown>>(ITEM_SQL, [list.id], db);
    const rows = items.map((i) => ({
      ...i, ...ruleNoteCells(i.tests as RuleTests), result: i.passed === true ? 'Pass' : i.passed === false ? 'Fail' : i.quarter_end ? 'Take a look' : 'Not screened yet',
      failing: ((i.tests as Array<{ label: string; pass: boolean; informational?: boolean }> | null) ?? []).filter((t) => !t.pass && !t.informational).map((t) => t.label).join('; '), flags: ((i.flags as string[] | null) ?? []).join('; '),
    }));
    const file = await buildWorkbook({ title: list.name, subtitle: list.purpose ?? undefined, madeOn: today() }, [{
      name: 'Funds',
      columns: [
        { header: 'Ticker', key: 'ticker', width: 10 }, { header: 'Fund', key: 'name', width: 42 }, { header: 'Share class', key: 'class_name', width: 24 }, { header: 'Peer group', key: 'group_name', width: 30 }, { header: 'Vehicle', key: 'vehicle', width: 12 },
        { header: 'Net expense', key: 'net_expense_ratio', fmt: 'pct' }, { header: '12b-1', key: 'fee_12b1', fmt: 'pct' }, { header: 'Fund Score', key: 'score', fmt: 'int' }, { header: 'Scored as of', key: 'score_as_of', fmt: 'date' }, { header: '3-yr return', key: 'ret3y', fmt: 'pct' },
        { header: 'Net assets', key: 'latest_net_assets', fmt: 'money' }, { header: 'Inception', key: 'inception_date', fmt: 'date' }, { header: 'Result', key: 'result', width: 16 }, { header: 'Quarter screened', key: 'quarter_end', fmt: 'date' }, { header: 'Failing tests', key: 'failing', width: 50 },
        { header: 'Flags', key: 'flags', width: 50 }, { header: 'Note', key: 'note', width: 30 }, { header: 'Added', key: 'added_at', fmt: 'date' }, { header: 'Entered by hand', key: 'is_manual', fmt: 'bool' }, { header: 'Class ID', key: 'class_id', width: 12 }, ...RULE_NOTE_COLUMNS,
      ],
      rows,
    }]);
    return sendFile(reply, XLSX_TYPE, `list-${list.name}-${today()}.xlsx`, file);
  });

  app.get('/api/best-funds', async () => {
    const res = await latestBestFunds(db);
    const ids = res.picks.map((x) => x.class_id as string | null).filter((x): x is string => !!x);
    const screening = (await loadSettings(db)).screening;
    const facts = new Map((await query<{ class_id: string; name: string | null; is_target_date: boolean | null; is_money_market: boolean | null; is_index: boolean | null; vehicle: string | null; index_tracked: string | null; is_multi_inverse_index: boolean | null }>(
      'SELECT sc.class_id, f.name, f.is_target_date, f.is_money_market, f.is_index, f.vehicle, f.index_tracked, f.is_multi_inverse_index FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id = ANY($1)', [ids], db)).map((r) => [r.class_id, r]));
    return { ...res, picks: res.picks.map((x) => { const f = facts.get(x.class_id as string); return { ...x, popular_index_note: f ? popularIndexNoteOf(f.name, inferFundType(f) === 'index', screening, { indexTracked: f.index_tracked, secMark: f.is_multi_inverse_index, censusIndex: f.is_index }) : null }; }) };
  });
  app.post('/api/best-funds/rebuild', async (_req, reply) => reply.code(202).send(await tasks.start({ kind: 'list', key: 'best funds', label: 'Best funds of each group' }, async () => rebuildBestFunds(await ctxOf()))));
  app.get('/api/popular-index', () => latestPopularIndex(db));
  app.post('/api/popular-index/rebuild', async (_req, reply) => reply.code(202).send(await tasks.start({ kind: 'list', key: 'popular index', label: 'Popular index funds' }, async () => rebuildPopularIndex(await ctxOf()))));
}
