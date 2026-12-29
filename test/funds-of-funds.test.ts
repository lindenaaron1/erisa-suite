import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { assignPeerGroup, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import type { FullMix } from '../src/ingest/look-through.js';

const p = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix>): AssetMix => ({ equityPct: 95, bondPct: 0, cashPct: 5, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const fund = (o: Partial<FundFacts>): FundFacts => ({ ...base, mix: mix({}), ...o });
const on = (o: Record<string, unknown> = {}) => ({ ...p, fundOfFundsAllocation: true, ...o }) as typeof p;
const fof = (name: string, o: Partial<AssetMix> = {}, f: Partial<FundFacts> = {}) => fund({ name, mix: mix({ fundOfFundsPct: 100, usPct: 80, foreignPct: 20, ...o }), ...f });

describe('the setting: off by default, with its two lines', () => {
  it('peers.fundOfFundsAllocation off; half or more of the holdings in other funds; 5% or more in bonds', () => {
    expect(p).toMatchObject({ fundOfFundsAllocation: false, fundOfFundsAllocationMinFundsPct: 50, fundOfFundsAllocationMinBondPct: 5, fundOfFundsAllocationMinReadPct: 90 });
  });
});

describe('a fund of funds that mixes stock funds with bond funds is an allocation fund', () => {
  const f = fof('Acme Investor Fund', { equityPct: 86, bondPct: 10, cashPct: 4 });
  it('off: with the stock funds, as without the rule', () => {
    expect(assignPeerGroup(f, p).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(f, { ...p, fundOfFundsAllocationMinFundsPct: 0, fundOfFundsAllocationMinBondPct: 0, fundOfFundsAllocationMinReadPct: 0 })).toEqual(assignPeerGroup(f, p));
  });
  it('on: the allocation band of its stock share, the over 85% band open to it, with the reason in words', () => {
    const d = assignPeerGroup(f, on());
    expect(d.code).toBe('ALLOC_AGGRESSIVE');
    expect(d.rule).toBe('holdings');
    expect(d.reason).toBe('86% stocks, 10% bonds; stocks are 86.0% of stocks, bonds and cash; 100% of its holdings are other funds, and 10% of what it holds, directly or through the funds it holds, is bonds: a fund of funds that holds bonds beside its stocks, which is an allocation fund; placed in the allocation band of its stock share, the over 85% band included');
    expect(assignPeerGroup(fof('Acme Investor Fund', { equityPct: 72, bondPct: 12, cashPct: 16 }), on()).code).toBe('ALLOC_GROWTH');
  });
  it('on: 40% or more of its stocks and bonds outside the U.S.: the global allocation group, as an allocation fund is placed', () => {
    expect(assignPeerGroup(fof('Acme Investor Fund', { equityPct: 86, bondPct: 10, cashPct: 4, usPct: 55, foreignPct: 45 }), on()).code).toBe('ALLOC_GLOBAL');
  });
  it('on: a fund placed with the global stock funds by the published U.S. lines moves too', () => {
    const g = fof('Acme Investor Fund', { equityPct: 86, bondPct: 10, cashPct: 4, usPct: 70, foreignPct: 30 }, { usEquityPct: 50, foreignEquityPct: 36 });
    expect(assignPeerGroup(g, { ...p, publishedRegionLines: true }).code).toBe('GLOBAL');
    expect(assignPeerGroup(g, on({ publishedRegionLines: true })).code).toBe('ALLOC_AGGRESSIVE');
  });
});

describe('a fund of funds whose own name says it is an allocation fund, or names a risk level of the published allocation categories', () => {
  it('on: "Allocation", "Balanced" or "Multi-Asset" in its own name, whatever its bond share', () => {
    expect(assignPeerGroup(fof('Acme Aggressive Growth Allocation Fund', { equityPct: 96, bondPct: 1, cashPct: 3 }), p).code).toBe('US_LARGE_BLEND');
    const d = assignPeerGroup(fof('Acme Aggressive Growth Allocation Fund', { equityPct: 96, bondPct: 1, cashPct: 3 }), on());
    expect(d.code).toBe('ALLOC_AGGRESSIVE');
    expect(d.reason).toMatch(/; 100% of its holdings are other funds, and its own name says "Allocation": a fund of funds that calls itself an allocation fund; placed in the allocation band of its stock share, the over 85% band included$/);
    expect(assignPeerGroup(fof('Acme Corefolio Balanced Fund', { equityPct: 98, bondPct: 0, cashPct: 2 }), on()).code).toBe('ALLOC_AGGRESSIVE');
    expect(assignPeerGroup(fof('Acme Multi-Asset Growth Fund', { equityPct: 94, bondPct: 0, cashPct: 6 }), on()).code).toBe('ALLOC_AGGRESSIVE');
  });
  it('on: "Aggressive", "Moderate" or "Conservative" in its own name, the published allocation categories\' own risk words', () => {
    const d = assignPeerGroup(fof('Acme Lifestyle Aggressive Growth Fund', { equityPct: 99, bondPct: 0, cashPct: 1 }), on());
    expect(d.code).toBe('ALLOC_AGGRESSIVE');
    expect(d.reason).toMatch(/; 100% of its holdings are other funds, and its own name says "Aggressive", a risk level \(conservative, moderate, aggressive\): a fund of funds that names its risk as allocation funds do; placed in the allocation band of its stock share, the over 85% band included$/);
    expect(assignPeerGroup(fof('Acme Moderately Conservative Portfolio', { equityPct: 60, bondPct: 0, cashPct: 40 }), on()).code).toBe('ALLOC_BALANCED');
  });
  it('not moved: a name that says the allocation is among stocks ("Equity Allocation", "Allocation Equity", "Stock")', () => {
    for (const name of ['Acme Global Equity Allocation Fund', 'Acme Target Allocation Equity Strategy Fund', 'Acme Balanced Stock Fund', 'Acme Sector Allocation Fund'])
      expect(assignPeerGroup(fof(name, { equityPct: 97, bondPct: 0, cashPct: 3 }), on()).code).toBe('US_LARGE_BLEND');
  });
});

describe('not moved', () => {
  it('a fund of stock funds alone, its name naming no allocation: a feeder or a fund of index funds', () => {
    for (const name of ['Acme Stock Index Fund', 'Acme Core Portfolio', 'Acme International Small Company Portfolio'])
      expect(assignPeerGroup(fof(name, { equityPct: 99, bondPct: 0, cashPct: 1 }), on())).toEqual(assignPeerGroup(fof(name, { equityPct: 99, bondPct: 0, cashPct: 1 }), p));
    expect(assignPeerGroup(fof('Acme Core Portfolio', { equityPct: 94, bondPct: 4, cashPct: 2 }), on()).code).toBe('US_LARGE_BLEND');
  });
  it('a fund under half in other funds', () => {
    expect(assignPeerGroup(fof('Acme Investor Fund', { equityPct: 86, bondPct: 10, cashPct: 4, fundOfFundsPct: 49 }), on()).code).toBe('US_LARGE_BLEND');
  });
  it('a fund whose stocks, bonds and cash read under half its holdings, or with under 10% stocks', () => {
    expect(assignPeerGroup(fof('Acme Allocation Fund', { equityPct: 40, bondPct: 5, cashPct: 0, otherPct: 55 }), on()).code).toBe('OTHER');
    expect(assignPeerGroup(fof('Acme Income Allocation Fund', { equityPct: 8, bondPct: 85, cashPct: 7 }), on()).code).toBe(assignPeerGroup(fof('Acme Income Allocation Fund', { equityPct: 8, bondPct: 85, cashPct: 7 }), p).code);
  });
  it('a stock share under the lowest allocation band: never the multi-sector bonds that band gives', () => {
    const f = fof('Acme Conservative Allocation Fund', { equityPct: 12, bondPct: 80, cashPct: 8 });
    expect(assignPeerGroup(f, on())).toEqual(assignPeerGroup(f, p));
  });
  it('a fund placed by its index, its name read as an index, a sector, real estate, or a name rule', () => {
    const idx = fof('Acme S&P 500 Index Fund', { equityPct: 90, bondPct: 8, cashPct: 2 }, { isIndex: true, indexTracked: 'S&P 500 Index' });
    expect(assignPeerGroup(idx, on())).toEqual(assignPeerGroup(idx, p));
    const sector = fof('Acme Allocation Fund', { equityPct: 90, bondPct: 8, cashPct: 2 }, { sectorTop: 'Financials', sectorConcentration: 90 });
    expect(assignPeerGroup(sector, on())).toEqual(assignPeerGroup(sector, p));
    const reit = fof('Acme Real Asset Allocation Fund', { equityPct: 90, bondPct: 8, cashPct: 2, realEstatePct: 60 });
    expect(assignPeerGroup(reit, on())).toEqual(assignPeerGroup(reit, p));
    const alt = fof('Acme Long/Short Allocation Fund', { equityPct: 90, bondPct: 8, cashPct: 2 });
    expect(assignPeerGroup(alt, on())).toEqual(assignPeerGroup(alt, p));
  });
  it('a fund that is an allocation fund already keeps its decision word for word', () => {
    const f = fof('Acme Balanced Fund', { equityPct: 60, bondPct: 35, cashPct: 5 });
    expect(assignPeerGroup(f, on())).toEqual(assignPeerGroup(f, p));
  });
});

describe('with the completed look-through (peers.lookThroughComplete), the shares it completes decide', () => {
  it('a fund of funds whose own look-through read 42% of its holdings, completed to 81% stocks and 14% bonds', () => {
    const fm: FullMix = { equityPct: 81, bondPct: 14, cashPct: 4, otherPct: 1, usPct: 66, foreignPct: 34, emergingPct: 5, foreignPctByCurrency: 34, usEquityPct: 46, foreignEquityPct: 35, lookThroughPct: 100, leiPct: 60, mmfPct: 0, altFundsPct: 0, settled: true };
    const f = fof('Acme Strategy Fund', { equityPct: 31, bondPct: 10, cashPct: 1, otherPct: 0 }, { fullMix: fm, usEquityPct: 46, foreignEquityPct: 35 });
    expect(assignPeerGroup(f, { ...p, lookThroughComplete: true, publishedRegionLines: true }).code).toBe('GLOBAL');
    expect(assignPeerGroup(f, on({ lookThroughComplete: true, publishedRegionLines: true })).code).toBe('ALLOC_GROWTH');
  });
});

describe('more cases', () => {
  it('a fund the option reading places with the option income funds (split and optionFundsByHoldings on) keeps that place', () => {
    const income = { writtenCalls: 3, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 98, unplainOptions: 0 };
    const f = fof('Acme Income Fund', { equityPct: 90, bondPct: 8, cashPct: 2 }, { options: income });
    const opt = { alternativesSplit: true, optionFundsByHoldings: true };
    expect(assignPeerGroup(f, { ...p, ...opt }).code).toBe('ALT_DERIVATIVE_INCOME');
    expect(assignPeerGroup(f, on(opt)).code).toBe('ALT_DERIVATIVE_INCOME');
    expect(assignPeerGroup(f, on({ alternativesSplit: true })).code).toBe('ALLOC_AGGRESSIVE');
  });
  it('the read line is a setting (90%, as for the stocks band); with the completed look-through, never on shares that had not settled', () => {
    expect(p.fundOfFundsAllocationMinReadPct).toBe(90);
    const f = fof('Acme Investor Fund', { equityPct: 70, bondPct: 10, cashPct: 5, otherPct: 15 });
    expect(assignPeerGroup(f, on()).code).toMatch(/^US_/);
    expect(assignPeerGroup(f, on({ fundOfFundsAllocationMinReadPct: 80 })).code).toBe('ALLOC_GROWTH');
    const fm: FullMix = { equityPct: 81, bondPct: 14, cashPct: 4, otherPct: 1, usPct: 80, foreignPct: 20, emergingPct: 1, foreignPctByCurrency: 20, usEquityPct: 65, foreignEquityPct: 16, lookThroughPct: 100, leiPct: 0, mmfPct: 0, altFundsPct: 0, settled: false };
    const u = fof('Acme Investor Fund', { equityPct: 81, bondPct: 14, cashPct: 4, otherPct: 1 }, { fullMix: fm });
    expect(assignPeerGroup(u, on({ lookThroughComplete: true })).code).toMatch(/^US_/);
    expect(assignPeerGroup({ ...u, fullMix: { ...fm, settled: true } }, on({ lookThroughComplete: true })).code).toBe('ALLOC_GROWTH');
  });
  it('the risk words read as the allocation words are read: "Aggressive Sector Allocation" is an allocation among stocks', () => {
    expect(assignPeerGroup(fof('Acme Aggressive Sector Allocation Fund', { equityPct: 97, bondPct: 0, cashPct: 3 }), on()).code).toBe('US_LARGE_BLEND');
  });
  it('the lines are read from the settings, at their edges', () => {
    const at = (o: Partial<AssetMix>, s = on()) => assignPeerGroup(fof('Acme Investor Fund', { equityPct: 90, bondPct: 5, cashPct: 5, ...o }), s).code;
    expect(at({})).toBe('ALLOC_AGGRESSIVE');
    expect(at({ bondPct: 4.96, cashPct: 5.04 })).toBe('US_LARGE_BLEND');
    expect(at({}, on({ fundOfFundsAllocationMinBondPct: 15 }))).toBe('US_LARGE_BLEND');
    expect(at({ fundOfFundsPct: 50 })).toBe('ALLOC_AGGRESSIVE');
    expect(at({ fundOfFundsPct: 49.9 })).toBe('US_LARGE_BLEND');
  });
  it('a strong leveraged mark still goes to the alternative funds (peers.leveragedToAlternatives)', () => {
    expect(assignPeerGroup(fof('Acme 2X Investor Fund', { equityPct: 90, bondPct: 8, cashPct: 2 }), on({ leveragedToAlternatives: true })).code).toBe('ALTERNATIVES');
  });
  it('an allocation index alone, with a plain name, is not the fund\'s own word', () => {
    const f = fof('Acme Core Fund', { equityPct: 97, bondPct: 0, cashPct: 3 }, { narrowIndex: 'S&P Target Risk Aggressive Index' });
    expect(assignPeerGroup(f, on()).code).toBe(assignPeerGroup(f, p).code);
  });
  it('with the stocks band on, a fund it already bands keeps its decision word for word', () => {
    const f = fof('Acme Multi-Asset Growth Fund', { equityPct: 91, bondPct: 6, cashPct: 3 });
    expect(assignPeerGroup(f, on({ allocationMultiAssetBand: true }))).toEqual(assignPeerGroup(f, { ...p, allocationMultiAssetBand: true }));
  });
  it('the band reads the three-year average where one is on file, as every allocation fund\'s does, and the reason says so', () => {
    const f = fof('Acme Investor Fund', { equityPct: 86, bondPct: 10, cashPct: 4 }, { longerTerm: { sizePercentile: null, styleScore: null, styleReports: null, equityShare: 75, foreignPct: 20, mixReports: 12 } });
    const d = assignPeerGroup(f, on());
    expect(d.code).toBe('ALLOC_GROWTH');
    expect(d.reason).toMatch(/^86% stocks, 10% bonds; over 12 holdings reports \(about three years\) stocks averaged 75\.0% of stocks, bonds and cash and foreign issuers 20\.0%; 100% of its holdings are other funds/);
  });
  it('global by its name at 25% foreign: the reason says how the allocation funds are placed', () => {
    const d = assignPeerGroup(fof('Acme Global Investor Fund', { equityPct: 86, bondPct: 10, cashPct: 4, usPct: 70, foreignPct: 30 }), on());
    expect(d.code).toBe('ALLOC_GLOBAL');
    expect(d.reason).toMatch(/and the fund calls itself global; .*; placed with the global allocation funds by its foreign share, as the allocation funds are placed$/);
  });
});

describe('the name paths behind their own line', () => {
  it('peers.fundOfFundsAllocationByName (on with the switch): off, only the bond line moves a fund', () => {
    expect(p.fundOfFundsAllocationByName).toBe(true);
    const named = fof('Acme Aggressive Growth Allocation Fund', { equityPct: 96, bondPct: 1, cashPct: 3 });
    expect(assignPeerGroup(named, on()).code).toBe('ALLOC_AGGRESSIVE');
    expect(assignPeerGroup(named, on({ fundOfFundsAllocationByName: false })).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(fof('Acme Investor Fund', { equityPct: 86, bondPct: 10, cashPct: 4 }), on({ fundOfFundsAllocationByName: false })).code).toBe('ALLOC_AGGRESSIVE');
  });
});
