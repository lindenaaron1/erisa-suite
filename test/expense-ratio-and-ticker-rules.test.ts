import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { Settings } from '../src/config/settings.js';
import type { JobContext } from '../src/jobs/types.js';
import type { ScoreResult } from '../src/engine/score.js';
import * as ER from '../src/ingest/expense-rules.js';
import * as RR from '../src/ingest/riskreturn.js';
import * as TK from '../src/ingest/tickers.js';
import * as NC from '../src/ingest/ncen.js';
import * as SM from '../src/data/sibling-middle.js';
import * as RET from '../src/data/returns.js';
import * as RC from '../src/data/return-choice.js';
import * as SJ from '../src/scoring/score-job.js';
import * as SCR from '../src/engine/screen.js';
import * as PJ from '../src/plans/screen-job.js';
import * as UF from '../src/engine/universe-filters.js';
import * as UR from '../src/universe/universe.js';

type Row = Record<string, unknown>;

function standIn(rules: Array<[RegExp, Row[] | ((params: unknown[]) => Row[])]> = []) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.replace(/\s+/g, ' ').trim();
      for (const [re, rows] of rules) if (re.test(t)) { const r = typeof rows === 'function' ? rows(params) : rows; return { rows: r, rowCount: r.length }; }
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({ query: (sql: string, params: unknown[] = []) => db.query(sql, params), release: () => undefined }),
  };
  return { db, calls };
}
const withData = (d: Partial<Settings['data']>): Settings => { const s = defaultSettings(); return { ...s, data: { ...s.data, ...d } as Settings['data'] }; };
const withScoring = (d: Record<string, unknown>): Settings => { const s = defaultSettings(); return { ...s, scoring: { ...s.scoring, ...d } as Settings['scoring'] }; };
const withScreening = (d: Record<string, unknown>): Settings => { const s = defaultSettings(); return { ...s, screening: { ...s.screening, ...d } as Settings['screening'] }; };
const ctxOf = (db: unknown, settings: Settings, extra: Row = {}) => ({ db, settings, log: () => undefined, ...extra } as unknown as JobContext);

describe('the settings: every new rule off by default; each that changes a score or a screen is guarded', () => {
  it('the defaults are off, the line 0.25 point', () => {
    const s = defaultSettings() as unknown as { data: Row; scoring: Row; screening: Row };
    for (const k of ['secTickerClass', 'expenseGrossLessWaiver', 'expenseWaiverEndDropped']) expect(s.data[k], k).toBe(false);
    expect(s.scoring.outOfLineMonthSiblingMiddle).toBe(false);
    expect(s.scoring.outOfLineMonthLinePct).toBe(0.25);
    expect(s.screening.launchFromPublishedYear).toBe(false);
  });
});

// the date on file, or the first month on record when there is no date or the record begins three months or more before the date's month
const RECORD = '(CASE WHEN sc.inception_date IS NOT NULL THEN sc.first_return_month ELSE LEAST(sc.first_return_month, f.first_nport_month) END)';
const orRecord = (date: string) => `(CASE WHEN COALESCE(${RECORD} < date_trunc('month', COALESCE(sc.inception_date, f.inception_date)) - interval '2 months', false) THEN ${RECORD} ELSE ${date} END)`;
// a net figure of zero that its own table contradicts, and a total of 15% or more with no net figure, give way to the total less the waiver
const NET_ZERO = (a: string) => `WHEN ${a}net_expense_ratio IS NULL AND ${a}gross_expense_ratio >= 0.15 AND abs(COALESCE(${a}waiver, 0)) < ${a}gross_expense_ratio THEN ${a}gross_expense_ratio - abs(COALESCE(${a}waiver, 0)) WHEN ${a}net_expense_ratio = 0 AND ${a}gross_expense_ratio - abs(COALESCE(${a}waiver, 0)) > 0.0005 THEN ${a}gross_expense_ratio - abs(COALESCE(${a}waiver, 0))`;
const REFRESH_FIRST_BEFORE = `UPDATE share_classes sc SET
       net_expense_ratio = (CASE ${NET_ZERO('x.')} ELSE COALESCE(x.net_expense_ratio, x.gross_expense_ratio) END),
       gross_expense_ratio = x.gross_expense_ratio,
       fee_12b1 = x.fee_12b1,
       management_fee = x.management_fee,
       other_distribution_fee = x.other_distribution_fee,
       expense_as_of = COALESCE(s.effective, s.filed),
       expense_adsh = x.adsh,
       updated_at = now()
     FROM (
       SELECT DISTINCT ON (ef.class_id) ef.*
       FROM expense_facts ef JOIN rr_submissions s2 ON s2.adsh = ef.adsh
       WHERE (ef.net_expense_ratio IS NOT NULL OR ef.gross_expense_ratio IS NOT NULL) AND NOT ${ER.feeTableDoubtfulSql('ef')}
       ORDER BY ef.class_id, (s2.form IS NOT DISTINCT FROM '485APOS'), COALESCE(s2.effective, s2.filed) DESC NULLS LAST, s2.filed DESC NULLS LAST, ef.adsh DESC
     ) x JOIN rr_submissions s ON s.adsh = x.adsh
     WHERE x.class_id = sc.class_id`;

