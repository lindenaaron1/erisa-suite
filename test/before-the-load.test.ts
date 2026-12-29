import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';

// The first minutes of a new installation: the program is open, and no public data has arrived yet.
describe.skipIf(!hasDatabase())('before any data is loaded', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => { database = await ownDatabase(); s = await testServer(); }, 120_000);
  afterAll(async () => { await s?.close(); await database?.drop(); });

  it.each([
    '/api/alerts', '/api/best-funds', '/api/funds?q=cedar', '/api/lists', '/api/manual-funds', '/api/manual-funds/peer-summary?group=US_LARGE_BLEND', '/api/peer-groups', '/api/peer-groups/US_LARGE_BLEND/members', '/api/peer-groups/coverage', '/api/peer-groups/overrides',
    '/api/plan', '/api/plan/screen', '/api/popular-index', '/api/scheduler', '/api/score-reviews', '/api/screens', '/api/settings', '/api/universe', '/api/universe/export.xlsx', '/api/universe/options', '/api/watchlist',
  ])('GET %s is no fault', async (url) => {
    const r = await s.ask({ method: 'GET', url });
    expect([url, r.statusCode < 500 ? 'fine' : r.body]).toEqual([url, 'fine']);
    expect(s.logs.filter((l) => l.includes('"event":"error"'))).toEqual([]);
  });

  it('shows a fund that was typed in by hand, without a score', async () => {
    const made = (await s.ask({ method: 'POST', url: '/api/manual-funds', payload: { name: 'Example Stable Trust', peer_group_code: 'BOND_CORE', fund_type: 'active', net_expense_ratio: 0.002 } })).json() as { class_id: string };
    const id = ((await s.ask({ method: 'GET', url: '/api/manual-funds' })).json() as Array<{ id: number; class_id: string }>).find((m) => m.class_id === made.class_id)!.id;
    const shown = await s.ask({ method: 'GET', url: `/api/manual-funds/${id}` });
    expect(shown.statusCode).toBe(200);
    expect(shown.json()).toMatchObject({ fund: { name: 'Example Stable Trust' }, score: null });
  });
});
