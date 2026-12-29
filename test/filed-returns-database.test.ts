// Reports whose company files the newest month first, or fractions, as the database keeps them. All funds are made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { filedReturnsLine, readFiledReturns } from '../src/data/filed-returns.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

const QUARTERS = ['2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
const MARKET = [0.031, -0.024, 0.012, 0.044, -0.037, 0.006, -0.018, 0.027, 0.052, -0.041, 0.009, 0.035, 0.022, -0.011, -0.043, 0.018, 0.004, 0.047];
const monthOf = (i: number): string => new Date(Date.UTC(2024, 9 + i, 1)).toISOString().slice(0, 10);

describe.skipIf(!hasDatabase())('monthly returns as their company means them (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('TRUNCATE funds, share_classes, class_monthly_returns, nport_filings, nport_filed_returns CASCADE'); });

  /** One fund with one class; `bend` gives the three figures the company writes, null for an empty one. */
  const report = async (n: number, q: number, rets: Array<number | null>, accession = `A${n}-${q}`, filed = QUARTERS[q]!) => {
    await query(`INSERT INTO nport_filings (accession, cik, series_id, report_date, filing_date) SELECT $1, 'K' || (CASE WHEN $2 < 14 THEN $2 % 5 ELSE $2 END), 'S' || $2, $3::date, $4::date + 60`, [accession, n, QUARTERS[q], filed]);
    for (const [i, x] of rets.entries()) {
      if (x === null) continue;
      await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret, accession) VALUES ($1, $2, 'nport', $3, $4)
        ON CONFLICT (class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret, accession = EXCLUDED.accession`, [`C${n}`, monthOf(q * 3 + i), x.toFixed(10), accession]);
    }
  };
  const fund = async (n: number, bend: (rets: number[], q: number) => Array<number | null> = (r) => r, group: string | null = 'US_LARGE_BLEND') => {
    await query(`INSERT INTO funds (series_id, name, status, peer_group_code) VALUES ($1, $1, 'active', $2)`, [`S${n}`, group]);
    await query(`INSERT INTO share_classes (class_id, series_id) VALUES ($1, $2)`, [`C${n}`, `S${n}`]);
    for (const q of QUARTERS.keys()) await report(n, q, bend(MARKET.slice(q * 3, q * 3 + 3).map((x) => x + n / 100_000), q));
  };
  const market = async (group: string | null = 'US_LARGE_BLEND') => { for (let n = 0; n < 14; n++) await fund(n, undefined, group); };
  const months = async (n: number) => (await query<{ month: string; ret: number }>(`SELECT month::text AS month, ret FROM class_monthly_returns WHERE class_id = $1 AND source = 'nport' ORDER BY month`, [`C${n}`])).map((r) => [r.month, Number(r.ret)]);
  const truth = (n: number, from = 0) => MARKET.map((x, i) => [monthOf(i), Number((x + n / 100_000).toFixed(10))]).slice(from);

  it('puts each return into its month, keeps the filed figures, and doing it again changes nothing', async () => {
    await market();
    await fund(20, (r) => [...r].reverse());
    await fund(21, (r) => r.map((x) => x / 100));
    const s = await readFiledReturns();
    expect(s).toMatchObject({ funds: 2, companies: 2, turned: 1, fractions: 1, sinceJanuary: 0, written: 30, removed: 0 });
    expect(await months(20)).toEqual(truth(20));
    expect(await months(21)).toEqual(truth(21));
    expect(await months(3)).toEqual(truth(3));
    const kept = await query<{ ret: number }>(`SELECT ret FROM nport_filed_returns WHERE class_id = 'C20' ORDER BY month LIMIT 3`);
    expect(kept.map((r) => Number(r.ret))).toEqual([0.0122, -0.0238, 0.0312]);
    expect(await readFiledReturns()).toMatchObject({ funds: 2, written: 0, removed: 0 });
    expect(await months(20)).toEqual(truth(20));
    expect(filedReturnsLine(s)).toContain('2 funds of 2 companies');
  });

  it('a month written in percent among fractions stays as it was filed', async () => {
    await market();
    await fund(21, (r, q) => r.map((x, i) => (q === 2 && i === 1 ? x : x / 100)));
    expect(await readFiledReturns()).toMatchObject({ funds: 1, fractions: 1, written: 17 });
    expect(await months(21)).toEqual(truth(21));
    expect(await readFiledReturns()).toMatchObject({ written: 0, removed: 0 });
  });

  it('a report loaded again, and one corrected later, are put right again', async () => {
    await market();
    await fund(20, (r) => [...r].reverse());
    await readFiledReturns();
    // the loader writes the filed figures of the same report over the ones put right
    await query(`UPDATE class_monthly_returns r SET ret = f.ret FROM nport_filed_returns f WHERE f.class_id = r.class_id AND f.month = r.month AND f.accession = 'A20-1' AND r.class_id = 'C20'`);
    const now = MARKET.slice(6, 9).map((x) => x + 0.001);
    await report(20, 2, [...now].reverse(), 'A20-2-corrected', '2026-01-31');
    await readFiledReturns();
    const want = truth(20).map((r, i) => (i >= 6 && i < 9 ? [r[0], Number(now[i - 6]!.toFixed(10))] : r));
    expect(await months(20)).toEqual(want);
  });

  it('the first report of a class: its first return stands in the month it belongs to', async () => {
    await market();
    // the class began in the last month of the first quarter; the company writes that month first and leaves the others empty
    await fund(20, (r, q) => (q === 0 ? [r[2]!, null, null] : [...r].reverse()));
    expect(await readFiledReturns()).toMatchObject({ funds: 1, removed: 1 });
    expect(await months(20)).toEqual(truth(20, 2));
  });

  it('changes nothing without peer groups to compare with', async () => {
    await market(null);
    await fund(20, (r) => [...r].reverse(), null);
    expect(await readFiledReturns()).toMatchObject({ funds: 0, written: 0, removed: 0 });
  });
});