describe('net expense ratios: gross less the waiver where the net line is missing; a waiver whose end date has passed dropped', () => {
  const off = { grossLessWaiver: false, waiverEndDropped: false };
  it('the figure a fee table gives the class, rule by rule (the pure mirror of the statement)', () => {
    const t = { net: null, gross: 0.0110, waiver: -0.0025, waiverEnd: null };
    expect(ER.classExpenseFigure(t, off, '2026-12-02')).toBe(0.0110);
    expect(ER.classExpenseFigure(t, { ...off, grossLessWaiver: true }, '2026-12-02')).toBeCloseTo(0.0085, 10);
    expect(ER.classExpenseFigure({ ...t, waiver: 0.0025 }, { ...off, grossLessWaiver: true }, '2026-12-02')).toBeCloseTo(0.0085, 10);
    expect(ER.classExpenseFigure({ ...t, waiver: -0.02 }, { ...off, grossLessWaiver: true }, '2026-12-02')).toBe(0.0110);
    const n = { net: 0.0085, gross: 0.0110, waiver: -0.0025, waiverEnd: '2026-04-30' };
    expect(ER.classExpenseFigure(n, off, '2026-12-02')).toBe(0.0085);
    expect(ER.classExpenseFigure(n, { ...off, waiverEndDropped: true }, '2026-12-02')).toBe(0.0110);
    expect(ER.classExpenseFigure({ ...n, waiverEnd: '2027-04-30' }, { ...off, waiverEndDropped: true }, '2026-12-02')).toBe(0.0085);
    expect(ER.classExpenseFigure({ ...t, waiverEnd: '2026-04-30' }, { grossLessWaiver: true, waiverEndDropped: true }, '2026-12-02')).toBe(0.0110);
  });
  it('the statement\'s expression: off, the usual one; on, each rule\'s branch', () => {
    expect(ER.classExpenseFigureSql('x', off)).toBe(`(CASE ${NET_ZERO('x.')} ELSE COALESCE(x.net_expense_ratio, x.gross_expense_ratio) END)`);
    expect(ER.classExpenseFigureSql('', off)).toBe(`(CASE ${NET_ZERO('')} ELSE COALESCE(net_expense_ratio, gross_expense_ratio) END)`);
    const g = ER.classExpenseFigureSql('x', { ...off, grossLessWaiver: true });
    expect(g).toMatch(/x\.net_expense_ratio IS NULL AND x\.gross_expense_ratio IS NOT NULL AND COALESCE\(x\.waiver, 0\) <> 0 AND abs\(x\.waiver\) < x\.gross_expense_ratio THEN x\.gross_expense_ratio - abs\(x\.waiver\)/);
    expect(g).not.toMatch(/waiver_end_date/);
    const w = ER.classExpenseFigureSql('x', { ...off, waiverEndDropped: true });
    expect(w).toMatch(/x\.waiver_end_date < CURRENT_DATE AND x\.gross_expense_ratio IS NOT NULL THEN x\.gross_expense_ratio/);
    expect(ER.expenseRuleOpts(defaultSettings())).toEqual(off);
  });
  it('the risk/return ingest through its real start, with no data set to load: off, the usual statements; on, the rule\'s', async () => {
    const sec = { getText: async () => '<a href="/files/2026q1_rr1.zip"></a><a href="/files/2026q1_ncen.zip"></a>' };
    const run = async (s: Settings) => { const { db, calls } = standIn(); const out = await RR.riskReturnJob.run(ctxOf(db, s, { sec }), { datasets: '1999q1' }); return { out, names: calls.slice(0, 3), calls: calls.slice(3) }; };
    const a = await run(defaultSettings());
    expect(a.out.datasets).toBe(0);
    // first the names and tickers of the newest filings
    expect(a.names.map((c) => /SET (class_name|ticker) = /.exec(c.sql)?.[1])).toEqual(['class_name', 'ticker', 'ticker']);
    expect(a.calls[0]!.sql).toBe(REFRESH_FIRST_BEFORE);
    // after it: the two statements on fee tables that cannot be right, then the three as before
    expect(a.calls.slice(1, 3).map((c) => c.sql)).toEqual([RR.DOUBTFUL_ONLY_SQL, RR.DOUBTFUL_COUNT_SQL]);
    expect(a.calls).toHaveLength(6);
    // the two waiver rules read the chosen table as x
    expect(a.calls.some((c) => /waiver_end_date|x\.waiver|sec_tickers/.test(c.sql.replace(NET_ZERO('x.'), '')))).toBe(false);
    expect([a.out.fee_tables_passed_over, a.out.fee_tables_without_other]).toEqual([0, 0]);
    const b = await run(withData({ expenseGrossLessWaiver: true, expenseWaiverEndDropped: true }));
    expect(b.calls[0]!.sql).toContain(`net_expense_ratio = ${ER.classExpenseFigureSql('x', { grossLessWaiver: true, waiverEndDropped: true })},`);
    expect(b.calls).toHaveLength(6);
  });
  it('a fee table that cannot be right: its total is below its own lines and its net figure does not follow from the total', () => {
    const table = (net: number | null, gross: number | null, managementFee: number | null, otherExpenses: number | null, waiver: number | null = null) => ER.feeTableDoubtful({ net, gross, managementFee, otherExpenses, waiver });
    // tagged net 0.00% and total 0.01% over lines of 0.50% and 0.07%
    expect(table(0, 0.0001, 0.0050, 0.0007, -0.0058)).toBe(true);
    // a total of 0.01% under a net figure of 1.18% and lines of 0.90% and 0.27%
    expect(table(0.0118, 0.0001, 0.0090, 0.0027)).toBe(true);
    // one line under the wrong tag (6 for 0.06%), total and net right: the net follows from the total and the waiver
    expect(table(0, 0.0008, 0.06, 0.0002, -0.0008)).toBe(false);
    expect(table(0.0119, 0.0147, 0.0125, 0.0146, -0.0028)).toBe(false);
    // the adviser takes back an earlier waiver: net above the total by that much
    expect(table(0.0102, 0.0100, 0.0110, 0.0015, 0.0002)).toBe(false);
    // a net figure that does not follow, but a total that covers its lines: a second waiver line without a tag
    expect(table(0.0048, 0.0069, 0.0050, 0.0019, -0.0002)).toBe(false);
    // inside the rounding of the lines
    expect(table(0.0061, 0.0061, 0.0056, 0.0006)).toBe(false);
    // no net line or no total: nothing to hold against each other
    expect(table(null, 0.0065, 0.65, 0)).toBe(false);
    expect(table(0.0065, null, 0.65, 0)).toBe(false);
    // a fund that costs nothing
    expect(table(0, 0, 0, 0)).toBe(false);
    const sql = ER.feeTableDoubtfulSql('ef');
    expect(sql).toContain(`ef.gross_expense_ratio < (GREATEST(COALESCE(ef.management_fee, 0), 0) + GREATEST(COALESCE(ef.other_expenses, 0), 0)) - ${ER.FEE_TABLE_LINE}`);
    expect(ER.feeTableDoubtfulSql('')).not.toMatch(/[a-z]\.[a-z]/);
    expect(ER.FEE_TABLE_LINE).toBe(0.0005);
  });
  it('the waiver\'s end date is read from the prospectus data (its own tag) whatever the setting; inception dates as without the rule', () => {
    expect(RR.classifyTxtRow({ tag: 'FeeWaiverOrReimbursementOverAssetsDateOfTermination', adsh: 'A1', series: 'S1', class: 'C1', value: '2027-04-30' })).toEqual({ kind: 'waiver-end', adsh: 'A1', series: 'S1', classId: 'C1', date: '2027-04-30' });
    expect(RR.classifyTxtRow({ tag: 'FeeWaiverOrReimbursementOverAssetsDateOfTermination', adsh: 'A1', series: 'S1', class: '', value: 'April 30, 2027' })).toEqual({ kind: 'waiver-end', adsh: 'A1', series: 'S1', classId: null, date: '2027-04-30' });
    expect(RR.classifyTxtRow({ tag: 'FeeWaiverOrReimbursementOverAssetsDateOfTermination', adsh: 'A1', series: 'S1', class: 'C1', value: 'until further notice' })).toBeNull();
    expect(RR.classifyTxtRow({ tag: 'PerfInceptionDate', adsh: 'A1', series: 'S1', class: 'C1', value: '2015-03-02' })).toEqual({ kind: 'inception', adsh: 'A1', classId: 'C1', date: '2015-03-02', source: 'rr-perf-inception' });
    expect(RR.classifyTxtRow({ tag: 'AverageAnnualReturnInceptionDate', adsh: 'A1', series: 'S1', class: 'C1', value: '2015-03-02' })).toMatchObject({ kind: 'inception', source: 'rr-avg-return-inception' });
    expect(RR.classifyTxtRow({ tag: 'PerfInceptionDate', adsh: 'A1', series: 'S1', class: '', value: '2015-03-02' })).toBeNull();
    expect(RR.classifyTxtRow({ tag: 'SomethingElse', adsh: 'A1', series: 'S1', class: 'C1', value: '2015-03-02' })).toBeNull();
    expect(RR.WAIVER_END_SQL).toMatch(/UPDATE expense_facts e SET waiver_end_date = x\.d/);
  });
});

