import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { applyPeerRunIn, settleGroupActivity } from '../src/peers/in-effect.js';
import { measureMuniLines } from '../src/peers/muni-lines.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('peer groups switched on and off at a proposal and when the run takes effect (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  const finishedRun = async (placements: Array<[string, string, string?]>): Promise<number> => {
    const id = Number((await db().query(`INSERT INTO peer_runs (as_of, finished_at) VALUES ('2026-11-28', now()) RETURNING id`)).rows[0].id);
    for (const [sid, code, rule] of placements)
      await db().query(`INSERT INTO peer_assignments (run_id, series_id, as_of, group_code, original_code, rule, reason, is_override) VALUES ($1, $2, '2026-11-28', $3, $3, $4, 'made up', $5)`, [id, sid, code, rule ?? 'holdings', rule === 'override']);
    await db().query('UPDATE peer_runs SET finished_at = now() WHERE id = $1', [id]);
    return id;
  };
  const group = async (code: string, active: boolean) => db().query(`INSERT INTO peer_groups (code, name, asset_class, active) VALUES ($1, $1, 'fixed_income', $2) ON CONFLICT (code) DO UPDATE SET active = EXCLUDED.active`, [code, active]);
  const fund = async (sid: string, code: string | null) => {
    await db().query(`INSERT INTO funds (series_id, name, peer_group_code) VALUES ($1, 'Example fund (made up)', $2) ON CONFLICT (series_id) DO UPDATE SET peer_group_code = EXCLUDED.peer_group_code, status = 'active'`, [sid, code]);
    await db().query(`INSERT INTO share_classes (class_id, series_id) VALUES ($1, $2) ON CONFLICT (class_id) DO NOTHING`, [`C${sid}`, sid]);
  };
  const active = async (code: string): Promise<boolean> => (await db().query('SELECT active FROM peer_groups WHERE code = $1', [code])).rows[0].active;

  it('while a run is not finished nothing a fund in effect is in goes off, a new group stays off, and the groups stay off', async () => {
    await db().query(`UPDATE funds SET peer_group_code = NULL WHERE peer_group_code IN ('BOND_MUNI', 'INTL_ALL', 'TDF_2005', 'TDF_2010', 'BOND_MUNI_NATIONAL_LONG')`);
    await group('BOND_MUNI', true); await group('INTL_ALL', false); await group('TDF_2005', true); await group('TDF_2010', true); await group('BOND_MUNI_NATIONAL_LONG', false);
    await fund('S_MUNI_TEST_A', 'BOND_MUNI'); await fund('S_MUNI_TEST_B', 'BOND_MUNI'); await fund('S_MUNI_TEST_C', 'BOND_MUNI');
    await fund('S_MUNI_TEST_I', 'INTL_ALL'); await fund('S_MUNI_TEST_T', 'TDF_2005');
    await settleGroupActivity(db(), 'save');
    expect(await active('BOND_MUNI')).toBe(true);
    expect(await active('INTL_ALL')).toBe(false);
    expect(await active('TDF_2005')).toBe(true);
    expect(await active('TDF_2010')).toBe(true);
    expect(await active('BOND_MUNI_NATIONAL_LONG')).toBe(false);
  }, 120_000);

  it('when the run takes effect a new group a fund has moved into comes on; BOND_MUNI goes off once empty; an override to BOND_MUNI is not pinned back', async () => {
    await db().query(`INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ('S_MUNI_TEST_C', 'BOND_MUNI', 'Example override, rolled back', true) ON CONFLICT (series_id) DO UPDATE SET group_code = 'BOND_MUNI', active = true`);
    await applyPeerRunIn(db(), await finishedRun([['S_MUNI_TEST_A', 'BOND_MUNI_NATIONAL_LONG']]));
    expect(await active('BOND_MUNI')).toBe(true);
    expect(await active('BOND_MUNI_NATIONAL_LONG')).toBe(true);
    expect(await active('TDF_2010')).toBe(false);
    await applyPeerRunIn(db(), await finishedRun([['S_MUNI_TEST_A', 'BOND_MUNI_NATIONAL_LONG'], ['S_MUNI_TEST_B', 'BOND_MUNI_NATIONAL_LONG'], ['S_MUNI_TEST_C', 'BOND_MUNI_NATIONAL_LONG', 'override']]));
    expect((await db().query(`SELECT peer_group_code FROM funds WHERE series_id = 'S_MUNI_TEST_C'`)).rows[0].peer_group_code).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(await active('BOND_MUNI')).toBe(false);
    expect(await active('BOND_MUNI_NATIONAL_LONG')).toBe(true);
    expect(await active('TDF_2005')).toBe(true);
  }, 120_000);

  it('an override to BOND_MUNI made after the run is applied when the run takes effect, by maturity and state, in a group the run holds', async () => {
    await fund('S_MUNI_TEST_X', 'BOND_CORE'); await fund('S_MUNI_TEST_Y', 'BOND_MUNI_NATIONAL_INTERMEDIATE');
    await db().query(`UPDATE funds SET name = 'Example Ohio Tax-Free Fund (made up)' WHERE series_id = 'S_MUNI_TEST_X'`);
    const run = await finishedRun([['S_MUNI_TEST_X', 'BOND_CORE'], ['S_MUNI_TEST_Y', 'BOND_MUNI_NATIONAL_INTERMEDIATE']]);
    await db().query(`INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ('S_MUNI_TEST_X', 'BOND_MUNI', 'Example late override, rolled back', true) ON CONFLICT (series_id) DO UPDATE SET group_code = 'BOND_MUNI', active = true`);
    await db().query(`UPDATE funds SET peer_group_code = 'BOND_MUNI' WHERE series_id = 'S_MUNI_TEST_X'`);
    await applyPeerRunIn(db(), run);
    const x = (await db().query(`SELECT peer_group_code, peer_rule FROM funds WHERE series_id = 'S_MUNI_TEST_X'`)).rows[0];
    expect(x).toEqual({ peer_group_code: 'BOND_MUNI_NATIONAL_INTERMEDIATE', peer_rule: 'override' });
  }, 120_000);

  it('an override changed to BOND_MUNI after a run that held it as an override to another group is late too', async () => {
    await fund('S_MUNI_TEST_Z', 'BOND_CORE'); await fund('S_MUNI_TEST_W', 'BOND_MUNI_NATIONAL_INTERMEDIATE');
    await db().query(`UPDATE funds SET name = 'Example Municipal Fund (made up)' WHERE series_id = 'S_MUNI_TEST_Z'`);
    const run = await finishedRun([['S_MUNI_TEST_Z', 'BOND_CORE', 'override'], ['S_MUNI_TEST_W', 'BOND_MUNI_NATIONAL_INTERMEDIATE']]);
    await db().query(`INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ('S_MUNI_TEST_Z', 'BOND_MUNI', 'Example changed override, rolled back', true) ON CONFLICT (series_id) DO UPDATE SET group_code = 'BOND_MUNI', active = true`);
    const r = await applyPeerRunIn(db(), run);
    expect((await db().query(`SELECT peer_group_code, peer_rule FROM funds WHERE series_id = 'S_MUNI_TEST_Z'`)).rows[0]).toEqual({ peer_group_code: 'BOND_MUNI_NATIONAL_INTERMEDIATE', peer_rule: 'override' });
    expect(r.late_overrides).toContainEqual({ series_id: 'S_MUNI_TEST_Z', group_code: 'BOND_MUNI_NATIONAL_INTERMEDIATE' });
  }, 120_000);

  it('with a run made before the new groups (it holds BOND_MUNI and none of the new groups), a late override stays in BOND_MUNI', async () => {
    await fund('S_MUNI_TEST_V', 'BOND_MUNI'); await fund('S_MUNI_TEST_U', 'BOND_CORE');
    await db().query(`UPDATE funds SET name = 'Example Ohio Tax-Free Fund (made up)' WHERE series_id = 'S_MUNI_TEST_U'`);
    await group('BOND_MUNI', true);
    const run = await finishedRun([['S_MUNI_TEST_V', 'BOND_MUNI'], ['S_MUNI_TEST_U', 'BOND_CORE']]);
    await db().query(`INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ('S_MUNI_TEST_U', 'BOND_MUNI', 'Example late override, old run, rolled back', true) ON CONFLICT (series_id) DO UPDATE SET group_code = 'BOND_MUNI', active = true`);
    await applyPeerRunIn(db(), run);
    expect((await db().query(`SELECT peer_group_code, peer_rule FROM funds WHERE series_id = 'S_MUNI_TEST_U'`)).rows[0]).toEqual({ peer_group_code: 'BOND_MUNI', peer_rule: 'override' });
    expect(await active('BOND_MUNI')).toBe(true);
  }, 120_000);

  const profile = async (sid: string, ticker: string | null, years: number | null, asOf = '2026-09-30') => {
    await fund(sid, 'BOND_MUNI');
    if (ticker) await db().query(`UPDATE share_classes SET ticker = $2 WHERE class_id = $1`, [`C${sid}`, ticker]);
    await db().query(`INSERT INTO fund_profile (series_id, as_of, equity_pct, bond_pct, cash_pct, muni_pct, avg_years_to_maturity) VALUES ($1, $2, 0, 97, 3, 96, $3)
      ON CONFLICT (series_id) DO UPDATE SET as_of = EXCLUDED.as_of, avg_years_to_maturity = EXCLUDED.avg_years_to_maturity, bond_pct = 97, equity_pct = 0, cash_pct = 3, muni_pct = 96`, [sid, asOf, years]);
  };

  it('the anchors are read from their holdings profiles by ticker; a fund with no average maturity is unread, its set goes on without it', async () => {
    const anchors = defaultSettings().peers.muniMaturityAnchors;
    const tickers = [...anchors.broad, ...anchors.short, ...anchors.long];
    await db().query(`UPDATE share_classes SET ticker = NULL WHERE ticker = ANY($1)`, [tickers]);
    const years: Record<string, number | null> = { MUB: 13.6, SCMB: 14.0, VTEB: null, TFI: 15.0, FMUN: 15.4, BIDAX: 16.4, TAXT: 13.4, SUB: 3.3, SHM: 6.0, VTES: 4.3, SMB: 7.9, TAXS: 3.6, LMUB: 20.7, PZA: 22.5, MLN: 23.4, VTEL: 19.7 };
    expect(Object.keys(years).sort()).toEqual([...tickers].sort());
    for (const t of tickers) await profile(`S_MUNI_ANCHOR_${t}`, t, years[t]!);
    const l = await measureMuniLines(db(), defaultSettings().peers, '2026-11-28');
    expect(l).toMatchObject({ anchored: true, shortMax: 9.8, longMin: 18.1 });
    expect(l.readings.map((r) => r.ticker).sort()).toEqual(tickers.filter((t) => t !== 'VTEB').sort());
    expect(l.readings.find((r) => r.ticker === 'MUB')).toMatchObject({ years: 13.6, as_of: '2026-09-30', name: 'Example fund (made up)', index: null });
    expect(l.notes).toEqual(['VTEB not read (no holdings profile with an average maturity)']);
    await db().query(`UPDATE fund_profile SET avg_years_to_maturity = NULL WHERE series_id = ANY($1)`, [anchors.long.map((t) => `S_MUNI_ANCHOR_${t}`)]);
    const run = await finishedRun([]);
    await db().query(`UPDATE peer_runs SET summary = $2 WHERE id = $1`, [run, JSON.stringify({ muni_lines: { short_max: 9.2, long_min: 18.4, anchored: true, why: 'made up' } })]);
    const kept = await measureMuniLines(db(), defaultSettings().peers, '2026-11-28');
    expect(kept).toMatchObject({ anchored: false, shortMax: 9.2, longMin: 18.4 });
    expect(kept.why).toContain(`peer run ${run}`);
  }, 120_000);

  it('a late override is placed when the run takes effect with the lines of that run, not the settings\' 5 and 12', async () => {
    await profile('S_MUNI_LINES_F', null, 14);
    await db().query(`UPDATE funds SET name = 'Example Municipal Bond Fund (made up)', peer_group_code = 'BOND_CORE' WHERE series_id = 'S_MUNI_LINES_F'`);
    await fund('S_MUNI_LINES_I', 'BOND_MUNI_NATIONAL_INTERMEDIATE'); await fund('S_MUNI_LINES_L', 'BOND_MUNI_NATIONAL_LONG');
    const run = await finishedRun([['S_MUNI_LINES_F', 'BOND_CORE'], ['S_MUNI_LINES_I', 'BOND_MUNI_NATIONAL_INTERMEDIATE'], ['S_MUNI_LINES_L', 'BOND_MUNI_NATIONAL_LONG']]);
    await db().query(`UPDATE peer_runs SET settings = $2 WHERE id = $1`, [run, JSON.stringify({ ...defaultSettings().peers, muniShortMaxYears: 9.3, muniLongMinYears: 18.7 })]);
    await db().query(`INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ('S_MUNI_LINES_F', 'BOND_MUNI', 'Example late override, rolled back', true) ON CONFLICT (series_id) DO UPDATE SET group_code = 'BOND_MUNI', active = true`);
    await applyPeerRunIn(db(), run);
    expect((await db().query(`SELECT peer_group_code FROM funds WHERE series_id = 'S_MUNI_LINES_F'`)).rows[0].peer_group_code).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
  }, 120_000);
});
