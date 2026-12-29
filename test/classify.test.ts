import { describe, it, expect } from 'vitest';
import { sectorNamed, commodityNamed, alternativeNamed, isTargetMaturityBond, bondBucketFromDuration, parDuration } from '../src/engine/classify.js';
import { parseVintage, peerGroupForIndexName, assignPeerGroup, consolidateGroups, parentGroup, sizeBucketFromPercentile, styleBucketFromScore, weightedMedian, allocationBucket, bondBucketFromMaturity, zScores, type FundFacts } from '../src/engine/classify.js';
import { capPercentiles, companyMeasures } from '../src/engine/company.js';
import { extendHistory } from '../src/engine/extend.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

const s = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<NonNullable<FundFacts['mix']>>) => ({ equityPct: 0, bondPct: 0, cashPct: 0, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });

describe('target-date vintages', () => {
  it('parses vintages and retirement income', () => {
    expect(parseVintage('Vanguard Target Retirement 2045 Fund')).toBe(2045);
    expect(parseVintage('One Choice 2035 Portfolio')).toBe(2035);
    expect(parseVintage('Fidelity Freedom Index 2060 Fund')).toBe(2060);
    expect(parseVintage('T. Rowe Price Retirement Income Fund')).toBe(0);
    expect(parseVintage('American Funds 2010 Target Date Retirement Fund')).toBe(2010);
    expect(parseVintage('Growth Fund of America')).toBeNull();
    expect(parseVintage('JPMorgan SmartRetirement Blend Income Fund')).toBe(0);
  });
  it('leaves bond funds that mature in a stated year out of the target-date groups', () => {
    expect(isTargetMaturityBond('Vanguard Target Maturity 2028 Corporate Bond Fund')).toBe(true);
    expect(isTargetMaturityBond('Invesco BulletShares 2030 Corporate Bond ETF')).toBe(true);
    expect(isTargetMaturityBond('iShares iBonds Dec 2029 Term Treasury ETF')).toBe(true);
    expect(parseVintage('Vanguard Target Maturity 2028 Corporate Bond Fund')).toBeNull();
    expect(parseVintage('American Funds College 2033 Fund')).toBe(2033);
    expect(isTargetMaturityBond('Vanguard Target Retirement 2030 Fund')).toBe(false);
  });
});

