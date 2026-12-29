// The price vendor's months from before a share class existed belong to an earlier fund with the same ticker. All made up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { VENDOR_BEFORE_START_SQL } from '../src/data/returns.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

describe.skipIf(!hasDatabase())('the vendor\'s months from before a class began', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });

  it('are dropped, and kept where the class or its reports are older than the date on file', async () => {
    const fund = async (n: number, fundDate: string | null, classDate: string | null, months: Record<string, string[]>, extended = false) => {
      await query('INSERT INTO funds (series_id, name, inception_date) VALUES ($1, $2, $3)', [`S${n}`, `Acme ${n}`, fundDate]);
      await query('INSERT INTO share_classes (class_id, series_id, inception_date) VALUES ($1, $2, $3)', [`C${n}`, `S${n}`, classDate]);
      for (const [source, list] of Object.entries(months)) for (const m of list) await query('INSERT INTO class_monthly_returns (class_id, month, source, ret, extended_from) VALUES ($1, $2, $3, 0.01, $4)', [`C${n}`, `${m}-01`, source, extended ? 'C1' : null]);
    };
    const tiingo = ['2020-05', '2023-11', '2023-12', '2024-01'];
    await fund(1, null, '2023-12-15', { tiingo, nport: ['2024-01'] });
    await fund(2, '2023-12-15', null, { tiingo, nport: [] });                       // only the fund's date is on file
    await fund(3, '2010-01-04', '2023-12-15', { tiingo, nport: ['2024-01'] });      // a new class of an old fund
    await fund(4, null, null, { tiingo, nport: [] });                               // no date: nothing is known
    await fund(5, null, '2023-12-15', { tiingo, nport: ['2019-08'] });              // its reports show that the date is wrong
    await fund(6, null, '2023-12-15', { tiingo, nport: ['2023-11'] });              // the first report's month before: kept as filed
    await fund(7, null, '2023-12-15', { tiingo, nport: ['2024-01'] }, true);        // borrowed from an older class on purpose
    await fund(8, '2023-12-15', null, { tiingo, nport: ['2024-01'] });              // another class of the fund reported long before
    await query(`INSERT INTO share_classes (class_id, series_id) VALUES ('C80', 'S8')`);
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C80', '2019-08-01', 'nport', 0.01)`);
    await fund(9, null, '2023-12-15', { tiingo, nport: ['2024-01'] });              // the same, but this class has a date of its own
    await query(`INSERT INTO share_classes (class_id, series_id) VALUES ('C90', 'S9')`);
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C90', '2019-08-01', 'nport', 0.01)`);
    await fund(10, null, '2023-12-15', { tiingo, nport: ['2024-01'] });             // a zero in a report is no proof of an older class
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C10', '2019-08-01', 'nport', 0)`);
    await query(VENDOR_BEFORE_START_SQL);
    const left = Object.fromEntries((await query<{ class_id: string; months: string[] }>(`SELECT class_id, array_agg(to_char(month, 'YYYY-MM') ORDER BY month) AS months FROM class_monthly_returns WHERE source = 'tiingo' GROUP BY class_id`)).map((r) => [r.class_id, r.months]));
    const own = ['2023-12', '2024-01'];
    expect(left).toEqual({ C1: own, C2: own, C3: own, C4: tiingo, C5: tiingo, C6: ['2023-11', ...own], C7: tiingo, C8: tiingo, C9: own, C10: own });
  });
});
