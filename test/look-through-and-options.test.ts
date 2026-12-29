import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { altStrategyKind, assignPeerGroup, factsForPlacement, multiAssetNamed, targetDateSeries, usShareOfStocks, optionStrategy, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import { mapHolding, mapOptionTerms } from '../src/ingest/nport.js';
import { factsOfRow, withTargetDateSeries, type FundRow } from '../src/ingest/universe.js';
import { completeLookThrough, linkOf, lookThroughLinksSql, optionReadingSql, MAX_LOOK_THROUGH_PASSES, type FullMix } from '../src/ingest/look-through.js';

const p = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix>): AssetMix => ({ equityPct: 95, bondPct: 0, cashPct: 5, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const fund = (o: Partial<FundFacts>): FundFacts => ({ ...base, mix: mix({}), ...o });
const on = (o: Record<string, unknown>) => ({ ...p, ...o }) as typeof p;

describe('the settings: every part off by default, and the lines with their public sources', () => {
  it('each part\'s switch off; the lines as the published text gives them', () => {
    expect(p).toMatchObject({ lookThroughComplete: false, allocationMultiAssetBand: false, targetDateSeriesByName: false, optionFundsByHoldings: false, alternativesBoundary: false,
      leveragedToAlternatives: false, publishedRegionLines: false, tipsBeforeCommodityFutures: false,
      optionIncomeMinCoverPct: 50, multistrategyMinAltFundsPct: 30, domesticStockMinUsPct: 75, internationalStockMaxUsPct: 20,
      optionIncomeMaxCoverPct: 150, optionBufferMinPutCoverPct: 50, allocationMultiAssetMinReadPct: 90, allocationMultiAssetMinBondPct: 5, targetDateSeriesMinStockPct: 10,
      optionBufferMaxPutCoverPct: 200, lookThroughMinReadPct: 90, lookThroughLongerTermMaxFundsPct: 10,
      foreignMinPctForInternational: 60, usMinPctForDomestic: 70, sectorMinPct: 70, allocationGlobalMinForeignPct: 40, alternativesSplit: false });
    for (const gone of ['technologySectorLine', 'technologySectorMinPct', 'domesticAllocationMinUsPct']) expect(gone in p).toBe(false);
    expect(MAX_LOOK_THROUGH_PASSES).toBe(5);
  });
});

describe('the look-through completed (a reading, stored whatever the setting says)', () => {
  const d = (o: Record<string, number>) => ({ longValue: 100, eq: 0, bd: 0, cash: 0, oth: 0, fof: 0, us: 0, fgn: 0, em: 0, fgnCcy: null as number | null, usEq: 0, fgnEq: 0, ...o });
  it('a held fund found by its LEI, a money market fund as cash, an unmatched fund left out, three levels down', () => {
    const profiles = new Map([
      ['TOP', d({ fof: 100 })],
      ['MID', d({ fof: 100 })],
      ['STK', d({ eq: 100, us: 60, fgn: 40, em: 10, usEq: 60, fgnEq: 40 })],
      ['BND', d({ bd: 100, us: 100 })],
      ['ALT', d({ cash: 100 })],
    ]);
    const links = [
      { holder: 'TOP', v: 50, under: 'MID', how: 'match' as const, mmf: false, altKind: null },
      { holder: 'TOP', v: 20, under: 'BND', how: 'lei' as const, mmf: false, altKind: null },
      { holder: 'TOP', v: 10, under: 'MMF', how: 'match' as const, mmf: true, altKind: null },
      { holder: 'TOP', v: 20, under: null, how: null, mmf: false, altKind: null },
      { holder: 'MID', v: 60, under: 'STK', how: 'match' as const, mmf: false, altKind: null },
      { holder: 'MID', v: 40, under: 'ALT', how: 'match' as const, mmf: false, altKind: 'ALT_MACRO' },
    ];
    const { mixes, passes, settled } = completeLookThrough(profiles, links);
    expect(settled).toBe(true);
    expect(mixes.get('MID')!.altKinds).toEqual(['ALT_MACRO']);
    const top = mixes.get('TOP')!;
    expect(top.equityPct).toBeCloseTo(30, 6); expect(top.bondPct).toBeCloseTo(20, 6); expect(top.cashPct).toBeCloseTo(30, 6);
    expect(top.lookThroughPct).toBeCloseTo(80, 6); expect(top.leiPct).toBeCloseTo(20, 6); expect(top.mmfPct).toBeCloseTo(10, 6);
    expect(top.altFundsPct).toBeCloseTo(0, 6);
    expect(mixes.get('MID')!.altFundsPct).toBeCloseTo(40, 6);
    expect(top.usPct).toBeCloseTo(100 * (18 + 20) / 50, 6); expect(top.foreignPct).toBeCloseTo(100 * 12 / 50, 6);
    expect(top.usEquityPct).toBeCloseTo(18, 6); expect(top.foreignEquityPct).toBeCloseTo(12, 6);
    expect(passes).toBeGreaterThanOrEqual(2); expect(passes).toBeLessThanOrEqual(MAX_LOOK_THROUGH_PASSES);
  });
  it('a fund with no fund holdings reads as its direct holdings', () => {
    const { mixes } = completeLookThrough(new Map([['STK', d({ eq: 90, cash: 10, us: 90 })]]), []);
    expect(mixes.get('STK')).toMatchObject({ equityPct: 90, bondPct: 0, cashPct: 10, usPct: 100, foreignPct: 0, lookThroughPct: 0 });
  });
  it('the links statement finds a held fund by its issuer LEI only where one active fund carries that LEI, and never the holder itself', () => {
    const sql = lookThroughLinksSql();
    expect(sql).toMatch(/issuer_lei/); expect(sql).toMatch(/funds/); expect(sql).toMatch(/HAVING COUNT\(\*\) = 1/); expect(sql).toMatch(/is_money_market/); expect(sql).toMatch(/peer_group_code/);
  });
  it('the setting off: the placement reads the plain mix; on: the completed one, where it is on file', () => {
    const f = fund({ name: 'Acme Moderate Portfolio', mix: mix({ equityPct: 30, bondPct: 0, cashPct: 2, fundOfFundsPct: 98 }),
      fullMix: { equityPct: 58, bondPct: 38, cashPct: 4, otherPct: 0, usPct: 80, foreignPct: 20, emergingPct: 2, foreignPctByCurrency: 20, usEquityPct: 46, foreignEquityPct: 12, lookThroughPct: 98, altFundsPct: 0, leiPct: 30, mmfPct: 0 } });
    expect(factsForPlacement(f, p).mix!.equityPct).toBe(30);
    expect(factsForPlacement(f, on({ lookThroughComplete: true })).mix).toMatchObject({ equityPct: 58, bondPct: 38, cashPct: 4, usPct: 80, foreignPct: 20 });
    expect(assignPeerGroup(f, p).code).toBe('OTHER');
    expect(assignPeerGroup(f, on({ lookThroughComplete: true })).code).toBe('ALLOC_BALANCED');
    expect(factsForPlacement(fund({ mix: mix({ equityPct: 30 }) }), on({ lookThroughComplete: true })).mix!.equityPct).toBe(30);
  });
});

describe('the over 85% stocks band open to multi-asset funds', () => {
  const agg = (name: string, o: Partial<AssetMix> = {}) => fund({ name, mix: mix({ equityPct: 91, bondPct: 5, cashPct: 4, ...o }) });
  it('a fund whose own name says allocation, balanced or multi-asset is placed by its stock share, over 85% included', () => {
    expect(assignPeerGroup(agg('Acme Aggressive Allocation Fund'), p).code).toBe('US_LARGE_BLEND');
    const d = assignPeerGroup(agg('Acme Aggressive Allocation Fund'), on({ allocationMultiAssetBand: true }));
    expect(d).toMatchObject({ code: 'ALLOC_AGGRESSIVE', rule: 'holdings' });
    expect(d.reason).toBe('91% stocks, 5% bonds; stocks are 91.0% of stocks, bonds and cash; "Allocation" in its name, read here as a fund investing in several asset classes: placed in the allocation band for its stock share, the over 85% band included');
    expect(assignPeerGroup(fund({ name: 'Acme Moderate Fund', indexTracked: 'S&P Target Risk Growth Index', mix: mix({ equityPct: 91, bondPct: 5, cashPct: 4 }) }), on({ allocationMultiAssetBand: true })).reason)
      .toMatch(/; its index "S&P Target Risk Growth Index" is an allocation index, read here as a fund investing in several asset classes: placed in the allocation band for its stock share, the over 85% band included$/);
    expect(assignPeerGroup(agg('Acme Balanced Growth Fund', { equityPct: 72, bondPct: 8, cashPct: 20 }), on({ allocationMultiAssetBand: true })).code).toBe('ALLOC_GROWTH');
    expect(assignPeerGroup(agg('Acme Multi-Asset Growth Fund'), on({ allocationMultiAssetBand: true })).code).toBe('ALLOC_AGGRESSIVE');
  });
  it('a fund with no such words, or whose words name a stock allocation, is placed as without the rule', () => {
    expect(assignPeerGroup(agg('Acme Opportunity Fund'), on({ allocationMultiAssetBand: true })).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(agg('Acme Equity Allocation Fund'), on({ allocationMultiAssetBand: true })).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(agg('Acme Dynamic Sector Allocation Fund'), on({ allocationMultiAssetBand: true })).code).toBe('US_LARGE_BLEND');
    expect(multiAssetNamed(fund({ name: 'Acme Capital Allocators Fund' }))).toBeNull();
    expect(multiAssetNamed(fund({ name: 'Acme Moderate Fund', indexTracked: 'S&P Target Risk Growth Index' }))).toEqual({ word: 'S&P Target Risk Growth Index', where: 'index' });
  });
  it('a fund that is an allocation fund already keeps its reason word for word', () => {
    const f = fund({ name: 'Acme Balanced Fund', mix: mix({ equityPct: 60, bondPct: 35, cashPct: 5 }) });
    expect(assignPeerGroup(f, on({ allocationMultiAssetBand: true }))).toEqual(assignPeerGroup(f, p));
  });
});

describe('target-date series by name', () => {
  const rows = [
    { series_id: 'A30', name: 'Acme Lifetime 2030 Fund', is_target_date: true },
    { series_id: 'A40', name: 'Acme Lifetime 2040 Fund', is_target_date: true },
    { series_id: 'A50', name: 'Acme Lifetime 2050 Fund', is_target_date: true },
    { series_id: 'A70', name: 'Acme Lifetime 2070 Fund', is_target_date: null },
    { series_id: 'AINC', name: 'Acme Lifetime Income Fund', is_target_date: null },
    { series_id: 'B30', name: 'Acme Bond Portfolio 2030', is_target_date: null },
    { series_id: 'B31', name: 'Acme Bond Portfolio 2031', is_target_date: null },
    { series_id: 'B32', name: 'Acme Bond Portfolio 2032', is_target_date: null },
    { series_id: 'C', name: 'Acme Lifetime Opportunities Fund', is_target_date: null },
  ];
  it('a series: one name stem with three or more vintage years, two or more of them target-date funds by their SEC census filings', () => {
    const m = targetDateSeries(rows);
    expect(m.get('A70')).toEqual({ vintage: 2070, series: 'Acme Lifetime Fund', marked: 3 });
    expect(m.get('AINC')).toEqual({ vintage: 0, series: 'Acme Lifetime Fund', marked: 3 });
    expect(m.has('B30')).toBe(false);
    expect(m.has('C')).toBe(false);
  });
  it('the placement: off as without the rule (by holdings), on a target-date vintage, with the series named and what it holds', () => {
    const f = fund({ name: 'Acme Lifetime 2070 Fund', mix: mix({ equityPct: 92, bondPct: 3, cashPct: 5, usPct: 58, foreignPct: 42 }), targetDateSeries: { vintage: 2070, series: 'Acme Lifetime Fund', marked: 3 } });
    expect(assignPeerGroup(f, p).code).toBe('GLOBAL');
    expect(assignPeerGroup(f, on({ targetDateSeriesByName: true }))).toEqual({ code: 'TDF_2070', rule: 'target-date', reason: 'Target-date fund, vintage 2070 from the name, as a fund of the "Acme Lifetime Fund" series, 3 of whose funds are target-date funds by their SEC census filings; it holds 92% stocks, 3% bonds and 5% cash, as a target-date fund holds stocks, bonds and cash' });
    const inc = fund({ name: 'Acme Lifetime Income Fund', mix: mix({ equityPct: 35, bondPct: 60, cashPct: 5 }), targetDateSeries: { vintage: 0, series: 'Acme Lifetime Fund', marked: 3 } });
    const di = assignPeerGroup(inc, on({ targetDateSeriesByName: true }));
    expect(di.code).toBe('TDF_0');
    expect(di.reason).toBe('Target-date fund: the retirement-income fund of the "Acme Lifetime Fund" series, by its name with no year in it, 3 of whose funds are target-date funds by their SEC census filings; it holds 35% stocks, 60% bonds and 5% cash, as a target-date fund holds stocks, bonds and cash');
  });
  it('the universe run puts the series on each row in memory; factsOfRow carries it', () => {
    const out = withTargetDateSeries(rows.map((r) => ({ ...r }) as unknown as FundRow));
    const r70 = out.find((r) => r.series_id === 'A70')!;
    expect(factsOfRow(r70).targetDateSeries).toEqual({ vintage: 2070, series: 'Acme Lifetime Fund', marked: 3 });
    expect(factsOfRow(out.find((r) => r.series_id === 'B30')!).targetDateSeries ?? null).toBeNull();
  });
});

describe('option-based stock funds by their Form N-PORT option positions (with the alternatives split)', () => {
  const income = { writtenCalls: 40, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 96, unplainOptions: 0 };
  const outcome = { writtenCalls: 1, purchasedPuts: 1, writtenPuts: 1, purchasedCalls: 1, writtenCallCoverPct: 104, unplainOptions: 0, purchasedPutCoverPct: 98, expirations: 1, strikes: 4, lowestWrittenCallStrike: 6900, highestPurchasedPutStrike: 6000 };
  const SPLIT = { alternativesSplit: true, optionFundsByHoldings: true };
  it('a stock fund whose written calls cover half or more of its net assets, with no purchased puts: option income', () => {
    const f = fund({ name: 'Acme Equity Income Fund', options: income });
    expect(assignPeerGroup(f, p).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(f, on({ alternativesSplit: true })).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(f, on({ optionFundsByHoldings: true })).code).toBe('US_LARGE_BLEND');
    const d = assignPeerGroup(f, on(SPLIT));
    expect(d.code).toBe('ALT_DERIVATIVE_INCOME');
    expect(d.reason).toMatch(/; option income stock funds, by its holdings: its written call options cover 96% of its net assets and it holds no purchased put options \(its Form N-PORT report\), as option income funds write calls on the stocks they hold$/);
  });
  it('written calls and purchased puts with stocks under 10% of its holdings: buffer and defined outcome', () => {
    const f = fund({ name: 'Acme U.S. Equity Protection ETF - March', mix: null, options: outcome });
    expect(assignPeerGroup(f, p).code).toBe('OTHER');
    const d = assignPeerGroup(f, on(SPLIT));
    expect(d.code).toBe('ALT_DEFINED_OUTCOME');
    expect(d.reason).toMatch(/; buffer and defined-outcome funds, by its holdings: its written call options \(the cap\) and purchased put options \(the buffer\) all expire on one date, every written call's exercise price above every purchased put's, the puts covering 98% of its net assets, with under 10% of its holdings in stocks \(its Form N-PORT report\): the caps and buffers over a set period of a defined-outcome fund$/);
    const fam = fund({ name: 'Innovator U.S. Equity Power Protection ETF', mix: mix({ equityPct: 0, cashPct: 100 }), options: outcome });
    expect(assignPeerGroup(fam, on({ alternativesSplit: true })).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(fam, on(SPLIT)).code).toBe('ALT_DEFINED_OUTCOME');
  });
  it('not moved: a collar (stocks with purchased puts), calls covering under half, a fund whose words name a strategy, a bond fund', () => {
    expect(optionStrategy(fund({ options: { ...income, purchasedPuts: 5 } }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ options: { ...income, writtenCallCoverPct: 40 } }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ options: null }), on(SPLIT))).toBeNull();
    expect(assignPeerGroup(fund({ name: 'Acme Long/Short Equity Fund', options: income }), on(SPLIT)).code).toBe('ALT_LONG_SHORT');
    expect(assignPeerGroup(fund({ name: 'Acme Treasury Fund', mix: mix({ equityPct: 0, bondPct: 98, cashPct: 2 }), avgYearsToMaturity: 8, durationYears: 6, govtPct: 100, options: outcome }), on(SPLIT)).code).toBe('BOND_GOVERNMENT');
  });
});

