import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gatherBackup, makeBackup, openBackup, type BackupContent } from '../src/backup/backup.js';
import { zipOne } from '../src/backup/zip.js';
import { getPool, query } from '../src/db/pool.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';
import { BOND_FUNDS, INDEX_FUND, madeUpWorld, quarterEnd, STOCK_FUNDS, worldContext } from './helpers/world.js';
import { screenQuarter } from '../src/plans/screen-job.js';

const KEY = 'madeup0key0for0tests0abcdef123456';

/** The same ZIP with another checksum written in its list of files, as after a change on the way. */
function withOtherChecksum(zip: Buffer): Buffer {
  const out = Buffer.from(zip);
  const directory = out.lastIndexOf(Buffer.from('PK\x01\x02', 'latin1'));
  out.writeUInt32LE((out.readUInt32LE(directory + 16) ^ 1) >>> 0, directory + 16);
  return out;
}

let file: Buffer;
let before: BackupContent;
const same = (b: BackupContent) => ({ ...b, madeAt: '' });

describe.skipIf(!hasDatabase())('a backup', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => {
    database = await ownDatabase();
    await madeUpWorld();
    s = await testServer();
    const ok = async (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => { const r = await s.ask({ method, url, payload }); if (r.statusCode >= 300) throw new Error(`${url}: ${r.body}`); return r.json(); };
    await ok('PUT', '/api/setup/tiingo', { key: KEY });
    await ok('PUT', '/api/plan', { name: 'Example Company 401(k)', notes: 'Notes with "quotes" and ünïcode' });
    const manual = await ok('POST', '/api/manual-funds', { name: 'Example Stable Trust', peer_group_code: 'US_LARGE_BLEND', fund_type: 'active', net_expense_ratio: 0.002, monthly_returns: [{ month: '2026-01-01', ret: 0.01 }, { month: '2026-02-01', ret: -0.005 }], trailing_returns: { '1': 0.08 } }) as { class_id: string };
    for (const c of [STOCK_FUNDS[7]!.class, INDEX_FUND.class, manual.class_id]) await ok('POST', '/api/plan/funds', { classId: c, from: '2015-01-02' });
    await screenQuarter(worldContext(), quarterEnd, { plan: true, listIds: 'none' }, { supersede: true });
    const watch = (await s.ask({ url: '/api/watchlist' })).json() as Array<{ id: number }>;
    await ok('POST', `/api/watchlist/${watch[0]!.id}/notes`, { decision: 'monitor', note: 'We look again next quarter' });
    await query(`INSERT INTO score_reviews (plan_fund_id, class_id, series_id, quarter_end, score, score_limit) SELECT id, class_id, series_id, $1, 40, 25 FROM plan_funds WHERE class_id = $2`, [quarterEnd, INDEX_FUND.class]);
    const review = (await s.ask({ url: '/api/score-reviews' })).json() as Array<{ id: number }>;
    await ok('POST', `/api/score-reviews/${review[0]!.id}/decision`, { decision: 'retain', note: 'It follows its index closely' });
    const list = await ok('POST', '/api/lists', { name: 'Made-up list', purpose: 'For the test' }) as { id: number };
    await ok('POST', `/api/lists/${list.id}/items`, { class_ids: [BOND_FUNDS[0]!.class] });
    await ok('PUT', `/api/funds/${BOND_FUNDS[1]!.class}/watch`, { enabled: true });
    await ok('PUT', `/api/funds/${BOND_FUNDS[1]!.class}/platforms`, { platforms: [{ platform: 'Example Recordkeeping', available: true, class_id: BOND_FUNDS[1]!.class, note: 'Asked in March' }] });
    await ok('POST', '/api/peer-groups/overrides', { series_id: STOCK_FUNDS[3]!.series, group_code: 'BOND_CORE', reason: 'Only to have one in the backup' });
    await ok('PUT', '/api/settings/screening.scoreLimit', { value: 30 });
    await query(`INSERT INTO saved_screens (name, filters, sort_key, sort_dir) VALUES ('Cheap funds', '{"maxExpense": 0.002}', 'score', 'asc')`);
    await query(`INSERT INTO alerts (alert_date, kind, severity, class_id, series_id, ticker, fund_name, title, evidence, dedupe_key) VALUES ('2026-06-25', 'filing', 'urgent', $1, $2, 'CEDAH', 'A made-up fund', 'New filing', '{"form": "497"}', 'filing|made-up|1')`, [STOCK_FUNDS[7]!.class, STOCK_FUNDS[7]!.series]);
    const alert = (await s.ask({ url: '/api/alerts' })).json() as Array<{ id: number }>;
    await ok('POST', `/api/alerts/${alert[0]!.id}/close`, { outcome: 'note only', note: 'We read the filing and wait.' });
    before = await gatherBackup(getPool());
    file = (await s.ask({ url: '/api/backup' })).rawPayload;
  }, 120_000);
  afterAll(async () => { await s?.close(); await database?.drop(); });

  const restore = (payload: Buffer) => s.ask({ method: 'POST', url: '/api/restore', payload, headers: { 'content-type': 'application/zip' } });
  /** rows that belong to no fund any more */
  const strays = async () => (await query<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM share_classes c WHERE NOT EXISTS (SELECT 1 FROM funds f WHERE f.series_id = c.series_id))::int + (SELECT COUNT(*) FROM class_monthly_returns r WHERE NOT EXISTS (SELECT 1 FROM share_classes c WHERE c.class_id = r.class_id))::int AS n`))[0]!.n;

  it('holds what was typed and decided', () => {
    expect(before.plan.funds).toHaveLength(3);
    expect(before.lists).toMatchObject([{ name: 'Made-up list', items: [{ class_id: BOND_FUNDS[0]!.class }] }]);
    expect(before.watchlist.entries[0]).toMatchObject({ class_id: STOCK_FUNDS[7]!.class, notes: [{ decision: 'monitor' }] });
    expect(before.watchlist.funds).toMatchObject([{ class_id: BOND_FUNDS[1]!.class, enabled: true }]);
    expect(before.manualFunds).toHaveLength(1);
    expect(before.notes.scoreReviews).toMatchObject([{ decision: 'retain' }]);
    expect(before.notes.peerGroups).toMatchObject([{ series_id: STOCK_FUNDS[3]!.series }]);
    expect(before.notes.alerts).toMatchObject([{ class_id: STOCK_FUNDS[7]!.class, outcome: 'note only', note: 'We read the filing and wait.' }]);
    expect(before.notes.platforms).toMatchObject([{ series_id: BOND_FUNDS[1]!.series, platform: 'Example Recordkeeping', available: true }]);
    expect(before.settings).toMatchObject({ values: [{ key: 'screening.scoreLimit', value: 30 }], searches: [{ name: 'Cheap funds' }] });
  });

  it('holds no key and no contact', async () => {
    const text = JSON.stringify(await openBackup(file));
    for (const secret of [KEY, KEY.slice(-6), 'pat@example.com', 'Pat Example']) expect(text).not.toContain(secret);
  });

  it('brings everything back after it was changed or deleted, and leaves nothing of the other state', async () => {
    const strayBefore = await strays();
    await query('DELETE FROM plan_funds');
    await query('DELETE FROM fund_lists');
    await s.ask({ method: 'PUT', url: '/api/plan', payload: { name: 'Something else', notes: null } });
    await s.ask({ method: 'PUT', url: '/api/settings/screening.scoreLimit', payload: { value: 40 } });
    const other = (await s.ask({ method: 'POST', url: '/api/manual-funds', payload: { name: 'Another Made-up Trust', peer_group_code: 'BOND_CORE', fund_type: 'active', monthly_returns: [{ month: '2026-01-01', ret: 0.02 }] } })).json() as { class_id: string };
    await s.ask({ method: 'POST', url: '/api/plan/funds', payload: { classId: STOCK_FUNDS[5]!.class } });

    const r = await restore(file);
    expect([r.statusCode, r.json()]).toEqual([200, { ok: true }]);
    expect(same(await gatherBackup(getPool()))).toEqual(same(before));
    expect(await query('SELECT class_id FROM share_classes WHERE class_id = $1', [other.class_id])).toEqual([]);
    expect(await strays()).toBe(strayBefore);
    // the key and the contact stay as they were
    expect((await s.ask({ url: '/api/setup' })).json()).toMatchObject({ tiingo: 'set', contactEmail: 'pat@example.com' });
    // and a new fund entered by hand gets a number of its own
    expect((await s.ask({ method: 'POST', url: '/api/manual-funds', payload: { name: 'A Third Trust', peer_group_code: 'BOND_CORE', fund_type: 'active' } })).statusCode).toBe(200);
    expect((await restore(file)).statusCode).toBe(200);
  });

  const changed = async (change: (b: BackupContent) => void) => { const b = structuredClone(before); change(b); return zipOne('backup.json', Buffer.from(JSON.stringify(b)), new Date()); };
  it('takes a backup made before the program knew platforms', async () => {
    const older = await changed((b) => { delete (b.notes as Partial<BackupContent['notes']>).platforms; });
    expect((await restore(older)).statusCode).toBe(200);
    expect((await gatherBackup(getPool())).notes.platforms).toEqual([]);
    expect((await restore(file)).statusCode).toBe(200);
  });
  it('takes a backup without closed alerts in it, and leaves the ones that are there', async () => {
    const older = await changed((b) => { delete (b.notes as Partial<BackupContent['notes']>).alerts; });
    expect((await restore(older)).statusCode).toBe(200);
    expect((await gatherBackup(getPool())).notes.alerts).toEqual(before.notes.alerts);
    expect((await restore(file)).statusCode).toBe(200);
  });
  it('closes an alert again that was found a second time meanwhile, with the note of the backup', async () => {
    await query(`UPDATE alerts SET status = 'open', closed_at = NULL, outcome = NULL, note = NULL`);
    expect((await restore(file)).statusCode).toBe(200);
    expect((await gatherBackup(getPool())).notes.alerts).toEqual(before.notes.alerts);
  });
  it.each([
    ['another file', async () => Buffer.from('hello'), /not a backup|not a ZIP|cannot be read/i],
    ['a backup of another program', async () => zipOne('backup.json', Buffer.from('{"app":"another"}'), new Date()), /another program/],
    ['a backup of a newer version', async () => zipOne('backup.json', Buffer.from(JSON.stringify({ ...before, format: 2 })), new Date()), /newer version/],
    ['a damaged backup', async () => zipOne('backup.json', Buffer.from(JSON.stringify({ ...before, plan: null })), new Date()), /damaged/],
    ['settings that do not fit', async () => zipOne('backup.json', Buffer.from(JSON.stringify({ ...before, settings: { ...before.settings, values: [{ key: 'screening.scoreLimit', value: 'high', note: null }] } })), new Date()), /settings in this backup are not valid/],
    ['an alert closed with words the program does not know', async () => changed((b) => { (b.notes.alerts![0] as { outcome: string }).outcome = 'no such outcome'; }), /damaged/],
    ['a date that is none', async () => changed((b) => { b.plan.funds[0]!.from_date = '2026-13-45'; }), /damaged/],
    ['a time that is none', async () => changed((b) => { b.lists[0]!.created_at = 'yesterday or so'; }), /damaged/],
    ['a sign no text can hold', async () => changed((b) => { b.plan.notes = 'a\0b'; }), /damaged/],
    ['a hand-entered fund whose name is a number', async () => changed((b) => { b.manualFunds[0]!.input.name = 5; }), /entry "name" of the fund is not valid/],
    ['a hand-entered fund with a day that is none', async () => changed((b) => { b.manualFunds[0]!.input.net_assets_date = '2026-02-30'; }), /entry "net assets date" of the fund is not valid/],
    ['a hand-entered fund with the number of a real fund', async () => changed((b) => { b.manualFunds[0]!.series_id = STOCK_FUNDS[7]!.series; b.manualFunds[0]!.class_id = STOCK_FUNDS[7]!.class; }), /damaged/],
    ['a file cut in half', async () => { const f = await makeBackup(getPool()); return f.subarray(0, f.length >> 1); }, /./],
    ['a backup whose content does not match its checksum', async () => withOtherChecksum(zipOne('backup.json', Buffer.from(JSON.stringify({ ...before, plan: { ...before.plan, name: 'Changed on the way' } })), new Date())), /damaged: what it holds does not match its checksum/],
    ['a backup that names a fund of the plan twice', async () => zipOne('backup.json', Buffer.from(JSON.stringify({ ...before, plan: { ...before.plan, funds: [...before.plan.funds, before.plan.funds[0]] } })), new Date()), /damaged: it names something twice/],
  ])('refuses %s and changes nothing', async (_what, make, words) => {
    const now = await gatherBackup(getPool());
    const r = await restore(await make());
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(words);
    expect(same(await gatherBackup(getPool()))).toEqual(same(now));
  });
});

describe.skipIf(!hasDatabase())('an empty program', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => { database = await ownDatabase(); s = await testServer(); });
  afterAll(async () => { await s?.close(); await database?.drop(); });

  it('takes a backup too, before its first load', async () => {
    const r = await s.ask({ method: 'POST', url: '/api/restore', payload: file, headers: { 'content-type': 'application/zip' } });
    expect(r.json()).toEqual({ ok: true });
    expect(same(await gatherBackup(getPool()))).toEqual(same(before));
    // the funds themselves come with the load; until then a fund is shown by its number
    expect((await s.ask({ url: '/api/plan' })).json().funds).toHaveLength(3);
  });
});
