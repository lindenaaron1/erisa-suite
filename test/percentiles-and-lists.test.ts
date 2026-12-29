import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { rankToPercentile, percentileRank } from '../src/engine/stats.js';
import { percentPair, screenFund, type ScreenInput } from '../src/engine/screen.js';
import { expenseFacts } from '../src/plans/screen-job.js';
import { assertOneRowPerClass } from '../src/universe/universe.js';
import { judgeIndexPick } from '../src/lists/best-funds.js';
import { frameNeedsRefresh, latestYearFigures, REFRESH_INSTANT_FRAMES } from '../src/ingest/company-facts.js';

describe('one percentile definition, and the expense test against the median itself', () => {
  it('centres the ranks: five funds read 10/30/50/70/90, a lone fund 50', () => {
    expect([1, 2, 3, 4, 5].map((r) => rankToPercentile(r, 5))).toEqual([10, 30, 50, 70, 90]);
    expect(rankToPercentile(1, 1)).toBe(50);
    expect([1, 2, 3, 4, 5].map((r) => rankToPercentile(r, 5, 'rank-min'))).toEqual([20, 40, 60, 80, 100]);
    expect(rankToPercentile(1, 0)).toBe(100);
    expect(percentileRank(3, [1, 2, 3, 4, 5], false)).toBe(50);
  });
  const input = (o: Partial<ScreenInput>): ScreenInput => ({ classId: 'c', fundType: 'active', yearsSinceInception: 10, rank3y: 20, rank5y: 20, expensePercentile: 50, indexShortfallPerYear: null, trackingError3y: null, score: 10, hasDistributionFee: false, isLowestCostClass: true, ...o });
  const s = defaultSettings().screening;
  const expenseOf = (i: ScreenInput) => screenFund(i, s).tests.find((t) => t.key === 'expense')!;
  it('passes a fund whose expense ratio equals the peer median, whatever its percentile reads', () => {
    expect(expenseOf(input({ expenseRatio: 0.0045, expensePeerMedian: 0.0045, expensePercentile: 60 }))).toMatchObject({ pass: true });
    expect(expenseOf(input({ expenseRatio: 0.0046, expensePeerMedian: 0.0045, expensePercentile: 40 }))).toMatchObject({ pass: false });
    expect(expenseOf(input({ expenseRatio: 0.0045, expensePeerMedian: 0.0045, expensePercentile: 60 })).note).toBe('0.45% against a peer median of 0.45% (percentile 60; lower is cheaper)');
  });
  it('never writes two different figures as the same one', () => {
    // a fund a little above the median fails; with two decimals both figures would read 0.69%
    const close = expenseOf(input({ expenseRatio: 0.00694, expensePeerMedian: 0.00686, expensePercentile: 52 }));
    expect(close).toMatchObject({ pass: false, note: '0.694% against a peer median of 0.686% (percentile 52; lower is cheaper)' });
    expect(percentPair(0.0069, 0.00685)).toEqual(['0.690%', '0.685%']);
    expect(percentPair(0.006901, 0.006904)).toEqual(['0.6901%', '0.6904%']);
    // figures that can be told apart with two decimals keep two, and equal figures too
    expect(percentPair(0.0074, 0.007)).toEqual(['0.74%', '0.70%']);
    expect(percentPair(0.0045, 0.0045)).toEqual(['0.45%', '0.45%']);
  });
  it('falls back to the percentile when the median is not on file', () => {
    expect(expenseOf(input({ expensePercentile: 50 }))).toMatchObject({ pass: true });
    expect(expenseOf(input({ expensePercentile: 51 }))).toMatchObject({ pass: false });
    expect(expenseOf(input({ expensePercentile: null }))).toMatchObject({ pass: false, dataMissing: true });
    expect(expenseFacts({ class_id: 'c', series_id: 's', group_code: 'g', scored: true, score: 1, criteria: [{ key: 'expense', rank: 30, value: 0.004, peerMedian: 0.005 }], measures: { ret3y: 0, ret5y: 0 } })).toEqual({ expenseRatio: 0.004, expensePeerMedian: 0.005 });
    expect(expenseFacts({ class_id: 'c', series_id: 's', group_code: 'g', scored: true, score: 1, criteria: [{ key: 'expense', rank: 30, value: 0.004 }], measures: { ret3y: 0, ret5y: 0 } })).toEqual({ expenseRatio: 0.004, expensePeerMedian: null });
    expect(expenseFacts(undefined)).toEqual({ expenseRatio: null, expensePeerMedian: null });
  });
});