describe('names that place a fund on their own', () => {
  it('finds sectors and industries, but not sponsors or the Dow Jones Industrial Average', () => {
    expect(sectorNamed('Invesco Pharmaceuticals ETF')).toBe('Pharmaceuticals');
    expect(sectorNamed('State Street SPDR S&P Pharmaceuticals ETF')).toBe('Pharmaceuticals');
    expect(sectorNamed('Fidelity Select Technology Portfolio')).toBe('Technology');
    expect(sectorNamed('Utilities Select Sector SPDR Fund')).toBe('Utilities');
    expect(sectorNamed('Invesco Dow Jones Industrial Average Dividend ETF')).toBeNull();
    expect(sectorNamed('Lincoln Financial Growth Fund')).toBeNull();
    expect(sectorNamed('Vanguard Dividend Appreciation Index Fund')).toBeNull();
    expect(sectorNamed('Fidelity Floating Rate High Income Fund')).toBeNull();
    expect(sectorNamed('Vanguard Real Estate Index Fund')).toBeNull();
    expect(sectorNamed('Goldman Sachs Financial Square Treasury Obligations Fund')).toBeNull();
    expect(sectorNamed('Goldman Sachs Variable Insurance Trust Government Money Market Fund')).toBeNull();
    expect(sectorNamed('First American Retail Prime Obligations Fund')).toBeNull();
    expect(sectorNamed('Some Fund', 'S&P Health Care Select Sector Index')).toBe('Health Care');
  });
  it('finds commodity funds and leaves miners and Goldman Sachs alone', () => {
    expect(commodityNamed('WisdomTree Enhanced Commodity Strategy Fund')).toMatch(/Commodity/);
    expect(commodityNamed('SPDR Gold Shares')).toBe('Gold');
    expect(commodityNamed('iShares Bitcoin Trust')).toBe('Bitcoin');
    expect(commodityNamed('VanEck Gold Miners ETF')).toBeNull();
    // "minerals" are no miners
    expect(commodityNamed('Acme Precious Metals and Minerals Fund')).toBe('Precious Metals');
    expect(commodityNamed('Goldman Sachs Large Cap Value Fund')).toBeNull();
    expect(commodityNamed('Energy Select Sector SPDR Fund')).toBeNull();
    expect(commodityNamed('X', 'Bloomberg Commodity Index')).toMatch(/Commodity/);
  });
  it('finds options-based, buffer, defined-outcome, leveraged and long/short strategies', () => {
    expect(alternativeNamed('Pacer Swan SOS Moderate (October) ETF')).toMatch(/Pacer Swan/i);
    expect(alternativeNamed('Innovator U.S. Equity Power Buffer ETF - January')).toMatch(/buffer|innovator/i);
    expect(alternativeNamed('FT Vest U.S. Equity Deep Buffer ETF')).toMatch(/buffer|ft vest/i);
    expect(alternativeNamed('JPMorgan Equity Premium Income ETF')).toBe('Premium Income');
    expect(alternativeNamed('Global X S&P 500 Covered Call ETF')).toBe('Covered Call');
    expect(alternativeNamed('ProShares UltraPro QQQ')).toMatch(/ultra/i);
    expect(alternativeNamed('Direxion Daily Financial Bull 3X Shares')).toMatch(/bull|3x/i);
    expect(alternativeNamed('AQR Long-Short Equity Fund')).toBe('Long-Short');
    expect(alternativeNamed('Invesco S&P 500 Low Volatility ETF')).toBeNull();
    expect(alternativeNamed('Vanguard Ultra-Short-Term Bond Fund')).toBeNull();
    expect(alternativeNamed('Vanguard Short-Term Bond Index Fund')).toBeNull();
    expect(alternativeNamed('Goldman Sachs Systematic Value Fund')).toBeNull();
    expect(alternativeNamed('Wasatch Ultra Growth Fund')).toBeNull();
    expect(alternativeNamed('VictoryShares US 500 Enhanced Volatility Wtd ETF')).toBeNull();
    expect(alternativeNamed('Xtrackers MSCI Europe Hedged Equity ETF')).toBeNull();
    expect(alternativeNamed('JPMorgan Hedged Equity Fund')).toBe('Hedged Equity');
    expect(alternativeNamed('Simplify Opportunistic Income ETF')).toBeNull();
    expect(alternativeNamed('American Beacon AHL Trend ETF')).toMatch(/ahl|trend/i);
  });
  it('estimates duration at par and buckets by it', () => {
    expect(parDuration(5, 10)).toBeCloseTo(7.72, 2);
    expect(parDuration(0, 10)).toBe(10);
    expect(parDuration(null, 40)).toBe(30);
    expect(bondBucketFromDuration(2.9, null, s)).toBe('BOND_SHORT');
    expect(bondBucketFromDuration(6.2, 11.3, s)).toBe('BOND_CORE');
    expect(bondBucketFromDuration(13.1, null, s)).toBe('BOND_LONG');
    expect(bondBucketFromDuration(null, 2.1, s)).toBe('BOND_SHORT');
  });
});

