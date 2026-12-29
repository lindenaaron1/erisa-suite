import { describe, expect, it } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { outsideAssetClassPct, scoreGroup, type ScoreInput } from '../src/engine/score.js';
import { averageDailyYield } from '../src/ingest/nmfp.js';

const s = defaultSettings().scoring;

describe('composition is applied only to the groups it fits', () => {
  it('lists the U.S. and foreign stock groups, emerging markets, the regions and six bond groups', () => {
    const g = s.compositionGroups;
    for (const code of ['US_LARGE_BLEND', 'US_SMALL_GROWTH', 'INTL_LARGE_VALUE', 'INTL_SMALL_MID_GROWTH', 'INTL_REGION', 'EMERGING', 'BOND_CORE', 'BOND_CORE_PLUS', 'BOND_GOVERNMENT', 'BOND_LONG', 'BOND_TIPS', 'BOND_MUNI']) expect(g, code).toContain(code);
    for (const code of ['COMMODITIES', 'SECTOR', 'REAL_ESTATE', 'GLOBAL', 'ALTERNATIVES', 'BOND_SHORT', 'BOND_HIGH_YIELD', 'BOND_CORPORATE', 'BOND_INTL', 'BOND_MULTISECTOR', 'CONVERTIBLES', 'ALLOC_BALANCED', 'TDF_2030', 'MONEY_MARKET', 'INTL_SMALL_MID_BLEND', 'OTHER']) expect(g, code).not.toContain(code);
  });
  const fund = (id: string, groupCode: string, outside: number, applies: boolean): ScoreInput => ({
    classId: id, seriesId: id, groupCode, isRegistered: true, historyMonths: 60, returns: Array.from({ length: 60 }, (_, i) => 0.004 + (i % 4) * 0.0001), benchmark: null,
    riskFree: Array.from({ length: 60 }, () => 0.002), netExpenseRatio: 0.005, netAssets: 1e9, managerTenureYears: 10, outsideAssetClassPct: outside, styleConsistent: null, compositionApplies: applies,
  });
  it('a commodity fund that holds futures and cash is not marked for holding no stocks', () => {
    const c = scoreGroup([fund('c1', 'COMMODITIES', 100, false)], s)[0]!.criteria.find((x) => x.key === 'composition')!;
    expect(c).toMatchObject({ points: 0, pass: null, value: 100 });
    expect(c.note).toBe('Not used for this peer group (100% outside the asset class, for information)');
  });
  it('a core bond fund with 25% outside its class still takes the 10 points', () => {
    expect(scoreGroup([fund('b1', 'BOND_CORE', 25, true)], s)[0]!.criteria.find((x) => x.key === 'composition')!.points).toBe(10);
  });
});

describe('the share outside the asset class', () => {
  it('a U.S. stock fund: the foreign share already includes emerging markets, so they are not added', () => {
    expect(outsideAssetClassPct('equity', 'US_LARGE_GROWTH', { equityPct: 98, bondPct: 0, cashPct: 2, foreignPct: 10.37, emergingPct: 3.42 })).toBeCloseTo(10.37, 2);
  });
  it('an international or emerging-market stock fund: U.S. stocks count as outside', () => {
    expect(outsideAssetClassPct('equity', 'INTL_LARGE_GROWTH', { equityPct: 97, bondPct: 0, cashPct: 3, foreignPct: 75, emergingPct: 20 })).toBe(25);
    expect(outsideAssetClassPct('equity', 'EMERGING', { equityPct: 96, bondPct: 0, cashPct: 4, foreignPct: 99, emergingPct: 90 })).toBe(4);
    expect(outsideAssetClassPct('equity', 'INTL_REGION', { equityPct: 98, bondPct: 0, cashPct: 2, foreignPct: null, emergingPct: null })).toBe(2);
  });
  it('a global stock fund and a bond fund are measured as without the rule', () => {
    expect(outsideAssetClassPct('equity', 'GLOBAL', { equityPct: 97, bondPct: 0, cashPct: 3, foreignPct: 45, emergingPct: 5 })).toBe(3);
    expect(outsideAssetClassPct('fixed_income', 'BOND_CORE_PLUS', { equityPct: 0, bondPct: 94, cashPct: 4, foreignPct: 20, emergingPct: 2 })).toBe(2);
  });
});

describe('money market yields: weekend and holiday zeros are left out of the month\'s average', () => {
  it('a June 2024 filing that lists 0 for every non-business day averages its business days only', () => {
    const june: number[] = Array.from({ length: 30 }, (_, i): number => ([0, 6].includes((i + 6) % 7) ? 0 : 0.0528));
    expect(june.reduce((a: number, b: number) => a + b, 0) / june.length).toBeCloseTo(0.0352, 3);
    expect(averageDailyYield(june)).toBeCloseTo(0.0528, 6);
  });
  it('a month whose figures are all zero averages to zero; no figures give nothing', () => {
    expect(averageDailyYield([0, 0, 0])).toBe(0);
    expect(averageDailyYield([])).toBeNull();
  });
  it('a negative figure is kept (it is a figure, not a missing day)', () => {
    expect(averageDailyYield([-0.0001, 0, 0.0003])).toBeCloseTo(0.0001, 6);
  });
});