describe('1-year return: a month out of line with the fund\'s other classes, before the SEC\'s figure arrives', () => {
  const r = (class_id: string, month: string, ret: number, source: string, er: number | null, series_id = 'S1') => ({ series_id, class_id, month, ret, source, sibling_er: er });
  const M = '2026-10-01';
  it('the other classes\' middle less the fee difference, only for a class the vendor alone gives, only with two classes in line beside it', () => {
    const rows = [r('A', M, 0.010, 'tiingo', 0.012), r('B', M, 0.040, 'nport', 0.006), r('B', M, 0.0401, 'tiingo', 0.006), r('C', M, 0.0405, 'tiingo', 0.006)];
    const f = SM.siblingMiddleFills(rows, 0.25);
    expect(f.get('A')!.get(M)).toBeCloseTo(0.03975, 10);
    expect(f.has('B')).toBe(false); expect(f.has('C')).toBe(false);
    expect(SM.siblingMiddleFills([r('A', M, 0.010, 'tiingo', 0.012), r('B', M, 0.040, 'nport', 0.006)], 0.25).size).toBe(0);
    expect(SM.siblingMiddleFills([r('A', M, 0.010, 'nport', 0.012), r('A', M, 0.010, 'tiingo', 0.012), r('B', M, 0.040, 'nport', 0.006), r('C', M, 0.0405, 'tiingo', 0.006)], 0.25).size).toBe(0);
    expect(SM.siblingMiddleFills([r('A', M, 0.039, 'tiingo', 0.012), r('B', M, 0.040, 'nport', 0.006), r('C', M, 0.0405, 'tiingo', 0.006)], 0.25).size).toBe(0);
    expect(SM.siblingMiddleFills([r('A', M, 0.010, 'tiingo', 0), r('B', M, 0.020, 'tiingo', 0), r('C', M, 0.030, 'tiingo', 0)], 0.25).size).toBe(0);
    expect(SM.siblingMiddleFills([r('A', M, 0, 'nport', 0.012), r('A', M, 0.010, 'tiingo', 0.012), r('B', M, 0.040, 'nport', 0.006), r('C', M, 0.0405, 'tiingo', 0.006)], 0.25).get('A')!.get(M)).toBeCloseTo(0.03975, 10);
    expect(SM.siblingMiddleFills([r('A', M, 0.010, 'tiingo', 0.012), r('B', M, 0.040, 'nport', 0.006, 'S2'), r('C', M, 0.0405, 'tiingo', 0.006, 'S2')], 0.25).size).toBe(0);
  });
  it('chooseSource uses the filled figure only in a month the vendor alone gives; without a fill', () => {
    const rows = [{ month: M, ret: 0.010, source: 'tiingo' }, { month: '2026-09-01', ret: 0.02, source: 'nport' }, { month: '2026-09-01', ret: 0.0201, source: 'tiingo' }];
    const before = RET.chooseSource(rows, { preferVendor: true });
    expect(RET.chooseSource(rows, { preferVendor: true }, undefined, undefined, new Map())).toEqual(before);
    const filled = RET.chooseSource(rows, { preferVendor: true }, undefined, undefined, new Map([[M, 0.03975], ['2026-09-01', 0.5]]));
    expect(filled).toEqual([{ month: '2026-09-01', ret: 0.02, source: 'nport', vendorRet: 0.0201 }, { month: M, ret: 0.03975, source: 'sibling-middle', vendorRet: 0.010 }]);
  });
  it('the months behind a return that rest on such a month are marked as the corrected and borrowed ones are', () => {
    const tail = Array.from({ length: 12 }, (_, i) => ({ source: i === 11 ? 'sibling-middle' : 'nport' }));
    expect(SJ.constructedMonths(tail)).toEqual({ ret1y: 1, ret3y: 0, ret5y: 0 });
  });
  it('the source policy: off, the same two statements as without the rule; on, one more, and the fills in the policy', async () => {
    const a = standIn();
    const pOff = await RC.loadSourcePolicy(a.db as never, defaultSettings());
    expect(a.calls).toHaveLength(2);
    expect('siblingMiddle' in pOff).toBe(false);
    const b = standIn([[/AS sibling_er/, [r('A', M, 0.010, 'tiingo', 0.012), r('B', M, 0.040, 'nport', 0.006), r('C', M, 0.0405, 'tiingo', 0.006)]]]);
    const pOn = await RC.loadSourcePolicy(b.db as never, withScoring({ outOfLineMonthSiblingMiddle: true }));
    expect(b.calls).toHaveLength(3);
    expect(b.calls[2]!.sql).toBe(SM.SIBLING_MIDDLE_ROWS_SQL);
    expect(pOn.siblingMiddle!.get('A')!.get(M)).toBeCloseTo(0.03975, 10);
  });

  const ASOF = '2026-10-01';
  const months = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 9 - 39 + i, 1)).toISOString().slice(0, 10));
  const series = (k: number) => months.map((m, i) => ({ month: m, ret: Number((Math.sin(i * 0.7 + k) * 0.03 + 0.006 + 0.0003 * k).toFixed(6)) }));
  const classRow = (k: number) => ({ class_id: `C${k}`, series_id: `S${k}`, group_code: 'US_LARGE_BLEND', net_expense_ratio: 0.009, history_months: 60, net_assets: 500_000_000, is_registered: true, equity_pct: 100, bond_pct: 0, cash_pct: 0, size_percentile: 50, style_score: 0, foreign_pct: 0, emerging_pct: 0, is_manual: false, us_equity_pct: 100, foreign_equity_pct: 0, foreign_bond_pct: 0, long_value: null, other_pct: 0, fund_of_funds_pct: 0, us_pct: 100, lending_collateral: null, us_index_equity_pct: null, us_index_emerging_pct: null, us_index_territory_pct: null, class_inception: '2015-01-01', has_own: true, fund_name: `Made-up Fund ${k}`, narrow_index: null });
  const WRONG = -0.05; const FILL = 0.021;
  const world = (): Array<[RegExp, Row[] | ((p: unknown[]) => Row[])]> => [
    [/FROM peer_groups g WHERE g\.active/, [{ code: 'US_LARGE_BLEND', asset_class: 'equity' }]],
    [/^SELECT sc\.class_id, sc\.series_id, f\.peer_group_code AS group_code/, [0, 1, 2, 3, 4].map(classRow)],
    [/FROM class_monthly_returns r WHERE r\.class_id = ANY\(\$1\)/, (p) => (p[0] as string[]).flatMap((id) => { const k = Number(id.slice(1)); return series(k).map((x) => ({ class_id: id, month: x.month, ret: id === 'C0' && x.month === ASOF ? WRONG : x.ret, source: id === 'C0' && x.month === ASOF ? 'tiingo' : 'nport' })); })],
    [/AS sibling_er/, [{ series_id: 'S0', class_id: 'C0', month: ASOF, ret: WRONG, source: 'tiingo', sibling_er: 0.009 }, { series_id: 'S0', class_id: 'X1', month: ASOF, ret: FILL, source: 'nport', sibling_er: 0.009 }, { series_id: 'S0', class_id: 'X2', month: ASOF, ret: FILL, source: 'tiingo', sibling_er: 0.009 }]],
  ];
  const score = async (s: Settings) => { const { db, calls } = standIn(world()); const out = await SJ.scoreMonth(ctxOf(db, s), ASOF, null, false); return { results: (out.results ?? []) as ScoreResult[], calls }; };
  const compound = (xs: number[]) => xs.reduce((g, x) => g * (1 + x), 1) - 1;
  it('the score run: off, the vendor\'s figure as without the rule and no new statement; on, the other classes\' figure in that month only', async () => {
    const off = await score(defaultSettings());
    const on = await score(withScoring({ outOfLineMonthSiblingMiddle: true }));
    expect(off.calls.some((c) => /AS sibling_er/.test(c.sql))).toBe(false);
    expect(on.calls.some((c) => /AS sibling_er/.test(c.sql))).toBe(true);
    const r1 = (rs: ScoreResult[], id: string) => Number((rs.find((x) => x.classId === id)!.measures as unknown as Row).ret1y);
    const last12 = series(0).slice(-12).map((x) => x.ret);
    expect(r1(off.results, 'C0')).toBeCloseTo(compound([...last12.slice(0, 11), WRONG]), 9);
    expect(r1(on.results, 'C0')).toBeCloseTo(compound([...last12.slice(0, 11), FILL]), 9);
    for (const id of ['C1', 'C2', 'C3', 'C4']) expect(r1(on.results, id)).toBe(r1(off.results, id));
  });
});