describe('index names to peer groups', () => {
  it('maps common indexes', () => {
    expect(peerGroupForIndexName('S&P 500 Index')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('Russell 1000 Growth Index')).toBe('US_LARGE_GROWTH');
    expect(peerGroupForIndexName('Russell 2000 Value Index')).toBe('US_SMALL_VALUE');
    expect(peerGroupForIndexName('S&P MidCap 400 Index')).toBe('US_MID_BLEND');
    expect(peerGroupForIndexName('MSCI EAFE Index (Net)')).toBe('INTL');
    expect(peerGroupForIndexName('MSCI ACWI ex USA Index')).toBe('INTL');
    expect(peerGroupForIndexName('MSCI Emerging Markets Index')).toBe('EMERGING');
    expect(peerGroupForIndexName('FTSE Developed All Cap ex US Index (includes Canada, small caps and South Korea)')).toBe('INTL');
    expect(peerGroupForIndexName('FTSE Global All Cap ex US Index (developed and emerging, large/mid/small cap)')).toBe('INTL');
    expect(peerGroupForIndexName('FTSE Emerging Markets All Cap China A Inclusion Index')).toBe('EMERGING');
    expect(peerGroupForIndexName('Bloomberg U.S. Aggregate Bond Index')).toBe('BOND_CORE');
    expect(peerGroupForIndexName('Bloomberg U.S. 1-5 Year Government/Credit Index')).toBe('BOND_SHORT');
    expect(peerGroupForIndexName('ICE BofA US High Yield Index')).toBe('BOND_HIGH_YIELD');
    expect(peerGroupForIndexName('Bloomberg U.S. TIPS Index')).toBe('BOND_TIPS');
    expect(peerGroupForIndexName('Bloomberg Municipal Bond Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('FTSE EPRA/NAREIT Developed Index')).toBe('REAL_ESTATE');
    expect(peerGroupForIndexName('MSCI World Index')).toBe('GLOBAL');
    expect(peerGroupForIndexName('Bloomberg 1-3 Month U.S. Treasury Bill Index')).toBe('CASH');
    expect(peerGroupForIndexName('S&P Target Risk Moderate Index')).toBe('ALLOC_BALANCED');
    expect(peerGroupForIndexName(null)).toBeNull();
  });
});

describe('peer-group ladder', () => {
  it('places six funds whose names mislead, by rule', () => {
    const eq = (o: Partial<NonNullable<FundFacts['mix']>> = {}) => mix({ equityPct: 96, cashPct: 4, ...o });
    expect(assignPeerGroup({ ...base, name: 'Invesco Pharmaceuticals ETF', isIndex: true, mix: mix({ equityPct: 89, cashPct: 11 }), sizePercentile: 87, styleScore: 0.18 }, s)).toMatchObject({ code: 'SECTOR_HEALTH' });
    expect(assignPeerGroup({ ...base, name: 'State Street SPDR S&P Pharmaceuticals ETF', isIndex: true, indexTracked: 'S&P Pharmaceuticals Select Industry Index', mix: eq() }, s)).toMatchObject({ code: 'SECTOR_HEALTH' });
    expect(assignPeerGroup({ ...base, name: 'WisdomTree Enhanced Commodity Strategy Fund', mix: mix({ equityPct: 11, bondPct: 84, cashPct: 5 }), commodityDerivCount: 25 }, s)).toMatchObject({ code: 'COMMODITIES', rule: 'name' });
    expect(assignPeerGroup({ ...base, name: 'Some Futures Strategy Fund', mix: mix({ bondPct: 90, cashPct: 10 }), commodityDerivCount: 12 }, s)).toMatchObject({ code: 'COMMODITIES', rule: 'holdings' });
    expect(assignPeerGroup({ ...base, name: 'Franklin Gold and Precious Metals Fund', mix: eq(), sizePercentile: 80 }, s)).toMatchObject({ code: 'SECTOR_PRECIOUS_METALS' });
    expect(assignPeerGroup({ ...base, name: 'Goldman Sachs Financial Square Government Fund', isMoneyMarket: true }, s)).toMatchObject({ code: 'MONEY_MARKET' });
    expect(assignPeerGroup({ ...base, name: 'Simplify Government Money Market ETF', isMoneyMarket: true, mix: mix({ cashPct: 100 }) }, s)).toMatchObject({ code: 'MONEY_MARKET' });
    expect(assignPeerGroup({ ...base, name: 'Wasatch Ultra Growth Fund', mix: eq(), sizePercentile: 95, styleScore: 0.8 }, s)).toMatchObject({ code: 'US_SMALL_GROWTH' });
    expect(assignPeerGroup({ ...base, name: 'Xtrackers MSCI Europe Hedged Equity ETF', isIndex: true, indexTracked: 'MSCI Europe US Dollar Hedged Index', mix: eq({ usPct: 2, foreignPct: 98 }) }, s)).toMatchObject({ code: 'INTL_REGION' });
    expect(assignPeerGroup({ ...base, name: 'VictoryShares US 500 Enhanced Volatility Wtd ETF', isIndex: true, mix: eq(), sizePercentile: 30 }, s)).toMatchObject({ code: 'US_LARGE_BLEND' });
    expect(assignPeerGroup({ ...base, name: 'Fidelity Treasury Digital Fund', isMoneyMarket: true }, s)).toMatchObject({ code: 'MONEY_MARKET' });
    expect(assignPeerGroup({ ...base, name: 'Pacer Swan SOS Moderate (October) ETF', isIndex: false, mix: mix({ cashPct: 100 }), equityDerivCount: 4 }, s)).toMatchObject({ code: 'ALTERNATIVES', rule: 'name' });
    expect(assignPeerGroup({ ...base, name: 'An Oddly Named Fund', mix: mix({ cashPct: 98, bondPct: 2 }), equityDerivCount: 4 }, s)).toMatchObject({ code: 'ALTERNATIVES', rule: 'holdings' });
    expect(assignPeerGroup({ ...base, name: 'Invesco Dow Jones Industrial Average Dividend ETF', isIndex: true, indexTracked: 'Dow Jones Industrial Average Yield Weighted', mix: eq(), sizePercentile: 20, styleScore: -0.3 }, s)).toMatchObject({ code: 'US_LARGE_VALUE' });
    expect(assignPeerGroup({ ...base, name: 'Allspring Core Plus Bond Fund', mix: mix({ equityPct: 3, bondPct: 93, cashPct: 4 }), avgYearsToMaturity: 11.3, durationYears: 6.1, highYieldPct: 12 }, s)).toMatchObject({ code: 'BOND_CORE_PLUS', rule: 'holdings' });
    expect(assignPeerGroup({ ...base, name: 'Neuberger Berman Equity Income Fund', mix: eq({ usPct: 92, foreignPct: 8 }), sizePercentile: 30, styleScore: -0.4 }, s)).toMatchObject({ code: 'US_LARGE_VALUE' });
    expect(assignPeerGroup({ ...base, name: 'Vanguard Target Maturity 2028 Corporate Bond Fund', isTargetDate: true, mix: mix({ bondPct: 97, cashPct: 3 }), durationYears: 1.6 }, s)).toMatchObject({ code: 'BOND_SHORT' });
    expect(assignPeerGroup({ ...base, name: 'Fidelity Floating Rate High Income Fund', mix: mix({ bondPct: 94, cashPct: 6 }), highYieldPct: 88, highYieldHint: true }, s)).toMatchObject({ code: 'BOND_HIGH_YIELD' });
    expect(assignPeerGroup({ ...base, name: 'Some Income Fund', mix: mix({ bondPct: 94, cashPct: 6 }), highYieldPct: 8, durationYears: 5.5 }, s)).toMatchObject({ code: 'BOND_CORE' });
  });
  it('rule 1: target-date by vintage', () => {
    expect(assignPeerGroup({ ...base, name: 'Vanguard Target Retirement 2045 Fund', isTargetDate: true }, s)).toMatchObject({ code: 'TDF_2045', rule: 'target-date' });
  });
  it('rule 2: index funds by the index tracked, else by the fund name', () => {
    expect(assignPeerGroup({ ...base, name: 'Index 500 Fund', isIndex: true, indexTracked: 'S&P 500 Index' }, s)).toMatchObject({ code: 'US_LARGE_BLEND', rule: 'index' });
    expect(assignPeerGroup({ ...base, name: 'Fidelity Large Cap Value Index Fund', isIndex: true, mix: mix({ equityPct: 99 }), sizePercentile: 99 }, s)).toMatchObject({ code: 'US_LARGE_VALUE', rule: 'index' });
    expect(assignPeerGroup({ ...base, name: 'Fidelity U.S. Bond Index Fund', isIndex: true, mix: mix({ bondPct: 99 }), avgYearsToMaturity: 12 }, s)).toMatchObject({ code: 'BOND_CORE', rule: 'index' });
    expect(assignPeerGroup({ ...base, name: 'Schwab Treasury Inflation Protected Securities Index Fund', isIndex: true, mix: mix({ bondPct: 100 }) }, s)).toMatchObject({ code: 'BOND_TIPS', rule: 'index' });
  });
  it('rule 3: active funds by the narrower index', () => {
    expect(assignPeerGroup({ ...base, name: 'Some Growth Fund', isIndex: false, narrowIndex: 'Russell 1000 Growth Index', mix: mix({ equityPct: 95 }) }, s)).toMatchObject({ code: 'US_LARGE_GROWTH', rule: 'narrow-index' });
  });
  it('rule 4: holdings-based classification', () => {
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 96, cashPct: 4 }), sizePercentile: 20, styleScore: -0.5 }, s)).toMatchObject({ code: 'US_LARGE_VALUE', rule: 'holdings' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 96, cashPct: 4 }), sizePercentile: 85, styleScore: 0.6 }, s)).toMatchObject({ code: 'US_MID_GROWTH' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 96, cashPct: 4 }), sizePercentile: 95, styleScore: 0 }, s)).toMatchObject({ code: 'US_SMALL_BLEND' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 97, usPct: 5, foreignPct: 95, emergingPct: 5 }) }, s)).toMatchObject({ code: 'INTL_LARGE_BLEND', rule: 'holdings' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 97, usPct: 5, foreignPct: 95, emergingPct: 30 }) }, s)).toMatchObject({ code: 'INTL_LARGE_BLEND', rule: 'holdings' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 97, usPct: 10, foreignPct: 90, emergingPct: 85 }) }, s)).toMatchObject({ code: 'EMERGING' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 97, usPct: 55, foreignPct: 45 }) }, s)).toMatchObject({ code: 'GLOBAL' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 97, realEstatePct: 90 }) }, s)).toMatchObject({ code: 'REAL_ESTATE' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ bondPct: 95, cashPct: 5 }), avgYearsToMaturity: 2.1 }, s)).toMatchObject({ code: 'BOND_SHORT' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ bondPct: 95, cashPct: 5 }), avgYearsToMaturity: 8.5 }, s)).toMatchObject({ code: 'BOND_CORE' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ bondPct: 95, cashPct: 5 }), avgYearsToMaturity: 22 }, s)).toMatchObject({ code: 'BOND_LONG' });
    expect(assignPeerGroup({ ...base, name: 'X High Yield', mix: mix({ bondPct: 95, cashPct: 5 }), highYieldPct: 100 }, s)).toMatchObject({ code: 'BOND_HIGH_YIELD' });
    expect(assignPeerGroup({ ...base, name: 'X High Yield', mix: mix({ bondPct: 95, cashPct: 5 }), highYieldPct: 30, highYieldHint: true }, s)).toMatchObject({ code: 'BOND_HIGH_YIELD' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ bondPct: 95, cashPct: 5 }), muniPct: 98 }, s)).toMatchObject({ code: 'BOND_MUNI_NATIONAL_INTERMEDIATE' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ bondPct: 95, cashPct: 5 }), tipsPct: 97 }, s)).toMatchObject({ code: 'BOND_TIPS' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 60, bondPct: 38, cashPct: 2 }) }, s)).toMatchObject({ code: 'ALLOC_BALANCED' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ equityPct: 25, bondPct: 72, cashPct: 3 }) }, s)).toMatchObject({ code: 'ALLOC_CONSERVATIVE' });
    expect(assignPeerGroup({ ...base, name: 'X', mix: mix({ cashPct: 98, bondPct: 2 }) }, s)).toMatchObject({ code: 'CASH' });
    expect(assignPeerGroup({ ...base, name: 'X', isMoneyMarket: true }, s)).toMatchObject({ code: 'MONEY_MARKET', rule: 'flags' });
    expect(assignPeerGroup({ ...base, name: 'X' }, s)).toMatchObject({ code: 'OTHER', rule: 'unassigned' });
  });
  it('size and style helpers honor the 70/20/10 cutoffs and the neutral band', () => {
    expect(sizeBucketFromPercentile(70, [70, 20, 10])).toBe('LARGE');
    expect(sizeBucketFromPercentile(70.01, [70, 20, 10])).toBe('MID');
    expect(sizeBucketFromPercentile(90, [70, 20, 10])).toBe('MID');
    expect(sizeBucketFromPercentile(90.01, [70, 20, 10])).toBe('SMALL');
    expect(styleBucketFromScore(-0.15, 0.15)).toBe('BLEND');
    expect(styleBucketFromScore(-0.151, 0.15)).toBe('VALUE');
    expect(styleBucketFromScore(0.2, 0.15)).toBe('GROWTH');
    expect(weightedMedian([{ value: 10, weight: 1 }, { value: 50, weight: 1 }, { value: 90, weight: 2 }])).toBe(50);
    expect(weightedMedian([{ value: 10, weight: 1 }, { value: 50, weight: 1 }, { value: 90, weight: 3 }])).toBe(90);
    expect(allocationBucket(49.9, [15, 30, 50, 70, 85])).toBe('ALLOC_MODERATE');
    expect(allocationBucket(50, [15, 30, 50, 70, 85])).toBe('ALLOC_BALANCED');
    expect(bondBucketFromMaturity(3.5, s)).toBe('BOND_SHORT');
    expect(bondBucketFromMaturity(3.51, s)).toBe('BOND_CORE');
    expect(zScores([1, 2, 3, null])).toEqual([-1, 0, 1, null]);
  });
  it('merges small groups into their parent and flags those that cannot merge', () => {
    const r = consolidateGroups({ US_SMALL_VALUE: 3, US_SMALL_BLEND: 20, US_LARGE_BLEND: 100, BOND_TIPS: 2, BOND_CORE: 50, CASH: 1 }, 5, parentGroup);
    expect(r.merged).toEqual({ US_SMALL_VALUE: 'US_SMALL_BLEND', BOND_TIPS: 'BOND_CORE' });
    expect(r.flagged).toEqual(['CASH']);
    expect(parentGroup('TDF_2045')).toBe('TDF_2040');
    expect(parentGroup('US_MID_BLEND')).toBe('US_LARGE_BLEND');
  });
});

