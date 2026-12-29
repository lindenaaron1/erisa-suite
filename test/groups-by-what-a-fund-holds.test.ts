import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../src/config/settings.js';
import { assignPeerGroup, peerGroupForIndexName, type AssetMix, type DerivExposure, type FundFacts } from '../src/engine/classify.js';

const s = defaultSettings().peers;
const mix = (equityPct: number, bondPct: number, cashPct: number, o: Partial<AssetMix> = {}): AssetMix => ({ equityPct, bondPct, cashPct, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const fund = (o: Partial<FundFacts>): FundFacts => ({ ...base, ...o });
const code = (o: Partial<FundFacts>): string => assignPeerGroup(fund(o), s).code;
const derivs = (o: Partial<DerivExposure>): DerivExposure => ({ eqNet: 0, eqGross: 0, commNet: 0, commGross: 0, rateNet: 0, creditNet: 0, fxGross: 0, shortEq: 0, shortDebt: 0, rows: 4, unreadEq: 0, ...o });
const bonds = (o: Partial<FundFacts> = {}): Partial<FundFacts> => ({ name: 'Acme Total Return Bond Fund', mix: mix(0, 97, 3), govtPct: 40, corpPct: 30, plusSectorPct: 3, highYieldPct: 2, durationYears: 5.8, ...o });

describe('an allocation fund whose index says "target risk", "balanced" or "conservative"', () => {
  it('goes to the band of the stocks it holds, and says both', () => {
    for (const [eq, group] of [[20, 'ALLOC_CONSERVATIVE'], [40, 'ALLOC_MODERATE'], [60, 'ALLOC_BALANCED'], [80, 'ALLOC_GROWTH'], [94, 'ALLOC_AGGRESSIVE']] as const)
      expect(code({ name: 'Acme Path Fund', narrowIndex: 'Acme Moderate Target Risk Index', mix: mix(eq, 98 - eq, 2) }), `${eq}% stocks`).toBe(group);
    const tracked = assignPeerGroup(fund({ name: 'Acme 40/60 ETF', isIndex: true, indexTracked: 'Acme Target Risk Moderate Index', mix: mix(40, 59, 1) }), s);
    expect(tracked).toMatchObject({ code: 'ALLOC_MODERATE', rule: 'index', reason: expect.stringMatching(/Acme Target Risk Moderate Index.*40% stocks, 59% bonds/) });
    expect(code({ name: 'Acme Conservative Allocation ETF', isIndex: true, mix: mix(30, 69, 1) })).toBe('ALLOC_MODERATE');
  });
  it('goes to the global group by its foreign share', () => expect(code({ name: 'Acme Path Fund', narrowIndex: 'Acme Moderate Target Risk Index', mix: mix(60, 38, 2, { usPct: 55, foreignPct: 45 }) })).toBe('ALLOC_GLOBAL'));
  it('keeps the group of its index when its holdings could not be read', () => expect(code({ name: 'Acme Path Fund', narrowIndex: 'Acme Moderate Target Risk Index', mix: mix(20, 10, 2, { fundOfFundsPct: 100 }) })).toBe('ALLOC_BALANCED'));
});

describe('commodity futures beside bonds', () => {
  const some = (commGross: number | null, o: Partial<FundFacts> = {}) => bonds({ commodityDerivCount: 4, derivCount: 30, derivExposure: commGross === null ? null : derivs({ commGross }), ...o });
  it('make a commodity fund by their size, not their number', () => {
    expect([code(some(2)), code(some(60)), code(some(null))]).toEqual(['BOND_CORE', 'COMMODITIES', 'COMMODITIES']);
  });
  it('of a third of net assets are more than a side of an inflation-protected bond fund', () => {
    expect([code(some(20, { tipsPct: 90 })), code(some(85, { tipsPct: 90 }))]).toEqual(['BOND_TIPS', 'COMMODITIES']);
  });
});

it('a fund short of the stock market with bonds behind it is an inverse stock fund', () => {
  const f = bonds({ name: 'Acme Short Fund', equityDerivCount: 2, derivCount: 40, derivExposure: derivs({ eqNet: -108, eqGross: 146 }) });
  expect(code(f)).toBe('ALT_INVERSE_EQUITY');
  expect(code({ ...f, derivExposure: derivs({ eqNet: -8, eqGross: 46 }) })).toBe('BOND_CORE');
});

it('a fund that holds one other fund keeps the group read through it', () => {
  const full = { usPct: 100, foreignPct: 0, emergingPct: 0, foreignPctByCurrency: 0, equityPct: 0, bondPct: 96, cashPct: 4, otherPct: 0, usEquityPct: 0, foreignEquityPct: 0, lookThroughPct: 100, leiPct: 0, mmfPct: 0, altFundsPct: 0, altKinds: [], settled: true };
  const f = { name: 'Acme Feeder Bond Fund', mix: mix(0, 0, 0, { fundOfFundsPct: 100, otherPct: 0 }), fullMix: full, govtPct: null, corpPct: null };
  expect(code(f)).toBe('BOND_CORE');
  expect(code({ ...f, fullMix: { ...full, settled: false } })).toBe('OTHER');
});

describe('options and swaps on stocks', () => {
  const bills = { name: 'Acme Yield Premium Strategy Fund', mix: mix(1, 95, 4), equityDerivCount: 6, derivCount: 6, govtPct: 98, durationYears: 0.3 };
  it('held against Treasury bills are an options strategy, not a short-term bond fund', () => {
    expect(code(bills)).toMatch(/^ALT/);
    expect(code({ ...bills, name: 'Acme Treasury Fund', equityDerivCount: 0, derivCount: 0 })).toBe('BOND_SHORT');
    expect(code({ ...bills, name: 'Acme Treasury Fund', narrowIndex: 'Bloomberg 1-3 Year Treasury Index' })).toBe('BOND_SHORT');
  });
  it('count for a fund that nothing else places', () => {
    const f = { name: 'Acme Bear Fund', mix: mix(0, 0, 20), derivCount: 3, equityDerivCount: 1 };
    expect(code({ ...f, name: 'Acme Grizzled Fund', derivExposure: derivs({ shortEq: 99 }) })).toBe('ALT_INVERSE_EQUITY');
    expect(code({ ...f, name: 'Acme Grizzled Fund', derivExposure: derivs({}) })).toBe('OTHER');
  });
});

describe('a bond fund', () => {
  it('of corporate bonds is long from eight years of duration, any other from seven', () => {
    const corporate = bonds({ name: 'Acme Income Fund', corpPct: 92, govtPct: 2 });
    expect([7.4, 8.3].map((durationYears) => code({ ...corporate, durationYears }))).toEqual(['BOND_CORPORATE', 'BOND_LONG']);
    expect(code(bonds({ name: 'Acme Income Fund', durationYears: 7.4 }))).toBe('BOND_LONG');
  });
  it('is no long-term bond fund by an index that its own short bonds contradict', () => {
    const f = bonds({ name: 'Acme US Corporate Bond Index Fund', isIndex: true, indexTracked: 'Acme US Long Corporate Bond Index', corpPct: 99, govtPct: 0, derivCount: 0 });
    expect([4.6, 13].map((durationYears) => code({ ...f, durationYears }))).toEqual(['BOND_CORPORATE', 'BOND_LONG']);
    // a duration of nearly nothing is that of the bills behind options on bonds
    expect(code({ ...f, durationYears: 0.2 })).toBe('BOND_LONG');
  });
  it('is no high-yield fund by an additional index when it holds hardly any high-yield bonds', () => {
    const f = bonds({ narrowIndex: 'Bloomberg U.S. Corporate High Yield Index' });
    expect([code({ ...f, highYieldPct: 6 }), code({ ...f, highYieldPct: 40 }), code({ ...f, name: 'Acme High Income Fund', highYieldPct: 6 })]).toEqual(['BOND_CORE', 'BOND_HIGH_YIELD', 'BOND_HIGH_YIELD']);
  });
  it('with a year in its name and no stocks is no target-date fund', () => {
    expect(code(bonds({ name: 'Acme Bond Portfolio 2035', isTargetDate: true }))).toBe('BOND_CORE');
    expect(code({ name: 'Acme Target Retirement 2035 Fund', isTargetDate: true, mix: mix(65, 33, 2) })).toBe('TDF_2035');
  });
});

describe('municipal bonds', () => {
  const muni = { mix: mix(0, 99, 1), muniPct: 98, avgYearsToMaturity: 9, durationYears: 7.4 };
  it('whose interest is taxed go with the taxed bonds', () => {
    expect(code({ ...muni, name: 'Acme Taxable Municipal Bond Fund' })).toBe('BOND_CORE');
    expect(code({ ...muni, name: 'Acme Infrastructure Bond Fund', broadIndex: 'Bloomberg 5-10 Year Taxable Municipal Bond Index' })).toBe('BOND_CORE');
    expect(peerGroupForIndexName('ICE BofA US Taxable Municipal Securities Plus Index')).toBe('BOND_CORE');
    expect(peerGroupForIndexName('Bloomberg Municipal Bond Index')).toBe('BOND_MUNI');
  });
  it('of a fund that calls itself conservative income or short-intermediate are short-term', () => {
    for (const name of ['Acme Conservative Income Municipal Bond Fund', 'Acme Tax-Free Short-Intermediate Fund']) expect(code({ ...muni, name }), name).toBe('BOND_MUNI_NATIONAL_SHORT');
    expect(code({ ...muni, name: 'Acme Municipal Bond Fund', narrowIndex: 'Bloomberg Short-Intermediate 1-10 Year Municipal Index' })).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
  });
});

it('an index of the stocks hedge funds hold makes no alternative fund; a hedge fund strategy does', () => {
  const f = { isIndex: true, indexTracked: 'Acme Hedge Fund VIP Index TR', narrowIndex: 'Acme Hedge Fund VIP Index TR', mix: mix(99, 0, 1), sizePercentile: 30, styleScore: 0, derivCount: 0, equityDerivCount: 0, shortDerivCount: 0 };
  expect(code({ ...f, name: 'Acme Industry VIP ETF' })).toMatch(/^US_LARGE_/);
  expect(code({ ...f, name: 'Acme Hedge Fund Replication ETF' })).toBe('ALT_MULTISTRATEGY');
  expect(code({ ...f, name: 'Acme Industry VIP ETF', mix: mix(30, 0, 70) })).toBe('ALT_MULTISTRATEGY');
});

it('reads a company by its name, "Incorporated", as no corporate bond index', () => {
  expect(peerGroupForIndexName('Acme Radio Incorporated')).not.toBe('BOND_CORPORATE');
  for (const x of ['Bloomberg U.S. Corporate Bond Index', 'BloombergUSCorporateBondIndex', 'ICE Corporate Index']) expect(peerGroupForIndexName(x), x).toBe('BOND_CORPORATE');
});