describe('the alternatives boundary', () => {
  const B = { alternativesBoundary: true };
  it('a fund of alternative funds of two or more strategies, more than 30% of its holdings in them: in', () => {
    const f = fund({ name: 'Acme Strategic Diversifiers Fund', mix: mix({ equityPct: 20, bondPct: 10, cashPct: 30, fundOfFundsPct: 80 }),
      fullMix: { equityPct: 20, bondPct: 10, cashPct: 30, otherPct: 0, usPct: 90, foreignPct: 10, emergingPct: 0, foreignPctByCurrency: 10, usEquityPct: 18, foreignEquityPct: 2, lookThroughPct: 80, altFundsPct: 62, leiPct: 0, mmfPct: 0, altKinds: ['ALT_MACRO', 'ALT_SYSTEMATIC_TREND'] } });
    expect(assignPeerGroup(f, p).code).toBe('OTHER');
    expect(assignPeerGroup(f, on(B))).toMatchObject({ code: 'ALTERNATIVES', rule: 'holdings', reason: '62% of its holdings are alternative funds of two or more strategies by their own names (macro strategies; managed futures and trend), over the 30% in alternative strategies a multistrategy fund holds: an alternative fund' });
    const d = assignPeerGroup(f, on({ ...B, alternativesSplit: true }));
    expect(d.code).toBe('ALT_MULTISTRATEGY');
    expect(d.reason).toMatch(/; multistrategy, by its holdings: funds of two or more alternative strategies \(macro strategies; managed futures and trend\)$/);
  });
  it('the dashed spelling of buy-write: in (and read by the split)', () => {
    const f = fund({ name: 'Acme Global Buy-Write ETF', mix: mix({ equityPct: 98, cashPct: 2 }) });
    expect(assignPeerGroup(f, p).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(f, on(B)).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(f, on({ ...B, alternativesSplit: true })).code).toBe('ALT_DERIVATIVE_INCOME');
  });
  it('a bond fund with an absolute-return mandate: out, to the multi-sector and flexible bonds', () => {
    const f = fund({ name: 'Acme Absolute Return Bond Fund', mix: mix({ equityPct: 0, bondPct: 96, cashPct: 4 }) });
    expect(assignPeerGroup(f, p).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(f, on(B))).toEqual({ code: 'BOND_MULTISECTOR', rule: 'name', reason: '"Absolute Return" in the fund\'s name or index; its own name says "Absolute Return" of "Bond", and 100% of its holdings are bonds and cash, under 10% stocks: a bond fund with an absolute-return or long-short mandate; ranked with the multi-sector and flexible bond funds' });
    expect(assignPeerGroup(fund({ name: 'Acme Long/Short Credit Fund', mix: mix({ equityPct: 0, bondPct: 97, cashPct: 3 }) }), on(B)).code).toBe('BOND_MULTISECTOR');
  });
  it('a tactical allocation fund: not moved out', () => {
    const f = fund({ name: 'Acme Absolute Return Allocation Fund', mix: mix({ equityPct: 40, bondPct: 30, cashPct: 30 }) });
    expect(assignPeerGroup(f, p).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(f, on(B)).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(fund({ name: 'Acme Multi-Asset Absolute Return Fund', mix: mix({ equityPct: 66, bondPct: 34, cashPct: 0 }) }), on(B)).code).toBe('ALTERNATIVES');
  });
  it('not moved out: a leveraged or inverse fund, a strategy with a group of its own, a fund with no bond or allocation words', () => {
    expect(assignPeerGroup(fund({ name: 'ProShares UltraShort 20+ Year Treasury', mix: mix({ equityPct: 0, bondPct: 90, cashPct: 10 }) }), on(B)).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(fund({ name: 'Acme Managed Futures Bond Fund', mix: mix({ equityPct: 0, bondPct: 90, cashPct: 10 }) }), on(B)).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(fund({ name: 'Acme Absolute Return Fund', mix: mix({ equityPct: 0, bondPct: 90, cashPct: 10 }) }), on(B)).code).toBe('ALTERNATIVES');
  });
});