describe('company measures', () => {
  it('computes cumulative-cap percentiles with the largest company near 0', () => {
    const p = capPercentiles([{ cik: 'a', publicFloat: 700 }, { cik: 'b', publicFloat: 200 }, { cik: 'c', publicFloat: 100 }, { cik: 'd', publicFloat: null }]);
    expect(p.get('a')).toBeCloseTo(35, 5);
    expect(p.get('b')).toBeCloseTo(80, 5);
    expect(p.get('c')).toBeCloseTo(95, 5);
    expect(p.has('d')).toBe(false);
  });
  it('scores value versus growth', () => {
    const m = companyMeasures([
      { cik: 'v', publicFloat: 100, revenue: 200, revenuePrior: 198, netIncome: 15, netIncomePrior: 15, equity: 120 },
      { cik: 'g', publicFloat: 100, revenue: 50, revenuePrior: 30, netIncome: 2, netIncomePrior: 1, equity: 10 },
      { cik: 'n', publicFloat: 100, revenue: 100, revenuePrior: 95, netIncome: 8, netIncomePrior: 7.5, equity: 60 },
    ]);
    const by = Object.fromEntries(m.map((x) => [x.cik, x]));
    expect(by.v!.styleScore!).toBeLessThan(by.n!.styleScore!);
    expect(by.n!.styleScore!).toBeLessThan(by.g!.styleScore!);
  });
});

