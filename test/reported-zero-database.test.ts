// A monthly return of exactly 0.00% in a fund's report, asked of a database: which zeros are returns, that "later" looks
// past the month that is scored, what the score run does with them, and that months scored under older rules are scored
// again. All funds and figures are made up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { noFigureSql, zeroCountsSql, zerosNotCounted } from '../src/data/filed-zero.js';
import { FIRST_NPORT_MONTH_SQL, FIRST_RETURN_MONTH_SQL, loadMonthlySeries } from '../src/data/returns.js';
import { SIBLING_MIDDLE_ROWS_SQL } from '../src/data/sibling-middle.js';
import { fundSheetData } from '../src/funds/fund-sheet.js';
import { monthsUnderOlderRules, scoreJob, scoreMonth, SCORE_RULES } from '../src/scoring/score-job.js';
import { SCREEN_FUND_SQL } from '../src/plans/screen-job.js';
import { addMonths } from '../src/ingest/tsv.js';
import { NO_OWN_RETURNS } from '../src/engine/score.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

const ASOF = '2026-10-01';
const GROUP = 'US_LARGE_VALUE';
/** The month `back` months before the scoring month. */
const at = (back: number) => addMonths(ASOF, -back);

describe.skipIf(!hasDatabase())('a reported zero in the database', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  const ctx = () => worldContext();

  /** One fund with one share class and its reported returns: `ret(back)` for each month, the scoring month being back = 0. */
  const fund = async (name: string, o: { months?: number; from?: number; ret?: (back: number) => number; series?: string; moneyMarket?: boolean; group?: string | null } = {}) => {
    const series = o.series ?? `S_${name}`;
    await query(`INSERT INTO funds (series_id, name, status, peer_group_code, history_months, is_money_market) VALUES ($1, $2, 'active', $3, 60, $4) ON CONFLICT (series_id) DO NOTHING`,
      [series, `Made-up fund ${series}`, o.group === undefined ? GROUP : o.group, o.moneyMarket === true]);
    await query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio) VALUES ($1, $2, 0.005)`, [`C_${name}`, series]);
    const from = o.from ?? 0;
    const backs = Array.from({ length: o.months ?? 40 }, (_, i) => i + from);
    const plain = (back: number) => 0.006 + Math.sin(back * 0.7) * 0.03 + 0.0004 * name.length;
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) SELECT $1, x.m, 'nport', x.r FROM unnest($2::date[], $3::numeric[]) AS x(m, r)`,
      [`C_${name}`, backs.map(at), backs.map((b) => (o.ret ?? plain)(b).toFixed(6))]);
    return plain;
  };

  beforeAll(async () => {
    database = await ownDatabase();
    await query(`INSERT INTO peer_groups (code, name, asset_class, active) VALUES ($1, 'U.S. large company, value', 'equity', true) ON CONFLICT (code) DO UPDATE SET active = true`, [GROUP]);
    for (let month = at(70); month <= at(-2); month = addMonths(month, 1)) await query(`INSERT INTO tbill_rates (rate_date, bill_4w, bill_13w) VALUES (($1::date + interval '20 days')::date, 3, 3) ON CONFLICT DO NOTHING`, [month]);
    for (const k of [0, 1, 2, 3, 4]) await fund(`PEER${k}`);
    const zeroAt = (zero: number, plain: (b: number) => number) => (b: number) => (b === zero ? 0 : plain(b));
    const base = (b: number) => 0.006 + Math.sin(b * 0.7) * 0.03;
    // a zero in the scoring month, and the fund's next report (one month later) gives a return other than zero
    await fund('NOW', { months: 41, from: -1, ret: zeroAt(0, (b) => base(b) + 0.001) });
    // a zero in the scoring month and nothing after it yet
    await fund('WAIT', { ret: zeroAt(0, (b) => base(b) + 0.002) });
    // a zero in the middle; the fund's other class reported 0.9% that month
    await fund('MID', { ret: zeroAt(5, (b) => base(b) + 0.003) });
    await fund('MID2', { series: 'S_MID', ret: (b) => (b === 5 ? 0.009 : base(b) + 0.0035) });
    // a zero in the middle; the fund's other class reported 0.2% that month
    await fund('OK', { ret: zeroAt(5, (b) => base(b) + 0.004) });
    await fund('OK2', { series: 'S_OK', ret: (b) => (b === 5 ? 0.002 : base(b) + 0.0045) });
    // zeros for the ten months before the class began, then 30 months of returns
    await fund('YOUNG', { ret: (b) => (b >= 30 ? 0 : base(b) + 0.005) });
    // a money market fund's report with a zero between two returns
    await fund('CASH', { months: 3, moneyMarket: true, group: null, ret: zeroAt(1, () => 0.003) });
  }, 120_000);
  afterAll(async () => { await database?.drop(); });

  it('tells for every zero why it is not a return, and leaves out the zeros that are', async () => {
    const found = await zerosNotCounted(getPool(), at(45), ASOF);
    const of = (name: string) => Object.fromEntries(found.get(`C_${name}`) ?? []);
    expect(of('WAIT')).toEqual({ [ASOF]: 'later' });
    expect(of('MID')).toEqual({ [at(5)]: 'sister' });
    expect(Object.values(of('YOUNG'))).toEqual(Array(10).fill('earlier'));
    expect(of('CASH')).toEqual({ [at(1)]: 'money-market' });
    // between two returns, with no other class far from zero: a return. So is the zero whose later return comes after the scoring month.
    expect(found.has('C_OK')).toBe(false);
    expect(found.has('C_NOW')).toBe(false);
    const word = await query<{ class_id: string; counts: boolean; none: boolean }>(
      `SELECT r.class_id, ${zeroCountsSql('r')} AS counts, ${noFigureSql('r')} AS none FROM class_monthly_returns r WHERE r.ret = 0 AND r.class_id IN ('C_OK', 'C_MID', 'C_NOW', 'C_WAIT') ORDER BY 1`);
    expect(word).toEqual([{ class_id: 'C_MID', counts: false, none: true }, { class_id: 'C_NOW', counts: true, none: false }, { class_id: 'C_OK', counts: true, none: false }, { class_id: 'C_WAIT', counts: false, none: true }]);
    // a return that is not zero is neither
    expect((await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM class_monthly_returns r WHERE r.ret <> 0 AND (${zeroCountsSql('r')} OR ${noFigureSql('r')})`))[0]!.n).toBe(0);
  });

  it('looks past the scoring month for the later return: the series of the scoring month ends with the zero', async () => {
    const series = await loadMonthlySeries(getPool(), ['C_NOW', 'C_WAIT', 'C_OK', 'C_MID'], ASOF, 62, { preferVendor: false });
    expect(series.get('C_NOW')!.at(-1)).toEqual({ month: ASOF, ret: 0, source: 'nport' });
    expect(series.get('C_NOW')!.length).toBe(40);
    expect(series.get('C_WAIT')!.at(-1)!.month).toBe(at(1));
    expect(series.get('C_OK')!.find((p) => p.month === at(5))).toEqual({ month: at(5), ret: 0, source: 'nport' });
    expect(series.get('C_MID')!.some((p) => p.month === at(5))).toBe(false);
  });

  it('never takes a zero for a class\'s first month', async () => {
    // the plan screen's "on record since", before the fund's first month is stored
    expect((await query<{ on_record_since: string }>(SCREEN_FUND_SQL, ['C_YOUNG']))[0]!.on_record_since).toBe(at(29));
    await query(FIRST_RETURN_MONTH_SQL);
    await query(FIRST_NPORT_MONTH_SQL);
    const first = Object.fromEntries((await query<{ class_id: string; m: string }>(`SELECT class_id, first_return_month::text AS m FROM share_classes WHERE class_id IN ('C_YOUNG', 'C_OK', 'C_NOW')`)).map((r) => [r.class_id, r.m]));
    expect(first).toEqual({ C_YOUNG: at(29), C_OK: at(39), C_NOW: at(39) });
    expect((await query<{ m: string }>(`SELECT first_nport_month::text AS m FROM funds WHERE series_id = 'S_YOUNG'`))[0]!.m).toBe(at(29));
  });

  it('shows the zero that is a return on the fund page, and not the one that is none', async () => {
    const months = async (cid: string) => (await fundSheetData(getPool(), cid, null)).returns.map((p) => p.month);
    expect(await months('C_OK')).toContain(at(5));
    expect(await months('C_MID')).not.toContain(at(5));
  });

  it('hands the rule\'s word to the comparison of sister classes', async () => {
    // the statement reads months in which a class has the vendor's figure only
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C_OK', $1, 'tiingo', 0.0001), ('C_MID', $1, 'tiingo', 0.0001), ('C_OK2', $2, 'tiingo', 0.01)`, [at(5), at(0)]);
    try {
      const rows = await query<{ class_id: string; month: string; source: string; zeroCounts: boolean }>(SIBLING_MIDDLE_ROWS_SQL, [null]);
      // C_MID's zero is no figure, so its fund-month is open; C_OK's zero is its figure, so that fund-month is not read
      expect(rows.map((r) => `${r.class_id} ${r.month} ${r.source}`)).toEqual([`C_MID ${at(5)} nport`, `C_MID ${at(5)} tiingo`, `C_MID2 ${at(5)} nport`].sort());
      expect(rows.find((r) => r.class_id === 'C_MID' && r.source === 'nport')!.zeroCounts).toBe(false);
    } finally {
      await query(`DELETE FROM class_monthly_returns WHERE source = 'tiingo'`);
    }
  });

  it('gives way to the price vendor\'s figure when that is far from zero', async () => {
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C_OK', $1, 'tiingo', 0.021)`, [at(5)]);
    try {
      expect(Object.fromEntries((await zerosNotCounted(getPool(), at(45), ASOF)).get('C_OK') ?? [])).toEqual({ [at(5)]: 'vendor' });
      const series = await loadMonthlySeries(getPool(), ['C_OK'], ASOF, 62, { preferVendor: true });
      expect(series.get('C_OK')!.find((p) => p.month === at(5))).toMatchObject({ ret: 0.021, source: 'tiingo' });
      await query(`UPDATE class_monthly_returns SET ret = 0.006 WHERE source = 'tiingo'`);
      expect((await zerosNotCounted(getPool(), at(45), ASOF)).has('C_OK')).toBe(true);
      // a figure of the vendor's near zero leaves the zero as it is
      await query(`UPDATE class_monthly_returns SET ret = 0.004 WHERE source = 'tiingo'`);
      expect((await zerosNotCounted(getPool(), at(45), ASOF)).has('C_OK')).toBe(false);
    } finally {
      await query(`DELETE FROM class_monthly_returns WHERE source = 'tiingo'`);
    }
  });

  it('scores a class whose inception date is long after its own first return, and not one that had not begun', async () => {
    const reasons = async (date: string) => {
      await query(`UPDATE share_classes SET inception_date = $1 WHERE class_id = 'C_PEER1'`, [date]);
      return (await scoreMonth(ctx(), ASOF, [GROUP], false)).results!.find((r) => r.classId === 'C_PEER1')!;
    };
    await query(FIRST_RETURN_MONTH_SQL);
    try {
      // the record begins 39 months before the scoring month; the date on file is after it
      expect(await reasons('2026-12-31')).toMatchObject({ scored: true });
      await query(`UPDATE share_classes SET first_return_month = '2026-11-01' WHERE class_id = 'C_PEER1'`);
      expect(await reasons('2026-12-31')).toMatchObject({ scored: false, unscoredReason: 'Not yet launched in the scoring month (inception December 31, 2026)' });
    } finally {
      await query(`UPDATE share_classes SET inception_date = NULL WHERE class_id = 'C_PEER1'`);
      await query(FIRST_RETURN_MONTH_SQL);
    }
  });

  it('a class whose reports hold nothing but zeros has no return of its own, whatever was copied to it', async () => {
    await fund('EMPTY', { ret: () => 0 });
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret, extended_from) SELECT 'C_EMPTY', month, 'extended', ret, 'C_PEER0' FROM class_monthly_returns WHERE class_id = 'C_PEER0'`);
    try {
      const results = (await scoreMonth(ctx(), ASOF, [GROUP], false)).results ?? [];
      expect(results.find((r) => r.classId === 'C_EMPTY')).toMatchObject({ scored: false, unscoredReason: NO_OWN_RETURNS });
    } finally {
      await query(`DELETE FROM class_monthly_returns WHERE class_id = 'C_EMPTY'`);
      await query(`DELETE FROM share_classes WHERE class_id = 'C_EMPTY'`);
      await query(`DELETE FROM funds WHERE series_id = 'S_EMPTY'`);
    }
  });

  it('scores the class whose zero is a return, and tells the others the true reason', async () => {
    const results = (await scoreMonth(ctx(), ASOF, [GROUP], false)).results ?? [];
    const of = (name: string) => results.find((r) => r.classId === `C_${name}`)!;
    for (const name of ['PEER0', 'NOW', 'OK', 'OK2', 'MID2']) expect(of(name).scored, name).toBe(true);
    expect(of('WAIT')).toMatchObject({ scored: false, unscoredReason: 'The fund reported a return of exactly 0.00% for October 2026; a zero counts as a return once a later report of the fund gives this share class a return other than zero' });
    expect(of('MID').scored).toBe(false);
    expect(of('MID').unscoredReason).toBe('Monthly return missing for May 2026 within the 36 months to the scoring month (the fund reported exactly 0.00%, and the zero does not count as a return, because another share class of the fund reported a return far from zero for the same month; the price vendor has no figure)');
    expect(of('YOUNG')).toMatchObject({ scored: false, unscoredReason: 'Less than 36 months of returns on file for this share class (30)' });
  });

  it('scores the waiting class once the fund\'s next report has come', async () => {
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ('C_WAIT', $1, 'nport', 0.004)`, [at(-1)]);
    const results = (await scoreMonth(ctx(), ASOF, [GROUP], false)).results ?? [];
    expect(results.find((r) => r.classId === 'C_WAIT')!.scored).toBe(true);
    await query(`DELETE FROM class_monthly_returns WHERE class_id = 'C_WAIT' AND month = $1`, [at(-1)]);
  });

  it('marks each run with the number of its rules, and scores a month of older rules again with the next whole run', async () => {
    // two months scored for good: the month before by a run without a number (as a program before this rule left it)
    const older = await scoreMonth(ctx(), at(1), null, true);
    await query(`UPDATE score_runs SET summary = summary - 'rules' WHERE id = $1`, [older.run_id]);
    const marked = await scoreMonth(ctx(), ASOF, null, true);
    expect((await query<{ rules: number }>(`SELECT (summary->>'rules')::int AS rules FROM score_runs WHERE id = $1`, [marked.run_id]))[0]!.rules).toBe(SCORE_RULES);
    // it only ever goes up: a smaller one would leave scores of older rules as they are
    expect(SCORE_RULES).toBeGreaterThanOrEqual(5);
    expect(await monthsUnderOlderRules(getPool(), addMonths(ASOF, 1))).toEqual([at(1)]);
    expect(await monthsUnderOlderRules(getPool(), at(1))).toEqual([]);
    // a run over part of the month leaves it under the older rules
    await scoreJob.run({ ...ctx(), env: {} } as never, { asOf: ASOF, groups: GROUP, bestFunds: 'false', popularIndex: 'false' });
    expect(await monthsUnderOlderRules(getPool(), ASOF)).toEqual([at(1)]);
    const logs: string[] = [];
    const totals = await scoreJob.run({ ...ctx(), log: (line: string) => logs.push(line) } as never, { asOf: ASOF, bestFunds: 'false', popularIndex: 'false' });
    expect(totals.months_scored_again).toBe(1);
    expect(logs.some((l) => l.includes(`1 stored month was scored under earlier rules and is scored again: ${at(1).slice(0, 7)}`))).toBe(true);
    expect(await monthsUnderOlderRules(getPool(), addMonths(ASOF, 1))).toEqual([]);
    const runs = await query<{ as_of: string; rules: number }>(`SELECT DISTINCT s.as_of::text, (r.summary->>'rules')::int AS rules FROM fund_scores s JOIN score_runs r ON r.id = s.run_id ORDER BY 1`);
    expect(runs).toEqual([{ as_of: at(1), rules: SCORE_RULES }, { as_of: ASOF, rules: SCORE_RULES }]);
    // and nothing is scored again when all is up to date
    expect((await scoreJob.run(ctx() as never, { asOf: ASOF, bestFunds: 'false', popularIndex: 'false' })).months_scored_again).toBe(0);
  });
});
