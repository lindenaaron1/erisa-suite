import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { screenIndex, type ScreenInput } from '../src/engine/screen.js';
import { chooseIndexShortfall, indexKindOfGroup } from '../src/plans/screen-job.js';
import { judgeIndexPick } from '../src/lists/best-funds.js';

const s = defaultSettings().screening;
const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
  classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 40, rank5y: 40, expensePercentile: 5, indexShortfallPerYear: -0.03, trackingError3y: 0.2, score: 10, hasDistributionFee: false, isLowestCostClass: true, ...o,
});
const test = (r: { tests: Array<{ key: string }> }, key: string) => r.tests.find((t) => t.key === key) as { pass: boolean; informational?: boolean; value: number | null; note: string } | undefined;

describe('which figure the index return test uses', () => {
  const ncen3 = { diff: -0.01, years: 3, latest: '2026-04-30' };
  const proxy = { value: 0.21, label: 'IWR' };
  const ncen1 = { diff: 0.2, period: '2025-10-31' };
  it('is the three-year Form N-CEN figure when there is one, with the independent comparison as the cross-check', () => {
    expect(chooseIndexShortfall(ncen3, proxy, ncen1)).toEqual({ shortfall: -0.01, source: 'ncen3', years: 3, through: '2026-04-30', crossCheck: proxy });
    expect(chooseIndexShortfall(ncen3, null, ncen1)).toMatchObject({ shortfall: -0.01, source: 'ncen3', crossCheck: null });
  });
  it('falls back to the independent comparison, then to the latest N-CEN year alone, then to nothing', () => {
    expect(chooseIndexShortfall(null, proxy, ncen1)).toMatchObject({ shortfall: 0.21, source: 'proxy', crossCheck: null });
    expect(chooseIndexShortfall(null, null, ncen1)).toMatchObject({ shortfall: 0.2, source: 'ncen1', years: 1, through: '2025-10-31' });
    expect(chooseIndexShortfall(null, null, null)).toMatchObject({ shortfall: null, source: null });
  });
  it('reads the N-CEN figures by the kind of index: bonds, foreign stocks, everything else as U.S. stocks', () => {
    expect(indexKindOfGroup('fixed_income', 'BOND_CORE')).toBe('bond');
    for (const g of ['EMERGING', 'GLOBAL', 'INTL_ALL', 'INTL_DEVELOPED']) expect(indexKindOfGroup('equity', g)).toBe('foreign_stock');
    expect(indexKindOfGroup('equity', 'US_MID_BLEND')).toBe('us_stock');
    expect(indexKindOfGroup('real_assets', 'REAL_ESTATE')).toBe('us_stock');
    expect(indexKindOfGroup(null, null)).toBe('us_stock');
  });
});