describe('history extension', () => {
  it('fills months before the young class started, adjusted for the expense difference', () => {
    const ext = extendHistory({ youngFirstMonth: '2024-03-01', youngExpenseRatio: 0.0075, oldExpenseRatio: 0.0015, siblingReturns: [{ month: '2024-01-01', ret: 0.02 }, { month: '2024-02-01', ret: -0.01 }, { month: '2024-03-01', ret: 0.03 }] });
    expect(ext).toHaveLength(2);
    expect(ext[0]!.month).toBe('2024-01-01');
    expect(ext[0]!.ret).toBeCloseTo(0.02 - 0.006 / 12, 10);
    expect(ext.find((e) => e.month === '2024-03-01')).toBeUndefined();
  });
  it('uses the sibling returns unadjusted when an expense ratio is unknown', () => {
    const ext = extendHistory({ youngFirstMonth: '2024-02-01', youngExpenseRatio: null, oldExpenseRatio: 0.001, siblingReturns: [{ month: '2024-01-01', ret: 0.02 }] });
    expect(ext[0]!.ret).toBe(0.02);
    expect(extendHistory({ youngFirstMonth: null, youngExpenseRatio: null, oldExpenseRatio: 0.001, siblingReturns: [{ month: '2024-01-01', ret: 0.02 }] })).toEqual([]);
  });
});

