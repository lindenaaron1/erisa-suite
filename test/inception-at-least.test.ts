// The years since a fund began, when the date on file is only the latest day the fund can have begun: a prospectus gives
// an inception date for a share class younger than ten years, so an old fund with one young class has only the young
// class's date. All funds are made up.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultSettings, readEnv } from '../src/config/settings.js';
import { ITEM_SQL } from '../src/api/routes/lists.js';
import { screenFund, yearsAreAtLeast, type ScreenInput } from '../src/engine/screen.js';
import { fundSheetData } from '../src/funds/fund-sheet.js';
import type { JobContext } from '../src/jobs/types.js';
import { lastCompletedQuarterEnd, screenInputFor, yearsBetween } from '../src/plans/screen-job.js';
import { BASE_SQL, runUniverse } from '../src/universe/universe.js';
import { parseFilters, recordContradicts, recordContradictsDate } from '../src/engine/universe-filters.js';
import { FIRST_NPORT_MONTH_SQL, FIRST_RETURN_MONTH_SQL } from '../src/data/returns.js';

const input = (more: Partial<ScreenInput>): ScreenInput => ({ classId: 'X', fundType: 'active', yearsSinceInception: 10.27, rank3y: 30, rank5y: 30, expensePercentile: 40, hasDistributionFee: false, isLowestCostClass: true, indexShortfallPerYear: null, trackingError3y: null, score: 20, ...more });
const history = (more: Partial<ScreenInput>) => screenFund(input(more), defaultSettings().screening).tests.find((t) => t.key === 'history')!;

