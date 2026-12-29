import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { markFundStatus } from '../src/ingest/universe.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('which money market funds are active (database)', () => {
  const db = () => client as pg.Client;
  beforeAll(async () => {
    await db().query('BEGIN');
    await db().query(`INSERT INTO funds (series_id, name, is_money_market) VALUES ('S_TEST_MM_BOTH', 'Made-up Federal Money Fund', true), ('S_TEST_MM_MFP', 'Made-up August Money Fund', true),
      ('S_TEST_MM_CEN', 'Made-up Municipal Money Fund', true), ('S_TEST_MM_OLD', 'Made-up Closed Money Fund', true), ('S_TEST_MM_BOND', 'Made-up Bond Fund', false)`);
    await db().query(`INSERT INTO ncen_facts (series_id, accession, period_end) VALUES ('S_TEST_MM_BOTH', 'zz-1', CURRENT_DATE - 100), ('S_TEST_MM_MFP', 'zz-2', CURRENT_DATE - interval '16 months'),
      ('S_TEST_MM_CEN', 'zz-3', CURRENT_DATE - interval '14 months'), ('S_TEST_MM_OLD', 'zz-4', CURRENT_DATE - interval '16 months'), ('S_TEST_MM_BOND', 'zz-5', CURRENT_DATE - 100)`);
    await db().query(`INSERT INTO nmfp_class_months (class_id, month, series_id, accession, report_date) SELECT 'C_' || s, d, s, 'zz-mfp-' || s, d FROM (VALUES
      ('S_TEST_MM_BOTH', date_trunc('month', CURRENT_DATE - interval '1 month')::date), ('S_TEST_MM_MFP', date_trunc('month', CURRENT_DATE - interval '2 months')::date),
      ('S_TEST_MM_OLD', date_trunc('month', CURRENT_DATE - interval '9 months')::date), ('S_TEST_MM_BOND', date_trunc('month', CURRENT_DATE - interval '1 month')::date)) v(s, d)`);
  });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  it('by a recent monthly report or a recent yearly filing; neither counts for another kind of fund', async () => {
    await markFundStatus({ db: db() } as never);
    const r = await db().query(`SELECT series_id, status FROM funds WHERE series_id LIKE 'S_TEST_MM_%'`);
    expect(Object.fromEntries(r.rows.map((x: { series_id: string; status: string }) => [x.series_id, x.status]))).toEqual({
      S_TEST_MM_BOTH: 'active', S_TEST_MM_MFP: 'active', S_TEST_MM_CEN: 'active', S_TEST_MM_OLD: 'inactive', S_TEST_MM_BOND: 'inactive',
    });
  });
});