describe('leveraged and inverse funds outside the alternatives and sector groups', () => {
  const L = { leveragedToAlternatives: true };
  it('a strong mark: to the one alternatives group, or with the split on to its trading group', () => {
    const f = fund({ name: 'ULTRABULL PROFUND', mix: mix({ equityPct: 80, cashPct: 20 }) });
    expect(assignPeerGroup(f, p).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(f, on(L))).toEqual({ code: 'ALTERNATIVES', rule: 'name', reason: '"ULTRABULL PROFUND" in the fund\'s name or index reads as a leveraged or inverse fund, which goes with the alternative funds' });
    expect(assignPeerGroup(f, on({ ...L, alternativesSplit: true })).code).toBe('ALT_LEVERAGED_EQUITY');
    expect(assignPeerGroup(fund({ name: 'US GOVERNMENT PLUS PROFUND', mix: mix({ equityPct: 0, bondPct: 90, cashPct: 10 }), govtPct: 100, durationYears: 15, avgYearsToMaturity: 20 }), on({ ...L, alternativesSplit: true })).code).toBe('ALT_LEVERAGED_BOND');
  });
  it('a weak mark alone, a sector fund and a money market fund: as without the rule', () => {
    expect(assignPeerGroup(fund({ name: 'Acme Prudent Bear Fund' }), on(L)).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(fund({ name: 'Acme Semiconductor UltraSector ProFund' }), on(L)).code).toBe('SECTOR');
    expect(assignPeerGroup(fund({ name: 'Acme 2x Treasury Money Market Fund', isMoneyMarket: true }), on(L)).code).toBe('MONEY_MARKET');
  });
});

