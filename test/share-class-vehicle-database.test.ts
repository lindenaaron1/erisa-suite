import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { classIsEtfSql, classVehicleSql } from '../src/engine/vehicle.js';
import { buildWhere, parseFilters } from '../src/engine/universe-filters.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the share class decides whether it is the ETF (database)', () => {
  const db = () => client as pg.Client;
  beforeAll(async () => {
    await db().query('BEGIN');
    await db().query(`INSERT INTO funds (series_id, name, is_etf, vehicle) VALUES ('S_TEST_VEH_MIX', 'Made-up Growth Index Fund', true, 'etf'), ('S_TEST_VEH_ONE', 'Made-up One-Class ETF', true, 'etf'), ('S_TEST_VEH_MF', 'Made-up Mutual Fund', false, 'mutual_fund')`);
    await db().query(`INSERT INTO share_classes (class_id, series_id, class_name, ticker) VALUES
      ('C_TEST_VEH_ADM', 'S_TEST_VEH_MIX', 'Admiral Shares', 'ZZADX'), ('C_TEST_VEH_INV', 'S_TEST_VEH_MIX', 'Investor Shares', 'ZZINX'), ('C_TEST_VEH_ETF', 'S_TEST_VEH_MIX', 'ETF Shares', 'ZZETF'),
      ('C_TEST_VEH_ONE', 'S_TEST_VEH_ONE', NULL, 'ZZONE'), ('C_TEST_VEH_MF', 'S_TEST_VEH_MF', 'Class I', 'ZZMFX')`);
  });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  it('the SQL rule: Admiral and Investor are mutual fund classes, the ETF class and a one-class ETF are ETFs', async () => {
    const r = await db().query(`SELECT sc.class_id, ${classIsEtfSql()} AS is_etf, ${classVehicleSql()} AS vehicle FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id LIKE 'C_TEST_VEH_%' ORDER BY sc.class_id`);
    expect(r.rows).toEqual([
      { class_id: 'C_TEST_VEH_ADM', is_etf: false, vehicle: 'mutual_fund' },
      { class_id: 'C_TEST_VEH_ETF', is_etf: true, vehicle: 'etf' },
      { class_id: 'C_TEST_VEH_INV', is_etf: false, vehicle: 'mutual_fund' },
      { class_id: 'C_TEST_VEH_MF', is_etf: false, vehicle: 'mutual_fund' },
      { class_id: 'C_TEST_VEH_ONE', is_etf: true, vehicle: 'etf' },
    ]);
  });

  it('the Kind filter: ETFs finds the ETF classes only; mutual funds finds the Admiral and Investor classes', async () => {
    const pick = async (kind: string) => {
      const w = buildWhere(parseFilters({ kind, status: 'all' }), 1, 'now()::date');
      const r = await db().query(`SELECT sc.class_id FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id LIKE 'C_TEST_VEH_%'${w.sql} ORDER BY sc.class_id`, w.params);
      return r.rows.map((x: { class_id: string }) => x.class_id);
    };
    expect(await pick('etf')).toEqual(['C_TEST_VEH_ETF', 'C_TEST_VEH_ONE']);
    expect(await pick('mutual_fund')).toEqual(['C_TEST_VEH_ADM', 'C_TEST_VEH_INV', 'C_TEST_VEH_MF']);
  });
});