describe('years since inception, counted from the earliest date any share class has on file', () => {
  it('are "at least" that many when a share class of the fund has no date', () => {
    const t = history({ inceptionEarliestOnFile: '2016-06-24' });
    expect(t.note).toBe('At least 10.3 years (counted from June 24, 2016, the earliest inception date on file for a share class of the fund; not every share class has one, so the fund may be older)');
    expect(t).toMatchObject({ pass: true, value: 10.27 });
    expect(history({}).note).toBe('10.3 years');
  });
  it('still fail the test when they are below the limit: the date on file is all there is', () => {
    expect(history({ yearsSinceInception: 2.4, inceptionEarliestOnFile: '2024-05-01' })).toMatchObject({ pass: false, note: expect.stringMatching(/^At least 2\.4 years \(counted from May 1, 2024/) });
  });
  it('say "at least" wherever the fund\'s age is told', () => {
    expect([yearsAreAtLeast({}), yearsAreAtLeast({ inceptionEarliestOnFile: '2016-06-24' }), yearsAreAtLeast({ inceptionOnRecordSince: '2021-04-01' })]).toEqual([false, true, true]);
    const gap = screenFund(input({ inceptionEarliestOnFile: '2016-06-24', rank5y: null, fiveYearRecordGap: true }), defaultSettings().screening).tests.find((t) => t.key === 'rank5y')!;
    expect(gap.note).toContain('the fund is at least 10.3 years old');
    expect(screenFund(input({ rank5y: null, fiveYearRecordGap: true }), defaultSettings().screening).tests.find((t) => t.key === 'rank5y')!.note).toContain('the fund is 10.3 years old');
  });
});

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }
afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the date a fund began, read from the database', () => {
  const db = () => client as unknown as pg.PoolClient;
  const ctx = () => ({ db: db(), settings: defaultSettings(), log: () => undefined }) as unknown as JobContext;
  beforeAll(async () => {
    await db().query('BEGIN');
    // an old fund: its young class has a date, its old class has none. A young fund: both classes have their date.
    await db().query(`INSERT INTO funds (series_id, name, status, inception_date) VALUES ('S_AL_OLD', 'Made-up Old Fund', 'active', '2016-06-24'), ('S_AL_NEW', 'Made-up Young Fund', 'active', '2019-03-01'), ('S_AL_NONE', 'Made-up Fund Without A Date', 'active', NULL), ('S_AL_LATE', 'Made-up Fund With A Late Date', 'active', '2025-08-25')`);
    await db().query(`UPDATE funds SET first_nport_month = '2021-05-01' WHERE series_id = 'S_AL_LATE'`);
    await db().query(`INSERT INTO share_classes (class_id, series_id, class_name, inception_date, first_return_month) VALUES
      ('C_AL_OLD_A', 'S_AL_OLD', 'Admiral', NULL, '2021-04-01'), ('C_AL_OLD_S', 'S_AL_OLD', 'Select', '2016-06-24', '2021-04-01'),
      ('C_AL_NEW_A', 'S_AL_NEW', 'Class A', '2019-03-01', '2021-04-01'), ('C_AL_NEW_I', 'S_AL_NEW', 'Class I', '2019-06-03', '2021-04-01'),
      ('C_AL_NONE', 'S_AL_NONE', 'Class A', NULL, '2021-04-01'),
      ('C_AL_LATE_A', 'S_AL_LATE', 'Class A', '2025-08-25', '2021-05-01'), ('C_AL_LATE_I', 'S_AL_LATE', 'Class I', '2025-09-10', '2025-09-01')`);
  });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  const screened = async (classId: string) => (await screenInputFor(ctx(), classId, 'active', '2026-09-30', '2026-09-01', undefined, null)).input;

  it('the plan screen counts every class of the old fund from the young class\'s date, and says "at least"', async () => {
    for (const classId of ['C_AL_OLD_A', 'C_AL_OLD_S']) {
      const i = await screened(classId);
      expect([i.yearsSinceInception, i.inceptionEarliestOnFile, i.inceptionOnRecordSince], classId).toEqual([yearsBetween('2016-06-24', '2026-09-30'), '2016-06-24', null]);
      expect(screenFund(i, defaultSettings().screening).tests.find((t) => t.key === 'history')!.note).toMatch(/^At least 10\.3 years \(counted from June 24, 2016/);
    }
  });
  it('a fund whose classes all have their date is counted from the earliest, as an exact age', async () => {
    const i = await screened('C_AL_NEW_I');
    expect([i.yearsSinceInception, i.inceptionEarliestOnFile]).toEqual([yearsBetween('2019-03-01', '2026-09-30'), undefined]);
    expect(screenFund(i, defaultSettings().screening).tests.find((t) => t.key === 'history')!.note).toBe('7.6 years');
  });
  it('a date that is later than the fund\'s own returns is not its beginning: the plan screen counts from the returns', async () => {
    await db().query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C_AL_LATE_A', '2021-05-01', 'nport', 0.011), ('C_AL_LATE_A', '2021-06-01', 'nport', 0.012), ('C_AL_NONE', '2021-04-01', 'nport', 0.013)`);
    for (const classId of ['C_AL_LATE_A', 'C_AL_LATE_I']) {
      const i = await screened(classId);
      expect([i.yearsSinceInception, i.inceptionOnRecordSince, i.inceptionEarliestOnFile, i.inceptionDateTooLate], classId).toEqual([yearsBetween('2021-05-01', '2026-09-30'), '2021-05-01', undefined, '2025-08-25']);
      expect(screenFund(i, defaultSettings().screening).tests.find((t) => t.key === 'history')!).toMatchObject({ pass: true, note: 'At least 5.4 years (on record since May 2021; the inception date on file, August 25, 2025, is later than that)' });
    }
    // the first of the three months of a new fund's first report can hold the figure of a later one: one or two months are no contradiction
    await db().query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C_AL_NEW_A', '2019-01-01', 'nport', 0.01)`);
    expect((await screened('C_AL_NEW_A')).inceptionOnRecordSince).toBeNull();
    await db().query(`UPDATE class_monthly_returns SET month = '2018-12-01' WHERE class_id = 'C_AL_NEW_A'`);
    expect((await screened('C_AL_NEW_A')).inceptionOnRecordSince).toBe('2018-12-01');
    await db().query(`UPDATE class_monthly_returns SET month = '2019-01-01' WHERE class_id = 'C_AL_NEW_A'`);
    await db().query(`UPDATE share_classes SET first_return_month = '2019-01-01' WHERE class_id = 'C_AL_NEW_A'`);
  });
  it('two dates against each other: the statement and its pure mirror agree', async () => {
    const record = '2024-04-01';
    for (const [date, wrong] of [['2024-04-10', false], ['2024-05-31', false], ['2024-06-04', false], ['2024-07-01', true], ['2025-12-31', true], ['2023-01-01', false], [null, false]] as const) {
      expect(recordContradictsDate(record, date), String(date)).toBe(wrong);
      expect((await db().query(`SELECT ${recordContradicts('$1::date', '$2::date')} AS x`, [record, date])).rows[0].x, String(date)).toBe(wrong);
    }
    expect(recordContradictsDate(null, '2024-07-01')).toBe(false);
  });
  it('the list of all funds tells a fund\'s age as the plan screen does', async () => {
    const list = await runUniverse(db(), parseFilters({}), 'name', 'asc', 1000, 60_000, '2026-09-01');
    const quarter = lastCompletedQuarterEnd();
    for (const id of ['C_AL_OLD_A', 'C_AL_OLD_S', 'C_AL_NEW_A', 'C_AL_NEW_I', 'C_AL_NONE', 'C_AL_LATE_A', 'C_AL_LATE_I']) {
      const row = list.rows.find((r) => r.class_id === id)!;
      const inPlan = screenFund((await screenInputFor(ctx(), id, 'active', quarter, '2026-09-01', undefined, null)).input, defaultSettings().screening).tests.find((t) => t.key === 'history')!;
      const shown = (row.ips_tests as Array<{ key: string; note: string; pass: boolean }>).find((t) => t.key === 'history')!;
      expect([shown.note, shown.pass], id).toEqual([inPlan.note, inPlan.pass]);
      // what is only for that test isn't sent to the page
      for (const k of ['fund_began', 'fund_began_from_record', 'fund_date']) expect(k in row, k).toBe(false);
    }
  });
  it('a money market fund is as old in the list as in the plan screen, whichever class has the older record', async () => {
    await db().query(`INSERT INTO funds (series_id, name, status, is_money_market) VALUES ('S_AL_CASH', 'Made-up Cash Fund', 'active', true)`);
    await db().query(`INSERT INTO share_classes (class_id, series_id, class_name) VALUES ('C_AL_CASH_A', 'S_AL_CASH', 'Class A'), ('C_AL_CASH_I', 'S_AL_CASH', 'Class I'), ('C_AL_CASH_N', 'S_AL_CASH', 'Class N')`);
    await db().query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C_AL_CASH_A', '2021-06-01', 'nmfp', 0.0001), ('C_AL_CASH_I', '2025-10-01', 'nmfp', 0.003)`);
    await db().query(FIRST_RETURN_MONTH_SQL); await db().query(FIRST_NPORT_MONTH_SQL);
    const list = await runUniverse(db(), parseFilters({}), 'name', 'asc', 1000, 60_000, '2026-09-01');
    for (const id of ['C_AL_CASH_A', 'C_AL_CASH_I', 'C_AL_CASH_N']) {
      const shown = (list.rows.find((r) => r.class_id === id)!.ips_tests as Array<{ key: string; note: string; pass: boolean }>).find((t) => t.key === 'history')!;
      expect([shown.pass, shown.note], id).toEqual([true, expect.stringContaining('on record since June 2021')]);
      const inPlan = (await screenInputFor(ctx(), id, 'cash', lastCompletedQuarterEnd(), '2026-09-01', undefined, null)).input;
      expect(inPlan.inceptionOnRecordSince, id).toBe('2021-06-01');
    }
    await db().query(`DELETE FROM class_monthly_returns WHERE class_id LIKE 'C_AL_CASH%'`); await db().query(`DELETE FROM share_classes WHERE series_id = 'S_AL_CASH'`); await db().query(`DELETE FROM funds WHERE series_id = 'S_AL_CASH'`);
  });
  it('the fund page and the list of all funds mark a date that is another share class\'s', async () => {
    const sheet = async (classId: string) => { const s = await fundSheetData(db(), classId, null); return [s.inception_date, s.inception_at_latest]; };
    expect(await sheet('C_AL_OLD_A')).toEqual(['2016-06-24', true]);
    expect(await sheet('C_AL_OLD_S')).toEqual(['2016-06-24', false]);
    expect(await sheet('C_AL_NEW_I')).toEqual(['2019-06-03', false]);
    expect(await sheet('C_AL_NONE')).toEqual([null, false]);
    expect(await sheet('C_AL_LATE_A')).toEqual(['2021-05-01', true]);
    expect(await sheet('C_AL_LATE_I')).toEqual(['2025-09-10', false]);
    const rows = (await db().query(`SELECT x.class_id, x.inception_date, x.inception_of_other_class AS other, x.inception_from_data AS data FROM (${BASE_SQL}) x WHERE x.class_id LIKE 'C_AL_%' ORDER BY x.class_id`, ['2026-09-01', '2026-09-30', '2026-09-01'])).rows;
    // a list of the person's own shows the same dates
    const list = (await db().query(`INSERT INTO fund_lists (name) VALUES ('Made-up list of ages') RETURNING id`)).rows[0].id;
    await db().query(`INSERT INTO fund_list_items (list_id, class_id, series_id) SELECT $1, class_id, series_id FROM share_classes WHERE class_id LIKE 'C_AL_%'`, [list]);
    const listed = (await db().query(ITEM_SQL, [list])).rows as Array<{ class_id: string; inception_date: string | null }>;
    expect(Object.fromEntries(listed.map((r) => [r.class_id, r.inception_date]))).toEqual(Object.fromEntries(rows.map((r) => [r.class_id, r.inception_date])));
    expect(rows).toEqual([
      { class_id: 'C_AL_LATE_A', inception_date: '2021-05-01', other: false, data: true }, { class_id: 'C_AL_LATE_I', inception_date: '2025-09-10', other: false, data: false },
      { class_id: 'C_AL_NEW_A', inception_date: '2019-03-01', other: false, data: false }, { class_id: 'C_AL_NEW_I', inception_date: '2019-06-03', other: false, data: false },
      { class_id: 'C_AL_NONE', inception_date: '2021-04-01', other: false, data: true },
      { class_id: 'C_AL_OLD_A', inception_date: '2016-06-24', other: true, data: false }, { class_id: 'C_AL_OLD_S', inception_date: '2016-06-24', other: false, data: false },
    ]);
  });
});