describe('the U.S. lines of the published categories and the technology sector line', () => {
  const R = { publishedRegionLines: true };
  it('the U.S. share of a fund\'s stocks: from its U.S. and foreign stock holdings; unknown without them', () => {
    expect(usShareOfStocks(fund({ usEquityPct: 72, foreignEquityPct: 24 }))).toBeCloseTo(75, 6);
    expect(usShareOfStocks(fund({}))).toBeNull();
  });
  it('a stock fund with 72% of its stocks in U.S. companies: U.S. by the plain lines, global on the published 75% line', () => {
    const f = fund({ mix: mix({ usPct: 72, foreignPct: 28 }), usEquityPct: 68, foreignEquityPct: 27 });
    expect(assignPeerGroup(f, p).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(f, on(R))).toEqual({ code: 'GLOBAL', rule: 'holdings', reason: '72% of its stocks are U.S. companies, 28% foreign: global stocks, as the lines expect a global stock fund to hold 20% to 75% in U.S. stocks' });
  });
  it('a stock fund with 30% of its stocks in U.S. companies: international by the plain lines (70% foreign), global on the published 20% line', () => {
    const f = fund({ mix: mix({ usPct: 30, foreignPct: 70 }), usEquityPct: 28, foreignEquityPct: 67 });
    expect(assignPeerGroup(f, p).code).toMatch(/^INTL_/);
    expect(assignPeerGroup(f, on(R)).code).toBe('GLOBAL');
    const intl = fund({ mix: mix({ usPct: 10, foreignPct: 90 }), usEquityPct: 9, foreignEquityPct: 86 });
    expect(assignPeerGroup(intl, on(R)).reason).toMatch(/^9% of its stocks are U\.S\. companies, under the 20% line for a foreign stock fund, 0% emerging: /);
  });
  it('a stock fund with no U.S. and foreign stock shares on file: the lines as without the rule', () => {
    const f = fund({ mix: mix({ usPct: 72, foreignPct: 28 }) });
    expect(assignPeerGroup(f, on(R))).toEqual(assignPeerGroup(f, p));
  });
  it('an allocation fund 28% foreign of its stocks, bonds and cash: as without the rule with the setting on', () => {
    const f = fund({ name: 'Acme Balanced Fund', mix: mix({ equityPct: 60, bondPct: 36, cashPct: 4, usPct: 70.8, foreignPct: 29.2 }) });
    expect(assignPeerGroup(f, p).code).toBe('ALLOC_BALANCED');
    expect(assignPeerGroup(f, on(R))).toEqual(assignPeerGroup(f, p));
    const low = fund({ name: 'Acme Moderate Index Strategy Fund', mix: mix({ equityPct: 23, bondPct: 38, cashPct: 2, usPct: 69, foreignPct: 31 }) });
    expect(assignPeerGroup(low, on(R))).toEqual(assignPeerGroup(low, p));
  });
  it('a fund with 67% of its stocks in technology stays where the 70% line leaves it', () => {
    const f = fund({ sectorTop: 'Technology', sectorConcentration: 67, sizePercentile: 20, styleScore: 0.5 });
    expect(assignPeerGroup(f, p).code).toBe('US_LARGE_GROWTH');
    expect(assignPeerGroup(f, on({ technologySectorLine: true, technologySectorMinPct: 65 } as Record<string, unknown>)).code).toBe('US_LARGE_GROWTH');
  });
  it('the U.S. line read as the published global range gives it: exactly 75% U.S. is global, over 75% U.S.; a figure beside a line is not rounded onto it', () => {
    expect(assignPeerGroup(fund({ mix: mix({ usPct: 75, foreignPct: 25 }), usEquityPct: 75, foreignEquityPct: 25 }), on(R)).code).toBe('GLOBAL');
    expect(assignPeerGroup(fund({ mix: mix({ usPct: 76, foreignPct: 24 }), usEquityPct: 76, foreignEquityPct: 24 }), on(R)).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(fund({ mix: mix({ usPct: 20, foreignPct: 80 }), usEquityPct: 19.6, foreignEquityPct: 80.4 }), on(R)).reason).toMatch(/^19\.6% of its stocks are U\.S\. companies, under the 20% /);
    expect(assignPeerGroup(fund({ mix: mix({ usPct: 75, foreignPct: 25 }), usEquityPct: 74.8, foreignEquityPct: 25.2 }), on(R)).reason).toMatch(/^74\.8% of its stocks are U\.S\. companies, 25\.2% foreign: /);
  });
});

