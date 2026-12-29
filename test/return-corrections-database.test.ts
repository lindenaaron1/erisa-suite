// The rules for SEC monthly returns as the database carries them out: which class-months get a corrected figure and on
// what basis, and which figure a month uses where the SEC's and the vendor's differ. All funds here are made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { correctSecReturns, correctionsLine } from '../src/data/return-corrections.js';
import { choicesLine, compound, decideReturnSources, vendorConfirmedMonths } from '../src/data/return-choice.js';
import { zerosNotCounted } from '../src/data/filed-zero.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

const HALF_YEAR = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01'];
/** What the fund's portfolio made each month, before any class's expenses. */
const GROSS = [0.021, -0.013, 0.008, 0.017, -0.004, 0.011];
const SALES_CHARGE = 0.0575;

describe.skipIf(!hasDatabase())('SEC returns out of line and the figure a month uses (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('TRUNCATE funds, share_classes, class_monthly_returns, return_corrections, return_source_checks, return_source_choices, annual_returns CASCADE'); });

  const fund = (series: string, name: string, status = 'active') => query(`INSERT INTO funds (series_id, name, status) VALUES ($1, $2, $3)`, [series, name, status]);
  const shareClass = (id: string, series: string, expenseRatio: number) => query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio) VALUES ($1, $2, $3)`, [id, series, expenseRatio]);
  const ret = (id: string, month: string, source: string, value: number) =>
    query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ($1, $2::date, $3, $4)`, [id, month, source, value.toFixed(10)]);
  /** Six months of a class in line with its fund: the portfolio's return less a twelfth of the class's expenses. */
  const inLine = async (id: string, expenseRatio: number, source = 'nport') => { for (const [i, m] of HALF_YEAR.entries()) await ret(id, m, source, GROSS[i]! - expenseRatio / 12); };
  const corrections = () => query<{ class_id: string; month: string; reported_ret: string; used_ret: string; basis: string; short_pp: string; classes_agreeing: number; vendor_agrees: boolean }>(
    `SELECT class_id, month::text AS month, reported_ret, used_ret, basis, short_pp, classes_agreeing, vendor_agrees FROM return_corrections ORDER BY class_id, month`);
  const correctedRows = () => query<{ class_id: string; month: string; ret: string }>(`SELECT class_id, month::text AS month, ret FROM class_monthly_returns WHERE source = 'corrected' ORDER BY class_id, month`);

  it('a class reported after its sales charge in every month gets its own figure with the charge taken out', async () => {
    await fund('S000000001', 'Acme Growth Fund');
    await shareClass('C000000011', 'S000000001', 0.006); await inLine('C000000011', 0.006);
    await shareClass('C000000012', 'S000000001', 0.012); await inLine('C000000012', 0.012);
    await shareClass('C000000013', 'S000000001', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000013', m, 'nport', (1 + GROSS[i]! - 0.009 / 12) * (1 - SALES_CHARGE) - 1);

    const s = await correctSecReturns('2026-01-01', '2026-06-01');
    expect(s).toMatchObject({ corrected: 6, classes: 1, funds: 1, from_vendor: 0, from_classes: 0, from_charge: 6, from_own_vendor: 0 });
    const rows = await corrections();
    expect(rows.map((r) => r.class_id)).toEqual(Array(6).fill('C000000013'));
    expect(rows.map((r) => r.month)).toEqual(HALF_YEAR);
    for (const [i, r] of rows.entries()) {
      expect(r.basis).toBe('charge');
      expect(Number(r.used_ret)).toBeCloseTo(GROSS[i]! - 0.009 / 12, 9);
      expect(Number(r.reported_ret)).toBeCloseTo((1 + GROSS[i]! - 0.009 / 12) * (1 - SALES_CHARGE) - 1, 9);
      expect(Number(r.short_pp)).toBeCloseTo(5.75 * (1 + GROSS[i]! - 0.009 / 12), 4);
      expect(r.classes_agreeing).toBe(2);
      expect(r.vendor_agrees).toBe(false);
    }
    // the corrected figure is stored beside the reported one, which stays as filed
    const stored = await correctedRows();
    expect(stored.map((r) => [r.class_id, r.month, Number(r.ret)])).toEqual(rows.map((r) => [r.class_id, r.month, Number(r.used_ret)]));
    expect((await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM class_monthly_returns WHERE source = 'nport'`))[0]!.n).toBe(18);
    expect(correctionsLine(s)).toContain('6 class-months use a corrected figure');
  });

  it('doing it again changes nothing, and a correction goes when the filer corrects the figure', async () => {
    await fund('S000000001', 'Acme Growth Fund');
    await shareClass('C000000011', 'S000000001', 0.006); await inLine('C000000011', 0.006);
    await shareClass('C000000012', 'S000000001', 0.012); await inLine('C000000012', 0.012);
    await shareClass('C000000013', 'S000000001', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000013', m, 'nport', GROSS[i]! - 0.009 / 12 - SALES_CHARGE);
    await correctSecReturns('2026-01-01', '2026-06-01');
    const first = await corrections();
    await correctSecReturns('2026-01-01', '2026-06-01');
    expect(await corrections()).toEqual(first);
    expect(await correctedRows()).toHaveLength(6);

    await query(`UPDATE class_monthly_returns SET ret = ret + $1 WHERE class_id = 'C000000013' AND source = 'nport'`, [SALES_CHARGE]);
    expect((await correctSecReturns('2026-01-01', '2026-06-01')).corrected).toBe(0);
    expect(await corrections()).toEqual([]);
    expect(await correctedRows()).toEqual([]);
  });

  it('classes out of line by no steady charge take the other classes\' figure less their own expenses', async () => {
    await fund('S000000001', 'Acme Growth Fund');
    await shareClass('C000000011', 'S000000001', 0.006); await inLine('C000000011', 0.006);
    await shareClass('C000000012', 'S000000001', 0.012); await inLine('C000000012', 0.012);
    await shareClass('C000000013', 'S000000001', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000013', m, 'nport', GROSS[i]! - 0.009 / 12 - 0.008 - 0.0095 * i);
    expect(await correctSecReturns('2026-01-01', '2026-06-01')).toMatchObject({ corrected: 6, from_classes: 6, from_charge: 0 });
    for (const [i, r] of (await corrections()).entries()) { expect(r.basis).toBe('classes'); expect(Number(r.used_ret)).toBeCloseTo(GROSS[i]! - 0.009 / 12, 9); }
  });

  it('a month in which the fund returned 0.00%: the charge comes out of class A, and the no-load class keeps its zero', async () => {
    // the no-load classes report 0.00 and 0.01 for March, classes A and C the charge alone
    const filed = { 11: [0.0217, -0.0132, 0, 0.0168, -0.0041, 0.0113], 12: [0.0218, -0.0131, 0.0001, 0.0169, -0.004, 0.0114] };
    await fund('S000000001', 'Acme Growth Fund');
    for (const [n, rets] of Object.entries(filed)) { await shareClass(`C0000000${n}`, 'S000000001', 0.006); for (const [i, m] of HALF_YEAR.entries()) await ret(`C0000000${n}`, m, 'nport', rets[i]!); }
    for (const [n, charge] of [['13', SALES_CHARGE], ['14', 0.01]] as const) {
      await shareClass(`C0000000${n}`, 'S000000001', 0.006);
      for (const [i, m] of HALF_YEAR.entries()) await ret(`C0000000${n}`, m, 'nport', (1 + filed[11][i]!) * (1 - charge) - 1);
    }
    expect(await correctSecReturns('2026-01-01', '2026-06-01')).toMatchObject({ corrected: 12, classes: 2, from_charge: 12 });
    const march = (await corrections()).filter((r) => r.month === '2026-03-01');
    expect(march.map((r) => [r.class_id, Number(r.used_ret)])).toEqual([['C000000013', 0], ['C000000014', 0]]);
    expect((await zerosNotCounted(getPool(), '2026-01-01', '2026-06-01')).size).toBe(0);
  });

  it('a fund\'s own published year decides against a correction', async () => {
    const YEAR = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`);
    await fund('S000000001', 'Acme Growth Fund');
    for (const [n, off] of [['11', 0], ['12', 0], ['13', 0.0115]] as const) { await shareClass(`C0000000${n}`, 'S000000001', 0.006); for (const [i, m] of YEAR.entries()) await ret(`C0000000${n}`, m, 'nport', GROSS[i % 6]! - off); }
    expect(await correctSecReturns('2025-01-01', '2025-12-01')).toMatchObject({ corrected: 12, classes: 1 });
    await query(`INSERT INTO annual_returns (class_id, year, ret, adsh) VALUES ('C000000013', 2025, $1, 'x')`, [compound(YEAR.map((_, i) => GROSS[i % 6]! - 0.0115)).toFixed(4)]);
    expect((await correctSecReturns('2025-01-01', '2025-12-01')).corrected).toBe(0);
  });

  it('the vendor\'s own figure for the class is used when it agrees with the fund, for a small gap in a single month too', async () => {
    await fund('S000000002', 'Acme Value Fund');
    await shareClass('C000000021', 'S000000002', 0.006); await inLine('C000000021', 0.006);
    await shareClass('C000000022', 'S000000002', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000022', m, 'nport', GROSS[i]! - 0.009 / 12 - (m === '2026-03-01' ? 0.004 : 0));
    await ret('C000000022', '2026-03-01', 'tiingo', GROSS[2]! - 0.009 / 12);

    const s = await correctSecReturns('2026-01-01', '2026-06-01');
    expect(s).toMatchObject({ corrected: 1, from_vendor: 1, from_classes: 0 });
    const rows = await corrections();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ class_id: 'C000000022', month: '2026-03-01', basis: 'vendor', classes_agreeing: 1, vendor_agrees: true });
    expect(Number(rows[0]!.used_ret)).toBeCloseTo(GROSS[2]! - 0.009 / 12, 9);
    expect(Number(rows[0]!.short_pp)).toBeCloseTo(0.4, 4);
  });

  it('a vendor figure that was set aside still counts as the class\'s own', async () => {
    await fund('S000000002', 'Acme Value Fund');
    await shareClass('C000000021', 'S000000002', 0.006); await inLine('C000000021', 0.006);
    await shareClass('C000000022', 'S000000002', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000022', m, 'nport', GROSS[i]! - 0.009 / 12 - (m === '2026-03-01' ? 0.004 : 0));
    await query(`INSERT INTO return_source_checks (class_id, month, nport_ret, vendor_ret, flagged) VALUES ('C000000022', '2026-03-01', $1, $2, true)`, [(GROSS[2]! - 0.009 / 12 - 0.004).toFixed(10), (GROSS[2]! - 0.009 / 12).toFixed(10)]);
    await correctSecReturns('2026-01-01', '2026-06-01');
    expect((await corrections()).map((r) => [r.class_id, r.month, r.basis])).toEqual([['C000000022', '2026-03-01', 'vendor']]);
  });

  it('left as reported: one class against one other, too few months, a gap too large or too small, a fund that is not active', async () => {
    // one class's word against another's, and no vendor figure
    await fund('S000000003', 'Acme Income Fund');
    await shareClass('C000000031', 'S000000003', 0.006); await inLine('C000000031', 0.006);
    await shareClass('C000000032', 'S000000003', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000032', m, 'nport', GROSS[i]! - 0.009 / 12 - 0.02);
    // two other classes agree, but the class is out of line in two months only
    await fund('S000000004', 'Acme Small Company Fund');
    await shareClass('C000000041', 'S000000004', 0.006); await inLine('C000000041', 0.006);
    await shareClass('C000000042', 'S000000004', 0.012); await inLine('C000000042', 0.012);
    await shareClass('C000000043', 'S000000004', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000043', m, 'nport', GROSS[i]! - 0.009 / 12 - (i < 2 ? 0.02 : 0));
    // every month out of line, but by more than a sales charge can be (class 53) or by too little (class 54)
    await fund('S000000005', 'Acme International Fund');
    await shareClass('C000000051', 'S000000005', 0.006); await inLine('C000000051', 0.006);
    await shareClass('C000000052', 'S000000005', 0.012); await inLine('C000000052', 0.012);
    await shareClass('C000000053', 'S000000005', 0.009);
    await shareClass('C000000054', 'S000000005', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) { await ret('C000000053', m, 'nport', GROSS[i]! - 0.009 / 12 - 0.09); await ret('C000000054', m, 'nport', GROSS[i]! - 0.009 / 12 - 0.004); }
    // the pattern of a sales charge, in a fund that has closed
    await fund('S000000006', 'Acme Closed Fund', 'inactive');
    await shareClass('C000000061', 'S000000006', 0.006); await inLine('C000000061', 0.006);
    await shareClass('C000000062', 'S000000006', 0.012); await inLine('C000000062', 0.012);
    await shareClass('C000000063', 'S000000006', 0.009);
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000063', m, 'nport', GROSS[i]! - 0.009 / 12 - SALES_CHARGE);

    const s = await correctSecReturns('2026-01-01', '2026-06-01');
    expect(s.corrected).toBe(0);
    expect(await corrections()).toEqual([]);
    expect(correctionsLine(s)).toMatch(/^SEC share-class returns: none out of line/);
  });

  it('a fund with one class: every month after a sales charge by the class\'s own vendor figures; not when only half the months read so', async () => {
    await fund('S000000007', 'Acme Single Class Fund');
    await shareClass('C000000071', 'S000000007', 0.009); await inLine('C000000071', 0.009, 'tiingo');
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000071', m, 'nport', GROSS[i]! - 0.009 / 12 - SALES_CHARGE);
    await fund('S000000008', 'Acme Other Single Class Fund');
    await shareClass('C000000081', 'S000000008', 0.009); await inLine('C000000081', 0.009, 'tiingo');
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000081', m, 'nport', GROSS[i]! - 0.009 / 12 - (i < 3 ? SALES_CHARGE : 0));

    const s = await correctSecReturns('2026-01-01', '2026-06-01');
    expect(s).toMatchObject({ corrected: 6, classes: 1, from_vendor: 0, from_classes: 0, from_own_vendor: 6, own_vendor_classes: 1 });
    const rows = await corrections();
    expect(rows.map((r) => [r.class_id, r.month, r.basis])).toEqual(HALF_YEAR.map((m) => ['C000000071', m, 'own-vendor']));
    for (const [i, r] of rows.entries()) expect(Number(r.used_ret)).toBeCloseTo(GROSS[i]! - 0.009 / 12, 9);
    expect(correctionsLine(s)).toContain('6 in 1 share classes whose every month reads after a sales charge');
  });

  it('a reported zero that is no figure gets no correction; one that is a return is judged like any other', async () => {
    // class 02's March is 0.00% while the other class made 0.75%: no figure. Class 04's February is 0.00% while the other made 0.35%: a return, out of line
    await fund('S000000010', 'Acme Core Fund'); await fund('S000000011', 'Acme Steady Fund');
    for (const [id, series] of [['C000000101', 'S000000010'], ['C000000103', 'S000000011']] as const) {
      await shareClass(id, series, 0.006);
      for (const [i, m] of HALF_YEAR.entries()) await ret(id, m, 'nport', (series === 'S000000011' && i === 1 ? 0.004 : GROSS[i]!) - 0.006 / 12);
    }
    await shareClass('C000000102', 'S000000010', 0.006);
    for (const [i, m] of HALF_YEAR.entries()) { await ret('C000000102', m, 'nport', i === 2 ? 0 : GROSS[i]! - 0.006 / 12); await ret('C000000102', m, 'tiingo', GROSS[i]! - 0.006 / 12); }
    await shareClass('C000000104', 'S000000011', 0.006);
    for (const [i, m] of HALF_YEAR.entries()) { const right = (i === 1 ? 0.004 : GROSS[i]!) - 0.006 / 12; await ret('C000000104', m, 'nport', i === 1 ? 0 : right); await ret('C000000104', m, 'tiingo', right); }
    // one class whose every report reads after a sales charge, and whose first month is a zero from before it began
    await fund('S000000012', 'Acme New Fund');
    await shareClass('C000000121', 'S000000012', 0.009); await inLine('C000000121', 0.009, 'tiingo');
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000121', m, 'nport', i === 0 ? 0 : GROSS[i]! - 0.009 / 12 - SALES_CHARGE);
    await correctSecReturns('2026-01-01', '2026-06-01');
    expect((await corrections()).map((r) => [r.class_id, r.month, r.basis])).toEqual([['C000000104', '2026-02-01', 'vendor'], ...HALF_YEAR.slice(1).map((m) => ['C000000121', m, 'own-vendor'])]);
  });

  it('only the months asked for are done again', async () => {
    await fund('S000000007', 'Acme Single Class Fund');
    await shareClass('C000000071', 'S000000007', 0.009); await inLine('C000000071', 0.009, 'tiingo');
    for (const [i, m] of HALF_YEAR.entries()) await ret('C000000071', m, 'nport', GROSS[i]! - 0.009 / 12 - SALES_CHARGE);
    await correctSecReturns('2026-01-01', '2026-06-01');
    // the filer puts January right; a run over the last three months leaves January's correction as it was
    await query(`UPDATE class_monthly_returns SET ret = ret + $1 WHERE class_id = 'C000000071' AND source = 'nport' AND month = '2026-01-01'`, [SALES_CHARGE]);
    await correctSecReturns('2026-04-01', '2026-06-01');
    expect((await corrections()).map((r) => r.month)).toEqual(HALF_YEAR);
    // a run over all six months takes it away and keeps the other five
    await correctSecReturns('2026-01-01', '2026-06-01');
    expect((await corrections()).map((r) => r.month)).toEqual(HALF_YEAR.slice(1));
    expect((await correctedRows()).map((r) => r.month)).toEqual(HALF_YEAR.slice(1));
  });

  describe('where the SEC\'s and the vendor\'s monthly figures differ', () => {
    const YEAR = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`);
    const SEC = [0.012, -0.008, 0.02, 0.015, -0.011, 0.007, 0.018, -0.004, 0.009, 0.013, -0.006, 0.01];
    /** The vendor's figure for March; the SEC's is 0.02. */
    const VENDOR_MARCH = 0.05;
    const vendorYear = compound(SEC.map((r, i) => (i === 2 ? VENDOR_MARCH : r)));
    const secYear = compound(SEC);
    /** A class with both figures in every given month; they differ in March only. */
    const both = async (id: string, months = YEAR) => {
      await shareClass(id, 'S000000009', 0.006);
      for (const m of months) { const i = YEAR.indexOf(m); await ret(id, m, 'nport', SEC[i]!); await ret(id, m, 'tiingo', i === 2 ? VENDOR_MARCH : SEC[i]!); }
    };
    const published = (id: string, value: number) => query(`INSERT INTO annual_returns (class_id, year, ret, adsh) VALUES ($1, 2025, $2, '0000000000-26-000001')`, [id, value.toFixed(10)]);
    const choices = () => query<{ class_id: string; month: string; used: string; basis: string; gap_pp: string; published_ret: string | null }>(
      `SELECT class_id, month::text AS month, used, basis, gap_pp, published_ret FROM return_source_choices ORDER BY class_id, month`);

    it('the published calendar-year return decides: the vendor\'s figure only when the year with it matches and the year without does not', async () => {
      await fund('S000000009', 'Acme Balanced Fund');
      await both('C000000091'); await published('C000000091', vendorYear);          // the year matches with the vendor's March
      await both('C000000092'); await published('C000000092', secYear);             // the year matches as the SEC reports it
      await both('C000000093');                                                     // no published return
      await both('C000000094'); await published('C000000094', secYear + 0.2);       // matches neither
      await both('C000000095', YEAR.slice(0, 7)); await published('C000000095', vendorYear);   // seven months of the year only
      // differs by less than the line: not looked at
      await shareClass('C000000096', 'S000000009', 0.006);
      for (const [i, m] of YEAR.entries()) { await ret('C000000096', m, 'nport', SEC[i]!); await ret('C000000096', m, 'tiingo', SEC[i]! + (i === 2 ? 0.002 : 0)); }
      // the corrected SEC figure is the one compared: it equals the vendor's, so nothing differs
      await shareClass('C000000097', 'S000000009', 0.006);
      for (const [i, m] of YEAR.entries()) { await ret('C000000097', m, 'nport', i === 2 ? VENDOR_MARCH - SALES_CHARGE : SEC[i]!); await ret('C000000097', m, 'tiingo', i === 2 ? VENDOR_MARCH : SEC[i]!); }
      await ret('C000000097', '2025-03-01', 'corrected', VENDOR_MARCH);

      const s = await decideReturnSources(getPool(), '2025-01-01', '2025-12-01', 0.25);
      expect(s).toEqual({ flagged: 5, classes: 5, vendor_used: 1, published_sec: 1, published_neither: 1, no_published: 1, incomplete_year: 1 });
      expect((await choices()).map((r) => [r.class_id, r.month, r.used, r.basis])).toEqual([
        ['C000000091', '2025-03-01', 'vendor', 'published-vendor'],
        ['C000000092', '2025-03-01', 'sec', 'published-sec'],
        ['C000000093', '2025-03-01', 'sec', 'no-published'],
        ['C000000094', '2025-03-01', 'sec', 'published-neither'],
        ['C000000095', '2025-03-01', 'sec', 'incomplete-year'],
      ]);
      expect(Number((await choices())[0]!.gap_pp)).toBeCloseTo(3, 4);
      expect(Number((await choices())[0]!.published_ret)).toBeCloseTo(vendorYear, 9);
      // the months in which a class uses the vendor's figure
      expect([...(await vendorConfirmedMonths(getPool())).entries()].map(([c, m]) => [c, [...m]])).toEqual([['C000000091', ['2025-03-01']]]);
      expect([...(await vendorConfirmedMonths(getPool(), ['C000000092'])).keys()]).toEqual([]);
      expect(choicesLine(s, 0.25)).toContain('5 class-months in 5 share classes; the vendor\'s figure is used in 1');
    });

    it('a reported zero that is a return is compared with the vendor\'s figure; one that is no figure is not', async () => {
      await fund('S000000009', 'Acme Balanced Fund');
      // March: 0.00% from the SEC. The vendor has 0.4% for class 01, near enough to zero, and 3% for class 02
      for (const [id, march] of [['C000000091', 0.004], ['C000000092', 0.03]] as const) {
        await shareClass(id, 'S000000009', 0.006);
        for (const [i, m] of YEAR.entries()) { await ret(id, m, 'nport', i === 2 ? 0 : SEC[i]!); await ret(id, m, 'tiingo', i === 2 ? march : SEC[i]!); }
        await published(id, compound(SEC.map((r, i) => (i === 2 ? march : r))));
      }
      await decideReturnSources(getPool(), '2025-01-01', '2025-12-01', 0.25);
      expect((await choices()).map((r) => [r.class_id, r.month, r.used, r.basis])).toEqual([['C000000091', '2025-03-01', 'vendor', 'published-vendor']]);
    });

    it('doing it again keeps one decision for each month, and a decision goes when the figures agree again', async () => {
      await fund('S000000009', 'Acme Balanced Fund');
      await both('C000000091'); await published('C000000091', vendorYear);
      await decideReturnSources(getPool(), '2025-01-01', '2025-12-01', 0.25);
      await decideReturnSources(getPool(), '2025-01-01', '2025-12-01', 0.25);
      expect(await choices()).toHaveLength(1);
      await query(`UPDATE class_monthly_returns SET ret = $1 WHERE class_id = 'C000000091' AND month = '2025-03-01' AND source = 'nport'`, [VENDOR_MARCH]);
      const s = await decideReturnSources(getPool(), '2025-01-01', '2025-12-01', 0.25);
      expect(s.flagged).toBe(0);
      expect(await choices()).toEqual([]);
      expect(choicesLine(s, 0.25)).toBe('SEC and vendor monthly returns: none differ by more than 0.25 point');
    });
  });
});