describe('a benchmark blended from several indexes', () => {
  it('is taken apart at its weights, written before or after the names; one percentage alone is no weight', async () => {
    const { blendParts } = await import('../src/engine/classify.js');
    expect(blendParts('60% S&P 500 Index; 40% Bloomberg U.S. Aggregate Bond Index')).toEqual(['S&P 500 Index', 'Bloomberg U.S. Aggregate Bond Index']);
    expect(blendParts('Blended Benchmark - 50% MSCI ACWI All Cap Index (Net), 50% Bloomberg Global Aggregate Index')).toEqual(['MSCI ACWI All Cap Index (Net)', 'Bloomberg Global Aggregate Index']);
    expect(blendParts('Acme 500 Index (65%)/Acme Aggregate Bond Index (35%)')).toEqual(['Acme 500 Index', 'Acme Aggregate Bond Index']);
    expect(blendParts('35% S&P 500 Index / 25% MSCI EAFE Index / 40% Bloomberg U.S. Aggregate Index')).toHaveLength(3);
    expect(blendParts('50% S&P 500 Index and 50% ICE BofA US 3-Month Treasury Bill Index')).toEqual(['S&P 500 Index', 'ICE BofA US 3-Month Treasury Bill Index']);
    expect(blendParts('Bloomberg U.S. High Yield 2% Issuer Capped Index')).toBeNull();
    expect(blendParts('MSCI EAFE 100% Hedged to USD Index')).toBeNull();
    expect(blendParts('S&P 500 Index')).toBeNull();
    expect(blendParts(null)).toBeNull();
  });
  it('names no group when its parts are of different groups: half stocks and half bonds is neither', () => {
    for (const blend of [
      '60% S&P 500 Index; 40% Bloomberg U.S. Aggregate Bond Index',
      '50% S&P 500 Index, 50% Bloomberg U.S. Aggregate Bond Index',
      '40% Bloomberg U.S. Aggregate Bond Index/ 60% S&P 500 Index',
      '65% Bloomberg U.S. Aggregate Bond Index, 24% Russell 3000 Index, 11% MSCI EAFE Index (Net)',
      '50% S&P 500 / 50% Bloomberg Global Aggregate',
      '60% MSCI World Index / 40% Bloomberg U.S. Treasury Index',
      '50% S&P 500 Total Return Index/50% ICE BofA US 3-Month Treasury Bill Index',
      '90% S&P 500 Index/10% MSCI EAFE Index',
      '30% MSCI EAFE Index/ 70% Russell 3000 Index',
      'Acme 500 Index (65%)/Bloomberg U.S. Aggregate Bond Index (35%)',
      '60%/40% S&P 500 Index/Bloomberg U.S. Aggregate Bond Index',
      '50% ICE BofA 1-3 Year U.S. Treasury Index/50% Bloomberg U.S. Intermediate Credit Index',
    ]) expect(peerGroupForIndexName(blend), blend).toBeNull();
  });
  it('still names the group that each of its parts names', () => {
    expect(peerGroupForIndexName('67% Bloomberg U.S. Mortgage Backed Securities Index/ 33% Bloomberg U.S. Government Bond Index')).toBe('BOND_GOVERNMENT');
    expect(peerGroupForIndexName('50% S&P 500 Index / 50% Russell 1000 Index')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('S&P 500 Index (50%) / Russell 1000 Index (50%)')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('50% Bloomberg 10 Year Municipal Bond Index / 50% Bloomberg High Yield Municipal Bond Index')).toBe('BOND_MUNI');
  });
  it('a single percentage in a name is a cap or a hedge and changes nothing, and is never an index family\'s number', () => {
    expect(peerGroupForIndexName('Bloomberg U.S. High Yield 2% Issuer Capped Index')).toBe('BOND_HIGH_YIELD');
    expect(peerGroupForIndexName('S&P 500 3% Capped Index')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('MSCI EAFE 100% Hedged to USD Index')).toBe('INTL');
    expect(peerGroupForIndexName('MSCI Japan 100% Hedged to USD Index (Net)')).toBe('INTL_REGION');
    // "100% Hedged" read as the "100" of a large-company index made these U.S. large blend
    expect(peerGroupForIndexName('MSCI EMU 100% Hedged to USD Index (Net)')).toBeNull();
    expect(peerGroupForIndexName('FTSE Developed ex North America 100% Hedged to USD Index')).toBeNull();
    expect(peerGroupForIndexName('S&P 100 Index')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('Russell Top 200 Index')).toBe('US_LARGE_BLEND');
  });
  it('a fund is not placed among bond funds by the bond half of its blended benchmark', () => {
    const blend = '60% S&P 500 Index; 40% Bloomberg U.S. Aggregate Bond Index';
    // a fund of funds whose own holdings show little: before, core bonds by the word "Aggregate"
    const hidden = assignPeerGroup({ ...base, name: 'Acme Managed Portfolio', narrowIndex: blend, mix: mix({ equityPct: 12, bondPct: 15, cashPct: 5, otherPct: 68 }) }, s);
    expect(hidden.code).not.toMatch(/^BOND_/);
    expect(hidden.rule).not.toBe('narrow-index');
    // a balanced fund with its holdings on file is placed by them
    const balanced = assignPeerGroup({ ...base, name: 'Acme Managed Portfolio', narrowIndex: blend, mix: mix({ equityPct: 59, bondPct: 39, cashPct: 2 }) }, s);
    expect(balanced).toMatchObject({ code: 'ALLOC_BALANCED', rule: 'holdings' });
    // one index alone places as before
    expect(assignPeerGroup({ ...base, name: 'Acme Income Portfolio', narrowIndex: 'Bloomberg U.S. Aggregate Bond Index', mix: mix({ equityPct: 12, bondPct: 15, cashPct: 5, otherPct: 68 }) }, s)).toMatchObject({ code: 'BOND_CORE', rule: 'narrow-index' });
  });
});