describe('the SEC\'s ticker list names another class: the SEC\'s class takes the ticker; the case listed', () => {
  it('the rule, read in plain terms (the pure mirror of the statements)', () => {
    const classes = [
      { class_id: 'Y', ticker: 'ABCX', manual: false },
      { class_id: 'X', ticker: null, manual: false },
      { class_id: 'Z', ticker: 'ZZZX', manual: false },
      { class_id: 'W', ticker: 'WWWX', manual: false },
      { class_id: 'H', ticker: 'ABCX', manual: true },
    ];
    const sec = [{ class_id: 'X', ticker: 'ABCX' }, { class_id: 'Z', ticker: 'ZZZA' }, { class_id: 'W', ticker: 'WWWX' }];
    expect(Object.fromEntries(TK.secTickerFix(classes, sec))).toEqual({ Y: null, X: 'ABCX', Z: 'ZZZA' });
  });
  const json = Buffer.from(JSON.stringify({ fields: ['cik', 'seriesId', 'classId', 'symbol', 'entityId'], data: [[1, 'S1', 'X', 'ABCX', 1]] }));
  const tickerRun = async (s: Settings) => {
    const { db, calls } = standIn([[/SELECT COUNT\(\*\)::int n FROM share_classes/, [{ n: 1 }]]]);
    await TK.tickersJob.run(ctxOf(db, s, { sec: { getBuffer: async () => json }, raw: { save: async () => undefined } }), {});
    return calls;
  };
  it('the ticker list\'s job through its real start: off, no rule statement; on, the rule\'s statements after the load', async () => {
    const off = await tickerRun(defaultSettings());
    for (const st of TK.SEC_TICKER_RULE_SQL) expect(off.some((c) => c.sql === st)).toBe(false);
    const on = await tickerRun(withData({ secTickerClass: true }));
    const at = TK.SEC_TICKER_RULE_SQL.map((st) => on.findIndex((c) => c.sql === st));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(on.length).toBe(off.length + TK.SEC_TICKER_RULE_SQL.length + 3);
    expect(on[on.length - 1]!.sql).toMatch(/SELECT COUNT\(\*\)::int n FROM share_classes/);
  });
  it('the risk/return ingest and the census job, which also write tickers, run the rule last with it on, and not with it off', async () => {
    const sec = { getText: async () => '<a href="/files/2026q1_rr1.zip"></a><a href="/files/2026q1_ncen.zip"></a>' };
    for (const job of [RR.riskReturnJob, NC.ncenJob]) {
      const a = standIn(); await job.run(ctxOf(a.db, defaultSettings(), { sec }), { datasets: '1999q1' });
      expect(a.calls.some((c) => TK.SEC_TICKER_RULE_SQL.includes(c.sql)), job.name).toBe(false);
      const b = standIn(); await job.run(ctxOf(b.db, withData({ secTickerClass: true }), { sec }), { datasets: '1999q1' });
      expect(b.calls.slice(-(TK.SEC_TICKER_RULE_SQL.length + 3)).map((c) => c.sql), job.name).toEqual(['BEGIN', 'SELECT pg_advisory_xact_lock($1)', ...TK.SEC_TICKER_RULE_SQL, 'COMMIT']);
    }
  });
});