describe('inflation-protected bond funds that hold commodity futures', () => {
  it('placed as inflation-protected bonds when the setting is on', () => {
    const f = fund({ name: 'Acme Real Return Fund', mix: mix({ equityPct: 0, bondPct: 92, cashPct: 8 }), tipsPct: 80, commodityDerivCount: 12 });
    expect(assignPeerGroup(f, p).code).toBe('COMMODITIES');
    expect(assignPeerGroup(f, on({ tipsBeforeCommodityFutures: true }))).toEqual({ code: 'BOND_TIPS', rule: 'holdings', reason: '80% of its bonds are inflation-protected and 92% of its holdings are bonds: inflation-protected bonds, whatever its 12 commodity futures positions' });
    expect(assignPeerGroup(fund({ name: 'Acme Commodity Strategy', mix: mix({ equityPct: 0, bondPct: 70, cashPct: 30 }), tipsPct: 0, commodityDerivCount: 20 }), on({ tipsBeforeCommodityFutures: true })).code).toBe('COMMODITIES');
    expect(assignPeerGroup(fund({ name: 'Acme CommodityRealReturn Strategy Portfolio', mix: mix({ equityPct: 0, bondPct: 78, cashPct: 22 }), tipsPct: 76, commodityDerivCount: 41 }), on({ tipsBeforeCommodityFutures: true })).code).toBe('COMMODITIES');
  });
});

describe('every setting off: the usual placement, whatever the new readings say', () => {
  it('the facts with every new reading on file place as the facts without them', () => {
    const extra: Partial<FundFacts> = { fullMix: { equityPct: 10, bondPct: 80, cashPct: 10, otherPct: 0, usPct: 10, foreignPct: 90, emergingPct: 0, foreignPctByCurrency: 90, usEquityPct: 1, foreignEquityPct: 9, lookThroughPct: 90, altFundsPct: 90, leiPct: 50, mmfPct: 10 },
      usEquityPct: 5, foreignEquityPct: 90, options: { writtenCalls: 9, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 100 }, targetDateSeries: { vintage: 2070, series: 'X' } };
    const cases = [fund({}), fund({ name: 'Acme Aggressive Allocation Fund', mix: mix({ equityPct: 91, bondPct: 5, cashPct: 4 }) }), fund({ name: 'ULTRABULL PROFUND' }), fund({ name: 'Acme Absolute Return Bond Fund', mix: mix({ equityPct: 0, bondPct: 96, cashPct: 4 }) }),
      fund({ name: 'Acme Real Return Fund', mix: mix({ equityPct: 0, bondPct: 92, cashPct: 8 }), tipsPct: 80, commodityDerivCount: 12 }), fund({ sectorTop: 'Technology', sectorConcentration: 67 })];
    for (const c of cases) expect(assignPeerGroup({ ...c, ...extra }, p)).toEqual(assignPeerGroup(c, p));
  });
});

describe('the holdings load keeps the issuer LEI and the option terms', () => {
  it('a holding\'s issuer LEI', () => {
    expect(mapHolding({ ACCESSION_NUMBER: 'a', HOLDING_ID: '1', ISSUER_NAME: 'Acme Funds', ISSUER_LEI: '5493000ABCDEFGHIJ123', CURRENCY_VALUE: '10' }, 'S1', '2026-09-30').issuer_lei).toBe('5493000ABCDEFGHIJ123');
    expect(mapHolding({ ACCESSION_NUMBER: 'a', HOLDING_ID: '1', ISSUER_LEI: 'N/A' }, 'S1', '2026-09-30').issuer_lei).toBeNull();
    expect(mapHolding({ ACCESSION_NUMBER: 'a', HOLDING_ID: '1', ISSUER_LEI: '' }, 'S1', '2026-09-30').issuer_lei).toBeNull();
  });
  it('an option\'s terms (Item C.11.c: put or call, written or purchased, shares per contract, exercise price, its currency, expiration date)', () => {
    expect(mapOptionTerms({ HOLDING_ID: '9', PUT_OR_CALL: 'Call', WRITTEN_OR_PURCHASED: 'Written', SHARES_CNT: '100', EXERCISE_PRICE: '5800', CURRENCY_CODE: 'USD', EXPIRATION_DATE: '30-SEP-2026' })).toEqual({ option_put_call: 'call', option_written: true, option_shares_per_contract: 100, option_exercise_price: 5800, option_currency: 'USD', option_expiration: '2026-09-30' });
    expect(mapOptionTerms({ HOLDING_ID: '9', PUT_OR_CALL: 'PUT', WRITTEN_OR_PURCHASED: 'purchased', SHARES_CNT: '', EXERCISE_PRICE: '', CURRENCY_CODE: 'eur', EXPIRATION_DATE: '2027-03-19' })).toEqual({ option_put_call: 'put', option_written: false, option_shares_per_contract: null, option_exercise_price: null, option_currency: 'EUR', option_expiration: '2027-03-19' });
    expect(mapOptionTerms({ HOLDING_ID: '9', PUT_OR_CALL: '', WRITTEN_OR_PURCHASED: '', EXPIRATION_DATE: 'N/A' })).toEqual({ option_put_call: null, option_written: null, option_shares_per_contract: null, option_exercise_price: null, option_currency: null, option_expiration: null });
  });
});

describe('the profile build stores the two readings, and the placement reads them only through the settings', () => {
  it('the option reading counts the latest report\'s equity options and the written calls\' cover of its net assets', () => {
    const sql = optionReadingSql();
    expect(sql).toMatch(/asset_cat = 'DE'/); expect(sql).toMatch(/option_put_call/); expect(sql).toMatch(/units = 'NC'/);
    expect(sql).toMatch(/currency = 'USD'/); expect(sql).toMatch(/option_currency/); expect(sql).toMatch(/balance < 0/); expect(sql).toMatch(/balance > 0/);
    expect(sql).toMatch(/AS unplain/); expect(sql).toMatch(/COUNT\(DISTINCT exp\)/); expect(sql).toMatch(/AS pp_notional/); expect(sql).toMatch(/AS wc_min_px/); expect(sql).toMatch(/AS pp_max_px/);
    expect(sql).toMatch(/pct_value/); expect(sql).not.toMatch(/series_net_assets/);
  });
  it('factsOfRow reads the new columns', () => {
    const f = factsOfRow({ series_id: 'S', name: 'x', equity_pct: 50, us_equity_pct: 40, foreign_equity_pct: 10, full_mix: { equityPct: 1 }, option_reading: { writtenCalls: 2 } } as unknown as FundRow);
    expect(f).toMatchObject({ usEquityPct: 40, foreignEquityPct: 10, fullMix: { equityPct: 1 }, options: { writtenCalls: 2 } });
  });
});

