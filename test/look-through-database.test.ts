import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv } from '../src/config/settings.js';
import { storeFullLookThrough, storeOptionReadings } from '../src/ingest/universe.js';
import { lookThroughLinksSql } from '../src/ingest/look-through.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the completed look-through and the option reading (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  const logs: string[] = [];
  const ctx = () => ({ db: db(), settings: defaultSettings(), log: (m: string) => logs.push(m) }) as unknown as JobContext;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  const fundRow = (id: string, o: { lei?: string | null; mmf?: boolean; group?: string | null; name?: string } = {}) =>
    db().query(`INSERT INTO funds (series_id, name, lei, is_money_market, status, peer_group_code) VALUES ($1, $2, $3, $4, 'active', $5)`, [id, o.name ?? `Made-up fund ${id}`, o.lei ?? null, o.mmf ?? false, o.group ?? null]);
  const profile = (id: string, longValue: number, direct: Record<string, number>) =>
    db().query(`INSERT INTO fund_profile (series_id, as_of, long_value, direct, equity_pct) VALUES ($1, '2026-09-30', $2, $3::jsonb, 0)`, [id, longValue, JSON.stringify(direct)]);
  let hid = 0;
  const holding = async (series: string, v: number, o: { lei?: string | null; under?: string | null; tag?: boolean; asset?: string; name?: string } = {}) => {
    const r = await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, asset_cat, issuer_cat, issuer_name, issuer_lei) VALUES ($1, $2, '2026-09-30', $3, $4, $5, 'RF', $6, $7) RETURNING id`,
      [`A_${series}`, series, `H${++hid}`, v, o.asset ?? 'RF', o.name ?? `Made-up fund holding ${hid}`, o.lei ?? null]);
    if (o.tag !== false) await db().query(`INSERT INTO holding_funds (holding_id, series_id, under_series_id, matched_by) VALUES ($1, $2, $3, $4)`, [r.rows[0].id, series, o.under ?? null, o.under ? 'name' : 'tag']);
  };
  const opt = (pc: string | null, written: boolean | null, units: string, balance: number, sh: number | null, px: number | null, asOf = '2026-09-30', o: { series?: string; currency?: string; ocur?: string | null; exp?: string | null } = {}) =>
    db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, asset_cat, units, balance, option_put_call, option_written, option_shares_per_contract, option_exercise_price, currency, option_currency, option_expiration) VALUES ($1, $10, $2, $3, -1, 'DE', $4, $5, $6, $7, $8, $9, $11, $12, $13)`,
      [`A_${o.series ?? 'S_TEST_OPT'}${asOf === '2026-09-30' ? '' : '_old'}`, asOf, `O${++hid}`, units, balance, pc, written, sh, px, o.series ?? 'S_TEST_OPT', o.currency ?? 'USD', o.ocur === undefined ? 'USD' : o.ocur, o.exp === undefined ? '2026-12-18' : o.exp]);

  it('the links: a match as found, a held fund by its issuer LEI where one active fund carries it, a money market fund, an alternative fund and its name; never the holder itself, never a shared LEI', async () => {
    await fundRow('S_TEST_TOP', { lei: '5493000TOP0000000001' });
    await fundRow('S_TEST_STK', { lei: '5493000STK0000000001' });
    await fundRow('S_TEST_BND', { lei: '5493000BND0000000001', name: 'Made-up Bond Fund' });
    await fundRow('S_TEST_MMF', { mmf: true });
    await fundRow('S_TEST_ALT', { lei: '5493000ALT0000000001', group: 'ALT_MACRO', name: 'Made-up Global Macro Fund' });
    await fundRow('S_TEST_DUP1', { lei: '5493000DUP0000000001' });
    await fundRow('S_TEST_DUP2', { lei: '5493000DUP0000000001' });
    await fundRow('S_TEST_VAL', { lei: '5493000VAL0000000001', name: 'Made-up WMC Value Fund' });
    await holding('S_TEST_TOP', 40, { under: 'S_TEST_STK' });
    await holding('S_TEST_TOP', 20, { lei: '5493000BND0000000001', name: 'Made-up Bond Fund Class I' });
    await holding('S_TEST_TOP', 10, { under: 'S_TEST_MMF' });
    await holding('S_TEST_TOP', 10, { lei: '5493000ALT0000000001', name: 'Made-up Global Macro Fund I' });
    await holding('S_TEST_TOP', 10, { lei: '5493000DUP0000000001' });
    await holding('S_TEST_TOP', 5, { lei: '5493000TOP0000000001' });
    await holding('S_TEST_TOP', 5, { lei: null });
    await holding('S_TEST_TOP', 5, { lei: '5493000VAL0000000001', name: 'Made-up MacKay Infrastructure Bd Cl A' });
    const rows = (await db().query(lookThroughLinksSql())).rows.filter((r) => r.holder === 'S_TEST_TOP');
    const after = (x: unknown) => (x === null || x === undefined ? '￿' : String(x));
    const links = rows.map((r) => [Number(r.v), r.under, r.how, r.mmf, r.alt_group]).sort((a, b) => Number(b[0]) - Number(a[0]) || (after(a[1]) < after(b[1]) ? -1 : after(a[1]) > after(b[1]) ? 1 : 0));
    expect(links).toEqual([
      [40, 'S_TEST_STK', 'match', false, false],
      [20, 'S_TEST_BND', 'lei', false, false],
      [10, 'S_TEST_ALT', 'lei', false, true],
      [10, 'S_TEST_MMF', 'match', true, false],
      [10, null, null, false, false],
      [5, 'S_TEST_VAL', 'lei', false, false],
      [5, null, null, false, false],
      [5, null, null, false, false],
    ]);
    expect(rows.find((r) => r.under === 'S_TEST_ALT')!.under_name).toBe('Made-up Global Macro Fund');
    expect(rows.find((r) => r.under === 'S_TEST_VAL')!.issuer_name).toBe('Made-up MacKay Infrastructure Bd Cl A');
  });

  it('the stored completed look-through, every level, and the plain mix left as it was', async () => {
    await profile('S_TEST_TOP', 100, { eq_v: 0, bd_v: 0, cash_v: 0, oth_v: 0, fof_v: 100, us_v: 0, fgn_v: 0, em_v: 0 });
    await profile('S_TEST_STK', 100, { eq_v: 100, bd_v: 0, cash_v: 0, oth_v: 0, fof_v: 0, us_v: 70, fgn_v: 30, em_v: 5, us_eq_v: 70, fgn_eq_v: 30 });
    await profile('S_TEST_BND', 100, { eq_v: 0, bd_v: 100, cash_v: 0, oth_v: 0, fof_v: 0, us_v: 100, fgn_v: 0, em_v: 0 });
    await profile('S_TEST_ALT', 100, { eq_v: 0, bd_v: 0, cash_v: 100, oth_v: 0, fof_v: 0, us_v: 0, fgn_v: 0, em_v: 0 });
    await profile('S_TEST_VAL', 100, { eq_v: 100, bd_v: 0, cash_v: 0, oth_v: 0, fof_v: 0, us_v: 100, fgn_v: 0, em_v: 0, us_eq_v: 100, fgn_eq_v: 0 });
    await storeFullLookThrough(ctx());
    const m = (await db().query(`SELECT full_mix, equity_pct FROM fund_profile WHERE series_id = 'S_TEST_TOP'`)).rows[0];
    expect(Number(m.equity_pct)).toBe(0);
    expect(m.full_mix.equityPct).toBeCloseTo(40, 6);
    expect(m.full_mix.bondPct).toBeCloseTo(20, 6);
    expect(m.full_mix.cashPct).toBeCloseTo(20, 6);
    expect(m.full_mix.lookThroughPct).toBeCloseTo(80, 6);
    expect(m.full_mix.leiPct).toBeCloseTo(30, 6);
    expect(m.full_mix.mmfPct).toBeCloseTo(10, 6);
    expect(m.full_mix.altFundsPct).toBeCloseTo(10, 6);
    expect(m.full_mix.altKinds).toEqual(['ALT_MACRO']);
    expect(m.full_mix.usEquityPct).toBeCloseTo(28, 6);
    expect(m.full_mix.foreignEquityPct).toBeCloseTo(12, 6);
    expect(logs.some((l) => /^complete look-through \(a reading, stored whatever the setting says\): .*, settled after \d+ pass/.test(l))).toBe(true);
    expect(m.full_mix.settled).toBe(true);
    expect(logs.some((l) => /; 1 found by LEI left out \(leiDropped/.test(l))).toBe(true);
  });

  it('the option reading: the latest report\'s equity options, and the written calls\' cover of its net assets', async () => {
    await profile('S_TEST_OPT', 900, { eq_v: 900, bd_v: 0, cash_v: 0, oth_v: 0, fof_v: 0, us_v: 900, fgn_v: 0, em_v: 0 });
    await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, pct_value, asset_cat) VALUES ('A_S_TEST_OPT', 'S_TEST_OPT', '2026-09-30', 'E1', 900, 90, 'EC')`);
    await opt('call', true, 'NC', -1, 100, 4);
    await opt('call', true, 'NS', -200, null, 2.5);
    await opt('put', false, 'NC', 1, 100, 3);
    await opt('put', true, 'NC', -1, 100, 2);
    await opt('call', false, 'NC', 1, 100, 1, '2026-09-30', { ocur: null });
    await opt(null, null, 'NC', 1, 100, 1);
    await opt('call', true, 'NC', -50, 100, 100, '2026-06-30');
    await storeOptionReadings(ctx());
    const r = (await db().query(`SELECT option_reading FROM fund_profile WHERE series_id = 'S_TEST_OPT'`)).rows[0].option_reading;
    expect(r).toEqual({ writtenCalls: 2, purchasedPuts: 1, writtenPuts: 1, purchasedCalls: 1, writtenCallCoverPct: 90, unplainOptions: 0, purchasedPutCoverPct: 30, expirations: 1, strikes: 5, lowestWrittenCallStrike: 2.5, highestPurchasedPutStrike: 3 });
    expect((await db().query(`SELECT option_reading FROM fund_profile WHERE series_id = 'S_TEST_STK'`)).rows[0].option_reading).toBeNull();
  });

  it('an option whose terms are not plain (a strike in euros, a written call filed with a positive balance) gives no cover; an undated one, no count of expiration dates', async () => {
    await profile('S_TEST_OPT2', 1000, { eq_v: 1000, bd_v: 0, cash_v: 0, oth_v: 0, fof_v: 0, us_v: 0, fgn_v: 1000, em_v: 0 });
    await opt('call', true, 'NC', -10, 10, 6450, '2026-09-30', { series: 'S_TEST_OPT2', currency: 'EUR', ocur: 'EUR' });
    await opt('call', true, 'NC', 5, 100, 50, '2026-09-30', { series: 'S_TEST_OPT2', exp: null });
    await storeOptionReadings(ctx());
    const r = (await db().query(`SELECT option_reading FROM fund_profile WHERE series_id = 'S_TEST_OPT2'`)).rows[0].option_reading;
    expect(r).toMatchObject({ writtenCalls: 2, unplainOptions: 2, writtenCallCoverPct: null, purchasedPutCoverPct: null, expirations: null });
  });
});
