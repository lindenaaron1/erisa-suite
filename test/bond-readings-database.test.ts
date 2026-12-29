import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv } from '../src/config/settings.js';
import { bondReadingsSql, buildFundProfiles } from '../src/ingest/universe.js';
import { holdingDurationFromFiling } from '../src/engine/classify.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the bond readings of the profile build (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  type H = [string, string, string, number, string, string, string | null, string | null, number | null, string | null];
  let n = 0;
  const add = async (rows: H[], issuerCat = 'CORP') => {
    for (const [series, asOf, hid, v, assetCat, country, currency, maturity, coupon, couponType] of rows)
      await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, asset_cat, issuer_cat, issuer_country, currency, maturity_date, coupon_rate, coupon_type, issuer_name)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`, [`A_${series}_${asOf}`, series, asOf, hid, v, assetCat, issuerCat, country, currency, maturity, coupon, couponType, `Made-up issuer ${++n}`]);
  };
  const years = (from: string, to: string) => Math.min(30, Math.max(0, (Date.parse(to) - Date.parse(from)) / 86_400_000 / 365.25));
  const readings = async (ids: string[]) => new Map((await db().query(bondReadingsSql({ series: true }), [ids])).rows.map((r) => [r.series_id as string, r]));

  it('the duration from the filing, the floating share and the foreign share by currency, latest report only', async () => {
    await add([
      ['S_TEST_1', '2026-09-30', 'H1', 100, 'DBT', 'US', 'USD', '2036-09-30', 5, 'Fixed'],
      ['S_TEST_1', '2026-09-30', 'H2', 100, 'DBT', 'US', 'USD', '2036-09-30', 5.6, 'Floating'],
      ['S_TEST_1', '2026-09-30', 'H3', 100, 'ABS-MBS', 'US', 'USD', '2056-09-30', 6, 'Fixed'],
      ['S_TEST_1', '2026-09-30', 'H4', 100, 'ABS-CBDO', 'KY', 'USD', '2038-09-30', 7, 'Floating'],
      ['S_TEST_1', '2026-09-30', 'H5', 100, 'EC', 'US', 'USD', null, null, null],
      ['S_TEST_1', '2026-06-30', 'H0', 1000, 'DBT', 'GB', 'GBP', '2046-06-30', 4, 'Floating'],
      ['S_TEST_2', '2026-09-30', 'H6', 100, 'ABS-O', 'US', 'EUR', '2029-09-30', 3, 'Fixed'],
      ['S_TEST_2', '2026-09-30', 'H7', 100, 'DBT', 'US', 'USD', '2029-09-30', 4, null],
      ['S_TEST_1', '2026-09-30', 'HD1', -5, 'DIR', 'US', 'USD', null, null, null],
      ['S_TEST_1', '2026-09-30', 'HD2', 3, 'DIR', 'US', 'USD', null, null, null],
      ['S_TEST_1', '2026-06-30', 'HD0', 3, 'DIR', 'US', 'USD', null, null, null],
    ]);
    const rows = await readings(['S_TEST_1', 'S_TEST_2']);
    const d = (assetCat: string, couponType: string | null, couponPct: number, to: string) => holdingDurationFromFiling({ assetCat, couponType, couponPct, years: years('2026-09-30', to) })!;
    const one = rows.get('S_TEST_1')!;
    expect(Number(one.duration_from_filing_years)).toBeCloseTo((d('DBT', 'Fixed', 5, '2036-09-30') + d('DBT', 'Floating', 5.6, '2036-09-30') + d('ABS-MBS', 'Fixed', 6, '2056-09-30') + d('ABS-CBDO', 'Floating', 7, '2038-09-30')) / 4, 6);
    expect(Number(one.floating_pct)).toBeCloseTo(50, 6);
    expect(Number(one.foreign_pct_by_currency)).toBeCloseTo(0, 6);
    expect(Number(one.fgn_v_ccy)).toBeCloseTo(0, 6);
    expect(one.report_as_of).toBe('2026-09-30');
    expect(Number(one.rate_deriv_count)).toBe(2);
    const two = rows.get('S_TEST_2')!;
    expect(Number(two.rate_deriv_count)).toBe(0);
    expect(Number(two.duration_from_filing_years)).toBeCloseTo((d('ABS-O', 'Fixed', 3, '2029-09-30') + d('DBT', null, 4, '2029-09-30')) / 2, 6);
    expect(Number(two.floating_pct)).toBeCloseTo(0, 6);
    expect(Number(two.foreign_pct_by_currency)).toBeCloseTo(50, 6);
  });

  it('every branch of the rule, one fund per case, as the pure rule counts it', async () => {
    const AS_OF = '2026-09-30';
    const cases: Array<[string, string, string | null, number | null, string | null]> = [
      ['DBT', 'Fixed', 5, '2036-09-30'], ['DBT', null, 5, '2036-09-30'], ['DBT', 'None', 0, '2036-09-30'], ['DBT', 'Floating', 5.6, '2036-09-30'],
      ['DBT', 'Floating', 5.6, '2026-11-05'], ['DBT', 'Variable', 4, '2036-09-30'], ['DBT', 'Fixed', 5, null],
      ['ABS-MBS', 'Fixed', 6, '2056-09-30'], ['ABS-MBS', 'Fixed', 6, '2028-09-30'], ['ABS-MBS', null, 6, null], ['ABS-MBS', 'Floating', 6, '2056-09-30'], ['ABS-MBS', 'Variable', 6, '2056-09-30'],
      ['ABS-CBDO', 'Floating', 7, '2038-09-30'], ['ABS-O', 'Fixed', 4, '2028-03-30'], ['ABS-O', 'Fixed', 4, null], ['ABS-APCP', 'Variable', 4, '2046-09-30'], ['SN', 'Fixed', 5, '2035-09-30'],
      ['LON', 'Floating', 9, '2032-09-30'], ['LON', null, 9, '2032-09-30'], ['LON', 'Fixed', 8, '2031-09-30'], ['LON', 'Variable', 9, '2032-09-30'], ['LON', 'Floating', 9, '2026-10-30'],
      ['LON', 'Fixed', 8, null], ['SN', 'Floating', 5, '2035-09-30'], ['LON', 'None', 0, '2032-09-30'],
    ].map(([cat, type, coupon, mat], i) => [`S_TEST_C${i}`, cat as string, type as string | null, coupon as number | null, mat as string | null]);
    for (const [sid, cat, type, coupon, mat] of cases) await add([[sid, AS_OF, `HC_${sid}`, 100, cat, 'US', 'USD', mat, coupon, type]]);
    const rows = await readings(cases.map((c) => c[0]));
    for (const [sid, cat, type, coupon, mat] of cases) {
      const want = holdingDurationFromFiling({ assetCat: cat, couponType: type, couponPct: coupon, years: mat ? years(AS_OF, mat) : null });
      const got = rows.get(sid)?.duration_from_filing_years;
      if (want === null) expect(got, `${sid} ${cat} ${type} ${mat}`).toBeNull();
      else expect(Number(got), `${sid} ${cat} ${type} ${mat}`).toBeCloseTo(want, 6);
    }
    await add(Array.from({ length: 10 }, (_, i): H => ['S_TEST_FR', AS_OF, `HF_${i}`, 100, 'DBT', 'US', 'USD', '2036-09-30', 0.05, 'Fixed']));
    const fr = (await readings(['S_TEST_FR'])).get('S_TEST_FR')!;
    expect(Number(fr.duration_from_filing_years)).toBeCloseTo(holdingDurationFromFiling({ assetCat: 'DBT', couponType: 'Fixed', couponPct: 5, years: years(AS_OF, '2036-09-30') })!, 6);
    await add([['S_TEST_RF', AS_OF, 'HR_1', 100, 'DBT', 'US', 'USD', '2036-09-30', 5, 'Floating']], 'RF');
    await add([['S_TEST_HF', AS_OF, 'HH_1', 100, 'DBT', 'US', 'USD', '2036-09-30', 5, 'Floating']]);
    const hid = (await db().query(`SELECT id FROM holdings WHERE series_id = 'S_TEST_HF'`)).rows[0].id;
    await db().query(`INSERT INTO holding_funds (holding_id, series_id, under_series_id, matched_by) VALUES ($1, 'S_TEST_HF', NULL, 'tag')`, [hid]);
    const fx = await readings(['S_TEST_RF', 'S_TEST_HF']);
    for (const sid of ['S_TEST_RF', 'S_TEST_HF']) { expect(fx.get(sid)?.duration_from_filing_years ?? null, sid).toBeNull(); expect(fx.get(sid)?.floating_pct ?? null, sid).toBeNull(); }
  });

  it('the whole profile build, every setting off, stores the readings and carries the foreign share by currency through a fund of funds', async () => {
    const others = Number((await db().query(`SELECT COUNT(*) AS n FROM holdings WHERE series_id NOT LIKE 'S\\_TEST\\_%'`)).rows[0].n);
    expect(others, 'the whole profile build is checked only on a database holding no other holdings (the cloud\'s empty one); this one holds some, so the test did not run its cases').toBe(0);
    const AS_OF = '2026-09-30';
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_TEST_UNDER', 'Acme Loan Obligation Fund (made up)', 'active'), ('S_TEST_FOF', 'Acme Fund of Funds (made up)', 'active') ON CONFLICT (series_id) DO NOTHING`);
    await db().query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C_TEST_UNDER', 'S_TEST_UNDER', 'ZZQ3A') ON CONFLICT (class_id) DO NOTHING`);
    await add([['S_TEST_UNDER', AS_OF, 'HU_1', 100, 'ABS-CBDO', 'KY', 'USD', '2038-09-30', 7, 'Floating']]);
    await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, asset_cat, issuer_cat, issuer_country, currency, issuer_name, ticker)
      VALUES ('A_S_TEST_FOF', 'S_TEST_FOF', $1, 'HO_1', 100, 'RF', 'RF', 'US', 'USD', 'Acme Loan Obligation Fund', 'ZZQ3A')`, [AS_OF]);
    const ctx = { db: db(), settings: defaultSettings(), log: () => undefined } as unknown as JobContext;
    await buildFundProfiles(ctx);
    const p = new Map((await db().query(`SELECT series_id, foreign_pct, foreign_pct_by_currency, duration_years, duration_from_filing_years, floating_pct, rate_deriv_count FROM fund_profile WHERE series_id IN ('S_TEST_UNDER', 'S_TEST_FOF', 'S_TEST_1')`)).rows.map((r) => [r.series_id as string, r]));
    expect(Number(p.get('S_TEST_1')!.rate_deriv_count)).toBe(2);
    const under = p.get('S_TEST_UNDER')!;
    expect(Number(under.foreign_pct)).toBeCloseTo(100, 6);
    expect(Number(under.foreign_pct_by_currency)).toBeCloseTo(0, 6);
    expect(Number(under.duration_years)).toBeCloseTo(3, 6);
    expect(Number(under.duration_from_filing_years)).toBeCloseTo(0.25, 6);
    expect(Number(under.floating_pct)).toBeCloseTo(100, 6);
    const fof = p.get('S_TEST_FOF')!;
    expect(Number(fof.foreign_pct)).toBeCloseTo(100, 6);
    expect(Number(fof.foreign_pct_by_currency)).toBeCloseTo(0, 6);
  });
});