describe('a class with no inception date dated from January 1 of its earliest published calendar-year return, "at least"', () => {
  it('the history test says "at least" and why', () => {
    const t = SCR.screenFund({ classId: 'C1', fundType: 'active', yearsSinceInception: 14.746, inceptionOnRecordSince: '2012-01-01', inceptionFromPublishedYear: 2012, rank3y: 10, rank5y: 10, expensePercentile: 10, indexShortfallPerYear: null, trackingError3y: null, score: 10 } as SCR.ScreenInput, defaultSettings().screening as never);
    const h = t.tests.find((x) => x.key === 'history')!;
    expect(h.pass).toBe(true);
    expect(h.note).toBe('At least 14.7 years (a calendar-year return for 2012 is published in its prospectus; inception date not on file)');
    const u = SCR.screenFund({ classId: 'C1', fundType: 'active', yearsSinceInception: 6.663, inceptionOnRecordSince: '2020-02-01', rank3y: 10, rank5y: 10, expensePercentile: 10, indexShortfallPerYear: null, trackingError3y: null, score: 10 } as SCR.ScreenInput, defaultSettings().screening as never);
    expect(u.tests.find((x) => x.key === 'history')!.note).toBe('At least 6.7 years (on record since February 2020; inception date not on file)');
  });
  const fundRow = { fund_name: 'Acme Fund', index_tracked: null, is_multi_inverse_index: null, net_expense_ratio: 0.009, asset_class: 'equity', classes: 2, series_id: 'S1', inception_date: null, first_return_month: '2020-02-01', fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, fund_inception: null, first_nport: '2019-10-01', is_manual: false, peer_group_code: 'US_LARGE_BLEND', is_money_market: false, peer_reason: null, ncen_diff: null, ncen_stddev: null, ncen_period: null, fund_launch: null, on_record_since: '2019-10-01' };
  const plan = async (s: Settings, row: Row = fundRow, year: number | null = 2012) => {
    const { db, calls } = standIn([[/FROM share_classes sc JOIN funds f ON f\.series_id = sc\.series_id WHERE sc\.class_id = \$1/, [row]], [/FROM annual_returns a WHERE a\.class_id = \$1/, [{ y: year }]]]);
    const out = await PJ.screenInputFor(ctxOf(db, s), 'C1', 'active', '2026-09-30', '2026-09-01', undefined, null);
    return { input: out.input, calls };
  };
  it('the plan screen through its real start: off, the usual date and no new statement; on, the class\'s earliest published year', async () => {
    const off = await plan(defaultSettings());
    expect(off.calls.some((c) => /annual_returns/.test(c.sql))).toBe(false);
    expect(off.input.inceptionOnRecordSince).toBe('2019-10-01');
    expect(off.input.inceptionFromPublishedYear ?? null).toBeNull();
    const S = withScreening({ launchFromPublishedYear: true });
    const on = await plan(S);
    expect(on.calls.some((c) => c.sql === PJ.PUBLISHED_SINCE_SQL && (c.params as string[])[0] === 'C1')).toBe(true);
    expect(on.input.inceptionOnRecordSince).toBe('2012-01-01');
    expect(on.input.inceptionFromPublishedYear).toBe(2012);
    expect(on.input.yearsSinceInception).toBe(PJ.yearsBetween('2012-01-01', '2026-09-30'));
    expect((await plan(S, fundRow, 2020)).input.inceptionOnRecordSince).toBe('2019-10-01');
    expect((await plan(S, fundRow, null)).input.inceptionOnRecordSince).toBe('2019-10-01');
    const dated = await plan(S, { ...fundRow, fund_launch: '2015-06-01' });
    expect(dated.input.inceptionOnRecordSince ?? null).toBeNull();
    expect(dated.calls.some((c) => /annual_returns/.test(c.sql))).toBe(false);
  });
  it('the universe screen\'s date: off, the usual expression everywhere; on, the class\'s earliest published year where it is earlier', () => {
    const BEFORE = UF.launchDateSql(false);
    expect(BEFORE).toBe(orRecord('COALESCE(sc.inception_date, f.inception_date, sc.first_return_month, f.first_nport_month)'));
    expect(UF.launchDateSql(true)).toBe(orRecord(`COALESCE(sc.inception_date, f.inception_date, CASE WHEN ${UF.annualInceptionUsedSql()} THEN (SELECT MIN(i.inception_date) FROM class_inception_annual i JOIN share_classes x ON x.class_id = i.class_id WHERE x.series_id = sc.series_id) END, LEAST(COALESCE(sc.first_return_month, f.first_nport_month), (SELECT make_date(MIN(a.year), 1, 1) FROM annual_returns a WHERE a.class_id = sc.class_id)))`));
    const f = UF.parseFilters({ minYears: '3', inceptionBefore: '2020-01-01', inceptionAfter: '2000-01-01' });
    const a = UF.buildWhere(f, 4, '$2'); const b = UF.buildWhere(f, 4, '$2', { launchFromPublishedYear: false });
    expect(b).toEqual(a);
    expect(a.sql.split(BEFORE).length - 1).toBe(3);
    const c = UF.buildWhere(f, 4, '$2', { launchFromPublishedYear: true });
    expect(c.sql.split(UF.launchDateSql(true)).length - 1).toBe(3);
    expect(c.params).toEqual(a.params);
    expect(UR.universeBaseSql(false)).toBe(UR.BASE_SQL);
    expect(UR.universeBaseSql(true)).toContain(`${UF.launchDateSql(true)}::text AS inception_date`);
    expect(UR.universeBaseSql(true)).toContain(`(sc.inception_date IS NULL AND f.inception_date IS NULL AND NOT COALESCE(${UF.annualInceptionUsedSql()}, false) OR ${UF.RECORD_BEFORE_DATE_SQL}) AS inception_at_least`);
  });
  const uRow = (o: Row = {}) => ({ class_id: 'C1', series_id: 'S1', name: 'Acme Fund', class_name: 'I', ticker: 'ACMEX', family: 'Acme', registrant_name: 'Acme', vehicle: 'mutual_fund', is_etf: false, is_index: false, is_money_market: false, is_target_date: false, is_manual: false, status: 'active', peer_group_code: 'US_LARGE_BLEND', group_name: 'U.S. large blend', net_expense_ratio: 0.005, gross_expense_ratio: 0.005, fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, inception_date: '2020-02-01', fund_began: '2020-02-01', fund_began_from_record: false, fund_date: '2020-02-01', latest_net_assets: 1e9, latest_net_assets_date: '2026-09-30', history_months: 80, score: 10, score_exact: 10, scored: true, unscored_reason: null, as_of: '2026-10-01', ret1y: 0.1, ret3y: 0.1, ret5y: null, alpha3y: 0, sharpe3y: 1, rank1y: 10, rank3y: 10, rank5y: null, expense_rank: 10, expense_median: 0.006, avg_36: 10, manager_since_year: null, manager_names: null, index_tracked: null, index_proxy_ticker: null, is_multi_inverse_index: null, ...o });
  const universe = async (overrides: Row[], row: Row) => {
    const { db, calls } = standIn([
      [/^SELECT key, value FROM settings/, overrides],
      [/FROM fund_scores GROUP BY as_of\) m WHERE n >=/, [{ as_of: '2026-10-01' }]],
      [/WITH rk AS/, [row]],
    ]);
    const out = await UR.runUniverse(db as never, UF.parseFilters({}), 'score', 'asc', 50);
    return { out, calls };
  };
  it('the universe screen through its real start: off, the usual statement and words; on, the date and "at least"', async () => {
    const off = await universe([], uRow());
    const main = off.calls.find((c) => /WITH rk AS/.test(c.sql))!;
    expect(main.sql.startsWith(UR.BASE_SQL)).toBe(true);
    const h = (o: typeof off) => (o.out.rows[0]!.ips_tests as Array<{ key: string; note: string }>).find((t) => t.key === 'history')!.note;
    expect(h(off)).toMatch(/^\d+\.\d years$/);
    const ON = [{ key: 'screening.launchFromPublishedYear', value: true }];
    const on = await universe(ON, uRow({ inception_date: '2012-01-01', inception_at_least: true, published_first_year: 2012 }));
    expect(on.calls.find((c) => /WITH rk AS/.test(c.sql))!.sql.startsWith(UR.universeBaseSql(true))).toBe(true);
    expect(h(on)).toMatch(/^At least \d+\.\d years \(a calendar-year return for 2012 is published in its prospectus; inception date not on file\)$/);
    const first = await universe(ON, uRow({ inception_date: '2020-02-01', inception_at_least: true, published_first_year: null }));
    expect(h(first)).toMatch(/^At least \d+\.\d years \(on record since February 2020; inception date not on file\)$/);
  });
});

