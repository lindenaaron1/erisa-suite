import { describe, it, expect } from 'vitest';
import { alphaBenchmarkCode, isNewAltGroup, PEER_GROUPS } from '../src/engine/classify.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

const codes = [...PEER_GROUPS.map((g) => [g.code, g.assetClass] as const), ['TDF_2030', 'target_date'] as const, ['TDF_0', 'target_date'] as const];

const PUBLISHED: Record<string, string | null> = {};
for (const [c] of codes) {
  PUBLISHED[c] = /^US_/.test(c) ? 'US_LARGE_BLEND'
    : /^INTL_/.test(c) || c === 'EMERGING' || c === 'GLOBAL' ? 'INTL_DEVELOPED'
    : /^SECTOR/.test(c) || c === 'REAL_ESTATE' ? 'WORLD_DEVELOPED'
    : c === 'ALTERNATIVES' || /^ALT_/.test(c) ? 'GLOBAL'
    : c === 'COMMODITIES' ? 'COMMODITY'
    : /^BOND_MUNI/.test(c) ? 'US_MUNI_BOND'
    : /^TDF_|^ALLOC_/.test(c) || c === 'CONVERTIBLES' ? 'BALANCED_60_40'
    : /^BOND_/.test(c) || c === 'CASH' || c === 'PREFERRED' ? 'US_AGG_BOND'
    : null;
}

describe('alpha against the published table, behind its own setting (off)', () => {
  it('off (the default): every group measured exactly as without the rule', () => {
    for (const [c, a] of codes) expect(alphaBenchmarkCode(c, a, { published: false }), c).toBe(alphaBenchmarkCode(c, a));
  });

  it('on: every group measured against its published broad asset class index', () => {
    for (const [c, a] of codes) expect(alphaBenchmarkCode(c, a, { published: true }), c).toBe(PUBLISHED[c]);
  });

  it('the list of changes: exactly the ten alternatives groups that hold stocks, bonds or commodities, each to MSCI ACWI', () => {
    const changed = codes.filter(([c, a]) => alphaBenchmarkCode(c, a, { published: true }) !== alphaBenchmarkCode(c, a)).map(([c, a]) => `${c}: ${alphaBenchmarkCode(c, a)} -> ${alphaBenchmarkCode(c, a, { published: true })}`);
    expect(changed).toEqual([
      'ALT_LEVERAGED_EQUITY: US_LARGE_BLEND -> GLOBAL', 'ALT_INVERSE_EQUITY: US_LARGE_BLEND -> GLOBAL',
      'ALT_LEVERAGED_BOND: US_AGG_BOND -> GLOBAL', 'ALT_INVERSE_BOND: US_AGG_BOND -> GLOBAL',
      'ALT_LEVERAGED_COMMODITY: COMMODITY -> GLOBAL', 'ALT_INVERSE_COMMODITY: COMMODITY -> GLOBAL',
      'ALT_LONG_SHORT: US_LARGE_BLEND -> GLOBAL', 'ALT_DERIVATIVE_INCOME: US_LARGE_BLEND -> GLOBAL',
      'ALT_EQUITY_HEDGED: US_LARGE_BLEND -> GLOBAL', 'ALT_DEFINED_OUTCOME: US_LARGE_BLEND -> GLOBAL',
    ]);
    for (const l of changed) expect(isNewAltGroup(l.split(':')[0]!)).toBe(true);
  });



  it('with alpha and Sharpe scored together, the combined criterion carries the mark too, so the report line is true', async () => {
    const { scoreGroup } = await import('../src/engine/score.js');
    const s = { ...defaultSettings().scoring, alphaSharpeScoredSeparately: false };
    const input = (o: Record<string, unknown>) => ({ classId: 'C1', seriesId: 'S1', groupCode: 'ALT_LEVERAGED_EQUITY', isRegistered: true, historyMonths: 60, returns: Array.from({ length: 60 }, (_, i) => 0.003 + (i % 5) / 1000), benchmark: Array.from({ length: 60 }, (_, i) => 0.002 + (i % 3) / 1000), riskFree: Array.from({ length: 60 }, () => 0.001), netExpenseRatio: 0.01, netAssets: 1e9, managerTenureYears: 5, outsideAssetClassPct: null, styleConsistent: null, alphaBenchmark: 'MSCI ACWI, through ACWI', ...o });
    const ra = (o: Record<string, unknown>) => scoreGroup([input(o) as never], s)[0]!.criteria.find((c) => c.key === 'risk_adjusted')!;
    expect(ra({ alphaAlternative: true }).basis).toBe('alternative');
    expect('basis' in ra({})).toBe(false);
  });




});
