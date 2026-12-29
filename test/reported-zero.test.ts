// A monthly return of exactly 0.00% in a fund's report: when it is a return, and what a class without a score is told.
import { describe, it, expect } from 'vitest';
import { isReportedReturn, noFigureSql, zeroCountsSql, zeroWhySql, SISTER_CLASS_LINE } from '../src/data/filed-zero.js';
import { chooseSource } from '../src/data/returns.js';
import { fundSheetReturns } from '../src/funds/fund-sheet.js';
import { siblingMiddleFills, type SiblingRow } from '../src/data/sibling-middle.js';
import { ownVendorPattern } from '../src/data/return-corrections.js';
import { missingMonthsReason, reportedZeroReason, scoreGroup, MISSING_MONTH_REASON, type ScoreInput } from '../src/engine/score.js';
import { BUNDLE_BY_NAME } from '../src/scheduler/bundles.js';
import { plainSettings } from './helpers/settings.js';

const m = (y: number, mo: number) => `${y}-${String(mo).padStart(2, '0')}-01`;
const policy = { preferVendor: true };

describe('a reported zero', () => {
  it('is a return only with the rule\'s word; alone it stays "no figure"', () => {
    expect(isReportedReturn({ source: 'nport', ret: 0.01 })).toBe(true);
    expect(isReportedReturn({ source: 'nport', ret: 0 })).toBe(false);
    expect(isReportedReturn({ source: 'nport', ret: '0.0000', zeroCounts: false })).toBe(false);
    expect(isReportedReturn({ source: 'nport', ret: 0, zeroCounts: true })).toBe(true);
    expect(isReportedReturn({ source: 'tiingo', ret: 0, zeroCounts: true })).toBe(false);
  });

  it('that counts is the month\'s figure: a month of 0%, from the fund\'s report', () => {
    expect(chooseSource([{ month: m(2026, 5), ret: 0, source: 'nport', zeroCounts: true }], policy)).toEqual([{ month: m(2026, 5), ret: 0, source: 'nport' }]);
    // beside the vendor's figure it is the SEC figure, as any other reported return is
    expect(chooseSource([{ month: m(2026, 5), ret: 0, source: 'nport', zeroCounts: true }, { month: m(2026, 5), ret: 0.0004, source: 'tiingo' }], policy)).toEqual([{ month: m(2026, 5), ret: 0, source: 'nport', vendorRet: 0.0004 }]);
    // and it outranks a month borrowed from the fund's oldest class
    expect(chooseSource([{ month: m(2026, 5), ret: 0, source: 'nport', zeroCounts: true }, { month: m(2026, 5), ret: 0.01, source: 'extended' }], policy)[0]!.source).toBe('nport');
  });

  it('that does not count leaves the month to the vendor, or missing', () => {
    expect(chooseSource([{ month: m(2026, 5), ret: 0, source: 'nport', zeroCounts: false }], policy)).toEqual([]);
    expect(chooseSource([{ month: m(2026, 5), ret: 0, source: 'nport', zeroCounts: false }, { month: m(2026, 5), ret: 0.012, source: 'tiingo' }], policy)).toEqual([{ month: m(2026, 5), ret: 0.012, source: 'tiingo' }]);
  });

  it('keeps its word on the fund page\'s returns', () => {
    const rows = [{ month: m(2026, 4), ret: 0.02, source: 'nport' }, { month: m(2026, 5), ret: 0, source: 'nport', zeroCounts: true }, { month: m(2026, 6), ret: 0.01, source: 'nport' }];
    expect(fundSheetReturns(rows, policy).map((p) => p.month)).toEqual([m(2026, 4), m(2026, 5), m(2026, 6)]);
    expect(fundSheetReturns(rows.map((r) => ({ ...r, zeroCounts: false })), policy).map((p) => p.month)).toEqual([m(2026, 4), m(2026, 6)]);
  });

  it('that counts is a class\'s own figure among its sister classes, so the vendor\'s figure does not stand alone', () => {
    const M = m(2026, 5);
    const r = (cid: string, ret: number, source: string, zeroCounts?: boolean): SiblingRow => ({ series_id: 'S1', class_id: cid, month: M, ret, source, sibling_er: 0, ...(zeroCounts === undefined ? {} : { zeroCounts }) });
    // class A has a vendor figure far from its sisters. With a zero that counts, the fund's own report stands for A.
    const sisters = [r('B', 0.0002, 'nport'), r('C', 0.0001, 'nport'), r('D', 0.0003, 'nport')];
    expect(siblingMiddleFills([r('A', 0.03, 'tiingo'), r('A', 0, 'nport', false), ...sisters], 0.25).get('A')?.has(M)).toBe(true);
    expect(siblingMiddleFills([r('A', 0.03, 'tiingo'), r('A', 0, 'nport', true), ...sisters], 0.25).size).toBe(0);
  });

  it('that counts is a month like any other when a class is compared with its own vendor figures', () => {
    const steady = [1, 2, 3, 4].map((k) => ({ month: m(2026, k), reported: 0.01, vendor: 0.01 }));
    const zero = { month: m(2026, 5), reported: 0, vendor: 0.02 };
    const gaps = [6, 7, 8].map((k) => ({ month: m(2026, k), reported: -0.02, vendor: 0.01 }));
    // without the word the zero month is left out: 3 of 7 months are below the vendor, which is no steady pattern
    expect(ownVendorPattern([...steady, zero, ...gaps]).size).toBe(0);
    expect(ownVendorPattern([...steady.slice(0, 1), { ...zero, zeroCounts: true }, ...gaps]).has(m(2026, 5))).toBe(true);
    expect(ownVendorPattern([...steady.slice(0, 1), zero, ...gaps]).has(m(2026, 5))).toBe(false);
  });
});