describe('more cases', () => {
  const full = (o: Partial<FullMix>): FullMix => ({ equityPct: 0, bondPct: 0, cashPct: 0, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, foreignPctByCurrency: 0, usEquityPct: 0, foreignEquityPct: 0, lookThroughPct: 100, leiPct: 0, mmfPct: 0, altFundsPct: 0, ...o });
  const SPLIT = { alternativesSplit: true, optionFundsByHoldings: true };

  it('a bond portfolio of a series by name that holds no stocks is not a target-date fund (AST Bond Portfolio 2031: 0% stocks, 98% bonds)', () => {
    const f = fund({ name: 'Acme Bond Portfolio 2031', mix: mix({ equityPct: 0, bondPct: 98, cashPct: 1 }), avgYearsToMaturity: 5, durationYears: 4.5, targetDateSeries: { vintage: 2031, series: 'Acme Bond Portfolio', marked: 2 } });
    const off = assignPeerGroup(f, p);
    expect(assignPeerGroup(f, on({ targetDateSeriesByName: true }))).toEqual(off);
    expect(off.code).not.toMatch(/^TDF_/);
    expect(assignPeerGroup(fund({ name: 'Acme Lifetime 2070 Fund', mix: mix({ equityPct: 30, bondPct: 0, cashPct: 2, fundOfFundsPct: 68 }), targetDateSeries: { vintage: 2070, series: 'Acme Lifetime Fund', marked: 3 } }), on({ targetDateSeriesByName: true })).code).not.toMatch(/^TDF_/);
  });

  it('a written-call cover over the 150% line, or none (terms not plain), places nothing', () => {
    const r = (o: Record<string, unknown>) => ({ writtenCalls: 2, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 100, unplainOptions: 0, purchasedPutCoverPct: 0, expirations: 2, strikes: 2, lowestWrittenCallStrike: 160, highestPurchasedPutStrike: null, ...o });
    for (const cover of [647, 451, 17836, 175.1]) expect(optionStrategy(fund({ options: r({ writtenCallCoverPct: cover }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ options: r({ writtenCallCoverPct: null, unplainOptions: 3 }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ options: r({ writtenCallCoverPct: 150 }) }), on(SPLIT))?.code).toBe('ALT_DERIVATIVE_INCOME');
    expect(optionStrategy(fund({ options: r({ writtenCallCoverPct: -1071 }) }), on(SPLIT))).toBeNull();
  });

  it('the buffer rule asks for a defined-outcome pattern: a box spread, an option-trading fund and a target-income fund are not one', () => {
    const r = (o: Record<string, unknown>) => ({ writtenCalls: 1, purchasedPuts: 1, writtenPuts: 1, purchasedCalls: 1, writtenCallCoverPct: 104, unplainOptions: 0, purchasedPutCoverPct: 98, expirations: 1, strikes: 4, lowestWrittenCallStrike: 6900, highestPurchasedPutStrike: 6000, ...o });
    const cash = mix({ equityPct: 0, bondPct: 0, cashPct: 100 });
    expect(optionStrategy(fund({ mix: cash, options: r({}) }), on(SPLIT))?.code).toBe('ALT_DEFINED_OUTCOME');
    expect(optionStrategy(fund({ mix: cash, options: r({ lowestWrittenCallStrike: 7000, highestPurchasedPutStrike: 10010.01, strikes: 5 }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ mix: cash, options: r({ strikes: 2, lowestWrittenCallStrike: 10010.01, highestPurchasedPutStrike: 10.01 }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ mix: cash, options: r({ unplainOptions: 4, writtenCallCoverPct: null, purchasedPutCoverPct: null }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ mix: cash, options: r({ expirations: 9 }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ mix: cash, options: r({ purchasedPutCoverPct: 713 }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ mix: cash, options: r({ purchasedPutCoverPct: 30 }) }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ mix: cash, options: { writtenCalls: 1, purchasedPuts: 1, writtenPuts: 1, purchasedCalls: 1, writtenCallCoverPct: 104 } }), on(SPLIT))).toBeNull();
  });

  it('the completed look-through moves a fund only into groups it reads completely; a feeder whose own holdings give no group keeps the one read through it; a fund of funds placed by sub-group readings only its own holdings give stays where they leave it', () => {
    const LT = { lookThroughComplete: true };
    const feeder = fund({ name: 'Acme Floating-Rate Fund', mix: mix({ equityPct: 0, bondPct: 0, cashPct: 0, fundOfFundsPct: 100 }), fullMix: full({ equityPct: 2, bondPct: 94, cashPct: 4, leiPct: 100 }) });
    expect(assignPeerGroup(feeder, p).code).toBe('OTHER');
    expect(assignPeerGroup(feeder, on(LT)).code).toBe('BOND_CORE');
    expect(assignPeerGroup({ ...feeder, highYieldHint: true }, on(LT)).code).toBe('BOND_HIGH_YIELD');
    for (const fullMix of [{ ...feeder.fullMix!, settled: false }, full({ equityPct: 2, bondPct: 60, cashPct: 4, leiPct: 66 })]) expect(assignPeerGroup({ ...feeder, fullMix }, on(LT))).toEqual(assignPeerGroup(feeder, p));
    const fh = fund({ name: 'Acme Floating Rate Strategic Income Fund', mix: mix({ equityPct: 0, bondPct: 24, cashPct: 1, fundOfFundsPct: 62 }), govtPct: 100, durationYears: 4.9, fullMix: full({ bondPct: 82, cashPct: 6, leiPct: 62 }) });
    expect(assignPeerGroup(fh, on(LT))).toEqual(assignPeerGroup(fh, p));
    const life = fund({ name: 'Acme Lifestyle Aggressive Portfolio', mix: mix({ equityPct: 42, bondPct: 1, cashPct: 1, fundOfFundsPct: 43 }), sizePercentile: 100, styleScore: -0.09, fullMix: full({ equityPct: 61, bondPct: 4, cashPct: 1, usEquityPct: 43, foreignEquityPct: 18, lookThroughPct: 68, leiPct: 25 }) });
    expect(assignPeerGroup(life, p).code).toBe('OTHER');
    expect(assignPeerGroup(life, on(LT))).toEqual(assignPeerGroup(life, p));
    const mod = fund({ name: 'Acme Moderate Portfolio', mix: mix({ equityPct: 30, bondPct: 0, cashPct: 2, fundOfFundsPct: 98 }), fullMix: full({ equityPct: 58, bondPct: 38, cashPct: 4, usPct: 80, foreignPct: 20, lookThroughPct: 98 }) });
    expect(assignPeerGroup(mod, on(LT)).code).toBe('ALLOC_BALANCED');
  });

  it('only held funds of the strategies the published multistrategy definition counts, by their own names; two or more kinds', () => {
    expect(altStrategyKind('Acme Global Macro Fund')).toBe('ALT_MACRO');
    expect(altStrategyKind('Acme Managed Futures Strategy Fund')).toBe('ALT_SYSTEMATIC_TREND');
    expect(altStrategyKind('Acme Merger Arbitrage Fund')).toBe('ALT_EVENT_DRIVEN');
    for (const n of ['Acme S&P 500 Covered Call ETF', 'Acme U.S. Equity Buffer ETF - March', 'Acme UltraPro QQQ', 'Acme Long/Short Equity Fund', 'Acme Emerging and Frontier Countries Equity Portfolio', null]) expect(altStrategyKind(n)).toBeNull();
    expect(linkOf({ holder: 'H', v: '10', under: 'U', how: 'match', mmf: false, alt_group: true, under_name: 'Acme Global Macro Fund' })).toEqual({ holder: 'H', v: 10, under: 'U', how: 'match', mmf: false, altKind: 'ALT_MACRO', heldName: 'Acme Global Macro Fund', filed: null });
    expect(linkOf({ holder: 'H', v: 10, under: 'U', how: 'lei', mmf: false, alt_group: true, under_name: 'Acme Covered Call ETF' }).altKind).toBeNull();
    expect(linkOf({ holder: 'H', v: 10, under: 'U', how: 'lei', mmf: false, alt_group: false, under_name: 'Acme Global Macro Fund' }).altKind).toBeNull();
    expect(lookThroughLinksSql()).toMatch(/u\.name AS under_name/);
    expect(lookThroughLinksSql()).toMatch(/x\.issuer_name, x\.issuer_title/);
    const d = (o: Record<string, unknown>) => ({ longValue: 100, eq: 0, bd: 0, cash: 0, oth: 0, fof: 0, us: 0, fgn: 0, em: 0, fgnCcy: null as number | null, usEq: 0, fgnEq: 0, ...o });
    const { mixes } = completeLookThrough(new Map([['TOP', d({ fof: 100 })], ['A', d({ cash: 100 })], ['B', d({ cash: 100 })]]), [
      { holder: 'TOP', v: 40, under: 'A', how: 'match', mmf: false, altKind: 'ALT_MACRO' },
      { holder: 'TOP', v: 30, under: 'B', how: 'match', mmf: false, altKind: null },
    ]);
    expect(mixes.get('TOP')).toMatchObject({ altFundsPct: 40, altKinds: ['ALT_MACRO'] });
    const B = { alternativesBoundary: true };
    const one = fund({ name: 'Acme Balanced Income ETF', mix: mix({ equityPct: 61, bondPct: 37, cashPct: 2, fundOfFundsPct: 100 }), fullMix: full({ equityPct: 61, bondPct: 37, cashPct: 2, altFundsPct: 66, altKinds: ['ALT_MACRO'] }) });
    expect(assignPeerGroup(one, on(B))).toEqual(assignPeerGroup(one, p));
    const none = fund({ name: 'Acme Emerging and Frontier Countries Equity Fund', mix: mix({ equityPct: 96, cashPct: 3, emergingPct: 90, usPct: 1, foreignPct: 99 }), fullMix: full({ equityPct: 96, cashPct: 3, altFundsPct: 100, altKinds: [] }) });
    expect(assignPeerGroup(none, on(B))).toEqual(assignPeerGroup(none, p));
    const at = fund({ name: 'Acme Diversifiers Fund', mix: mix({ equityPct: 25, bondPct: 15, cashPct: 3, fundOfFundsPct: 55 }), fullMix: full({ equityPct: 25, bondPct: 36, cashPct: 4, altFundsPct: 30.4, altKinds: ['ALT_MACRO', 'ALT_MULTISTRATEGY'] }) });
    expect(assignPeerGroup(at, on(B)).reason).toMatch(/^30\.4% of its holdings are alternative funds/);
  });

  it('a held money market fund counts as cash for the allocation bands only: it trips neither the cash rule nor the equity-derivatives-against-cash rule (Simplify Treasury futures ETFs; ProShares Inflation Expectations)', () => {
    const LT = { lookThroughComplete: true };
    const tua = fund({ name: 'Acme Short Term Treasury Futures Strategy ETF', mix: mix({ equityPct: 0, bondPct: 13, cashPct: 1, fundOfFundsPct: 86 }), fullMix: full({ bondPct: 13, cashPct: 87, mmfPct: 86 }) });
    expect(factsForPlacement(tua, on(LT)).mmfCashPct).toBe(86);
    expect(assignPeerGroup(tua, on(LT)).code).not.toBe('CASH');
    const rinf = fund({ name: 'Acme Inflation Expectations ETF', mix: mix({ equityPct: 0, bondPct: 0, cashPct: 20, fundOfFundsPct: 80 }), equityDerivCount: 3, fullMix: full({ cashPct: 100, mmfPct: 80 }) });
    const d = assignPeerGroup(rinf, on(LT));
    expect(d.reason).not.toMatch(/equity derivative positions held against/);
    expect(d.code).toBe(assignPeerGroup(rinf, p).code);
  });

  it('the stocks band never sends a fund to the multi-sector bonds (a fund 53% in stocks, 0% bonds, its three-year average 0.0%)', () => {
    const f = fund({ name: 'Acme Stacked Balanced Allocation Fund', mix: mix({ equityPct: 53, bondPct: 0, cashPct: 47 }), longerTerm: { sizePercentile: null, styleScore: null, styleReports: null, equityShare: 0, foreignPct: 0, mixReports: 9 } });
    const d = assignPeerGroup(f, on({ allocationMultiAssetBand: true }));
    expect(d.code).not.toBe('BOND_MULTISECTOR');
    expect(d).toEqual(assignPeerGroup(f, p));
    const noAvg = fund({ name: 'Acme Stacked Balanced Allocation Fund', mix: mix({ equityPct: 53, bondPct: 0, cashPct: 47 }) });
    expect(assignPeerGroup(noAvg, on({ allocationMultiAssetBand: true }))).toEqual(assignPeerGroup(noAvg, p));
    expect(p.allocationMultiAssetMinBondPct).toBe(5);
  });

  it('the stocks band takes only a fund whose stocks, bonds and cash are 90% or more of its holdings', () => {
    const half = fund({ name: 'Acme Balanced Allocation Portfolio', mix: mix({ equityPct: 36, bondPct: 14.6, cashPct: 0.4, fundOfFundsPct: 49 }) });
    expect(assignPeerGroup(half, on({ allocationMultiAssetBand: true }))).toEqual(assignPeerGroup(half, p));
    const most = fund({ name: 'Acme Moderate Growth Allocation Fund', mix: mix({ equityPct: 76, bondPct: 9, cashPct: 1, otherPct: 14 }) });
    expect(assignPeerGroup(most, on({ allocationMultiAssetBand: true }))).toEqual(assignPeerGroup(most, p));
    const done = { ...half, fullMix: full({ equityPct: 63, bondPct: 34, cashPct: 1, lookThroughPct: 97 }) };
    expect(assignPeerGroup(done, on({ allocationMultiAssetBand: true, lookThroughComplete: true })).code).toBe('ALLOC_BALANCED');
  });

  it('the bond way out only for a fund whose own name gives an absolute-return or long-short mandate of bonds (IVOL, IRVH, LTTI stay)', () => {
    const B = { alternativesBoundary: true };
    for (const [name, m] of [['Acme Interest Rate Volatility and Inflation Hedge ETF', mix({ equityPct: 0, bondPct: 100, cashPct: 0 })], ['FT Vest 20+ Year Treasury & Target Income ETF', mix({ equityPct: 0, bondPct: 49, cashPct: 51 })], ['Acme Arbitrage Bond Fund', mix({ equityPct: 0, bondPct: 90, cashPct: 10 })]] as const)
      expect(assignPeerGroup(fund({ name, mix: m }), on(B)).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(fund({ name: 'Acme Absolute Return Fixed Income Fund', mix: mix({ equityPct: 0, bondPct: 90, cashPct: 10 }) }), on(B)).code).toBe('BOND_MULTISECTOR');
  });

  it('"Capital Allocation" is an allocation family; "Equity ETF Allocation" is a stock fund\'s allocation', () => {
    expect(multiAssetNamed(fund({ name: 'Acme Capital Allocation Aggressive Portfolio' }))).toEqual({ word: 'Allocation', where: 'name' });
    expect(multiAssetNamed(fund({ name: 'Acme Equity ETF Allocation Fund' }))).toBeNull();
    expect(multiAssetNamed(fund({ name: 'Acme Capital Allocators Fund' }))).toBeNull();
  });


  it('the over 85% band\'s sentence is true when the fund goes to the global allocation funds', () => {
    const f = fund({ name: 'Acme Global Allocation Fund', mix: mix({ equityPct: 91, bondPct: 5, cashPct: 4, usPct: 50, foreignPct: 50 }) });
    const d = assignPeerGroup(f, on({ allocationMultiAssetBand: true }));
    expect(d.code).toBe('ALLOC_GLOBAL');
    expect(d.reason).toMatch(/: placed with the allocation funds by its stock and foreign shares, the over 85% band open to it$/);
  });

});

describe('more cases', () => {
  const full = (o: Partial<FullMix>): FullMix => ({ equityPct: 0, bondPct: 0, cashPct: 0, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, foreignPctByCurrency: 0, usEquityPct: 0, foreignEquityPct: 0, lookThroughPct: 100, leiPct: 0, mmfPct: 0, altFundsPct: 0, ...o });
  const SPLIT = { alternativesSplit: true, optionFundsByHoldings: true };


  it('the completed look-through moves a fund into a group by its completed shares only where they read 90% or more of its holdings', () => {
    const LT = { lookThroughComplete: true };
    const part = fund({ name: 'Acme VIP Conservative Allocation Fund', mix: mix({ equityPct: 10, bondPct: 8, cashPct: 2, fundOfFundsPct: 70 }), fullMix: full({ equityPct: 39, bondPct: 33, cashPct: 4, lookThroughPct: 70 }) });
    expect(assignPeerGroup(part, p).code).toBe('OTHER');
    expect(assignPeerGroup(part, on(LT))).toEqual(assignPeerGroup(part, p));
    const whole = { ...part, fullMix: full({ equityPct: 39, bondPct: 52, cashPct: 4, lookThroughPct: 95 }) };
    expect(assignPeerGroup(whole, on(LT)).code).toBe('ALLOC_MODERATE');
  });

  it('with the completed look-through on, a fund read 10% or more through other funds (money market funds aside) is banded by its completed shares, not by a three-year average of its own holdings', () => {
    const lt = { sizePercentile: null, styleScore: null, styleReports: null, equityShare: 88.9, foreignPct: 30, mixReports: 12 };
    const f = fund({ name: 'Acme Spectrum Moderate Growth Allocation Fund', mix: mix({ equityPct: 76, bondPct: 9, cashPct: 1, fundOfFundsPct: 6, usPct: 70, foreignPct: 30 }), longerTerm: lt,
      fullMix: full({ equityPct: 83, bondPct: 13, cashPct: 2, lookThroughPct: 18, usPct: 70, foreignPct: 30 }) });
    const both = on({ lookThroughComplete: true, allocationMultiAssetBand: true });
    const dd = assignPeerGroup(f, both);
    expect(dd.code).toBe('ALLOC_GROWTH');
    expect(dd.reason).toMatch(/stocks are 84\.7% of stocks, bonds and cash/);
    expect(assignPeerGroup({ ...f, fullMix: full({ equityPct: 83, bondPct: 13, cashPct: 2, lookThroughPct: 5, usPct: 70, foreignPct: 30 }) }, both).code).toBe('ALLOC_AGGRESSIVE');
  });


  it('the puts\' cover line in the public gap: the Pacer Swan SOS Flex series (146% to 160%) all in, the dual-directional buffers (497% and over) out', () => {
    const r = (o: Record<string, unknown>) => ({ writtenCalls: 1, purchasedPuts: 1, writtenPuts: 1, purchasedCalls: 1, writtenCallCoverPct: 104, unplainOptions: 0, purchasedPutCoverPct: 98, expirations: 1, strikes: 4, lowestWrittenCallStrike: 6900, highestPurchasedPutStrike: 6000, ...o });
    const cash = mix({ equityPct: 0, bondPct: 0, cashPct: 100 });
    for (const c of [145.9, 150, 159.9]) expect(optionStrategy(fund({ mix: cash, options: r({ purchasedPutCoverPct: c }) }), on(SPLIT))?.code).toBe('ALT_DEFINED_OUTCOME');
    expect(optionStrategy(fund({ mix: cash, options: r({ purchasedPutCoverPct: 497.5 }) }), on(SPLIT))).toBeNull();
  });

  it('the income rule reads only a reading that says how many options\' terms are not plain', () => {
    expect(optionStrategy(fund({ options: { writtenCalls: 40, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 96 } }), on(SPLIT))).toBeNull();
    expect(optionStrategy(fund({ options: { writtenCalls: 40, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 96, unplainOptions: 0 } }), on(SPLIT))?.code).toBe('ALT_DERIVATIVE_INCOME');
  });

  it('a fund over the line in multistrategy funds alone: the sentence names one kind, a multistrategy fund being itself of two or more strategies', () => {
    const one = fund({ name: 'Acme Diversifiers Fund', mix: mix({ equityPct: 25, bondPct: 15, cashPct: 3, fundOfFundsPct: 55 }), fullMix: full({ equityPct: 25, bondPct: 36, cashPct: 4, altFundsPct: 35, altKinds: ['ALT_MULTISTRATEGY'] }) });
    expect(assignPeerGroup(one, on({ alternativesBoundary: true })).reason).toBe('35% of its holdings are in multistrategy funds by their own names, each of two or more alternative strategies, over the 30% in alternative strategies a multistrategy fund holds: an alternative fund');
    expect(assignPeerGroup(one, on({ alternativesBoundary: true, alternativesSplit: true })).reason).toMatch(/; multistrategy, by its holdings: multistrategy funds held$/);
  });
});
