// What the pages say when the daily price checks no longer look at the funds, and the words of the page about the work.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { priceNoteOf } from '../src/alerts/price-note.js';
import { query } from '../src/db/pool.js';
import { writeTiingoKey } from '../src/setup/secrets.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';

describe('the note about old prices', () => {
  it('is there only when no fund was asked for lately, with the day and the reason', () => {
    const o = { funds: 3, fresh: false, last: '2026-06-01', failure: null };
    expect([priceNoteOf({ ...o, fresh: true }), priceNoteOf({ ...o, funds: 0 })]).toEqual([null, null]);
    expect(priceNoteOf(o)).toBe('The prices of your funds were last checked on June 1, 2026. The next daily run checks them. Alerts about prices are missing until then.');
    expect(priceNoteOf({ ...o, last: null, failure: 'fetch failed' })).toBe('The prices of your funds have not been checked yet. There was no connection to the internet, or it broke off. Alerts about prices are missing until then.');
  });
});

describe.skipIf(!hasDatabase())('on the pages', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => {
    database = await ownDatabase(); s = await testServer();
    await query(`INSERT INTO funds (series_id, name) VALUES ('S000000001', 'Acme Growth Fund')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C000000011', 'S000000001', 'ACGRX')`);
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type, from_date) VALUES ('C000000011', 'S000000001', 'active', '2015-01-02')`);
    await query(`INSERT INTO first_load (state, usable_at, started_at) VALUES ('done', now(), now())`);
  }, 120_000);
  afterAll(async () => { await s?.close(); await database?.drop(); });
  beforeEach(async () => { await query('DELETE FROM vendor_loads'); await query('DELETE FROM ingest_runs'); });
  const get = async (url: string) => (await s.ask({ url })).json() as Record<string, unknown>;
  const both = async () => [(await get('/api/home')).priceNote, (await get('/api/alerts/prices')).note];

  it('Home and Alerts say when the prices were last checked and why not since; without a key there is nothing to say', async () => {
    await query(`INSERT INTO vendor_loads (ticker, status, updated_at) VALUES ('ACGRX', 'ok', now() - interval '9 days')`);
    await query(`INSERT INTO ingest_runs (job, status, message, finished_at) VALUES ('vendor-returns', 'failed', 'Tiingo does not accept the key. Check it in Settings.', now())`);
    expect(await both()).toEqual([null, null]);
    writeTiingoKey(s.dataFolder, 'madeup0key0for0tests0abcdef123456');
    const [home, alerts] = await both();
    expect(home).toMatch(/^The prices of your funds were last checked on .+\. Tiingo does not accept the key\. Check it in Settings\. Alerts about prices are missing until then\.$/);
    expect(alerts).toBe(home);
    await query(`UPDATE vendor_loads SET updated_at = now()`);
    expect(await both()).toEqual([null, null]);
  });

  it('the page about the work gives reasons in plain words and leaves out a run from the future', async () => {
    await query(`INSERT INTO ingest_runs (job, status, message, finished_at) VALUES ('nport', 'failed', 'fetch failed', now())`);
    await query(`INSERT INTO scheduled_runs (bundle, started_at, finished_at, status) VALUES ('daily', now() - interval '1 day', now(), 'ok'), ('daily', now() + interval '300 days', now() + interval '300 days', 'ok')`);
    const r = await get('/api/scheduler') as { jobs: Array<{ message: string }>; bundles: Array<{ bundle: string; last_started?: string; last_run?: string }> };
    expect(r.jobs[0]!.message).toBe('There was no connection to the internet, or it broke off.');
    expect(JSON.stringify(r.bundles)).not.toContain(String(new Date(Date.now() + 300 * 86_400_000).toISOString().slice(0, 10)));
  });
});
