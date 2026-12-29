import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INTERRUPTED } from '../src/api/tasks.js';
import { query } from '../src/db/pool.js';
import { dataChanged } from '../src/universe/universe.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';
import { BOND_FUNDS, INDEX_FUND, madeUpWorld, quarterEnd, STOCK_FUNDS } from './helpers/world.js';

const A = STOCK_FUNDS[0]!, B = STOCK_FUNDS[7]!;

describe.skipIf(!hasDatabase())('the other pages', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => { database = await ownDatabase(); await madeUpWorld(); s = await testServer(); }, 120_000);
  afterAll(async () => { await s?.close(); await database?.drop(); });
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => { const r = await s.ask({ method, url, payload }); return { status: r.statusCode, body: /json/.test(String(r.headers['content-type'])) ? r.json() : r.rawPayload }; };

  it.each([
    '/api/alerts', '/api/best-funds', `/api/compare?classes=${A.class},${B.class}`, '/api/funds?q=cedar', '/api/funds?group=BOND_CORE', `/api/funds/${A.class}`, `/api/funds/${INDEX_FUND.class}/index`, `/api/funds/${A.class}/monitoring`, `/api/funds/${A.class}/scores`,
    '/api/lists', '/api/manual-funds', '/api/manual-funds/peer-summary?group=US_LARGE_BLEND', '/api/peer-groups', '/api/peer-groups/US_LARGE_BLEND/members', '/api/peer-groups/coverage', '/api/peer-groups/overrides',
    '/api/popular-index', '/api/scheduler', '/api/score-reviews', '/api/screens', '/api/settings', '/api/universe', '/api/universe?maxScore=25&sort=name&dir=desc', '/api/universe/export.xlsx', '/api/universe/options', '/api/watchlist',
  ])('GET %s answers', async (url) => {
    const r = await call('GET', url);
    expect([r.status, r.status === 200 ? null : r.body]).toEqual([200, null]);
    expect(s.logs.filter((l) => l.includes('"event":"error"'))).toEqual([]);
  });

  it('finds funds by name and ticker, and says when there is no such fund', async () => {
    expect((await call('GET', `/api/funds?q=${A.ticker}`)).body).toMatchObject([{ class_id: A.class }]);
    for (const url of ['/api/funds/C999999999', '/api/funds/C999999999/monitoring', '/api/lists/999', '/api/watchlist/999/replacements', '/api/manual-funds/999', '/api/tasks/999']) expect((await call('GET', url)).status, url).toBe(404);
  });

  it('finds a fund by its words in any order, with its share class and its ticker', async () => {
    const found = async (text: string) => ((await call('GET', `/api/funds?q=${encodeURIComponent(text)}`)).body as Array<{ class_id: string }>).map((f) => f.class_id);
    const listed = async (text: string) => ((await call('GET', `/api/universe?text=${encodeURIComponent(text)}`)).body as { rows: Array<{ class_id: string }> }).rows.map((f) => f.class_id);
    for (const by of [found, listed]) {
      expect(await by('large cedar')).toHaveLength(STOCK_FUNDS.length);
      expect(await by(`cedar class i ${A.ticker.toLowerCase()}`)).toEqual([A.class]);
      expect(await by('cedar maple')).toEqual([]);
      expect(await by('100% cedar')).toEqual([]);
      // the company of a fund that doesn't have it in its name
      await query("UPDATE funds SET adviser_name = 'Capital Research and Management Company' WHERE series_id = $1", [A.series]);
      expect([await by(`american funds ${A.ticker}`), await by(`capital research ${A.ticker}`)]).toEqual([[A.class], [A.class]]);
      await query('UPDATE funds SET adviser_name = $2 WHERE series_id = $1', [A.series, `${A.name.split(' ')[0]} Advisers`]);
    }
  });

  it('keeps which recordkeepers offer a fund, for all its share classes', async () => {
    const url = `/api/funds/${A.class}/platforms`;
    expect((await call('GET', url)).body).toEqual({ series_id: A.series, platforms: [] });
    const r = await call('PUT', url, { platforms: [{ platform: ' Sample Retirement ', available: null }, { platform: 'Example Recordkeeping', available: true, class_id: A.class, note: 'Asked in March' }] });
    expect(r).toMatchObject({ status: 200, body: { platforms: [{ platform: 'Example Recordkeeping', available: true, class_id: A.class, note: 'Asked in March' }, { platform: 'Sample Retirement', available: null, class_id: null, note: null }] } });
    expect((await call('GET', '/api/platforms')).body).toEqual(['Example Recordkeeping', 'Sample Retirement']);
    for (const [platforms, words] of [['x', /Send the list/], [[{ platform: ' ' }], /Enter the name/], [[{ platform: 'Example' }, { platform: 'example' }], /already in the list/], [[{ platform: 'Example', available: 'yes' }], /Say yes, no/], [[{ platform: 'Example', class_id: B.class }], /does not belong/]] as const) {
      const no = await call('PUT', url, { platforms });
      expect(no.status).toBe(400);
      expect(no.body.error).toMatch(words);
    }
    expect((await call('GET', url)).body).toEqual(r.body);
    expect((await call('GET', '/api/funds/C999999999/platforms')).status).toBe(404);
    expect((await call('PUT', url, { platforms: [] })).body.platforms).toEqual([]);
  });

  it('compares two to five funds', async () => {
    const ask = async (n: number) => call('GET', `/api/compare?classes=${STOCK_FUNDS.slice(0, n).map((f) => f.class).join(',')}`);
    for (const n of [1, 6]) expect(await ask(n), `${n} funds`).toMatchObject({ status: 400, body: { error: 'Choose 2 to 5 funds.' } });
    const five = await ask(5);
    expect([five.status, (five.body as { funds: Array<{ class_id: string }> }).funds.map((f) => f.class_id)]).toEqual([200, STOCK_FUNDS.slice(0, 5).map((f) => f.class)]);
  });

  it('names the medians of the group on the fund page: the cost the scores and the screen are worked out with', async () => {
    const middle = (all: number[]) => { const x = [...all].sort((p, q) => p - q); return x.length % 2 ? x[(x.length - 1) / 2]! : (x[x.length / 2 - 1]! + x[x.length / 2]!) / 2; };
    const group = [...STOCK_FUNDS, INDEX_FUND];
    const rows = await query<{ ret3y: number; cost: number }>(`SELECT (measures->>'ret3y')::float8 AS ret3y, (SELECT (c->>'peerMedian')::float8 FROM jsonb_array_elements(criteria) c WHERE c->>'key' = 'expense') AS cost FROM fund_scores WHERE group_code = 'US_LARGE_BLEND' AND scored AND as_of = $1`, [`${quarterEnd.slice(0, 7)}-01`]);
    expect(rows).toHaveLength(group.length);
    const medians = (await call('GET', `/api/funds/${A.class}`)).body.peer;
    expect(Number(medians.ret3y)).toBeCloseTo(middle(rows.map((r) => r.ret3y)), 9);
    expect(Number(medians.expense)).toBeCloseTo(middle(group.map((f) => f.expense)), 9);
    // a class too young for a score counts for the median cost, and every page names the one the scores were worked out with
    await query(`UPDATE fund_scores SET criteria = (SELECT jsonb_agg(CASE WHEN c->>'key' = 'expense' THEN c || '{"peerMedian": 0.0099}' ELSE c END) FROM jsonb_array_elements(criteria) c) WHERE group_code = 'US_LARGE_BLEND'`);
    dataChanged();
    expect(Number((await call('GET', `/api/funds/${A.class}`)).body.peer.expense)).toBe(0.0099);
    await query(`UPDATE fund_scores SET criteria = (SELECT jsonb_agg(CASE WHEN c->>'key' = 'expense' THEN c || jsonb_build_object('peerMedian', $1::float8) ELSE c END) FROM jsonb_array_elements(criteria) c) WHERE group_code = 'US_LARGE_BLEND'`, [rows[0]!.cost]);
    dataChanged();
  });

  it('shows each quarter once among the earlier screens, with its newest screen', async () => {
    await call('POST', '/api/plan/funds', { classId: A.class, from: '2015-01-02' });
    const [fund] = await query<{ id: number }>('SELECT id FROM plan_funds WHERE class_id = $1', [A.class]);
    const at = async (quarter: string, passed: boolean) => {
      const [run] = await query<{ id: number }>("INSERT INTO screening_runs (quarter_end, as_of_month) VALUES ($1, date_trunc('month', $1::date)) RETURNING id", [quarter]);
      await query("INSERT INTO screening_results (run_id, plan_fund_id, class_id, series_id, fund_type, quarter_end, passed, tests, flags) VALUES ($1, $2, $3, $4, 'active', $5, $6, '[]', '{}')", [run!.id, fund!.id, A.class, A.series, quarter, passed]);
    };
    await at('2025-03-31', true);
    for (let i = 0; i < 12; i++) await at('2025-06-30', i === 11);
    const seen = (await call('GET', `/api/funds/${A.class}/monitoring`)).body.screening as Array<{ quarter_end: string; passed: boolean }>;
    expect(seen.map((x) => [x.quarter_end, x.passed])).toEqual([['2025-06-30', true], ['2025-03-31', true]]);
    await query('DELETE FROM screening_runs'); await query('DELETE FROM plan_funds');
  });

  it('has a plain stand-in for a fund without a name, and says which benchmark a group has', async () => {
    await query(`INSERT INTO funds (series_id, name, peer_group_code) VALUES ('S800000001', NULL, 'BOND_CORE')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C800000001', 'S800000001', 'NONAX'), ('C800000002', 'S800000001', NULL)`);
    expect((await call('GET', '/api/funds?q=NONAX')).body).toMatchObject([{ name: 'Unnamed fund (NONAX)' }]);
    for (const by of ['NONAX', 'C800000001']) expect((await call('GET', `/api/universe?tickers=${by}`)).body).toMatchObject({ rows: [{ class_id: 'C800000001', name: 'Unnamed fund (NONAX)' }] });
    expect((await call('GET', '/api/funds/C800000002')).body).toMatchObject({ fund_name: 'Unnamed fund (C800000002)' });
    expect((await call('POST', '/api/plan/funds', { classId: 'C800000001' })).body).toMatchObject({ funds: [{ name: 'Unnamed fund (NONAX)' }] });
    expect(((await call('GET', '/api/peer-groups')).body as Array<{ code: string }>).every((g) => 'benchmark_name' in g && 'benchmark_ticker' in g)).toBe(true);
    await query(`DELETE FROM plan_funds`); await query(`DELETE FROM share_classes WHERE series_id = 'S800000001'`); await query(`DELETE FROM funds WHERE series_id = 'S800000001'`);
  });

  it('keeps lists: funds pasted as text, screened and saved as an Excel file', async () => {
    const list = (await call('POST', '/api/lists', { name: 'Made-up list' })).body as { id: number };
    expect((await call('POST', '/api/lists', { name: 'made-up LIST' })).status).toBe(409);
    expect((await call('POST', `/api/lists/${list.id}/items`, { text: `${A.ticker}, ${B.ticker} NOPEX` })).body).toEqual({ added: [A.ticker, B.ticker], already: [], unmatched: ['NOPEX'] });
    // typed in small letters, with one piece that cannot be a ticker: it is named as not found, not dropped
    expect((await call('POST', `/api/lists/${list.id}/items`, { text: `${A.ticker.toLowerCase()} nofund1x toolongword` })).body).toEqual({ added: [], already: [A.ticker], unmatched: ['NOFUND1X', 'TOOLONGWORD'] });
    const started = (await call('POST', `/api/lists/${list.id}/screen`)).body as { task_id: number };
    expect(await s.task(started.task_id)).toMatchObject({ status: 'done' });
    expect(await query('SELECT class_id, passed FROM screening_results WHERE list_id = $1 AND quarter_end = $2 ORDER BY class_id', [list.id, quarterEnd])).toEqual([{ class_id: A.class, passed: true }, { class_id: B.class, passed: false }]);
    expect((await call('GET', `/api/lists/${list.id}/export.xlsx`)).status).toBe(200);
    expect((await call('DELETE', `/api/lists/${list.id}`)).status).toBe(200);
    expect((await call('GET', `/api/lists/${list.id}`)).status).toBe(404);
  });

  it('takes a fund entered by hand, scores nothing without returns, and keeps it while the plan holds it', async () => {
    expect((await call('POST', '/api/manual-funds', { name: '' })).status).toBe(400);
    const made = (await call('POST', '/api/manual-funds', { name: 'Example Stable Trust', peer_group_code: 'BOND_CORE', fund_type: 'active', net_expense_ratio: 0.002, monthly_returns: [{ month: '2026-01-01', ret: 0.01 }] })).body as { class_id: string };
    const id = ((await call('GET', '/api/manual-funds')).body as Array<{ id: number; class_id: string }>).find((m) => m.class_id === made.class_id)!.id;
    expect((await call('GET', `/api/manual-funds/${id}`)).body).toMatchObject({ fund: { name: 'Example Stable Trust' }, monthly_returns: [{ month: '2026-01-01', ret: 0.01 }], score: null });
    await call('POST', '/api/plan/funds', { classId: made.class_id });
    expect((await call('DELETE', `/api/manual-funds/${id}`)).status).toBe(409);
    await call('DELETE', `/api/plan/funds/${made.class_id}`);
    expect((await call('DELETE', `/api/manual-funds/${id}`)).status).toBe(200);
    expect((await call('GET', `/api/manual-funds/${id}`)).status).toBe(404);
  });

  it('changes a fund entered by hand: its name, its cost and its group follow where the funds are listed', async () => {
    const first = { name: 'Example Growth Trust', peer_group_code: 'US_LARGE_BLEND', fund_type: 'active', net_expense_ratio: 0.004 };
    const made = (await call('POST', '/api/manual-funds', first)).body as { id: number; series_id: string; class_id: string };
    expect(await query('SELECT name, peer_group_code, is_manual FROM funds WHERE series_id = $1', [made.series_id])).toEqual([{ name: 'Example Growth Trust', peer_group_code: 'US_LARGE_BLEND', is_manual: true }]);
    expect((await call('PUT', `/api/manual-funds/${made.id}`, { ...first, name: '' })).status).toBe(400);
    expect((await call('PUT', `/api/manual-funds/${made.id}`, { ...first, peer_group_code: 'NO_SUCH_GROUP' })).status).toBe(400);
    expect((await call('PUT', '/api/manual-funds/999', first)).status).toBe(404);
    // nothing changed so far
    expect((await call('GET', `/api/manual-funds/${made.id}`)).body).toMatchObject({ fund: { name: 'Example Growth Trust', peer_group_code: 'US_LARGE_BLEND' } });

    const changed = await call('PUT', `/api/manual-funds/${made.id}`, { ...first, name: ' Example Growth Trust II ', peer_group_code: 'BOND_CORE', net_expense_ratio: 0.003 });
    expect(changed).toEqual({ status: 200, body: made });
    expect((await call('GET', `/api/manual-funds/${made.id}`)).body).toMatchObject({ fund: { name: 'Example Growth Trust II', peer_group_code: 'BOND_CORE' } });
    expect(await query('SELECT name, peer_group_code FROM funds WHERE series_id = $1', [made.series_id])).toEqual([{ name: 'Example Growth Trust II', peer_group_code: 'BOND_CORE' }]);
    expect((await query<{ er: string }>('SELECT net_expense_ratio AS er FROM share_classes WHERE class_id = $1', [made.class_id])).map((r) => Number(r.er))).toEqual([0.003]);
    // the group given to a typed-in fund is no move: it is not among the moved funds and cannot be "moved back"
    expect(await query('SELECT group_code, active FROM peer_overrides WHERE series_id = $1', [made.series_id])).toEqual([{ group_code: 'BOND_CORE', active: true }]);
    expect((await call('GET', '/api/peer-groups/overrides')).body).toEqual([]);
    expect((await call('DELETE', `/api/peer-groups/overrides/${made.series_id}`)).status).toBe(400);
    expect(await query('SELECT active FROM peer_overrides WHERE series_id = $1', [made.series_id])).toEqual([{ active: true }]);
    // one fund still, not a second one
    expect(((await call('GET', '/api/manual-funds')).body as Array<{ class_id: string }>).filter((m) => m.class_id === made.class_id)).toHaveLength(1);
    // a fund that was taken away cannot be changed
    expect((await call('DELETE', `/api/manual-funds/${made.id}`)).status).toBe(200);
    expect((await call('PUT', `/api/manual-funds/${made.id}`, first)).status).toBe(404);
  });

  it('at the start, longer work an earlier start left unfinished is marked as cut off, and old rows go', async () => {
    const row = async (key: string) => (await query<{ id: string; status: string; error: string | null }>('SELECT id, status, error FROM background_tasks WHERE key = $1', [key]))[0];
    await query(`INSERT INTO background_tasks (kind, key, label, status, instance) VALUES ('screen', 'made-up-running', 'Screening', 'running', 'an-earlier-start'), ('screen', 'made-up-waiting', 'Waiting', 'queued', 'an-earlier-start')`);
    await query(`INSERT INTO background_tasks (kind, key, label, status, instance, finished_at) VALUES ('screen', 'made-up-old', 'Old', 'done', 'an-earlier-start', now() - interval '31 days'), ('screen', 'made-up-recent', 'Recent', 'done', 'an-earlier-start', now() - interval '29 days')`);
    // work of this start, still running
    let finish: () => void = () => undefined;
    const mine = await s.tasks.start({ kind: 'screen', key: 'made-up-mine', label: 'Mine' }, () => new Promise<void>((done) => { finish = done; }));

    await s.tasks.recover();
    expect(await row('made-up-running')).toMatchObject({ status: 'interrupted', error: INTERRUPTED });
    expect(await row('made-up-waiting')).toMatchObject({ status: 'interrupted', error: INTERRUPTED });
    expect(await row('made-up-old')).toBeUndefined();
    expect(await row('made-up-recent')).toMatchObject({ status: 'done', error: null });
    expect(['queued', 'running']).toContain((await row('made-up-mine'))!.status);
    // the page that asks for the cut-off work is told why it has no result
    expect((await call('GET', `/api/tasks/${(await row('made-up-running'))!.id}`)).body).toMatchObject({ status: 'interrupted', error: INTERRUPTED });
    for (let i = 0; i < 100 && (await row('made-up-mine'))!.status !== 'running'; i++) await new Promise((r) => { setTimeout(r, 20); });
    finish();
    expect(await s.task(mine.task_id)).toMatchObject({ status: 'done' });
  });

  it('moves a fund to another peer group with a reason, and back', async () => {
    const move = (o: object) => call('POST', '/api/peer-groups/overrides', { series_id: A.series, group_code: 'BOND_CORE', reason: 'Only for this test', ...o });
    expect([(await move({ reason: 'short' })).status, (await move({ group_code: 'NOPE' })).status, (await move({ series_id: 'S999999999' })).status]).toEqual([400, 400, 404]);
    expect((await move({})).status).toBe(200);
    expect((await call('GET', '/api/peer-groups/overrides')).body).toMatchObject([{ series_id: A.series, group_code: 'BOND_CORE', reason: 'Only for this test' }]);
    await call('DELETE', `/api/peer-groups/overrides/${A.series}`);
    expect((await call('GET', '/api/peer-groups/overrides')).body).toEqual([]);
  });

  it('changes a setting, refuses one that does not fit, and goes back to the default', async () => {
    const limit = async () => ((await call('GET', '/api/settings')).body as { settings: Array<{ path: string; value: unknown; default: unknown; overridden: boolean }> }).settings.find((x) => x.path === 'screening.scoreLimit');
    await call('PUT', '/api/settings/screening.scoreLimit', { value: 30 });
    expect(await limit()).toMatchObject({ value: 30, default: 25, overridden: true });
    expect((await call('PUT', '/api/settings/screening.scoreLimit', { value: 'high' })).status).toBe(400);
    expect((await call('PUT', '/api/settings/no.such', { value: 1 })).status).toBe(404);
    await call('DELETE', '/api/settings/screening.scoreLimit');
    expect(await limit()).toMatchObject({ value: 25, overridden: false });
  });

  it('starts only work that belongs to a page', async () => {
    expect((await call('POST', '/api/jobs/nport')).status).toBe(404);
    const t = (await call('POST', '/api/jobs/alerts')).body as { task_id: number };
    expect(await s.task(t.task_id)).toMatchObject({ status: 'done' });
    expect(s.runner.asked).toEqual([{ name: 'alerts', params: {} }]);
  });

  it('names an index for a fund and takes it back', async () => {
    expect((await call('PUT', `/api/funds/${BOND_FUNDS[0]!.class}/index`, { index_name: 'x' })).status).toBe(400);
    const r = await call('PUT', `/api/funds/${BOND_FUNDS[0]!.class}/index`, { index_name: 'Example Aggregate Bond Index' });
    expect([r.status, r.status === 200 ? null : r.body]).toEqual([200, null]);
    expect(await query('SELECT index_name FROM fund_index_choices')).toEqual([{ index_name: 'Example Aggregate Bond Index' }]);
    expect((await call('DELETE', `/api/funds/${BOND_FUNDS[0]!.class}/index`)).status).toBe(200);
    expect(await query('SELECT index_name FROM fund_index_choices')).toEqual([]);
  });
});
