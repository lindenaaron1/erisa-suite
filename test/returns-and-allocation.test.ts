import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { chooseSource } from '../src/data/returns.js';
import { compositionOf, pointsPercentile, pointsPercentileExact } from '../src/engine/score.js';
import { overScoreLimit, scoreShown, seriesScoreExact } from '../src/engine/screen.js';
import { assignPeerGroup, multisectorNamed, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import { groupBox, inTodaysTerms, longerTermPosition, rankAmong, styleAgainstGroup, valueAt, type PooledDist, type StylePoint } from '../src/engine/style-consistency.js';
import { addToMix, finishMix, newMix } from '../src/ingest/style-history.js';

const settings = defaultSettings();

describe('the SEC figure first when it and the vendor differ slightly', () => {
  const policy = { preferVendor: true, secFirstWithinPct: 0.25 };
  it('uses the SEC figure within 0.25 points and keeps the vendor figure beside it', () => {
    const r = chooseSource([{ month: '2022-01-01', ret: -0.0500, source: 'tiingo' }, { month: '2022-01-01', ret: -0.0480, source: 'nport' }], policy);
    expect(r[0]).toMatchObject({ source: 'nport', ret: -0.048, vendorRet: -0.05 });
  });
  it('beyond 0.25 points the SEC figure stays unless the published calendar-year return confirms the vendor', () => {
    const rows = [{ month: '2022-01-01', ret: 0.0100, source: 'tiingo' }, { month: '2022-01-01', ret: 0.0130, source: 'nport' }];
    expect(chooseSource(rows, policy)[0]).toMatchObject({ source: 'nport', ret: 0.013, vendorRet: 0.01 });
    expect(chooseSource(rows, policy, undefined, new Set(['2022-01-01']))[0]).toMatchObject({ source: 'tiingo', ret: 0.01 });
  });
  it('uses the corrected SEC figure over the reported one, and ignores a reported zero', () => {
    const r = chooseSource([{ month: '2022-01-01', ret: 0.0101, source: 'tiingo' }, { month: '2022-01-01', ret: -0.04, source: 'nport' }, { month: '2022-01-01', ret: 0.0102, source: 'corrected' }], policy);
    expect(r[0]).toMatchObject({ source: 'corrected', ret: 0.0102 });
    const z = chooseSource([{ month: '2022-02-01', ret: 0.0010, source: 'tiingo' }, { month: '2022-02-01', ret: 0, source: 'nport' }], policy);
    expect(z[0]!.source).toBe('tiingo');
  });
  it('the SEC figure is used with the setting at 0 too (the setting only says which months are close), and the vendor still fills months the SEC has not reported', () => {
    expect(chooseSource([{ month: '2022-01-01', ret: -0.05, source: 'tiingo' }, { month: '2022-01-01', ret: -0.048, source: 'nport' }], { preferVendor: true })[0]!.source).toBe('nport');
    expect(chooseSource([{ month: '2026-10-01', ret: 0.02, source: 'tiingo' }], policy)[0]!.source).toBe('tiingo');
  });
  it('is on by default at 0.25 points', () => { expect(settings.data.secFirstWithinPct).toBe(0.25); });
});

describe('the unrounded score is tested against the limit', () => {
  it('keeps the unrounded percentile beside the rounded score', () => {
    const all = Array.from({ length: 199 }, (_, i) => i + 1);
    expect(pointsPercentile(50, all, settings.scoring)).toBe(25);
    expect(pointsPercentileExact(50, all, settings.scoring)).toBeCloseTo(24.874, 3);
    expect(pointsPercentile(51, all, settings.scoring)).toBe(25);
    expect(pointsPercentileExact(51, all, settings.scoring)).toBeCloseTo(25.377, 3);
  });
  it('fails anything above 25.0 and passes 25.0 itself', () => {
    expect(overScoreLimit({ score: 25, scoreExact: 25.377 }, 25)).toBe(true);
    expect(overScoreLimit({ score: 25, scoreExact: 24.874 }, 25)).toBe(false);
    expect(overScoreLimit({ score: 25, scoreExact: 25 }, 25)).toBe(false);
    expect(overScoreLimit({ score: 26, scoreExact: null }, 25)).toBe(true);
    expect(overScoreLimit({ score: null, scoreExact: null }, 25)).toBe(false);
    expect(scoreShown({ score: 25, scoreExact: 25.377 }, 25)).toBe('25 (25.38 before rounding)');
    expect(scoreShown({ score: 47, scoreExact: 46.6 }, 25)).toBe('47');
  });
  it('averages the vintages\' unrounded scores for a target-date series', () => {
    expect(seriesScoreExact([{ score: 25, scoreExact: 25.4 }, { score: 25, scoreExact: 24.9 }, { score: null }])).toBeCloseTo(25.15, 3);
  });
});

describe('composition adds cash, bonds and foreign holdings together', () => {
  it('a U.S. stock fund: everything that is not a U.S. stock', () => {
    const c = compositionOf('equity', 'US_LARGE_BLEND', { equityPct: 95, bondPct: 2, cashPct: 3, foreignPct: 16, usEquityPct: 79, foreignEquityPct: 16, foreignBondPct: 0 })!;
    expect(c.pct).toBeCloseTo(21, 5);
    expect(c.note).toContain('cash 3%, bonds 2%, foreign stocks 16%');
  });
  it('an international fund: everything that is not a foreign stock', () => {
    expect(compositionOf('equity', 'INTL_LARGE_BLEND', { equityPct: 97, bondPct: 0, cashPct: 3, usEquityPct: 4, foreignEquityPct: 93, foreignBondPct: 0 })!.pct).toBeCloseTo(7, 5);
  });
  it('a U.S. bond fund: bonds of foreign issuers count as outside; cash does not', () => {
    const c = compositionOf('fixed_income', 'BOND_CORE_PLUS', { equityPct: 0, bondPct: 90, cashPct: 8, usEquityPct: 0, foreignEquityPct: 0, foreignBondPct: 19 })!;
    expect(c.pct).toBeCloseTo(21, 5);
    expect(c.note).toContain('bonds of foreign issuers 19%');
  });
  it('falls back to the plain rule where the new shares are not on file', () => {
    expect(compositionOf('equity', 'US_LARGE_BLEND', { equityPct: 90, bondPct: 5, cashPct: 5, foreignPct: 4 })!.pct).toBe(10);
  });
  it('counts U.S. territories as U.S. in a holdings report\'s mix', () => {
    const m = newMix();
    addToMix(m, 50, 'DBT', 'MUN', 'PR'); addToMix(m, 40, 'DBT', 'MUN', 'US'); addToMix(m, 10, 'DBT', 'CORP', 'CA'); addToMix(m, 5, 'DFE', null, 'GB');
    const f = finishMix(m);
    expect(f.long_value).toBe(100); expect(f.bond_pct).toBe(100); expect(f.foreign_pct).toBeCloseTo(10, 5);
  });
});

describe('the style criterion against the peer group set from three years of holdings', () => {
  const spread = (lo: number, hi: number, n = 101) => Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
  const pooled: PooledDist = new Map([
    ['2023Q3', { size: [...spread(10, 80, 81), ...spread(80.5, 99, 20)].sort((x, y) => x - y), style: spread(-0.4, 0.2) }],
    ['2024Q3', { size: [...spread(8, 78, 81), ...spread(80, 99, 20)].sort((x, y) => x - y), style: spread(-0.35, 0.25) }],
    ['2025Q3', { size: [...spread(6, 76, 81), ...spread(79.5, 99, 20)].sort((x, y) => x - y), style: spread(-0.32, 0.28) }],
    ['2026Q2', { size: [...spread(5, 75, 81), ...spread(79, 99, 20)].sort((x, y) => x - y), style: spread(-0.3, 0.3) }],
  ]);
  const rule = { sizeCutoffsPct: settings.peers.sizeCutoffsPct, neutralBand: settings.peers.valueGrowthNeutralBand, styleCentres: settings.peers.styleBlendCentres, maxAgeMonths: 9, minCoveragePct: 50 };
  const pt = (as_of: string, size: number, style: number): StylePoint => ({ as_of, size_percentile: size, style_score: style, cap_coverage_pct: 90 });
  it('ranks within a quarter and reads the value at the same rank now', () => {
    expect(rankAmong(5, [1, 3, 5, 7, 9])).toBeCloseTo(0.5, 9);
    expect(valueAt(0.5, [0, 10, 20])).toBe(10);
    expect(inTodaysTerms({ as_of: '2023-09-30', size_percentile: 45, style_score: -0.1 }, pooled, '2026Q2').style).toBeCloseTo(0.0, 2);
    expect(inTodaysTerms({ as_of: '2023-09-30', size_percentile: 97, style_score: -0.1 }, pooled, '2026Q2').size).toBeGreaterThan(95);
    expect(inTodaysTerms({ as_of: '2026-06-30', size_percentile: 30, style_score: 0.062 }, pooled, '2026Q2')).toEqual({ size: 30, style: 0.062 });
  });
  it('reads the group box from the code', () => {
    expect(groupBox('US_MID_GROWTH')).toEqual({ size: 'MID', style: 'GROWTH' });
    expect(groupBox('INTL_LARGE_BLEND')).toBeNull();
  });
  it('charges a fund whose latest holdings sit in another box than its group (an index fund too)', () => {
    const v = styleAgainstGroup([pt('2026-05-31', 91.8, -0.025)], '2026-10-01', 'US_MID_GROWTH', rule, pooled, '2026Q2');
    expect(v.consistent).toBe(false);
    expect(v.note).toContain('small-cap blend'); expect(v.note).toContain('peer group is mid-cap growth');
  });
  it('does not charge a fund in its group\'s box, with no tolerance at the lines', () => {
    expect(styleAgainstGroup([pt('2026-06-30', 30, 0.062)], '2026-10-01', 'US_LARGE_GROWTH', rule, pooled, '2026Q2').consistent).toBe(true);
    expect(styleAgainstGroup([pt('2026-06-30', 30, 0.049)], '2026-10-01', 'US_LARGE_GROWTH', rule, pooled, '2026Q2').consistent).toBe(false);
    expect(styleAgainstGroup([pt('2025-09-30', 30, 0.1)], '2026-10-01', 'US_LARGE_GROWTH', rule, pooled, '2026Q2').consistent).toBeNull();
  });
  it('places a holdings-based U.S. stock fund by its three-year position', () => {
    const pts = [pt('2023-09-30', 30, -0.02), pt('2024-09-30', 30, 0.05), pt('2025-09-30', 30, 0.08), pt('2026-06-30', 30, 0.04)];
    const lt = longerTermPosition(pts, pooled, '2026Q2', { lookbackMonths: 36, minReports: 4, minCoveragePct: 50 })!;
    expect(lt.reports).toBe(4); expect(lt.style!).toBeGreaterThan(0.05);
    const base: FundFacts = { name: 'Some Fund', isTargetDate: null, isIndex: false, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: { equityPct: 97, bondPct: 0, cashPct: 3, otherPct: 0, usPct: 95, foreignPct: 5, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 }, sizePercentile: 30, styleScore: 0.04, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
    expect(assignPeerGroup(base, settings.peers).code).toBe('US_LARGE_BLEND');
    const d = assignPeerGroup({ ...base, longerTerm: { sizePercentile: lt.size, styleScore: lt.style, styleReports: lt.reports, equityShare: null, foreignPct: null, mixReports: null } }, settings.peers);
    expect(d.code).toBe('US_LARGE_GROWTH');
    expect(d.reason).toContain('over 4 holdings reports');
    expect(styleAgainstGroup(pts, '2026-10-01', d.code, rule, pooled, '2026Q2').consistent).toBe(false);
    expect(longerTermPosition(pts.slice(0, 3), pooled, '2026Q2', { lookbackMonths: 36, minReports: 4, minCoveragePct: 50 })).toBeNull();
  });
});

describe('allocation groups on the three-year average stock share', () => {
  const mix = (o: Partial<AssetMix>): AssetMix => ({ equityPct: 0, bondPct: 0, cashPct: 0, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
  const base: FundFacts = { name: 'Income Fund', isTargetDate: null, isIndex: false, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: mix({ equityPct: 71, bondPct: 24, cashPct: 5, usPct: 75, foreignPct: 25 }), sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
  it('uses the latest report without enough history, the three-year average with it', () => {
    expect(assignPeerGroup(base, settings.peers).code).toBe('ALLOC_GROWTH');
    const d = assignPeerGroup({ ...base, longerTerm: { sizePercentile: null, styleScore: null, styleReports: null, equityShare: 68, foreignPct: 26, mixReports: 12 } }, settings.peers);
    expect(d.code).toBe('ALLOC_BALANCED');
    expect(d.reason).toContain('over 12 holdings reports');
  });
});

describe('multisector and strategic-income funds leave the core-plus group', () => {
  const p = defaultSettings().peers;
  const bond = (o: Partial<FundFacts>): FundFacts => ({ name: null, isTargetDate: null, isIndex: false, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: { equityPct: 0, bondPct: 94, cashPct: 6, otherPct: 0, usPct: 88, foreignPct: 12, emergingPct: 2, realEstatePct: 0, fundOfFundsPct: 0 }, sizePercentile: null, styleScore: null, avgYearsToMaturity: 8, durationYears: 6.3, highYieldPct: 4, muniPct: null, tipsPct: null, sectorConcentration: null, govtPct: 49, corpPct: 20, plusSectorPct: 21, ...o });
  it('keeps a core-plus fund such as PIMCO Total Return in core plus', () => {
    expect(assignPeerGroup(bond({ name: 'PIMCO Total Return Fund' }), p).code).toBe('BOND_CORE_PLUS');
  });
  it('moves a fund by its own name, or by a large plus or high-yield share', () => {
    expect(multisectorNamed('Columbia Strategic Income Fund')).toBe(true);
    expect(multisectorNamed('DoubleLine Multi-Sector Income ETF')).toBe(true);
    expect(multisectorNamed('Dodge & Cox Income Fund')).toBe(false);
    expect(assignPeerGroup(bond({ name: 'Columbia Strategic Income Fund' }), p).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup(bond({ name: 'Some Income Fund', plusSectorPct: 34 }), p).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup(bond({ name: 'Some Income Fund', highYieldPct: 23 }), p).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup(bond({ name: 'Some Core Plus Bond Fund', plusSectorPct: 34 }), p).code).toBe('BOND_CORE_PLUS');
  });
});