describe('the index tests with Form N-CEN as the source', () => {
  it('passes or fails on the N-CEN figure and says where it came from', () => {
    const ok = screenIndex(base({ indexShortfallSource: 'ncen3', indexShortfallYears: 3, indexShortfallThrough: '2026-04-30' }), s);
    expect(ok.passed).toBe(true);
    expect(test(ok, 'shortfall')!.note).toBe("-0.03% a year against its index after fees, from the fund's Form N-CEN reports (3 fiscal years through April 2026)");
    const behind = screenIndex(base({ indexShortfallPerYear: -0.47, indexShortfallSource: 'ncen3', indexShortfallYears: 3, indexShortfallThrough: '2025-10-31', trackingError3y: null, ncenTrackingStddev: 12.3, ncenPeriodEnd: '2025-10-31' }), s);
    expect(behind.passed).toBe(false);
    expect(behind.tests.filter((t) => !t.pass && !t.informational).map((t) => t.key)).toEqual(['shortfall']);
    expect(test(behind, 'shortfall_check')).toBeUndefined();
  });
  it('shows the independent comparison as a cross-check that informs and does not decide', () => {
    const agree = screenIndex(base({ indexShortfallSource: 'ncen3', indexShortfallYears: 3, indexShortfallThrough: '2026-04-30', indexCrossCheck: { value: 0.21, label: 'IWR' } }), s);
    expect(test(agree, 'shortfall_check')).toMatchObject({ pass: true, informational: true, value: 0.21 });
    expect(test(agree, 'shortfall_check')!.note).toBe('+0.21% a year versus IWR; agrees with the Form N-CEN figure');
    expect(agree.flags.some((f) => f.startsWith('Index cross-check disagrees'))).toBe(false);
    const split = screenIndex(base({ indexShortfallSource: 'ncen3', indexShortfallYears: 3, indexShortfallThrough: '2026-04-30', indexCrossCheck: { value: -0.6, label: 'IWR' } }), s);
    expect(split.passed).toBe(true);
    expect(test(split, 'shortfall_check')).toMatchObject({ pass: false, informational: true });
    expect(split.flags.filter((f) => f.startsWith('Index cross-check disagrees'))).toHaveLength(1);
    const other = screenIndex(base({ indexShortfallPerYear: -0.5, indexShortfallSource: 'ncen3', indexShortfallYears: 3, indexShortfallThrough: '2026-04-30', indexCrossCheck: { value: 0.1, label: 'IWR' } }), s);
    expect(other.passed).toBe(false);
    expect(other.flags.some((f) => f.includes('The Form N-CEN figure decides'))).toBe(true);
  });
  it('still measures the tracking error against the independent fund, and still fails a fund past the limit', () => {
    const r = screenIndex(base({ indexShortfallSource: 'ncen3', indexShortfallYears: 3, indexShortfallThrough: '2026-04-30', indexCrossCheck: { value: 0.1, label: 'IWR' }, trackingError3y: 4.5 }), s);
    expect(r.passed).toBe(false);
    expect(r.tests.filter((t) => !t.pass && !t.informational).map((t) => t.key)).toEqual(['tracking']);
  });
  it('words the two fallbacks for what they are, with no cross-check line', () => {
    const proxyOnly = screenIndex(base({ indexShortfallSource: 'proxy', indexShortfallPerYear: 0.2 }), s);
    expect(test(proxyOnly, 'shortfall')!.note).toBe('+0.20% a year versus the index proxy');
    expect(test(proxyOnly, 'shortfall_check')).toBeUndefined();
    const oneYear = screenIndex(base({ indexShortfallSource: 'ncen1', indexShortfallPerYear: 0.2, indexShortfallThrough: '2025-10-31', trackingError3y: null, ncenTrackingStddev: 1 }), s);
    expect(test(oneYear, 'shortfall')!.note).toContain("from the fund's latest Form N-CEN year (ending October 2025); three believable years are not on file");
    expect(test(screenIndex(base({ indexShortfallPerYear: 0.2 }), s), 'shortfall')!.note).toBe('+0.20% a year versus the index proxy');
  });
});

describe('where the figure is built', () => {
  it('lets the Best Funds list verify an index pick the same way and say which figure it read', () => {
    const passed = { passed: true, tests: [] };
    expect(judgeIndexPick({ indexShortfallPerYear: -0.01, trackingError3y: 0.19, indexShortfallSource: 'ncen3' }, passed, 'IWR', null)).toEqual({ ok: true, note: "index tests from the fund's Form N-CEN reports: -0.01% a year versus its index; tracking error 0.19 percentage points against IWR" });
    expect(judgeIndexPick({ indexShortfallPerYear: 0.2, trackingError3y: 0.19, indexShortfallSource: 'proxy' }, passed, 'IWR', null).note).toBe('index tests measured against IWR: +0.20% a year versus its index, tracking error 0.19 percentage points');
    expect(judgeIndexPick({ indexShortfallPerYear: null, trackingError3y: null }, passed, null, 'no independent fund tracks the same index').ok).toBe(false);
  });
});
