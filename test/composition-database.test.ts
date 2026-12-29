import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv, type Settings } from '../src/config/settings.js';
import { loadUsIndexReadings, storeLendingCollateral, storeUsIndexShares } from '../src/ingest/universe.js';
import { scoreMonth } from '../src/scoring/score-job.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the composition readings and the score run (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  const logs: string[] = [];
  const ctx = (peers: Partial<Settings['peers']> = {}): JobContext => {
    const s = defaultSettings();
    return { db: db(), settings: { ...s, peers: { ...s.peers, ...peers } as Settings['peers'] }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  };
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  const fund = (sid: string, code: string | null = null) => db().query(`INSERT INTO funds (series_id, name, status, peer_group_code) VALUES ($1, $2, 'active', $3) ON CONFLICT (series_id) DO UPDATE SET peer_group_code = EXCLUDED.peer_group_code`, [sid, `Example fund ${sid} (made up)`, code]);
  let hid = 0;
  const holding = async (sid: string, v: number, o: { asset?: string; issuerCat?: string; country?: string | null; marked?: boolean | null; amount?: number | null; cusip?: string | null; isin?: string | null; under?: string | null; asOf?: string } = {}) => {
    const r = await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, asset_cat, issuer_cat, issuer_country, is_cash_collateral, cash_collateral_usd, cusip, isin, issuer_name)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Made-up issuer') RETURNING id`,
      [`A_${sid}`, sid, o.asOf ?? '2026-09-30', `H5_${++hid}`, v, o.asset ?? 'EC', o.issuerCat ?? 'CORP', o.country === undefined ? 'US' : o.country, o.marked === undefined ? false : o.marked, o.amount ?? null, o.cusip ?? null, o.isin ?? null]);
    if (o.under !== undefined) await db().query(`INSERT INTO holding_funds (holding_id, series_id, under_series_id, matched_by) VALUES ($1, $2, $3, 'name')`, [r.rows[0].id, sid, o.under]);
  };
  const profile = (sid: string, longValue: number, o: Record<string, number | null> = {}) =>
    db().query(`INSERT INTO fund_profile (series_id, as_of, long_value, equity_pct, bond_pct, cash_pct, other_pct, fund_of_funds_pct, us_pct, foreign_pct, emerging_pct, us_equity_pct, foreign_equity_pct, foreign_bond_pct, direct)
      VALUES ($1, '2026-09-30', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, '{}'::jsonb)`,
      [sid, longValue, o.equity ?? 0, o.bond ?? 0, o.cash ?? 0, o.other ?? 0, o.fof ?? 0, o.us ?? 100, o.fgn ?? 0, o.em ?? 0, o.usEq ?? 0, o.fgnEq ?? 0, o.fgnBd ?? 0]);
  const reading = async (sid: string) => (await db().query(`SELECT lending_collateral AS l, us_index_equity_pct::float AS ix, us_index_emerging_pct::float AS em FROM fund_profile WHERE series_id = $1`, [sid])).rows[0];

  it('the two holding columns, the four profile columns and the history\'s column', async () => {
    const cols = async (t: string) => new Set((await db().query(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [t])).rows.map((r) => r.column_name));
    const h = await cols('holdings'); const p = await cols('fund_profile'); const y = await cols('fund_style_history');
    for (const c of ['is_cash_collateral', 'cash_collateral_usd']) expect(h.has(c)).toBe(true);
    for (const c of ['lending_collateral', 'us_index_equity_pct', 'us_index_emerging_pct', 'equity_share_3y_xc']) expect(p.has(c)).toBe(true);
    expect(y.has('mix_ex_collateral')).toBe(true);
  });

  it('the marked collateral of the latest report, by bucket; a stock marked kept; a fund read through; marks not read', async () => {
    await fund('S_TEST_A');
    await holding('S_TEST_A', 700);
    await holding('S_TEST_A', 200, { asset: 'STIV', issuerCat: 'RF', marked: true, amount: 150 });
    await holding('S_TEST_A', 100, { asset: 'STIV', issuerCat: 'RF', marked: false });
    await holding('S_TEST_A', 50, { marked: true, amount: 50 });
    await holding('S_TEST_A', 30, { asset: 'DFE', marked: true, amount: 30 });
    await holding('S_TEST_A', 999, { asset: 'STIV', issuerCat: 'RF', marked: true, amount: 999, asOf: '2026-06-30' });
    await profile('S_TEST_A', 1050, { equity: 71.4, cash: 28.6, usEq: 71.4 });
    await fund('S_TEST_B');
    await holding('S_TEST_B', 500, { marked: null }); await holding('S_TEST_B', 100, { asset: 'STIV', marked: null });
    await profile('S_TEST_B', 600, { equity: 83.3, cash: 16.7, usEq: 83.3 });
    await fund('S_TEST_C'); await fund('S_TEST_D');
    await profile('S_TEST_D', 1000, { equity: 10, cash: 90, usEq: 10, us: 100 });
    await holding('S_TEST_C', 900);
    await holding('S_TEST_C', 100, { asset: 'RF', issuerCat: 'RF', marked: true, amount: 120, under: 'S_TEST_D' });
    await holding('S_TEST_C', 10, { asset: 'RA', marked: true, amount: null });
    await holding('S_TEST_C', 20, { asset: 'EC', issuerCat: 'CORP', marked: true, amount: 20, under: null });
    await profile('S_TEST_C', 1030, { equity: 90.1, cash: 9.9, fof: 9.9, usEq: 90.1 });
    await storeLendingCollateral(ctx());
    const a = (await reading('S_TEST_A')).l;
    expect(a).toMatchObject({ read: true, v: 150, cashV: 150, fundV: 0, tV: 0, keptMarked: 1, noAmount: 0 });
    expect((await reading('S_TEST_B')).l).toMatchObject({ read: false, v: 0 });
    const c = (await reading('S_TEST_C')).l;
    expect(c).toMatchObject({ read: true, v: 100, cashV: 0, fundV: 100, tV: 100, keptMarked: 1, noAmount: 1 });
    expect(c.tEqV).toBeCloseTo(10, 6); expect(c.tCashV).toBeCloseTo(90, 6); expect(c.tUsEqV).toBeCloseTo(10, 6);
    expect(logs.some((l) => /^securities-lending collateral \(stored whatever the settings say\)/.test(l))).toBe(true);
  });

  it('the index funds\' companies, by CUSIP or else ISIN (never by name), through a fund held; not run with a fund missing', async () => {
    for (const [sid, t] of [['S_TEST_IX1', 'ZZIXA'], ['S_TEST_IX2', 'ZZIXB']]) {
      await fund(sid);
      await db().query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, $2, $3)`, [`C_${sid}`, sid, t]);
    }
    await holding('S_TEST_IX1', 500, { country: 'IE', cusip: 'G5960L103' });
    await holding('S_TEST_IX1', 50, { country: 'PR', cusip: '733174106' });
    await holding('S_TEST_IX2', 500, { country: 'BM', cusip: null, isin: 'BMG0000000Z1' });
    await profile('S_TEST_IX1', 500, { equity: 100, usEq: 0, fgnEq: 100, us: 0, fgn: 100 });
    await profile('S_TEST_IX2', 500, { equity: 100, usEq: 0, fgnEq: 100, us: 0, fgn: 100 });
    await fund('S_TEST_US'); await fund('S_TEST_FOF');
    await holding('S_TEST_US', 40, { country: 'IE', cusip: 'G5960L103' });
    await holding('S_TEST_US', 20, { country: 'BM', cusip: null, isin: 'BMG0000000Z1' });
    await holding('S_TEST_US', 30, { country: 'GB', cusip: 'G0000X999' });
    await holding('S_TEST_US', 15, { country: 'KY', cusip: '000000000', isin: 'BMG0000000Z1' });
    await holding('S_TEST_US', 10, { country: 'PR', cusip: '733174106' });
    await holding('S_TEST_US', 885);
    await profile('S_TEST_US', 1000, { equity: 100, usEq: 89.5, fgnEq: 10.5, us: 88.5, fgn: 11.5 });
    await holding('S_TEST_FOF', 500, { asset: 'RF', issuerCat: 'RF', under: 'S_TEST_US' });
    await holding('S_TEST_FOF', 500);
    await profile('S_TEST_FOF', 1000, { equity: 100, usEq: 94.75, fgnEq: 5.25 });
    await storeUsIndexShares(ctx(), ['ZZIXA', 'ZZIXB']);
    expect((await reading('S_TEST_US')).ix).toBeCloseTo(7.5, 9);
    expect((await reading('S_TEST_US')).em).toBeCloseTo(0, 9);
    expect((await db().query(`SELECT us_index_territory_pct::float AS t FROM fund_profile WHERE series_id = 'S_TEST_US'`)).rows[0].t).toBeCloseTo(1, 9);
    expect((await reading('S_TEST_FOF')).ix).toBeCloseTo(3.75, 9);
    expect(logs.some((l) => /^U\.S\. companies by the broad U\.S\. index funds \(stored whatever the settings say\): the set of all 2 index funds/.test(l))).toBe(true);
    const previous = await loadUsIndexReadings(db());
    expect(previous.get('S_TEST_US')?.pct).toBeCloseTo(7.5, 9);
    await db().query(`UPDATE fund_profile SET us_index_equity_pct = NULL, us_index_emerging_pct = NULL, us_index_territory_pct = NULL WHERE series_id LIKE 'S_TEST_%'`);
    await storeUsIndexShares(ctx(), ['ZZIXA', 'ZZIXB', 'ZZIXC'], previous);
    expect((await reading('S_TEST_US')).ix).toBeCloseTo(7.5, 9);
    expect((await reading('S_TEST_FOF')).ix).toBeCloseTo(3.75, 9);
    expect(logs.some((l) => /the set not read at this build: .*ZZIXC.*kept the last good build's readings for \d+ funds/.test(l))).toBe(true);
    await db().query(`UPDATE fund_profile SET us_index_equity_pct = NULL WHERE series_id LIKE 'S_TEST_%'`);
    await storeUsIndexShares(ctx(), ['ZZIXA', 'ZZIXB', 'ZZIXC'], new Map());
    expect((await reading('S_TEST_US')).ix).toBeNull();
  });

  it('the score run: the composition criterion follows the run in effect\'s rules only (no run, a run without them, the settings on, the run\'s on)', async () => {
    const ASOF = '2026-10-01';
    await db().query(`UPDATE funds SET peer_group_code = NULL WHERE peer_group_code = 'US_LARGE_BLEND'`);
    await db().query(`INSERT INTO peer_groups (code, name, asset_class, active) VALUES ('US_LARGE_BLEND', 'U.S. large company, blend', 'equity', true) ON CONFLICT (code) DO UPDATE SET active = true`);
    await fund('S_TEST_SC', 'US_LARGE_BLEND');
    await profile('S_TEST_SC', 1000, { equity: 80, cash: 20, us: 93.75, fgn: 6.25, usEq: 75, fgnEq: 5 });
    await db().query(`UPDATE fund_profile SET lending_collateral = $2::jsonb, us_index_equity_pct = 4, us_index_emerging_pct = 0 WHERE series_id = $1`, ['S_TEST_SC', JSON.stringify({ read: true, v: 150, cashV: 150 })]);
    await db().query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio) VALUES ('C_TEST_SC', 'S_TEST_SC', 0.005)`);
    await db().query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) SELECT 'C_TEST_SC', (DATE '2026-10-01' - make_interval(months => i))::date, 'nport', 0.01 + i / 10000.0 FROM generate_series(0, 39) AS i`);
    const comp = async (peers: Partial<Settings['peers']> = {}) => (((await scoreMonth(ctx(peers), ASOF, ['US_LARGE_BLEND'], false)).results ?? []).find((r) => r.classId === 'C_TEST_SC')!.criteria.find((c) => c.key === 'composition'))!;
    const accept = async (settings: Record<string, unknown>) => {
      const run = Number((await db().query(`INSERT INTO peer_runs (as_of, finished_at, settings) VALUES ('2026-11-28', now(), $1::jsonb) RETURNING id`, [JSON.stringify(settings)])).rows[0].id);
      await db().query('UPDATE peer_runs SET finished_at = now() WHERE id = $1', [run]);
    };
    const before = await comp();
    expect(before).toMatchObject({ points: 10, pass: false });
    expect(before.note).toBe('25% outside U.S. stocks: cash 20%, bonds 0%, foreign stocks 5%, other holdings 0%');
    expect(JSON.stringify(await comp({ lendingCollateralLeftOut: true, usByIndexFunds: true }))).toBe(JSON.stringify(before));
    await accept({ ...defaultSettings().peers, lendingCollateralLeftOut: undefined, usByIndexFunds: undefined });
    expect(JSON.stringify(await comp())).toBe(JSON.stringify(before));
    await accept({ ...defaultSettings().peers, lendingCollateralLeftOut: true });
    const lent = await comp();
    expect(lent).toMatchObject({ points: 0, pass: true });
    expect(lent.note).toBe('12% outside U.S. stocks: cash 6%, bonds 0%, foreign stocks 6%, other holdings 0%; securities-lending collateral, 15%, left out as its filing marks it');
    expect(JSON.stringify(await comp({ lendingCollateralLeftOut: false }))).toBe(JSON.stringify(lent));
    await accept({ ...defaultSettings().peers, lendingCollateralLeftOut: true, usByIndexFunds: true });
    const both = await comp();
    expect(both.note).toMatch(/; securities-lending collateral, 15%, left out as its filing marks it; companies the broad U\.S\. index funds hold that its report files under another country, 4%, counted as U\.S\. stocks$/);
  });
});
