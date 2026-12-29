// Two figures the program derives from what it has stored: a money market class's monthly return from the yield in
// its monthly filing, and the average of a class's Fund Scores over one, three and five years. All funds are made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { deriveNmfpReturns } from '../src/ingest/nmfp.js';
import { addMonths } from '../src/ingest/tsv.js';
import { rollups } from '../src/scoring/score-job.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

describe.skipIf(!hasDatabase())('figures derived from stored ones (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => {
    await query('TRUNCATE funds, share_classes, class_monthly_returns, nmfp_class_months, nmfp_vendor_checks, series_net_assets, fund_scores, score_rollups, score_runs RESTART IDENTITY CASCADE');
  });

  describe('a money market class\'s monthly return from its filed yield', () => {
    const fund = (series: string, moneyMarket = true) => query(`INSERT INTO funds (series_id, name, is_money_market) VALUES ($1, $2, $3)`, [series, `Acme Fund ${series}`, moneyMarket]);
    const shareClass = (id: string, series: string) => query(`INSERT INTO share_classes (class_id, series_id) VALUES ($1, $2)`, [id, series]);
    const filed = (id: string, series: string, month: string, o: { avg?: number | null; day?: number | null; assets?: number | null }) =>
      query(`INSERT INTO nmfp_class_months (class_id, month, series_id, accession, report_date, net_yield_7d_avg, net_yield_7d, net_assets) VALUES ($1, $2::date, $3, $4, $2::date, $5, $6, $7)`,
        [id, month, series, `acc-${id}-${month}`, o.avg ?? null, o.day ?? null, o.assets ?? null]);
    const returns = async () => Object.fromEntries((await query<{ class_id: string; month: string; ret: string }>(
      `SELECT class_id, month::text AS month, ret FROM class_monthly_returns WHERE source = 'nmfp' ORDER BY class_id, month`)).map((r) => [`${r.class_id} ${r.month.slice(0, 7)}`, Number(r.ret)]));

    it('is the yield times the days of the month over 365, whether the filer wrote a fraction or a percent', async () => {
      await fund('S000000001');
      for (const c of ['C000000011', 'C000000012', 'C000000013', 'C000000014', 'C000000015']) await shareClass(c, 'S000000001');
      // 3.65% a year, written as a fraction: April has 30 days, May 31
      await filed('C000000011', 'S000000001', '2026-04-01', { avg: 0.0365 });
      await filed('C000000011', 'S000000001', '2026-05-01', { day: 0.0365 });               // only the yield of the last day is filed
      await filed('C000000012', 'S000000001', '2026-04-01', { avg: 3.65 });                 // written as a percent
      await filed('C000000013', 'S000000001', '2026-04-01', { avg: 0.2 });                  // 20% a year is still a fraction
      await filed('C000000014', 'S000000001', '2026-04-01', {});                            // no yield filed: no return
      // a year of very low yields: 0.05% a year is 0.0005; a filer that writes 0.05 means percent
      await filed('C000000011', 'S000000001', '2021-06-01', { avg: 0.0005 });
      await filed('C000000012', 'S000000001', '2021-06-01', { avg: 0.0004 });
      await filed('C000000013', 'S000000001', '2021-06-01', { avg: 0.0006 });
      await filed('C000000015', 'S000000001', '2021-06-01', { avg: 0.05 });
      // a filing for a class the program does not know
      await filed('C000000099', 'S000000001', '2026-04-01', { avg: 0.0365 });

      const r = await deriveNmfpReturns(worldContext());
      expect(r).toEqual({ months: 8, checks: 0, flagged: 0 });
      const got = await returns();
      expect(Object.keys(got)).toHaveLength(8);
      expect(got['C000000011 2026-04']).toBeCloseTo(0.0365 * 30 / 365, 12);
      expect(got['C000000011 2026-05']).toBeCloseTo(0.0365 * 31 / 365, 12);
      expect(got['C000000012 2026-04']).toBeCloseTo(0.0365 * 30 / 365, 12);
      expect(got['C000000013 2026-04']).toBeCloseTo(0.2 * 30 / 365, 12);
      expect(got['C000000011 2021-06']).toBeCloseTo(0.0005 * 30 / 365, 12);
      expect(got['C000000015 2021-06']).toBeCloseTo(0.0005 * 30 / 365, 12);
      expect(got['C000000014 2026-04']).toBeUndefined();
      expect(got['C000000099 2026-04']).toBeUndefined();
      // each class's first month with a return of its own
      expect((await query<{ class_id: string; m: string | null }>(`SELECT class_id, first_return_month::text AS m FROM share_classes ORDER BY class_id`)).map((c) => c.m)).toEqual(['2021-06-01', '2021-06-01', '2021-06-01', null, '2021-06-01']);
      // a second run stores nothing twice
      expect((await deriveNmfpReturns(worldContext())).months).toBe(8);
      expect(Object.keys(await returns())).toHaveLength(8);
    });

    it('where only the yield of the last day is filed, a month has the middle of that day\'s and the one a month earlier', async () => {
      await fund('S000000001');
      for (const c of ['C000000011', 'C000000012']) await shareClass(c, 'S000000001');
      // rates rise by a whole point a month; the second class writes percents
      for (const [at, y] of [['2022-09-01', 0.02], ['2022-10-01', 0.03], ['2022-11-01', 0.04], ['2023-01-01', 0.045]] as const) {
        await filed('C000000011', 'S000000001', at, { day: y });
        await filed('C000000012', 'S000000001', at, { day: y * 100 });
      }
      await filed('C000000011', 'S000000001', '2023-02-01', { avg: 0.046, day: 0.05 });
      await deriveNmfpReturns(worldContext());
      const got = await returns();
      for (const c of ['C000000011', 'C000000012']) {
        expect(got[`${c} 2022-09`]).toBeCloseTo(0.02 * 30 / 365, 12);     // nothing before it
        expect(got[`${c} 2022-10`]).toBeCloseTo(0.025 * 31 / 365, 12);
        expect(got[`${c} 2022-11`]).toBeCloseTo(0.035 * 30 / 365, 12);
        expect(got[`${c} 2023-01`]).toBeCloseTo(0.045 * 31 / 365, 12);    // the month before it is missing
      }
      expect(got['C000000011 2023-02']).toBeCloseTo(0.046 * 28 / 365, 12);   // daily yields are filed
    });

    it('a yield of exactly zero is no return in a month when money market funds pay, and is one when they pay nothing', async () => {
      await fund('S000000001');
      const [empty, ...paying] = ['C000000011', 'C000000012', 'C000000013', 'C000000014'];
      for (const c of [empty!, ...paying]) await shareClass(c, 'S000000001');
      const month = async (at: string, zero: { avg?: number; day?: number }, others: number) => { await filed(empty!, 'S000000001', at, zero); for (const c of paying) await filed(c, 'S000000001', at, { avg: others }); };
      await month('2021-06-01', { avg: 0 }, 0.0001);
      await month('2022-08-01', { avg: 0 }, 0.02);      // at the line: a true zero is still possible
      await month('2022-09-01', { avg: 0 }, 0.0201);
      await month('2026-04-01', { avg: 0 }, 0.036);
      await month('2026-05-01', { day: 0 }, 0.036);     // only the yield of the last day is filed
      await month('2026-06-01', { avg: 0.0001 }, 0.036); // very low, but a figure
      // stored by an earlier version of the program
      await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ($1, '2026-04-01', 'nmfp', 0), ($2, '2026-04-01', 'nmfp', 0)`, [empty, paying[0]]);
      for (let run = 0; run < 2; run++) {
        await deriveNmfpReturns(worldContext());
        const got = await returns();
        expect(Object.keys(got).filter((k) => k.startsWith(empty!))).toEqual(['C000000011 2021-06', 'C000000011 2022-08', 'C000000011 2026-06']);
        expect(got[`${paying[0]} 2026-04`]).toBeCloseTo(0.036 * 30 / 365, 12);
        expect(Object.keys(got)).toHaveLength(3 + 3 * 6);
      }
    });

    it('a money market fund\'s assets are the sum of its classes in the filing, and the vendor\'s figure is checked against the return', async () => {
      await fund('S000000001'); await shareClass('C000000011', 'S000000001'); await shareClass('C000000012', 'S000000001');
      await fund('S000000002', false); await shareClass('C000000021', 'S000000002');
      await filed('C000000011', 'S000000001', '2026-04-01', { avg: 0.0365, assets: 700 });
      await filed('C000000012', 'S000000001', '2026-04-01', { avg: 0.0365, assets: 300 });
      await filed('C000000011', 'S000000001', '2026-05-01', { avg: 0.0365, assets: 800 });
      await filed('C000000012', 'S000000001', '2026-05-01', { avg: 0.0365 });               // no assets filed for this class
      await filed('C000000021', 'S000000002', '2026-05-01', { avg: 0.0365, assets: 5000 }); // not a money market fund on the fund's own record
      // the vendor agrees within a quarter point for one class and not for the other
      await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C000000011', '2026-04-01', 'tiingo', 0.0031), ('C000000012', '2026-04-01', 'tiingo', 0.0131)`);

      expect(await deriveNmfpReturns(worldContext())).toMatchObject({ checks: 2, flagged: 1 });
      expect(await query(`SELECT series_id, as_of::text AS as_of, net_assets::float AS net_assets FROM series_net_assets ORDER BY series_id, as_of`)).toEqual([
        { series_id: 'S000000001', as_of: '2026-04-30', net_assets: 1000 }, { series_id: 'S000000001', as_of: '2026-05-31', net_assets: 800 },
      ]);
      expect(await query(`SELECT series_id, latest_net_assets::float AS assets, latest_net_assets_date::text AS d FROM funds ORDER BY series_id`)).toEqual([
        { series_id: 'S000000001', assets: 800, d: '2026-05-31' }, { series_id: 'S000000002', assets: null, d: null },
      ]);
      expect(await query(`SELECT class_id, flagged FROM nmfp_vendor_checks ORDER BY class_id`)).toEqual([{ class_id: 'C000000011', flagged: false }, { class_id: 'C000000012', flagged: true }]);
    });
  });

  describe('the average of a class\'s Fund Scores over one, three and five years', () => {
    const AS_OF = '2026-09-01';
    let run = '';
    beforeEach(async () => { run = (await query<{ id: string }>(`INSERT INTO score_runs (as_of, finished_at) VALUES ($1, now()) RETURNING id`, [AS_OF]))[0]!.id; });
    /** One score for each of the last `scores.length` months up to the month scored; null leaves a month out. */
    const scored = async (classId: string, scores: Array<number | null>, isScored = true) => {
      for (const [i, s] of scores.entries()) {
        if (s === null) continue;
        await query(`INSERT INTO fund_scores (class_id, as_of, run_id, series_id, group_code, scored, score) VALUES ($1, $2::date, $3, 'S000000001', 'US_LARGE_BLEND', $4, $5)`, [classId, addMonths(AS_OF, i - (scores.length - 1)), run, isScored, s]);
      }
    };
    const rollup = async (classId: string) => (await query<{ avg_12: string | null; avg_36: string | null; avg_60: string | null; months_12: number; months_36: number; months_60: number }>(
      `SELECT avg_12, avg_36, avg_60, months_12, months_36, months_60 FROM score_rollups WHERE class_id = $1 AND as_of = $2`, [classId, AS_OF]))[0];
    const num = (x: string | null | undefined) => (x == null ? null : Number(x));

    it('needs three quarters of the months of a window, and counts the months that are there', async () => {
      // five full years: 48 months of 40, then 12 months of 10
      await scored('C000000011', [...Array(48).fill(40), ...Array(12).fill(10)]);
      // 14 months, with the newest one missing
      await scored('C000000012', [...Array(13).fill(20), null]);
      // 12 months with four missing: one too few for the year's average
      await scored('C000000013', [30, null, 30, null, 30, null, 30, null, 30, 30, 30, 30]);
      // months in which the class got no score do not count
      await scored('C000000014', Array(12).fill(50), false);
      await scored('C000000015', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12]);

      expect(await rollups(worldContext(), AS_OF)).toBe(4);
      const a = await rollup('C000000011');
      expect([num(a!.avg_12), num(a!.avg_36), num(a!.avg_60)]).toEqual([10, 30, 34]);
      expect([a!.months_12, a!.months_36, a!.months_60]).toEqual([12, 36, 60]);
      const b = await rollup('C000000012');
      expect([num(b!.avg_12), num(b!.avg_36), num(b!.avg_60)]).toEqual([20, null, null]);
      expect([b!.months_12, b!.months_36, b!.months_60]).toEqual([11, 13, 13]);
      const c = await rollup('C000000013');
      expect([num(c!.avg_12), c!.months_12]).toEqual([null, 8]);
      expect(await rollup('C000000014')).toBeUndefined();
      // a score of 0 is a score: it counts in the average
      expect(num((await rollup('C000000015'))!.avg_12)).toBe(1);
    });

    it('doing it again after a month was scored again replaces the averages', async () => {
      await scored('C000000011', Array(12).fill(40));
      await rollups(worldContext(), AS_OF);
      expect(num((await rollup('C000000011'))!.avg_12)).toBe(40);
      await query(`UPDATE fund_scores SET score = 16 WHERE class_id = 'C000000011' AND as_of = $1`, [AS_OF]);
      expect(await rollups(worldContext(), AS_OF)).toBe(1);
      expect(num((await rollup('C000000011'))!.avg_12)).toBe(38);
      expect(await query(`SELECT COUNT(*)::int AS n FROM score_rollups`)).toEqual([{ n: 1 }]);
    });
  });
});