describe('one row per share class, with ranks from the same month as the score', () => {
  it('refuses a result that names a share class twice', () => {
    expect(() => assertOneRowPerClass([{ class_id: 'C1' }, { class_id: 'C2' }])).not.toThrow();
    expect(() => assertOneRowPerClass([{ class_id: 'C1' }, { class_id: 'C2' }, { class_id: 'C1' }])).toThrow(/C1 more than once/);
  });
});

describe('an index fund reaches the best funds list only when its index tests were measured and passed', () => {
  it('does not accept "passes by rule because nothing was measured"', () => {
    expect(judgeIndexPick({ indexShortfallPerYear: null, trackingError3y: null }, { passed: true, tests: [] }, null, 'no independent fund tracks the same index')).toEqual({ ok: false, note: 'index tests not measurable (no independent fund tracks the same index)' });
    expect(judgeIndexPick({ indexShortfallPerYear: -0.9, trackingError3y: 0.2 }, { passed: false, tests: [{ label: '3-year return no more than 0.35% a year behind its index', pass: false }, { label: 'Peer rank', pass: true, informational: true }] }, 'IVV', null)).toEqual({ ok: false, note: 'failed 3-year return no more than 0.35% a year behind its index' });
    expect(judgeIndexPick({ indexShortfallPerYear: -0.02, trackingError3y: 0.05 }, { passed: true, tests: [] }, 'IVV', null)).toEqual({ ok: true, note: 'index tests measured against IVV: -0.02% a year versus its index, tracking error 0.05 percentage points' });
    expect(judgeIndexPick({ indexShortfallPerYear: 0.01, trackingError3y: null }, { passed: true, tests: [] }, null, null).note).toBe("index tests measured from the fund's own Form N-CEN report: +0.01% a year versus its index");
  });
});

describe('company size and style inputs stay current', () => {
  it('fetches the recent quarter-end frames again on every run', () => {
    const recent = ['CY2026Q3I', 'CY2026Q2I', 'CY2026Q1I', 'CY2025Q4I', 'CY2025Q3I', 'CY2025Q2I'];
    expect(REFRESH_INSTANT_FRAMES).toBe(6);
    expect(frameNeedsRefresh('CY2026Q1I', recent)).toBe(true);
    expect(frameNeedsRefresh('CY2025Q2I', recent)).toBe(true);
    expect(frameNeedsRefresh('CY2024Q4I', recent)).toBe(false);
    expect(frameNeedsRefresh('CY2025', recent)).toBe(true);
  });
  it('reads each company from its own latest reported year', () => {
    const years = [2026, 2025, 2024];
    const rev = [new Map([['EARLY', 120]]), new Map([['EARLY', 100], ['DEC', 500]]), new Map([['DEC', 450], ['OLD', 9]])];
    const ni = [new Map([['EARLY', 12]]), new Map([['EARLY', 10], ['DEC', 50]]), new Map([['DEC', 40]])];
    const eq = [new Map([['EARLY', 60]]), new Map([['DEC', 300]]), new Map<string, number>()];
    const out = latestYearFigures(years, rev, ni, eq);
    expect(out.get('EARLY')).toEqual({ fiscalYear: 2026, revenue: 120, revenuePrior: 100, netIncome: 12, netIncomePrior: 10, equity: 60 });
    expect(out.get('DEC')).toEqual({ fiscalYear: 2025, revenue: 500, revenuePrior: 450, netIncome: 50, netIncomePrior: 40, equity: 300 });
    expect(out.has('OLD')).toBe(false);
  });
});

