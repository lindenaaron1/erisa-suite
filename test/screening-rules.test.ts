import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { INDEX_LIMIT_WORDS, POPULAR_INDEX_LABEL, indexReturnLimit, scoreLimitNoteOf, screenIndex, screenTargetDateSeries, screeningFor, seriesScore, trackingLimitOf, defaultTerms, type ScreenInput } from '../src/engine/screen.js';
import { indexLimitKindOfGroup } from '../src/plans/screen-job.js';
import { outsideAssetClassPct, scoreGroup, scoreGroupWithOverlay, type ScoreInput } from '../src/engine/score.js';

const settings = defaultSettings();
const s = settings.screening;
const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
  classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 60, rank5y: 60, expensePercentile: 5, indexShortfallPerYear: -0.47, indexShortfallSource: 'ncen3', trackingError3y: null, ncenTrackingStddev: 12.3, ncenPeriodEnd: '2025-10-31', score: 53, hasDistributionFee: false, isLowestCostClass: true, ...o,
});
const shortfall = (r: { tests: Array<{ key: string }> }) => r.tests.find((t) => t.key === 'shortfall') as unknown as { pass: boolean; limit: number; limitKind: string; label: string };

describe('the tracking limit by asset class', () => {
  it('is 0.35% for U.S. index funds, 0.75% for international and all-world, 1.00% for emerging markets', () => {
    expect(s.indexTrailingMaxPctPerYear).toBe(0.35);
    expect(s.indexTrailingMaxPctPerYearInternational).toBe(0.75);
    expect(s.indexTrailingMaxPctPerYearEmerging).toBe(1);
    expect(indexReturnLimit('us', s)).toEqual({ pct: 0.35, kind: 'us', words: 'U.S. index fund limit' });
    expect(indexReturnLimit('international', s).pct).toBe(0.75);
    expect(indexReturnLimit('emerging', s).pct).toBe(1);
    expect(indexReturnLimit(null, s).kind).toBe('us');
    expect(indexReturnLimit(undefined, s).pct).toBe(0.35);
  });
  it('follows the fund\'s peer group; bond index funds, international bond funds included, keep the U.S. limit', () => {
    expect(indexLimitKindOfGroup('EMERGING')).toBe('emerging');
    for (const g of ['GLOBAL', 'INTL_ALL', 'INTL_DEVELOPED']) expect(indexLimitKindOfGroup(g)).toBe('international');
    for (const g of ['US_LARGE_BLEND', 'US_SMALL_VALUE', 'BOND_CORE', 'BOND_INTL', 'REAL_ESTATE', 'SECTOR', null]) expect(indexLimitKindOfGroup(g)).toBe('us');
  });
  it('passes the emerging markets fund that is 0.47% behind under its own limit, and fails it under the others', () => {
    const em = screenIndex(base({ indexLimitKind: 'emerging' }), s);
    expect(shortfall(em)).toMatchObject({ pass: true, limit: -1, limitKind: 'emerging' });
    expect(shortfall(em).label).toBe('3-year return no more than 1% a year behind its index (emerging-market index fund limit)');
    expect(shortfall(screenIndex(base({ indexLimitKind: 'international' }), s))).toMatchObject({ pass: true, limit: -0.75 });
    expect(shortfall(screenIndex(base({ indexLimitKind: 'us' }), s))).toMatchObject({ pass: false, limit: -0.35 });
    expect(shortfall(screenIndex(base(), s)).label).toBe('3-year return no more than 0.35% a year behind its index (U.S. index fund limit)');
    expect(shortfall(screenIndex(base({ indexLimitKind: 'emerging', indexShortfallPerYear: -1.01 }), s)).pass).toBe(false);
    expect(shortfall(screenIndex(base({ indexLimitKind: 'emerging', indexShortfallPerYear: -1 }), s)).pass).toBe(true);
  });
  it('lets the popular index exception reach a fund once it passes its own limit', () => {
    const terms = defaultTerms(s);
    const em = screenIndex(base({ indexLimitKind: 'emerging', popularIndex: { key: 'emerging_markets', label: 'Emerging markets' } }), screeningFor(s, terms));
    expect(em.passed).toBe(true);
    expect(scoreLimitNoteOf(em.tests)).toBe(POPULAR_INDEX_LABEL);
    const us = screenIndex(base({ indexLimitKind: 'us', popularIndex: { key: 'x', label: 'X' } }), screeningFor(s, terms));
    expect(us.passed).toBe(false);
    expect(scoreLimitNoteOf(us.tests)).toBeNull();
  });
  it('can be read back from a stored result, so every screen, report and export can show which limit applied', () => {
    const em = screenIndex(base({ indexLimitKind: 'emerging' }), s);
    expect(trackingLimitOf(em.tests)).toEqual({ pct: 1, words: INDEX_LIMIT_WORDS.emerging, text: '1.00% a year (emerging-market index fund limit)' });
    expect(trackingLimitOf(screenIndex(base(), s).tests)!.text).toBe('0.35% a year (U.S. index fund limit)');
    expect(trackingLimitOf([{ key: 'shortfall', limit: -0.35 }])).toBeNull();
    expect(trackingLimitOf(null)).toBeNull();
    expect(scoreLimitNoteOf(null)).toBeNull();
  });
});

