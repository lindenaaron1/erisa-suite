import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { refreshFundNames } from '../src/ingest/fund-names.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

describe.skipIf(!hasDatabase())('fund names from the newer filing', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  const nport = (series: string, name: string, date: string) => query(`INSERT INTO nport_filings (accession, series_id, series_name, report_date, filing_date) VALUES ($1, $2, $3, $4, $4)`, [`${series}-${date}`, series, name, date]);
  const ncen = (series: string, name: string, date: string) => query(`INSERT INTO ncen_facts (series_id, accession, period_end, fund_name) VALUES ($1, $2, $3, $4)`, [series, `${series}-${date}`, date, name]);

  it('takes the newer filing, keeps the name of a fund entered by hand, and changes nothing the second time', async () => {
    await query(`INSERT INTO funds (series_id, name, is_manual) VALUES ('S800000001', 'Old Cedar Fund', false), ('S800000002', 'Old Birch Fund', false), ('S800000003', 'Maple Trust', true), ('S800000004', 'Willow Fund', false)`);
    await nport('S800000001', 'Cedar Growth Fund', '2026-06-30'); await ncen('S800000001', 'Cedar Fund', '2025-12-31');
    await nport('S800000002', 'Birch Fund', '2026-03-31'); await ncen('S800000002', 'Birch Value Fund', '2026-05-31');
    await nport('S800000003', 'Another Name', '2026-06-30');
    expect(await refreshFundNames(getPool())).toBe(2);
    const names = Object.fromEntries((await query<{ series_id: string; name: string }>('SELECT series_id, name FROM funds')).map((r) => [r.series_id, r.name]));
    expect(names).toEqual({ S800000001: 'Cedar Growth Fund', S800000002: 'Birch Value Fund', S800000003: 'Maple Trust', S800000004: 'Willow Fund' });
    expect(await refreshFundNames(getPool())).toBe(0);
  });
});