describe('a target-date group under the minimum', () => {
  it('joins the group five years earlier, and the next one when there is none before it', async () => {
    const { laterTargetDateGroup, finalPlacements } = await import('../src/engine/classify.js');
    expect(laterTargetDateGroup('TDF_2005')).toBe('TDF_2010');
    expect(laterTargetDateGroup('TDF_0')).toBeNull();
    expect(laterTargetDateGroup('US_LARGE_BLEND')).toBeNull();
    // as before: 2070 joins 2065
    expect(consolidateGroups({ TDF_2070: 2, TDF_2065: 40 }, 5, parentGroup, laterTargetDateGroup)).toEqual({ merged: { TDF_2070: 'TDF_2065' }, flagged: [] });
    // the earliest year on file has no group before it
    expect(consolidateGroups({ TDF_2005: 3, TDF_2010: 20 }, 5, parentGroup)).toEqual({ merged: {}, flagged: ['TDF_2005'] });
    expect(consolidateGroups({ TDF_2005: 3, TDF_2010: 20 }, 5, parentGroup, laterTargetDateGroup)).toEqual({ merged: { TDF_2005: 'TDF_2010' }, flagged: [] });
    // a next group that is itself under the minimum joins this one, as before, and nothing goes in a circle
    expect(consolidateGroups({ TDF_2005: 3, TDF_2010: 4 }, 5, parentGroup, laterTargetDateGroup)).toEqual({ merged: { TDF_2010: 'TDF_2005' }, flagged: ['TDF_2005'] });
    const rows = [...Array.from({ length: 3 }, (_, i) => ({ id: `a${i}`, code: 'TDF_2005', counted: true })), ...Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, code: 'TDF_2010', counted: true }))];
    const placed = finalPlacements(rows, 5);
    expect([...new Set(placed.final.values())]).toEqual(['TDF_2010']);
    expect(placed.flagged).toEqual([]);
    expect(placed.merged).toMatchObject({ TDF_2005: 'TDF_2010' });
  });
});