describe('a target-date series is judged on the average of its vintages\' scores', () => {
  const v = (score: number | null): ScreenInput => ({ classId: `V${score}`, fundType: 'target_date', yearsSinceInception: 10, rank3y: 30, rank5y: 30, expensePercentile: 10, indexShortfallPerYear: null, trackingError3y: null, score, hasDistributionFee: false, isLowestCostClass: true });
  it('is the plain average, to one decimal, of the vintages that have a score', () => {
    expect(seriesScore([1, 1, 1, 57, 76])).toBe(27.2);
    expect(seriesScore([10, 20, null])).toBe(15);
    expect(seriesScore([])).toBeNull();
  });
  it('fails a series the median would have passed, and passes one whose average is at the limit', () => {
    const r = screenTargetDateSeries([v(1), v(1), v(1), v(57), v(76)], s);
    expect(r.suite.passed).toBe(false);
    expect(r.suite.tests.find((t) => t.key === 'score')!.value).toBe(27.2);
    expect(screenTargetDateSeries([v(20), v(30)], s).suite.passed).toBe(true);
    expect(screenTargetDateSeries([v(1), v(1), v(1), v(1), v(68), v(61)], s).suite.passed).toBe(true);
  });
});

describe('composition counts foreign stocks as outside a U.S. stock fund\'s asset class', () => {
  it('takes the larger of the non-stock share and the foreign share for the U.S. stock groups', () => {
    expect(outsideAssetClassPct('equity', 'US_LARGE_BLEND', { equityPct: 97, bondPct: 0, cashPct: 3, foreignPct: 4, emergingPct: 0 })).toBe(4);
    expect(outsideAssetClassPct('equity', 'US_LARGE_GROWTH', { equityPct: 99, bondPct: 0, cashPct: 1, foreignPct: 18, emergingPct: 5 })).toBe(18);
    expect(outsideAssetClassPct('equity', 'US_LARGE_GROWTH', { equityPct: 99, bondPct: 0, cashPct: 1, foreignPct: 23, emergingPct: 5 })).toBe(23);
    expect(outsideAssetClassPct('equity', 'US_SMALL_VALUE', { equityPct: 70, bondPct: 20, cashPct: 10, foreignPct: 5, emergingPct: 0 })).toBe(30);
  });
  it('leaves every other group as it was, except that U.S. stocks count as outside an international stock fund', () => {
    expect(outsideAssetClassPct('equity', 'INTL_LARGE_BLEND', { equityPct: 97, bondPct: 0, cashPct: 3, foreignPct: 95, emergingPct: 2 })).toBe(5);
    expect(outsideAssetClassPct('equity', 'INTL_LARGE_BLEND', { equityPct: 97, bondPct: 0, cashPct: 3, foreignPct: 99, emergingPct: 2 })).toBe(3);
    expect(outsideAssetClassPct('equity', 'SECTOR', { equityPct: 97, bondPct: 0, cashPct: 3, foreignPct: 40, emergingPct: 0 })).toBe(3);
    expect(outsideAssetClassPct('real_assets', 'REAL_ESTATE', { equityPct: 90, bondPct: 0, cashPct: 10, foreignPct: 30, emergingPct: 0 })).toBe(10);
    expect(outsideAssetClassPct('fixed_income', 'BOND_CORE', { equityPct: 2, bondPct: 90, cashPct: 6, foreignPct: 30, emergingPct: 0 })).toBe(4);
    expect(outsideAssetClassPct('equity', 'US_LARGE_BLEND', { equityPct: null, bondPct: null, cashPct: null })).toBeNull();
  });
});

describe('hand-entered funds are scored without moving other funds\' ranks', () => {
  const sc = settings.scoring;
  const fund = (id: string, monthly: number, er: number): ScoreInput => ({ classId: id, seriesId: `S${id}`, groupCode: 'US_LARGE_BLEND', isRegistered: true, historyMonths: 120, returns: Array.from({ length: 60 }, (_, k) => monthly + (k % 5) * 0.001), benchmark: Array.from({ length: 60 }, () => 0.006), riskFree: Array.from({ length: 60 }, () => 0.003), netExpenseRatio: er, netAssets: 5e9, managerTenureYears: 10, managerTenureUnclear: false, outsideAssetClassPct: 2, styleConsistent: true, styleNote: null });
  const group = [fund('A', 0.010, 0.001), fund('B', 0.008, 0.002), fund('C', 0.006, 0.004), fund('D', 0.004, 0.006), fund('E', 0.002, 0.009), fund('F', 0.007, 0.003)];
  const trust = fund('CIT', 0.012, 0.0005);
  it('gives every other fund exactly the score it has without the hand-entered fund', () => {
    const without = scoreGroup(group, sc);
    const overlay = scoreGroupWithOverlay([...group, trust], new Set(['CIT']), sc);
    for (const w of without) expect(overlay.find((r) => r.classId === w.classId)).toEqual(w);
    const mixed = scoreGroup([...group, trust], sc);
    expect(mixed.some((r) => r.classId !== 'CIT' && r.points !== without.find((w) => w.classId === r.classId)!.points)).toBe(true);
  });
  it('still scores the hand-entered fund, against the other funds', () => {
    const overlay = scoreGroupWithOverlay([...group, trust], new Set(['CIT']), sc);
    const t = overlay.find((r) => r.classId === 'CIT')!;
    expect(t.scored).toBe(true);
    expect(t).toEqual(scoreGroup([...group, trust], sc).find((r) => r.classId === 'CIT'));
    expect(overlay).toHaveLength(7);
  });
});