describe('the rule as the database is asked', () => {
  it('is one text: every fragment is built on the same "why"', () => {
    const why = zeroWhySql('r');
    expect(zeroCountsSql('r')).toBe(`(r.source = 'nport' AND r.ret = 0 AND ${why} IS NULL)`);
    expect(noFigureSql('r')).toBe(`(r.source = 'nport' AND r.ret = 0 AND ${why} IS NOT NULL)`);
    // an earlier and a later month of the same class, not zero; a sister class half a point away; no money market fund
    expect(why).toContain(`fz.month < r.month AND fz.ret <> 0`);
    expect(why).toContain(`fz.month > r.month AND fz.ret <> 0`);
    expect(why).toContain(`abs(COALESCE(fzk.ret, fzs.ret)) >= ${SISTER_CLASS_LINE}`);
    expect(why).toContain('is_money_market');
    expect(SISTER_CLASS_LINE).toBe(0.005);
    expect(zeroWhySql('o')).toContain('fz.class_id = o.class_id');
  });
});

describe('what a class without a score is told', () => {
  const s = plainSettings().scoring;
  const rets = (n: number) => Array.from({ length: n }, (_, i) => 0.008 + 0.002 * Math.sin(i));
  const input = (id: string, o: Partial<ScoreInput> = {}): ScoreInput => ({
    classId: id, seriesId: `S_${id}`, groupCode: 'G', isRegistered: true, historyMonths: 60, returns: rets(60), benchmark: null, riskFree: Array(60).fill(0.003),
    netExpenseRatio: 0.005, netAssets: 500e6, managerTenureYears: 10, outsideAssetClassPct: 2, styleConsistent: true, ...o,
  });
  const peers = ['a', 'b', 'c', 'd', 'e'].map((id) => input(id));
  const reasonOf = (o: Partial<ScoreInput>) => scoreGroup([...peers, input('x', o)], s).find((r) => r.classId === 'x')!.unscoredReason;

  it('a zero for the scoring month that waits for a later report: said so, not "not yet reported"', () => {
    expect(reasonOf({ returns: [], zeroNow: { month: m(2026, 5), why: 'later' } }))
      .toBe('The fund reported a return of exactly 0.00% for May 2026; a zero counts as a return once a later report of the fund gives this share class a return other than zero');
    expect(reasonOf({ returns: [], zeroNow: { month: m(2026, 5), why: 'sister' } }))
      .toBe('The fund reported a return of exactly 0.00% for May 2026; the zero does not count as a return, because another share class of the fund reported a return far from zero for the same month');
    expect(reportedZeroReason(m(2026, 5), 'earlier')).toContain('while no earlier report of the fund gives this share class a return other than zero');
    expect(reportedZeroReason(m(2026, 5), 'money-market')).toContain('Form N-MFP');
  });

  it('no figure at all for the scoring month is still "not yet reported"', () => {
    expect(reasonOf({ returns: [], historyMonths: 80 })).toBe('Returns not yet reported through the scoring month');
  });

  it('a return for the scoring month but too short a record of its own: said so, not "not yet reported"', () => {
    // the fund has 60 months on file, this share class 30 in a row up to the scoring month, with none missing between
    expect(reasonOf({ returns: rets(30), historyMonths: 60, missingMonths: [] })).toBe(`Less than ${s.minHistoryMonths} months of returns on file for this share class (30)`);
    expect(reasonOf({ returns: rets(20), historyMonths: 20 })).toBe(`Less than ${s.minHistoryMonths} months of history`);
  });

  it('a missing month that the fund reported as zero is not "neither the SEC nor the price vendor has it"', () => {
    expect(missingMonthsReason([m(2025, 3)])).toBe(`${MISSING_MONTH_REASON} for March 2025 within the 36 months to the scoring month (neither the SEC nor the price vendor has it)`);
    expect(missingMonthsReason([m(2025, 3)], { [m(2025, 3)]: 'sister' }))
      .toBe(`${MISSING_MONTH_REASON} for March 2025 within the 36 months to the scoring month (the fund reported exactly 0.00%, and the zero does not count as a return, because another share class of the fund reported a return far from zero for the same month; the price vendor has no figure)`);
    expect(missingMonthsReason([m(2025, 3), m(2025, 4)], { [m(2025, 4)]: 'later' }))
      .toBe(`${MISSING_MONTH_REASON} for March 2025, April 2025 within the 36 months to the scoring month (for April 2025 the fund reported exactly 0.00%, and a zero counts as a return once a later report of the fund gives this share class a return other than zero; for the rest neither the SEC nor the price vendor has a figure)`);
    expect(reasonOf({ returns: rets(20), missingMonths: [m(2025, 3)], missingZeros: { [m(2025, 3)]: 'sister' } })).toContain('the fund reported exactly 0.00%');
  });
});

describe('the monthly work', () => {
  it('scores the last four months, so that the month a zero waited in is scored again when the next report has come', () => {
    // reports arrive once a quarter and move the newest month with enough returns by three months
    expect(BUNDLE_BY_NAME.monthly.steps.find((x) => x.job === 'score')!.params).toEqual({ months: '4' });
  });
  it('scores the last twelve months again each quarter: a zero can be confirmed by a report that comes later still', () => {
    expect(BUNDLE_BY_NAME.quarterly!.steps.find((x) => x.job === 'score')!.params).toEqual({ months: '12' });
  });
});