describe('the ticker rule, the legend, the database test, the third inception tag, the index list', () => {
  it('the SEC\'s list is the ticker file\'s newest load; a class of a fund that is not active is never given a ticker', () => {
    const classes = [
      { class_id: 'Y', ticker: 'ABCX', manual: false, active: true },
      { class_id: 'X', ticker: null, manual: false, active: true },
      { class_id: 'R', ticker: null, manual: false, active: false },
    ];
    const NEW = '2026-12-01T10:00:00.000Z'; const OLD = '2026-06-01T10:00:00.000Z';
    const sec = [{ class_id: 'X', ticker: 'ABCX', loaded_at: NEW }, { class_id: 'Y', ticker: 'OLDY', loaded_at: OLD }, { class_id: 'R', ticker: 'RRRX', loaded_at: NEW }];
    expect(Object.fromEntries(TK.secTickerFix(classes, sec))).toEqual({ Y: null, X: 'ABCX' });
    for (const st of TK.SEC_TICKER_RULE_SQL) {
      expect(st).toContain(TK.SEC_LIST_NOW_SQL);
      expect(st).not.toMatch(/FROM sec_tickers [a-z]\b/);
      expect(st).toMatch(/f\.status = 'active'/);
    }
  });
  it('the plan screen takes the third tag\'s date as the inception date (not "at least"); off, no statement', async () => {
    const row = { fund_name: 'Acme Fund', index_tracked: null, is_multi_inverse_index: null, net_expense_ratio: 0.009, asset_class: 'equity', classes: 2, series_id: 'S1', inception_date: null, first_return_month: '2020-02-01', fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, fund_inception: null, first_nport: '2019-10-01', is_manual: false, peer_group_code: 'US_LARGE_BLEND', is_money_market: false, peer_reason: null, ncen_diff: null, ncen_stddev: null, ncen_period: null, fund_launch: null, on_record_since: '2019-10-01' };
    const run = async (s: Settings) => {
      const { db, calls } = standIn([[/FROM share_classes sc JOIN funds f ON f\.series_id = sc\.series_id WHERE sc\.class_id = \$1/, [row]], [/FROM class_inception_annual i JOIN share_classes x ON x\.class_id = i\.class_id WHERE x\.series_id = \$1/, [{ d: '2009-05-01' }]], [/FROM annual_returns a WHERE a\.class_id = \$1/, [{ y: 2012 }]]]);
      const out = await PJ.screenInputFor(ctxOf(db, s), 'C1', 'active', '2026-09-30', '2026-09-01', undefined, null);
      return { input: out.input, calls };
    };
    const off = await run(defaultSettings());
    expect(off.calls.some((c) => /class_inception_annual/.test(c.sql))).toBe(false);
    const on = await run(withScreening({ launchFromPublishedYear: true }));
    expect(on.input.inceptionOnRecordSince ?? null).toBeNull();
    expect(on.input.yearsSinceInception).toBe(PJ.yearsBetween('2009-05-01', '2026-09-30'));
  });
  it('the rule reads the stored switch at the moment it moves anything, under the settings\' lock', async () => {
    expect(TK.STORED_SWITCH_ON_SQL).toBe(`EXISTS (SELECT 1 FROM settings st WHERE st.key = 'data.secTickerClass' AND st.value = 'true'::jsonb)`);
    for (const st of TK.SEC_TICKER_RULE_SQL) expect(st).toContain(`AND ${TK.STORED_SWITCH_ON_SQL}`);
    const { SETTINGS_WRITE_LOCK } = await import('../src/config/settings-store.js');
    const { db, calls } = standIn();
    await TK.applySecTickerRule(ctxOf(db, withData({ secTickerClass: true })));
    expect(calls.map((c) => c.sql)).toEqual(['BEGIN', 'SELECT pg_advisory_xact_lock($1)', ...TK.SEC_TICKER_RULE_SQL, 'COMMIT']);
    expect(calls[1]!.params).toEqual([SETTINGS_WRITE_LOCK]);
    const off = standIn(); await TK.applySecTickerRule(ctxOf(off.db, defaultSettings()));
    expect(off.calls).toHaveLength(0);
  });
  it('a save or a reset is never refused because the stored settings fail the checks, when the ticker switch is off', async () => {
    const { saveSettingIn, resetSettingIn } = await import('../src/config/settings-store.js');
    const bad = (): Array<[RegExp, Row[]]> => [[/^SELECT key, value FROM settings$/, [{ key: 'scoring.outOfLineMonthLinePct', value: 99 }]], [/^SELECT value FROM settings WHERE key/, [{ value: 99 }]]];
    const a = standIn(bad()); await saveSettingIn(a.db as never, 'scoring.outOfLineMonthLinePct', 0.25, 'repair');
    const b = standIn(bad()); await resetSettingIn(b.db as never, 'scoring.outOfLineMonthLinePct');
    expect([...a.calls, ...b.calls].map((c) => c.sql)).not.toContain(TK.SEC_TICKER_RESTORE_SQL);
    expect(a.calls.some((c) => /^\s*INSERT INTO settings \(key/.test(c.sql))).toBe(true);
    expect(b.calls.some((c) => /^DELETE FROM settings WHERE key/.test(c.sql))).toBe(true);
  });
});

describe('the third tag used as the published year is; both switches in one universe run', () => {
  const fundRow = { fund_name: 'Acme Fund', index_tracked: null, is_multi_inverse_index: null, net_expense_ratio: 0.009, asset_class: 'equity', classes: 2, series_id: 'S1', inception_date: null, first_return_month: '2020-02-01', fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, fund_inception: null, first_nport: '2019-10-01', is_manual: false, peer_group_code: 'US_LARGE_BLEND', is_money_market: false, peer_reason: null, ncen_diff: null, ncen_stddev: null, ncen_period: null, fund_launch: null, on_record_since: '2019-10-01' };
  const ON = withScreening({ launchFromPublishedYear: true });
  const plan = async (annual: string | null, year: number | null) => {
    const { db, calls } = standIn([[/FROM share_classes sc JOIN funds f ON f\.series_id = sc\.series_id WHERE sc\.class_id = \$1/, [fundRow]], [/FROM class_inception_annual i/, [{ d: annual }]], [/FROM annual_returns a WHERE a\.class_id = \$1/, [{ y: year }]]]);
    const out = await PJ.screenInputFor(ctxOf(db, ON), 'C1', 'active', '2026-09-30', '2026-09-01', undefined, null);
    return { input: out.input, calls };
  };
  it('a third-tag date later than the fund\'s first month on record is not used: the class is never dated later', async () => {
    const later = await plan('2023-05-01', null);
    expect(later.input.inceptionOnRecordSince).toBe('2019-10-01');
    expect(later.input.yearsSinceInception).toBe(PJ.yearsBetween('2019-10-01', '2026-09-30'));
    const pub = await plan('2023-05-01', 2012);
    expect(pub.input.inceptionOnRecordSince).toBe('2012-01-01');
    expect(pub.input.inceptionFromPublishedYear).toBe(2012);
  });
  it('the third tag is read at the fund level, and an earlier date is still the inception date', async () => {
    expect(PJ.ANNUAL_SINCE_SQL).toBe('SELECT MIN(i.inception_date)::text AS d FROM class_inception_annual i JOIN share_classes x ON x.class_id = i.class_id WHERE x.series_id = $1');
    const earlier = await plan('2009-05-01', 2012);
    expect(earlier.calls.find((c) => c.sql === PJ.ANNUAL_SINCE_SQL)!.params).toEqual(['S1']);
    expect(earlier.input.inceptionOnRecordSince ?? null).toBeNull();
    expect(earlier.input.yearsSinceInception).toBe(PJ.yearsBetween('2009-05-01', '2026-09-30'));
  });
  it('the universe screen takes the fund\'s third-tag date only where it is earlier than the first month on record', () => {
    const ANNUAL = '(SELECT MIN(i.inception_date) FROM class_inception_annual i JOIN share_classes x ON x.class_id = i.class_id WHERE x.series_id = sc.series_id)';
    const USED = `${ANNUAL} < COALESCE(sc.first_return_month, f.first_nport_month, 'infinity'::date)`;
    expect(UF.annualInceptionUsedSql()).toBe(USED);
    expect(UF.launchDateSql(true)).toBe(orRecord(`COALESCE(sc.inception_date, f.inception_date, CASE WHEN ${USED} THEN ${ANNUAL} END, LEAST(COALESCE(sc.first_return_month, f.first_nport_month), (SELECT make_date(MIN(a.year), 1, 1) FROM annual_returns a WHERE a.class_id = sc.class_id)))`));
    const base = UR.universeBaseSql(true);
    expect(base).toContain(`(sc.inception_date IS NULL AND f.inception_date IS NULL AND NOT COALESCE(${USED}, false) OR ${UF.RECORD_BEFORE_DATE_SQL}) AS inception_at_least`);
    expect(base).toContain(`(SELECT CASE WHEN sc.inception_date IS NULL AND f.inception_date IS NULL AND NOT COALESCE(${USED}, false) AND make_date(MIN(a.year), 1, 1) <`);
    expect(base).not.toContain('i.class_id = sc.class_id');
  });
  it('runUniverse with the launch rule and a least tenure: one statement, "at least"', async () => {
    const uRow = (o: Row) => ({ class_id: 'C1', series_id: 'S1', name: 'Acme Fund', class_name: 'I', ticker: 'ACMEX', family: 'Acme', registrant_name: 'Acme', vehicle: 'mutual_fund', is_etf: false, is_index: false, is_money_market: false, is_target_date: false, is_manual: false, status: 'active', peer_group_code: 'US_LARGE_BLEND', group_name: 'U.S. large blend', net_expense_ratio: 0.005, gross_expense_ratio: 0.005, fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, inception_date: '2012-01-01', inception_at_least: true, published_first_year: 2012, latest_net_assets: 1e9, latest_net_assets_date: '2026-09-30', history_months: 80, score: 10, score_exact: 10, scored: true, unscored_reason: null, as_of: '2026-10-01', ret1y: 0.1, ret3y: 0.1, ret5y: null, alpha3y: 0, sharpe3y: 1, rank1y: 10, rank3y: 10, rank5y: null, expense_rank: 10, expense_median: 0.006, avg_36: 10, manager_since_year: 2010, manager_names: 'Pat Poe', index_tracked: null, index_proxy_ticker: null, is_multi_inverse_index: null, ...o });
    const rows = [uRow({}), uRow({ class_id: 'C2', series_id: 'S2', name: 'Bolt Fund', ticker: 'BOLTX', manager_since_year: 2025, manager_names: 'Jane Roe' })];
    const BOTH = [{ key: 'screening.launchFromPublishedYear', value: true }];
    const { db, calls } = standIn([[/^SELECT key, value FROM settings/, BOTH], [/FROM fund_scores GROUP BY as_of\) m WHERE n >=/, [{ as_of: '2026-10-01' }]], [/WITH rk AS/, rows]]);
    const filters = UF.parseFilters({ minYears: '5', tenureMin: '5' });
    const out = await UR.runUniverse(db as never, filters, 'score', 'asc', 50);
    const where = UF.buildWhere(filters, 4, '$2', { launchFromPublishedYear: true });
    const main = calls.find((c) => /WITH rk AS/.test(c.sql))!;
    expect(main.sql).toBe(`${UR.universeBaseSql(true)}${where.sql} LIMIT 60000`);
    expect(main.params.slice(3)).toEqual(where.params);
    expect(where.sql).toContain(UF.launchDateSql(true));
    expect(main.sql).toContain('(mg.since_year + 0.5)) >=');
    expect((out.rows[0]!.ips_tests as Array<{ key: string; note: string }>).find((t) => t.key === 'history')!.note)
      .toMatch(/^At least \d+\.\d years \(a calendar-year return for 2012 is published in its prospectus; inception date not on file\)$/);
  });
});
