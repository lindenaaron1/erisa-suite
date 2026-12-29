import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import {
  NOT_TARGET_DATE, PEER_GROUPS, RETIRED_GROUPS, alphaBenchmarkCode, assignPeerGroup, bondGroup, bondMaturityNamed, consolidateGroups, corePlusNamed,
  internationalGroup, isInternationalGroup, parentGroup, parseVintage, peerGroupForIndexName, regionByHoldings, smallMidNamed, styleBucketFromScore,
  styleCentreFor, styleNamed, type AssetMix, type FundFacts,
} from '../src/engine/classify.js';
import { indexProxyFor } from '../src/engine/index-proxies.js';
import { styleConsistency, withinStyle, type StylePoint, type StyleRule } from '../src/engine/style-consistency.js';
import { indexKindOfGroup, indexLimitKindOfGroup } from '../src/plans/screen-job.js';

const s = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix>): AssetMix => ({ equityPct: 0, bondPct: 0, cashPct: 0, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const fund = (o: Partial<FundFacts>): FundFacts => ({ ...base, ...o });
const place = (o: Partial<FundFacts>) => assignPeerGroup(fund(o), s);
const intlMix = (o: Partial<AssetMix> = {}) => mix({ equityPct: 97, cashPct: 3, usPct: 4, foreignPct: 96, emergingPct: 8, ...o });
const bondMix = (o: Partial<AssetMix> = {}) => mix({ bondPct: 95, cashPct: 5, ...o });
const usMix = (o: Partial<AssetMix> = {}) => mix({ equityPct: 97, cashPct: 3, usPct: 95, foreignPct: 5, ...o });
const measured = (size: number, tilt: number | null = null): Partial<FundFacts> => ({ intlSizePercentile: size, intlSizeCoveragePct: 85, ...(tilt === null ? {} : { intlStyleTilt: tilt, intlStyleCoveragePct: 80 }) });

const INTL_GROUPS = ['INTL_LARGE_VALUE', 'INTL_LARGE_BLEND', 'INTL_LARGE_GROWTH', 'INTL_SMALL_MID_VALUE', 'INTL_SMALL_MID_BLEND', 'INTL_SMALL_MID_GROWTH', 'INTL_REGION'];
const codes = PEER_GROUPS.map((g) => g.code);
const group = (code: string) => PEER_GROUPS.find((g) => g.code === code)!;

describe('the settings the rules read', () => {
  it('carries the lines', () => {
    expect(s).toMatchObject({
      valueGrowthNeutralBand: 0.05, styleBlendCentres: { large: 0, mid: -0.12, small: -0.03 },
      intlMinCoveragePct: 40, intlStyleNeutralBand: 0.2, intlStyleNameTolerance: 0.1, countryMinPct: 70, regionMinPct: 90,
      bondGovernmentMinPct: 85, bondCorporateMinPct: 65, bondCorePlusMinPct: 8, bondDurationShortMax: 3.5, bondDurationLongMin: 7,
      allocationGlobalMinForeignPct: 40, allocationGlobalNamedMinForeignPct: 25,
    });
    expect(s.sizeCutoffsPct[0]).toBe(70);
  });
});

describe('1. international stock groups, by company size and then style', () => {
  it('lists the seven groups and retires developed markets and all markets', () => {
    expect(RETIRED_GROUPS).toEqual(['INTL_DEVELOPED', 'INTL_ALL', 'BOND_MUNI']);
    for (const g of INTL_GROUPS) { expect(codes, g).toContain(g); expect(group(g).assetClass, g).toBe('equity'); expect(isInternationalGroup(g), g).toBe(true); }
    for (const g of RETIRED_GROUPS) expect(codes, g).not.toContain(g);
    for (const g of ['EMERGING', 'GLOBAL', 'US_LARGE_BLEND', 'BOND_INTL', null, undefined]) expect(isInternationalGroup(g), String(g)).toBe(false);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('reads an international index as the marker INTL, to be refined by the fund itself', () => {
    for (const index of ['MSCI EAFE Index (Net)', 'MSCI ACWI ex USA Index', 'FTSE Global All Cap ex US Index', 'FTSE Developed All Cap ex US Index', 'MSCI World ex USA Index', 'MSCI EAFE Value Index', 'MSCI EAFE Small Cap Index', 'MSCI ACWI ex USA Growth Index', 'S&P Developed Ex-U.S. BMI'])
      expect(peerGroupForIndexName(index), index).toBe('INTL');
    expect(codes).not.toContain('INTL');
  });
  it('reads a single developed country or region as INTL_REGION and an emerging country as EMERGING', () => {
    for (const index of ['MSCI Japan Index', 'MSCI Europe Index', 'MSCI Europe US Dollar Hedged Index', 'MSCI Pacific Index', 'MSCI United Kingdom Index', 'MSCI Canada Index', 'S&P Europe 350 Index', 'FTSE Developed Europe All Cap Index', 'FTSE Developed Asia Pacific All Cap Index'])
      expect(peerGroupForIndexName(index), index).toBe('INTL_REGION');
    for (const index of ['MSCI China Index', 'MSCI India Index', 'MSCI Emerging Markets Index', 'FTSE Emerging Markets All Cap China A Inclusion Index'])
      expect(peerGroupForIndexName(index), index).toBe('EMERGING');
  });
  it('reads the MSCI EAFE index with its name spelled out as INTL, not as a single region', () => {
    for (const n of ['MSCI Europe, Australasia and Far East Index', 'MSCI Europe, Australasia, Far East (EAFE) Index', 'MSCI EAFE + Canada Index']) expect(peerGroupForIndexName(n), n).toBe('INTL');
  });

  it('Fidelity International Value Fund: large companies by the measure, value by its name and by its holdings', () => {
    const d = place({ name: 'Fidelity International Value Fund', mix: intlMix(), intlSizePercentile: 37, intlSizeCoveragePct: 88, intlStyleTilt: -0.38, intlStyleCoveragePct: 82 });
    expect(d).toMatchObject({ code: 'INTL_LARGE_VALUE', rule: 'holdings' });
    expect(d.reason).toContain('size percentile 37');
    expect(d.reason).toContain('value by its own name or index, style tilt -0.38');
  });
  it('EUPAC Fund: no style word in the name, growth by the tilt of its holdings', () => {
    const facts = { name: 'EUPAC Fund', mix: intlMix({ emergingPct: 22 }), intlSizePercentile: 40, intlSizeCoveragePct: 90, intlStyleTilt: 0.22, intlStyleCoveragePct: 79 };
    expect(place(facts)).toMatchObject({ code: 'INTL_LARGE_GROWTH', rule: 'holdings' });
    const d = place({ ...facts, narrowIndex: 'MSCI ACWI ex USA Index' });
    expect(d).toMatchObject({ code: 'INTL_LARGE_GROWTH', rule: 'narrow-index' });
    expect(d.reason).toContain('style tilt 0.22');
    expect(internationalGroup(fund(facts), s).code).toBe('INTL_LARGE_GROWTH');
  });
  it('Avantis International Small Cap Value Fund: small and mid-size by the measure, value by its name alone', () => {
    const facts = { name: 'Avantis International Small Cap Value Fund', mix: intlMix(), intlSizePercentile: 92, intlSizeCoveragePct: 71 };
    expect(place(facts)).toMatchObject({ code: 'INTL_SMALL_MID_VALUE', rule: 'holdings' });
    expect(place({ ...facts, intlStyleTilt: 0.5, intlStyleCoveragePct: 60 }).code).toBe('INTL_SMALL_MID_VALUE');
  });
  it('Schwab Fundamental International Small Equity Index Fund: an index fund placed small and mid-size by the measure, blend with no style word', () => {
    const d = place({ name: 'Schwab Fundamental International Small Equity Index Fund', isIndex: true, indexTracked: 'RAFI Fundamental High Liquidity Developed ex US Small Index', mix: intlMix({ emergingPct: 2 }), intlSizePercentile: 91, intlSizeCoveragePct: 64 });
    expect(d).toMatchObject({ code: 'INTL_SMALL_MID_BLEND', rule: 'index' });
    expect(d.reason).toContain('small or mid-size companies by its index');
    expect(d.reason).toContain('no style in its name or index');
  });
  it('Vanguard Total International Stock Index Fund: large blend, for all that its index says "all cap"', () => {
    const d = place({ name: 'Vanguard Total International Stock Index Fund', isIndex: true, indexTracked: 'FTSE Global All Cap ex US Index', mix: intlMix({ emergingPct: 26 }), intlSizePercentile: 49, intlSizeCoveragePct: 93, intlStyleTilt: -0.03, intlStyleCoveragePct: 85 });
    expect(d).toMatchObject({ code: 'INTL_LARGE_BLEND', rule: 'index' });
    expect(d.reason).toContain('Index fund tracking "FTSE Global All Cap ex US Index"');
  });
  it('a Japan fund: one country with 97% of the stocks is a single country fund, whatever its size and style', () => {
    const d = place({ name: 'Fidelity Japan Fund', mix: intlMix({ usPct: 1, foreignPct: 99, emergingPct: 0 }), topCountry: 'JP', topCountryPct: 97, asiaPacificPct: 99, ...measured(44, 0.3) });
    expect(d).toMatchObject({ code: 'INTL_REGION', rule: 'holdings' });
    expect(d.reason).toContain('97% of stock holdings in one country (JP)');
    expect(place({ name: 'iShares MSCI Japan ETF', isIndex: true, indexTracked: 'MSCI Japan Index', mix: intlMix({ emergingPct: 0 }) })).toMatchObject({ code: 'INTL_REGION', rule: 'index' });
  });
  it('a value-named fund whose tilt is +0.4 is growth by its holdings, and the reason says the name was overruled', () => {
    const d = place({ name: 'Acme International Value Fund', mix: intlMix(), ...measured(30, 0.4) });
    expect(d.code).toBe('INTL_LARGE_GROWTH');
    expect(d.reason).toContain('its name says value, which the holdings contradict');
    expect(place({ name: 'Acme International Growth Fund', mix: intlMix(), ...measured(30, -0.4) }).code).toBe('INTL_LARGE_VALUE');
  });

  it('size: the fund\'s own index when it names small or mid-size companies, else the measure, else the name', () => {
    const at = (o: Partial<FundFacts>, ownIndex: string | null = null) => internationalGroup(fund({ name: 'Acme Overseas Fund', ...o }), s, ownIndex).code;
    expect(at(measured(30), 'MSCI EAFE Small Cap Index')).toBe('INTL_SMALL_MID_BLEND');
    expect(at(measured(70))).toBe('INTL_LARGE_BLEND');
    expect(at(measured(70.1))).toBe('INTL_SMALL_MID_BLEND');
    expect(at({ intlSizePercentile: 95, intlSizeCoveragePct: 39 })).toBe('INTL_LARGE_BLEND');
    expect(at({ intlSizePercentile: 95, intlSizeCoveragePct: 40 })).toBe('INTL_SMALL_MID_BLEND');
    expect(at({ name: 'Acme International Small Cap Fund' })).toBe('INTL_SMALL_MID_BLEND');
    expect(at({ name: 'Acme International Small Cap Fund', ...measured(30) })).toBe('INTL_LARGE_BLEND');
    expect(at({})).toBe('INTL_LARGE_BLEND');
    for (const t of ['MSCI EAFE Small Cap Index', 'DFA International Small Company Portfolio', 'Acme Smaller Companies Fund', 'Acme SMID Fund', 'Acme International Mid Cap Fund', 'Acme Mid-Cap Fund', 'Acme Micro Cap Fund', 'Acme Small-Mid Fund']) expect(smallMidNamed(t), t).toBe(true);
    for (const t of ['Vanguard Total International Stock Index Fund', 'FTSE Global All Cap ex US Index', null]) expect(smallMidNamed(t), String(t)).toBe(false);
    expect(smallMidNamed(null, 'Plain Fund', 'S&P Developed ex-U.S. Small Cap Index')).toBe(true);
  });
  it('style of a large-company fund: its name unless the tilt contradicts it by more than 0.10, else the tilt against 0.20', () => {
    const at = (name: string, tilt: number | null, cov = 80) => internationalGroup(fund({ name, intlSizePercentile: 30, intlSizeCoveragePct: 85, intlStyleTilt: tilt, intlStyleCoveragePct: cov }), s).code;
    expect(at('Acme International Value Fund', 0.1)).toBe('INTL_LARGE_VALUE');
    expect(at('Acme International Value Fund', 0.15)).toBe('INTL_LARGE_BLEND');
    expect(at('Acme International Value Fund', 0.4)).toBe('INTL_LARGE_GROWTH');
    expect(at('Acme International Growth Fund', -0.1)).toBe('INTL_LARGE_GROWTH');
    expect(at('Acme International Growth Fund', -0.15)).toBe('INTL_LARGE_BLEND');
    expect(at('Acme International Value Fund', null)).toBe('INTL_LARGE_VALUE');
    expect(at('Acme International Value Fund', 0.9, 39)).toBe('INTL_LARGE_VALUE');
    expect(at('Acme Overseas Fund', -0.2)).toBe('INTL_LARGE_BLEND');
    expect(at('Acme Overseas Fund', -0.21)).toBe('INTL_LARGE_VALUE');
    expect(at('Acme Overseas Fund', 0.2)).toBe('INTL_LARGE_BLEND');
    expect(at('Acme Overseas Fund', 0.21)).toBe('INTL_LARGE_GROWTH');
    expect(at('Acme Overseas Fund', 0.9, 39)).toBe('INTL_LARGE_BLEND');
    expect(at('Acme Overseas Fund', null)).toBe('INTL_LARGE_BLEND');
    expect(internationalGroup(fund({ name: 'iShares MSCI EAFE Growth ETF' }), s, 'MSCI EAFE Growth Index').code).toBe('INTL_LARGE_GROWTH');
    expect(internationalGroup(fund({ name: 'Acme Overseas Fund', ...measured(30, 0.05) }), s, 'MSCI EAFE Value Index').code).toBe('INTL_LARGE_VALUE');
  });
  it('small and mid-size company funds take their style from their name or index only', () => {
    const at = (name: string, ownIndex: string | null = null) => internationalGroup(fund({ name, ...measured(92), intlStyleTilt: 0.6, intlStyleCoveragePct: 90 }), s, ownIndex).code;
    expect(at('Acme International Small Company Fund')).toBe('INTL_SMALL_MID_BLEND');
    expect(at('Acme International Small Cap Growth Fund')).toBe('INTL_SMALL_MID_GROWTH');
    expect(at('Acme International Small Cap Value Fund')).toBe('INTL_SMALL_MID_VALUE');
    expect(at('Acme Overseas Fund', 'MSCI EAFE Small Cap Value Index')).toBe('INTL_SMALL_MID_VALUE');
  });
  it('a single country or region by holdings: one country with 70% of the stocks, or 90% in Europe or in Asia and the Pacific', () => {
    expect(regionByHoldings(fund({ topCountry: 'JP', topCountryPct: 70 }), s)).toBe('70% of stock holdings in one country (JP)');
    expect(regionByHoldings(fund({ topCountry: 'JP', topCountryPct: 69.9 }), s)).toBeNull();
    expect(regionByHoldings(fund({ topCountry: 'US', topCountryPct: 95 }), s)).toBeNull();
    expect(regionByHoldings(fund({ topCountry: 'GB', topCountryPct: 31, europePct: 90 }), s)).toBe('90% of stock holdings in Europe');
    expect(regionByHoldings(fund({ topCountry: 'JP', topCountryPct: 60, asiaPacificPct: 94.4 }), s)).toBe('94% of stock holdings in Asia and the Pacific');
    expect(regionByHoldings(fund({ europePct: 89.9, asiaPacificPct: 10 }), s)).toBeNull();
    expect(regionByHoldings(fund({}), s)).toBeNull();
    expect(place({ name: 'Acme Europe Fund', mix: intlMix({ emergingPct: 0 }), topCountry: 'GB', topCountryPct: 28, europePct: 93 })).toMatchObject({ code: 'INTL_REGION', rule: 'holdings' });
    expect(place({ name: 'Acme International Index Fund', isIndex: true, indexTracked: 'MSCI EAFE Index', mix: intlMix({ emergingPct: 0 }), topCountry: 'JP', topCountryPct: 74 })).toMatchObject({ code: 'INTL_REGION', rule: 'index' });
    expect(place({ name: 'Acme Overseas Fund', mix: intlMix({ emergingPct: 0 }), topCountry: 'JP', topCountryPct: 69, europePct: 20, asiaPacificPct: 80 }).code).toBe('INTL_LARGE_BLEND');
  });
  it('emerging markets are still their own group at half the fund', () => {
    expect(place({ name: 'Acme Overseas Fund', mix: intlMix({ emergingPct: 50 }), ...measured(40, 0.3) })).toMatchObject({ code: 'EMERGING', rule: 'holdings' });
    expect(place({ name: 'Acme Overseas Fund', mix: intlMix({ emergingPct: 49 }), ...measured(40, 0.3) }).code).toBe('INTL_LARGE_GROWTH');
    expect(place({ name: 'Acme Overseas Fund', narrowIndex: 'MSCI ACWI ex USA Index', mix: intlMix({ emergingPct: 62 }) }).code).toBe('EMERGING');
    expect(place({ name: 'Acme Emerging Markets Index Fund', isIndex: true, indexTracked: 'MSCI Emerging Markets Index', mix: intlMix({ emergingPct: 88 }) })).toMatchObject({ code: 'EMERGING', rule: 'index' });
  });
  it('an index fund with no index on file is read from its own name, then refined the same way', () => {
    const d = place({ name: 'Fidelity International Index Fund', isIndex: true, mix: intlMix({ emergingPct: 0 }), ...measured(30, 0) });
    expect(d).toMatchObject({ code: 'INTL_LARGE_BLEND', rule: 'index' });
    expect(d.reason).toContain('group read from the fund name');
    expect(place({ name: 'Acme ETF', isIndex: true, broadIndex: 'MSCI ACWI ex USA Index', mix: intlMix() })).toMatchObject({ code: 'INTL_LARGE_BLEND', rule: 'index' });
  });
});

const EN_DASH = String.fromCharCode(0x2013);
const CORPORATE_5_10 = `Bloomberg U.S. 5${EN_DASH}10 Year Corporate Bond Index`;
const CORPORATE_1_5 = `Bloomberg U.S. 1${EN_DASH}5 Year Corporate Bond Index`;

describe('2. bond groups: core, core plus, corporate, government and mortgage-backed', () => {
  it('lists the three new groups and renames the core group', () => {
    expect(group('BOND_CORE').name).toBe('Intermediate core bonds');
    for (const g of ['BOND_CORE_PLUS', 'BOND_CORPORATE', 'BOND_GOVERNMENT']) { expect(codes, g).toContain(g); expect(group(g).assetClass, g).toBe('fixed_income'); }
  });
  it('reads a bond index by its kind, after short and long', () => {
    const cases: Array<[string, string]> = [
      ['Bloomberg U.S. Universal Index', 'BOND_CORE_PLUS'], ['Bloomberg U.S. Universal Bond Index', 'BOND_CORE_PLUS'],
      ['Bloomberg U.S. Aggregate Bond Index', 'BOND_CORE'], ['Bloomberg U.S. Aggregate Float Adjusted Index', 'BOND_CORE'], ['Bloomberg U.S. Government/Credit Index', 'BOND_CORE'], ['Bloomberg U.S. Intermediate Government/Credit Bond Index', 'BOND_CORE'],
      ['Bloomberg U.S. Corporate Bond Index', 'BOND_CORPORATE'], ['Bloomberg U.S. Credit Index', 'BOND_CORPORATE'], ['Bloomberg U.S. Corporate Investment Grade Index', 'BOND_CORPORATE'], ['Bloomberg U.S. Intermediate Corporate Bond Index', 'BOND_CORPORATE'],
      ['Bloomberg U.S. 5-10 Year Corporate Bond Index', 'BOND_CORPORATE'], [CORPORATE_5_10, 'BOND_CORPORATE'],
      ['Bloomberg U.S. Treasury Index', 'BOND_GOVERNMENT'], ['Bloomberg U.S. Government Bond Index', 'BOND_GOVERNMENT'], ['Bloomberg U.S. Agency Index', 'BOND_GOVERNMENT'], ['Bloomberg U.S. Mortgage Backed Securities Index', 'BOND_GOVERNMENT'],
      ['Bloomberg U.S. MBS Float Adjusted Index', 'BOND_GOVERNMENT'], ['Bloomberg GNMA Index', 'BOND_GOVERNMENT'], ['Bloomberg U.S. Treasury 3-10 Year Index', 'BOND_GOVERNMENT'],
      ['Bloomberg U.S. 1-5 Year Corporate Bond Index', 'BOND_SHORT'], [CORPORATE_1_5, 'BOND_SHORT'], ['Bloomberg U.S. 1-5 Year Government/Credit Index', 'BOND_SHORT'], ['Bloomberg U.S. Treasury 1-3 Year Index', 'BOND_SHORT'],
      ['Bloomberg U.S. Long Treasury Index', 'BOND_LONG'], ['Bloomberg U.S. Long Government/Credit Index', 'BOND_LONG'], ['Bloomberg U.S. Long Corporate Bond Index', 'BOND_LONG'], ['Bloomberg U.S. 10+ Year Corporate Bond Index', 'BOND_LONG'],
      ['Bloomberg U.S. TIPS Index', 'BOND_TIPS'], ['Bloomberg Municipal Bond Index', 'BOND_MUNI'], ['Bloomberg U.S. Corporate High Yield Index', 'BOND_HIGH_YIELD'], ['Bloomberg Global Aggregate Index', 'BOND_INTL'],
    ];
    for (const [index, code] of cases) expect(peerGroupForIndexName(index), index).toBe(code);
  });
  it('reads the ICE BofA names by the same kinds', () => {
    const cases: Array<[string, string]> = [
      ['ICE BofA US Broad Market Index', 'BOND_CORE'], ['ICE BofA US Corporate Index', 'BOND_CORPORATE'], ['ICE BofA 5-10 Year US Corporate Index', 'BOND_CORPORATE'],
      ['ICE BofA US Treasury Index', 'BOND_GOVERNMENT'], ['ICE BofA US Treasury & Agency Index', 'BOND_GOVERNMENT'], ['ICE BofA US Agency Index', 'BOND_GOVERNMENT'], ['ICE BofA US Mortgage Backed Securities Index', 'BOND_GOVERNMENT'],
      ['ICE BofA 1-5 Year US Corporate Index', 'BOND_SHORT'], ['ICE BofA 1-3 Year US Treasury Index', 'BOND_SHORT'], ['ICE BofA 10+ Year US Corporate Index', 'BOND_LONG'], ['ICE BofA Long US Treasury Index', 'BOND_LONG'],
      ['ICE BofA US High Yield Index', 'BOND_HIGH_YIELD'], ['ICE BofA US Municipal Securities Index', 'BOND_MUNI'], ['ICE BofA Global Government Index', 'BOND_INTL'],
    ];
    for (const [index, code] of cases) expect(peerGroupForIndexName(index), index).toBe(code);
  });
  it('reads an ICE government and corporate index as core, as it reads the Bloomberg government/credit index', () => {
    expect(peerGroupForIndexName('ICE BofA US Corporate & Government Index')).toBe('BOND_CORE');
    expect(peerGroupForIndexName('ICE BofA US Corporate Index')).toBe('BOND_CORPORATE');
  });

  it('PIMCO Total Return Fund: intermediate by its name, core plus by a fifth of its bonds in the plus sectors', () => {
    const facts = { name: 'PIMCO Total Return Fund', mix: bondMix({ usPct: 86, foreignPct: 14 }), durationYears: 6.3, avgYearsToMaturity: 9.1, govtPct: 52, corpPct: 22, plusSectorPct: 21, highYieldPct: 9 };
    const d = place(facts);
    expect(d).toMatchObject({ code: 'BOND_CORE_PLUS', rule: 'holdings' });
    expect(d.reason).toContain('21% of bonds in the "plus" sectors');
    expect(d.reason).toContain('intermediate by its own name (estimated duration 6.3 years)');
    expect(bondGroup(fund(facts), s).code).toBe('BOND_CORE_PLUS');
    expect(place({ ...facts, narrowIndex: 'Bloomberg U.S. Aggregate Bond Index' })).toMatchObject({ code: 'BOND_CORE_PLUS', rule: 'holdings' });
  });
  it('an aggregate index fund is a core fund by its index, whatever its holdings add up to', () => {
    expect(place({ name: 'Fidelity U.S. Bond Index Fund', isIndex: true, indexTracked: 'Bloomberg U.S. Aggregate Bond Index', mix: bondMix(), durationYears: 6.0, govtPct: 70, corpPct: 25, plusSectorPct: 1 })).toMatchObject({ code: 'BOND_CORE', rule: 'index' });
    expect(place({ name: 'Acme Bond Index Fund', isIndex: true, indexTracked: 'Bloomberg U.S. Aggregate Bond Index', mix: bondMix(), durationYears: 6.0, govtPct: 88 }).code).toBe('BOND_CORE');
  });
  it('index funds on corporate, short corporate and mortgage-backed indexes, with the en dash the filings use', () => {
    expect(place({ name: 'Vanguard Intermediate-Term Corporate Bond Index Fund', isIndex: true, indexTracked: CORPORATE_5_10, mix: bondMix(), durationYears: 6.1, corpPct: 99 })).toMatchObject({ code: 'BOND_CORPORATE', rule: 'index' });
    expect(place({ name: 'Vanguard Short-Term Corporate Bond Index Fund', isIndex: true, indexTracked: CORPORATE_1_5, mix: bondMix(), durationYears: 2.7, corpPct: 99 })).toMatchObject({ code: 'BOND_SHORT', rule: 'index' });
    expect(place({ name: 'Vanguard Mortgage-Backed Securities Index Fund', isIndex: true, indexTracked: 'Bloomberg U.S. MBS Float Adjusted Index', mix: bondMix(), durationYears: 5.9, govtPct: 100 })).toMatchObject({ code: 'BOND_GOVERNMENT', rule: 'index' });
  });
  it('an active fund with 99% government and agency issues is a government and mortgage-backed fund', () => {
    const d = place({ name: 'American Funds Mortgage Fund', mix: bondMix(), durationYears: 5.8, avgYearsToMaturity: 7.4, govtPct: 99, corpPct: 0, plusSectorPct: 0 });
    expect(d).toMatchObject({ code: 'BOND_GOVERNMENT', rule: 'holdings' });
    expect(d.reason).toContain('99% of bonds are government or agency issues');
  });
  it('intermediate funds by holdings: government at 85%, corporate at 65%, core plus by name, index or 8% in the plus sectors, else core', () => {
    const at = (o: Partial<FundFacts>) => bondGroup(fund({ name: 'Acme Income Fund', durationYears: 6.0, ...o }), s).code;
    expect(at({ govtPct: 85, corpPct: 10, plusSectorPct: 0 })).toBe('BOND_GOVERNMENT');
    expect(at({ govtPct: 84.9, corpPct: 10, plusSectorPct: 0 })).toBe('BOND_CORE');
    expect(at({ govtPct: 20, corpPct: 65, plusSectorPct: 3 })).toBe('BOND_CORPORATE');
    expect(at({ govtPct: 20, corpPct: 64.9, plusSectorPct: 3 })).toBe('BOND_CORE');
    expect(at({ govtPct: 10, corpPct: 70, plusSectorPct: 12 })).toBe('BOND_CORPORATE');
    expect(at({ govtPct: 40, corpPct: 30, plusSectorPct: 8 })).toBe('BOND_CORE_PLUS');
    expect(at({ govtPct: 40, corpPct: 30, plusSectorPct: 7.9 })).toBe('BOND_CORE');
    expect(at({ name: 'Allspring Core Plus Bond Fund', govtPct: 45, corpPct: 30, plusSectorPct: 2 })).toBe('BOND_CORE_PLUS');
    expect(at({ narrowIndex: 'Bloomberg U.S. Universal Index', govtPct: 45, corpPct: 30, plusSectorPct: 2 })).toBe('BOND_CORE_PLUS');
    expect(at({})).toBe('BOND_CORE');
    expect(corePlusNamed('Baird Core Plus Bond Fund')).toBe(true);
    expect(corePlusNamed('Western Asset Core-Plus Bond Fund', null)).toBe(true);
    expect(corePlusNamed('Acme Bond Fund', null, 'Bloomberg U.S. Universal Index')).toBe(true);
    expect(corePlusNamed('Baird Aggregate Bond Fund', 'Bloomberg U.S. Aggregate Bond Index', null)).toBe(false);
  });
  it('the maturity range: the fund\'s own name unless the estimate is far outside it, else the duration estimate (short to 3.5 years, long from 7.0)', () => {
    const at = (name: string, durationYears: number | null, o: Partial<FundFacts> = {}) => bondGroup(fund({ name, durationYears, corpPct: 90, ...o }), s).code;
    expect(at('Acme Income Fund', 3.5)).toBe('BOND_SHORT');
    expect(at('Acme Income Fund', 3.6)).toBe('BOND_CORPORATE');
    expect(at('Acme Income Fund', 6.9)).toBe('BOND_CORPORATE');
    expect(at('Acme Income Fund', 7.0)).toBe('BOND_LONG');
    expect(at('Vanguard Short-Term Investment-Grade Fund', 4.2)).toBe('BOND_SHORT');
    expect(at('Vanguard Short-Term Investment-Grade Fund', 8)).toBe('BOND_LONG');
    expect(at('Vanguard Long-Term Treasury Fund', 6.5, { govtPct: 99, corpPct: 0 })).toBe('BOND_LONG');
    expect(at('Vanguard Long-Term Treasury Fund', 3, { govtPct: 99, corpPct: 0 })).toBe('BOND_SHORT');
    expect(at('Vanguard Intermediate-Term Treasury Fund', 7.5, { govtPct: 99, corpPct: 0 })).toBe('BOND_GOVERNMENT');
    expect(at('Vanguard Intermediate-Term Treasury Fund', 10.1, { govtPct: 99, corpPct: 0 })).toBe('BOND_LONG');
    expect(at('Acme Treasury Fund', 2.0, { govtPct: 99, corpPct: 0 })).toBe('BOND_SHORT');
    expect(at('Acme Credit Fund', 12, { corpPct: 95 })).toBe('BOND_LONG');
    expect(at('Acme Treasury Fund', null, { avgYearsToMaturity: 8.5, govtPct: 99, corpPct: 0 })).toBe('BOND_GOVERNMENT');
    expect(at('Acme Treasury Fund', null, { avgYearsToMaturity: 2.1, govtPct: 99, corpPct: 0 })).toBe('BOND_SHORT');
    const named: Array<[string, ReturnType<typeof bondMaturityNamed>]> = [
      ['Vanguard Short-Term Bond Index Fund', 'SHORT'], ['PIMCO Low Duration Fund', 'SHORT'], ['Thornburg Limited Term Income Fund', 'SHORT'], ['Vanguard Ultra-Short-Term Bond Fund', 'SHORT'], ['iShares 1-5 Year Investment Grade Corporate Bond ETF', 'SHORT'],
      ['Vanguard Long-Term Treasury Fund', 'LONG'], ['iShares 20+ Year Treasury Bond ETF', 'LONG'], ['PIMCO Extended Duration Fund', 'LONG'],
      ['PIMCO Total Return Fund', 'INTERMEDIATE'], ['Baird Core Plus Bond Fund', 'INTERMEDIATE'], ['Baird Aggregate Bond Fund', 'INTERMEDIATE'], ['Vanguard Intermediate-Term Treasury Fund', 'INTERMEDIATE'], ['iShares 7-10 Year Treasury Bond ETF', 'INTERMEDIATE'],
      ['Dodge & Cox Income Fund', null],
    ];
    for (const [name, range] of named) expect(bondMaturityNamed(name), name).toBe(range);
    expect(bondMaturityNamed(null)).toBeNull();
  });
  it('an active fund whose report names an aggregate or universal index is an intermediate fund, then placed by its holdings', () => {
    const facts = { name: 'Acme Bond Fund', narrowIndex: 'Bloomberg U.S. Aggregate Bond Index', mix: bondMix(), durationYears: 6.0, govtPct: 50, corpPct: 30, plusSectorPct: 2 };
    const core = place(facts);
    expect(core).toMatchObject({ code: 'BOND_CORE', rule: 'holdings' });
    expect(core.reason).toContain('intermediate by its own index');
    expect(place({ ...facts, govtPct: 90, corpPct: 3, plusSectorPct: 0 }).code).toBe('BOND_GOVERNMENT');
    expect(place({ ...facts, govtPct: 15, corpPct: 72 }).code).toBe('BOND_CORPORATE');
    expect(place({ ...facts, plusSectorPct: 14 }).code).toBe('BOND_CORE_PLUS');
    expect(place({ ...facts, narrowIndex: 'Bloomberg U.S. Universal Index' })).toMatchObject({ code: 'BOND_CORE_PLUS', rule: 'holdings' });
    expect(place({ ...facts, durationYears: 2.6 }).code).toBe('BOND_CORE');
    expect(place({ ...facts, durationYears: 2.0 }).code).toBe('BOND_SHORT');
    expect(place({ ...facts, durationYears: 11 }).code).toBe('BOND_LONG');
    expect(place({ ...facts, narrowIndex: 'Bloomberg U.S. Corporate Bond Index' })).toMatchObject({ code: 'BOND_CORPORATE', rule: 'narrow-index' });
    expect(place({ ...facts, narrowIndex: 'Bloomberg U.S. Treasury Index' })).toMatchObject({ code: 'BOND_GOVERNMENT', rule: 'narrow-index' });
  });
});

describe('3. U.S. value and growth: a narrow blend range around a centre for each company size', () => {
  it('counts blend within 0.05 of the centre: zero for large companies, -0.12 for mid-size, -0.03 for small', () => {
    expect(styleCentreFor('LARGE', s.styleBlendCentres)).toBe(0);
    expect(styleCentreFor('MID', s.styleBlendCentres)).toBe(-0.12);
    expect(styleCentreFor('SMALL', s.styleBlendCentres)).toBe(-0.03);
    expect(styleCentreFor('MID', null)).toBe(0);
    expect(styleCentreFor('SMALL', undefined)).toBe(0);
    const band = s.valueGrowthNeutralBand;
    expect(styleBucketFromScore(0.05, band)).toBe('BLEND');
    expect(styleBucketFromScore(0.051, band)).toBe('GROWTH');
    expect(styleBucketFromScore(-0.05, band)).toBe('BLEND');
    expect(styleBucketFromScore(-0.051, band)).toBe('VALUE');
    expect(styleBucketFromScore(-0.12, band, -0.12)).toBe('BLEND');
    expect(styleBucketFromScore(-0.16, band, -0.12)).toBe('BLEND');
    expect(styleBucketFromScore(-0.18, band, -0.12)).toBe('VALUE');
    expect(styleBucketFromScore(-0.08, band, -0.12)).toBe('BLEND');
    expect(styleBucketFromScore(-0.06, band, -0.12)).toBe('GROWTH');
    expect(styleBucketFromScore(0, band, -0.12)).toBe('GROWTH');
    expect(styleBucketFromScore(null, band, -0.12)).toBe('BLEND');
  });
  it('Fidelity Contrafund: growth by its holdings alone (0.062, no style word)', () => {
    const d = place({ name: 'Fidelity Contrafund', mix: usMix({ usPct: 92, foreignPct: 8 }), sizePercentile: 14, styleScore: 0.062 });
    expect(d).toMatchObject({ code: 'US_LARGE_GROWTH', rule: 'holdings' });
    expect(d.reason).not.toContain('by its own name');
  });
  it('Growth Fund of America: inside the blend range at 0.02, growth by its name, which the holdings do not contradict', () => {
    const d = place({ name: 'Growth Fund of America', mix: usMix({ usPct: 89, foreignPct: 11 }), sizePercentile: 18, styleScore: 0.02 });
    expect(d).toMatchObject({ code: 'US_LARGE_GROWTH', rule: 'holdings' });
    expect(d.reason).toContain('growth by its own name or index, which the holdings do not contradict');
  });
  it('Investment Company of America: blend at 0.023, with no style word', () => {
    expect(place({ name: 'Investment Company of America', mix: usMix({ usPct: 88, foreignPct: 12 }), sizePercentile: 16, styleScore: 0.023 })).toMatchObject({ code: 'US_LARGE_BLEND', rule: 'holdings' });
  });
  it('a mid-size fund is blend at -0.12 and value at -0.20; a large-company fund is value at both', () => {
    const mid = (styleScore: number) => place({ name: 'Acme Mid Cap Fund', mix: usMix(), sizePercentile: 80, styleScore });
    expect(mid(-0.12).code).toBe('US_MID_BLEND');
    expect(mid(-0.12).reason).toContain('blend is within 0.05 of -0.12 for this size');
    expect(mid(-0.2).code).toBe('US_MID_VALUE');
    expect(mid(0).code).toBe('US_MID_GROWTH');
    const large = (styleScore: number) => place({ name: 'Acme Equity Fund', mix: usMix(), sizePercentile: 20, styleScore }).code;
    expect(large(-0.12)).toBe('US_LARGE_VALUE');
    expect(large(-0.2)).toBe('US_LARGE_VALUE');
    const small = (styleScore: number) => place({ name: 'Acme Small Company Fund', mix: usMix(), sizePercentile: 95, styleScore }).code;
    expect(small(-0.03)).toBe('US_SMALL_BLEND');
    expect(small(0.03)).toBe('US_SMALL_GROWTH');
    expect(small(-0.09)).toBe('US_SMALL_VALUE');
  });
  it('a growth-named fund with a score of -0.15 is not a growth fund: the holdings contradict the name', () => {
    const d = place({ name: 'Acme Growth Fund', mix: usMix(), sizePercentile: 20, styleScore: -0.15 });
    expect(d.code).not.toBe('US_LARGE_GROWTH');
    expect(d.code).toBe('US_LARGE_VALUE');
    expect(d.reason).not.toContain('by its own name');
  });
  it('the name counts when the score is on its side of the centre, or unknown, and never against the holdings', () => {
    const large = (name: string, styleScore: number | null) => place({ name, mix: usMix(), sizePercentile: 20, styleScore }).code;
    expect(large('Acme Growth Fund', 0)).toBe('US_LARGE_GROWTH');
    expect(large('Acme Growth Fund', -0.01)).toBe('US_LARGE_BLEND');
    expect(large('Acme Value Fund', -0.02)).toBe('US_LARGE_VALUE');
    expect(large('Acme Value Fund', 0.03)).toBe('US_LARGE_BLEND');
    expect(large('Acme Value Fund', 0.3)).toBe('US_LARGE_GROWTH');
    expect(large('Acme Value Fund', null)).toBe('US_LARGE_VALUE');
    expect(large('Acme Equity Fund', null)).toBe('US_LARGE_BLEND');
    const mid = (styleScore: number) => place({ name: 'Acme Mid Cap Growth Fund', mix: usMix(), sizePercentile: 80, styleScore }).code;
    expect(mid(-0.1)).toBe('US_MID_GROWTH');
    expect(mid(-0.13)).toBe('US_MID_BLEND');
    const byIndex = (styleScore: number) => place({ name: 'Acme Opportunity Fund', narrowIndex: 'Example US Growth Target Market Exposure Index', mix: usMix(), sizePercentile: 20, styleScore });
    expect(byIndex(0.03)).toMatchObject({ code: 'US_LARGE_GROWTH', rule: 'holdings' });
    expect(byIndex(-0.02).code).toBe('US_LARGE_BLEND');
  });
  it('"growth and income", "dividend growth", "growth allocation" and a name with both words say neither', () => {
    expect(styleNamed('Growth Fund of America')).toBe('GROWTH');
    expect(styleNamed('Fidelity International Value Fund')).toBe('VALUE');
    for (const name of ['Fidelity Growth & Income Portfolio', 'American Funds Growth and Income Portfolio', 'Acme Income and Growth Fund', 'Vanguard Dividend Growth Fund', 'Acme Growth Allocation Fund', 'Acme Value and Growth Fund', 'Valued Advisers Fund', 'Investment Company of America', null])
      expect(styleNamed(name), String(name)).toBeNull();
    expect(styleNamed(null, 'Russell 1000 Value Index')).toBe('VALUE');
    expect(styleNamed('Russell 1000 Value Index', 'Acme Growth Fund')).toBe('VALUE');
    expect(styleNamed('Fidelity Growth & Income Portfolio', 'Russell 1000 Value Index')).toBe('VALUE');
    expect(styleNamed('cik0001454889_Russell1000GrowthMember', 'Plain Fund')).toBeNull();
    expect(place({ name: 'Fidelity Growth & Income Portfolio', mix: usMix(), sizePercentile: 20, styleScore: 0.02 }).code).toBe('US_LARGE_BLEND');
    expect(place({ name: 'Vanguard Dividend Growth Fund', mix: usMix(), sizePercentile: 20, styleScore: 0.02 }).code).toBe('US_LARGE_BLEND');
  });
});

describe('4. global balanced funds', () => {
  it('lists the group among the allocation groups', () => {
    expect(group('ALLOC_GLOBAL')).toMatchObject({ assetClass: 'allocation', name: 'Balanced, global' });
  });
  it('Capital Income Builder-like: 78% stocks, 17% bonds, 40% outside the U.S. is a global balanced fund', () => {
    const d = place({ name: 'Capital Income Builder', mix: mix({ equityPct: 78, bondPct: 17, cashPct: 5, usPct: 60, foreignPct: 40 }) });
    expect(d).toMatchObject({ code: 'ALLOC_GLOBAL', rule: 'holdings' });
    expect(d.reason).toBe('78% stocks, 17% bonds; 40% of them outside the U.S.; stocks are 78.0% of stocks, bonds and cash');
    expect(place({ name: 'Capital Income Builder', mix: mix({ equityPct: 78, bondPct: 17, cashPct: 5, usPct: 60.1, foreignPct: 39.9 }) }).code).toBe('ALLOC_GROWTH');
  });
  it('Income Fund of America-like: 71% stocks, 24% bonds, 30% outside the U.S. stays with the growth balanced funds', () => {
    expect(place({ name: 'Income Fund of America', mix: mix({ equityPct: 71, bondPct: 24, cashPct: 5, usPct: 70, foreignPct: 30 }) })).toMatchObject({ code: 'ALLOC_GROWTH', rule: 'holdings' });
  });
  it('BlackRock Global Allocation-like: a fund that calls itself global is one from 25% outside the U.S.', () => {
    const at = (name: string, foreignPct: number) => place({ name, mix: mix({ equityPct: 62, bondPct: 30, cashPct: 8, usPct: 100 - foreignPct, foreignPct }) });
    expect(at('BlackRock Global Allocation Fund', 34)).toMatchObject({ code: 'ALLOC_GLOBAL', rule: 'holdings' });
    expect(at('BlackRock Global Allocation Fund', 34).reason).toContain('34% of them outside the U.S. and the fund calls itself global');
    expect(at('BlackRock Global Allocation Fund', 25).code).toBe('ALLOC_GLOBAL');
    expect(at('BlackRock Global Allocation Fund', 24).code).toBe('ALLOC_BALANCED');
    expect(at('Acme World Balanced Fund', 30).code).toBe('ALLOC_GLOBAL');
    expect(at('Acme International Balanced Fund', 30).code).toBe('ALLOC_GLOBAL');
    expect(at('Acme Balanced Fund', 34).code).toBe('ALLOC_BALANCED');
    expect(at('Acme Balanced Fund', 40).code).toBe('ALLOC_GLOBAL');
  });
});

describe('5. the retirement fund of a target-date series (TDF_0)', () => {
  const incomeMix = mix({ equityPct: 30, bondPct: 62, cashPct: 8, usPct: 75, foreignPct: 25, fundOfFundsPct: 95 });
  const NOT_RETIREMENT_FUNDS = ['FT Vest Rising Dividend Achievers Target Income ETF', 'American Funds Retirement Income Portfolio - Conservative', 'Schwab Monthly Income Fund - Target Payout', 'Fidelity Managed Retirement Income Fund', 'VIP Freedom Lifetime Income I Portfolio'];
  it('does not read payout, option-income and retirement income portfolio names as retirement income', () => {
    for (const name of [...NOT_RETIREMENT_FUNDS, 'Vanguard Managed Payout Fund', 'American Funds Retirement Income Portfolio - Enhanced', 'American Funds College Enrollment Fund', 'PIMCO Fixed Income SHares Retirement Series']) {
      expect(parseVintage(name), name).toBeNull();
      expect(NOT_TARGET_DATE.test(name), name).toBe(true);
    }
  });
  it('reads a series\' retirement fund named with "income", and one named without it', () => {
    for (const name of ['Vanguard Target Retirement Income Fund', 'JPMorgan SmartRetirement Income Fund', 'JPMorgan SmartRetirement Blend Income Fund', 'T. Rowe Price Retirement Income Fund', 'Fidelity Freedom Index Income Fund'])
      expect(parseVintage(name), name).toBe(0);
    for (const name of ['LifePath Index Retirement Fund', 'BlackRock LifePath Index Retirement Fund', 'One Choice In Retirement Portfolio', 'Principal LifeTime Strategic Income Fund', 'MFS Lifetime Income Fund'])
      expect(parseVintage(name), name).toBe(0);
    expect(parseVintage('Vanguard Target Retirement 2045 Fund')).toBe(2045);
    expect(parseVintage('Fidelity Managed Retirement 2030 Fund')).toBe(2030);
    expect(parseVintage('Vanguard Target Maturity 2028 Corporate Bond Fund')).toBeNull();
    expect(parseVintage('Growth Fund of America')).toBeNull();
  });
  it('reads "T. Rowe Price Retirement Balanced Fund" as a retirement fund by its name', () => {
    expect(parseVintage('T. Rowe Price Retirement Balanced Fund')).toBe(0);
  });

  it('places the three named retirement funds in TDF_0', () => {
    for (const name of ['Vanguard Target Retirement Income Fund', 'JPMorgan SmartRetirement Income Fund', 'BlackRock LifePath Index Retirement Fund'])
      expect(place({ name, isTargetDate: true, isFundOfFunds: true, mix: incomeMix }), name).toMatchObject({ code: 'TDF_0', rule: 'target-date' });
  });
  it('keeps the five named funds out of TDF_0, even when the census marks them as target-date funds', () => {
    for (const name of NOT_RETIREMENT_FUNDS) for (const isTargetDate of [true, false, null])
      expect(place({ name, isTargetDate, mix: incomeMix }).code, `${name} (${isTargetDate})`).not.toBe('TDF_0');
    expect(place({ name: NOT_RETIREMENT_FUNDS[0]!, isTargetDate: true, mix: usMix() }).code).toBe('ALTERNATIVES');
    for (const name of NOT_RETIREMENT_FUNDS.slice(1)) expect(place({ name, isTargetDate: true, mix: incomeMix }).code, name).toBe('ALLOC_MODERATE');
  });
  it('takes the census at its word for a fund with no year in its name: the series\' retirement fund', () => {
    const d = place({ name: 'Putnam Retirement Advantage Maturity Fund', isTargetDate: true, mix: mix({ equityPct: 40, bondPct: 55, cashPct: 5 }) });
    expect(d).toMatchObject({ code: 'TDF_0', rule: 'target-date' });
    expect(d.reason).toContain('by its SEC census filing, with no year in its name');
    expect(place({ name: 'Voya Solution Income Portfolio', isTargetDate: true, mix: incomeMix }).code).toBe('TDF_0');
    expect(place({ name: 'Voya Solution Income Portfolio', isTargetDate: false, mix: incomeMix }).code).toBe('ALLOC_MODERATE');
    expect(place({ name: 'Acme Horizon 2019 Fund', isTargetDate: true, mix: incomeMix }).code).toBe('ALLOC_MODERATE');
    expect(place({ name: 'Vanguard Target Maturity 2028 Corporate Bond Fund', isTargetDate: true, mix: bondMix(), durationYears: 1.6 }).code).toBe('BOND_SHORT');
    expect(place({ name: 'Vanguard Target Retirement 2045 Fund', isTargetDate: true }).code).toBe('TDF_2045');
  });
});

describe('6. the benchmark alpha is measured against: the broad index of the asset class', () => {
  it('gives every group its benchmark', () => {
    const expected: Record<string, string | null> = {
      US_LARGE_VALUE: 'US_LARGE_BLEND', US_LARGE_BLEND: 'US_LARGE_BLEND', US_LARGE_GROWTH: 'US_LARGE_BLEND', US_MID_VALUE: 'US_LARGE_BLEND', US_MID_BLEND: 'US_LARGE_BLEND', US_MID_GROWTH: 'US_LARGE_BLEND',
      US_SMALL_VALUE: 'US_LARGE_BLEND', US_SMALL_BLEND: 'US_LARGE_BLEND', US_SMALL_GROWTH: 'US_LARGE_BLEND',
      INTL_LARGE_VALUE: 'INTL_DEVELOPED', INTL_LARGE_BLEND: 'INTL_DEVELOPED', INTL_LARGE_GROWTH: 'INTL_DEVELOPED', INTL_SMALL_MID_VALUE: 'INTL_DEVELOPED', INTL_SMALL_MID_BLEND: 'INTL_DEVELOPED',
      INTL_SMALL_MID_GROWTH: 'INTL_DEVELOPED', INTL_REGION: 'INTL_DEVELOPED', EMERGING: 'INTL_DEVELOPED', GLOBAL: 'INTL_DEVELOPED',
      SECTOR: 'WORLD_DEVELOPED', REAL_ESTATE: 'WORLD_DEVELOPED', ALTERNATIVES: 'GLOBAL', COMMODITIES: 'COMMODITY',
      SECTOR_TECHNOLOGY: 'WORLD_DEVELOPED', SECTOR_HEALTH: 'WORLD_DEVELOPED', SECTOR_FINANCIAL: 'WORLD_DEVELOPED', SECTOR_ENERGY: 'WORLD_DEVELOPED', SECTOR_ENERGY_LP: 'WORLD_DEVELOPED',
      SECTOR_NATURAL_RESOURCES: 'WORLD_DEVELOPED', SECTOR_PRECIOUS_METALS: 'WORLD_DEVELOPED', SECTOR_UTILITIES: 'WORLD_DEVELOPED', SECTOR_INDUSTRIALS: 'WORLD_DEVELOPED',
      SECTOR_INFRASTRUCTURE: 'WORLD_DEVELOPED', SECTOR_COMMUNICATIONS: 'WORLD_DEVELOPED', SECTOR_CONSUMER_DISCRETIONARY: 'WORLD_DEVELOPED', SECTOR_CONSUMER_STAPLES: 'WORLD_DEVELOPED',
      SECTOR_DIGITAL_ASSETS: 'WORLD_DEVELOPED',
      SECTOR_INDUSTRIAL_METALS: 'WORLD_DEVELOPED', SECTOR_ALTERNATIVE_ENERGY: 'WORLD_DEVELOPED', ALT_DIGITAL_ASSETS: 'GLOBAL',
      PREFERRED: 'US_AGG_BOND',
      ALT_LEVERAGED_EQUITY: 'US_LARGE_BLEND', ALT_INVERSE_EQUITY: 'US_LARGE_BLEND', ALT_LEVERAGED_BOND: 'US_AGG_BOND', ALT_INVERSE_BOND: 'US_AGG_BOND',
      ALT_LEVERAGED_COMMODITY: 'COMMODITY', ALT_INVERSE_COMMODITY: 'COMMODITY', ALT_LEVERAGED_OTHER: 'GLOBAL', ALT_LONG_SHORT: 'US_LARGE_BLEND',
      ALT_DERIVATIVE_INCOME: 'US_LARGE_BLEND', ALT_EQUITY_HEDGED: 'US_LARGE_BLEND', ALT_DEFINED_OUTCOME: 'US_LARGE_BLEND', ALT_MACRO: 'GLOBAL',
      ALT_EVENT_DRIVEN: 'GLOBAL', ALT_RELATIVE_VALUE: 'GLOBAL', ALT_MULTISTRATEGY: 'GLOBAL', ALT_MARKET_NEUTRAL: 'GLOBAL', ALT_SYSTEMATIC_TREND: 'GLOBAL',
      ALT_MULTI_ASSET_OVERLAY: 'GLOBAL',
      BOND_SHORT: 'US_AGG_BOND', BOND_CORE: 'US_AGG_BOND', BOND_CORE_PLUS: 'US_AGG_BOND', BOND_CORPORATE: 'US_AGG_BOND', BOND_GOVERNMENT: 'US_AGG_BOND', BOND_LONG: 'US_AGG_BOND', BOND_HIGH_YIELD: 'US_AGG_BOND',
      BOND_TIPS: 'US_AGG_BOND', BOND_INTL: 'US_AGG_BOND', BOND_MULTISECTOR: 'US_AGG_BOND', CASH: 'US_AGG_BOND',
      BOND_MUNI_NATIONAL_SHORT: 'US_MUNI_BOND', BOND_MUNI_NATIONAL_INTERMEDIATE: 'US_MUNI_BOND', BOND_MUNI_NATIONAL_LONG: 'US_MUNI_BOND',
      BOND_MUNI_STATE_SHORT: 'US_MUNI_BOND', BOND_MUNI_STATE_INTERMEDIATE: 'US_MUNI_BOND', BOND_MUNI_STATE_LONG: 'US_MUNI_BOND',
      BOND_MUNI_CA_INTERMEDIATE: 'US_MUNI_BOND', BOND_MUNI_CA_LONG: 'US_MUNI_BOND', BOND_MUNI_NY_INTERMEDIATE: 'US_MUNI_BOND', BOND_MUNI_NY_LONG: 'US_MUNI_BOND',
      BOND_MUNI_MA: 'US_MUNI_BOND', BOND_MUNI_MN: 'US_MUNI_BOND', BOND_MUNI_NJ: 'US_MUNI_BOND', BOND_MUNI_OH: 'US_MUNI_BOND', BOND_MUNI_PA: 'US_MUNI_BOND',
      BOND_MUNI_HIGH_YIELD: 'US_MUNI_BOND',
      CONVERTIBLES: 'BALANCED_60_40', ALLOC_CONSERVATIVE: 'BALANCED_60_40', ALLOC_MODERATE: 'BALANCED_60_40', ALLOC_BALANCED: 'BALANCED_60_40', ALLOC_GROWTH: 'BALANCED_60_40', ALLOC_AGGRESSIVE: 'BALANCED_60_40', ALLOC_GLOBAL: 'BALANCED_60_40', ALLOC_TACTICAL: 'BALANCED_60_40',
      MONEY_MARKET: null, OTHER: null,
    };
    expect(Object.keys(expected).sort()).toEqual([...codes].sort());
    for (const g of PEER_GROUPS) expect(alphaBenchmarkCode(g.code, g.assetClass), g.code).toBe(expected[g.code]);
  });
  it('gives the target-date groups, which are not in the fixed list, the 60/40 index', () => {
    for (const g of ['TDF_0', 'TDF_2030', 'TDF_2065']) { expect(alphaBenchmarkCode(g, 'target_date'), g).toBe('BALANCED_60_40'); expect(alphaBenchmarkCode(g, null), g).toBe('BALANCED_60_40'); }
  });
  it('goes by the group, not by the asset class the group is filed under', () => {
    expect(alphaBenchmarkCode('CONVERTIBLES', 'fixed_income')).toBe('BALANCED_60_40');
    expect(alphaBenchmarkCode('REAL_ESTATE', 'real_assets')).toBe('WORLD_DEVELOPED');
    expect(alphaBenchmarkCode('SECTOR', 'equity')).toBe('WORLD_DEVELOPED');
    expect(alphaBenchmarkCode('CASH', 'cash')).toBe('US_AGG_BOND');
    expect(alphaBenchmarkCode('MONEY_MARKET', 'cash')).toBeNull();
    expect(alphaBenchmarkCode('OTHER', 'equity')).toBeNull();
  });

  const seeded = new Set<string>();
  for (const file of readdirSync(path.resolve('db/migrations')).filter((n) => n.endsWith('.sql'))) {
    const sql = readFileSync(path.resolve('db/migrations', file), 'utf8');
    for (const block of sql.split('INSERT INTO benchmarks').slice(1)) for (const m of block.slice(0, block.search(/\bON CONFLICT\b|;[ \t]*(\r?\n|$)/)).matchAll(/\(\s*'([A-Z0-9_]+)'\s*,/g)) seeded.add(m[1]!);
  }
  it('has a benchmark row for each alpha benchmark and for the new bond groups', () => {
    expect(seeded.size).toBeGreaterThan(20);
    const alpha = new Set([...PEER_GROUPS.map((g) => alphaBenchmarkCode(g.code, g.assetClass)), alphaBenchmarkCode('TDF_0', 'target_date')].filter((c): c is string => c !== null));
    for (const code of alpha) expect(seeded.has(code), code).toBe(true);
    for (const g of ['BOND_CORE', 'BOND_CORE_PLUS', 'BOND_CORPORATE', 'BOND_GOVERNMENT', 'INTL_LARGE_BLEND', 'INTL_REGION', 'ALLOC_GLOBAL']) expect(seeded.has(group(g).benchmark!), g).toBe(true);
  });
  it('has a benchmark row for every peer group that names one, the commodity and international style stand-ins included', () => {
    for (const g of PEER_GROUPS) if (g.benchmark) expect(seeded.has(g.benchmark), g.code + ' -> ' + g.benchmark).toBe(true);
    expect(seeded.has('COMMODITY')).toBe(true);
  });
});

describe('7. where a group that is too small merges', () => {
  it('sends each new group to its parent', () => {
    const parents: Record<string, string | null> = {
      INTL_LARGE_VALUE: 'INTL_LARGE_BLEND', INTL_LARGE_GROWTH: 'INTL_LARGE_BLEND', INTL_SMALL_MID_VALUE: 'INTL_SMALL_MID_BLEND', INTL_SMALL_MID_GROWTH: 'INTL_SMALL_MID_BLEND',
      INTL_SMALL_MID_BLEND: 'INTL_LARGE_BLEND', INTL_REGION: 'INTL_LARGE_BLEND', EMERGING: 'INTL_LARGE_BLEND', INTL_LARGE_BLEND: null,
      BOND_CORE_PLUS: 'BOND_CORE', BOND_CORPORATE: 'BOND_CORE', BOND_GOVERNMENT: 'BOND_CORE', BOND_CORE: null, ALLOC_GLOBAL: 'ALLOC_BALANCED', ALLOC_TACTICAL: 'ALLOC_BALANCED',
    };
    for (const [code, parent] of Object.entries(parents)) expect(parentGroup(code), code).toBe(parent);
    expect(parentGroup(parentGroup('INTL_SMALL_MID_VALUE')!)).toBe('INTL_LARGE_BLEND');
  });
  it('never sends a group to a retired group, or to one that is not on the list', () => {
    for (const code of [...codes, 'TDF_2045']) {
      const parent = parentGroup(code);
      if (parent === null) continue;
      expect(RETIRED_GROUPS, code).not.toContain(parent);
      if (!parent.startsWith('TDF_')) expect(codes, code).toContain(parent);
    }
  });
  it('merges a thin new group into its parent when the two together have enough funds', () => {
    const r = consolidateGroups({ INTL_SMALL_MID_VALUE: 3, INTL_SMALL_MID_BLEND: 12, INTL_LARGE_BLEND: 80, INTL_REGION: 2, BOND_GOVERNMENT: 2, BOND_CORE: 50, ALLOC_GLOBAL: 4, ALLOC_BALANCED: 30 }, 5, parentGroup);
    expect(r.merged).toEqual({ INTL_SMALL_MID_VALUE: 'INTL_SMALL_MID_BLEND', INTL_REGION: 'INTL_LARGE_BLEND', BOND_GOVERNMENT: 'BOND_CORE', ALLOC_GLOBAL: 'ALLOC_BALANCED' });
    expect(r.flagged).toEqual([]);
  });
});

describe('8. the index tracking limit and the kind of index, by group', () => {
  it('gives every international group the international limit, emerging markets their own, everything else the U.S. limit', () => {
    expect(indexLimitKindOfGroup('EMERGING')).toBe('emerging');
    for (const g of ['GLOBAL', ...INTL_GROUPS]) expect(indexLimitKindOfGroup(g), g).toBe('international');
    for (const g of ['US_LARGE_BLEND', 'US_SMALL_VALUE', 'BOND_CORE', 'BOND_CORE_PLUS', 'BOND_CORPORATE', 'BOND_GOVERNMENT', 'BOND_INTL', 'ALLOC_GLOBAL', 'REAL_ESTATE', 'SECTOR', 'TDF_0', null, undefined]) expect(indexLimitKindOfGroup(g), String(g)).toBe('us');
  });
  it('reads the census figures of every international group as those of a foreign stock index', () => {
    for (const g of ['EMERGING', 'GLOBAL', ...INTL_GROUPS]) expect(indexKindOfGroup('equity', g), g).toBe('foreign_stock');
    for (const g of ['BOND_CORE_PLUS', 'BOND_CORPORATE', 'BOND_GOVERNMENT', 'BOND_INTL']) expect(indexKindOfGroup('fixed_income', g), g).toBe('bond');
    expect(indexKindOfGroup('equity', 'US_MID_BLEND')).toBe('us_stock');
    expect(indexKindOfGroup('allocation', 'ALLOC_GLOBAL')).toBe('us_stock');
  });
});

describe('9. style consistency: the boxes are centred for the company size', () => {
  const rule: StyleRule = { sizeCutoffsPct: s.sizeCutoffsPct, neutralBand: s.valueGrowthNeutralBand, styleCentres: s.styleBlendCentres, lookbackMonths: 36, maxAgeMonths: 9, minReports: 4, minCoveragePct: 50, sizeTolerancePct: 5, styleTolerance: 0.05 };
  const quarters = ['2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30'];
  const history = (sizes: number[], styles: number[]): StylePoint[] => sizes.map((size, i) => ({ as_of: quarters[i]!, size_percentile: size, style_score: styles[i]!, cap_coverage_pct: 90 }));
  it('widens a box by the tolerance around its own centre', () => {
    expect(withinStyle(-0.21, 'BLEND', 0.05, 0.05, -0.12)).toBe(true);
    expect(withinStyle(-0.23, 'BLEND', 0.05, 0.05, -0.12)).toBe(false);
    expect(withinStyle(-0.03, 'BLEND', 0.05, 0.05, -0.12)).toBe(true);
    expect(withinStyle(-0.01, 'BLEND', 0.05, 0.05, -0.12)).toBe(false);
    expect(withinStyle(-0.13, 'VALUE', 0.05, 0.05, -0.12)).toBe(true);
    expect(withinStyle(-0.11, 'VALUE', 0.05, 0.05, -0.12)).toBe(false);
    expect(withinStyle(-0.11, 'GROWTH', 0.05, 0.05, -0.12)).toBe(true);
    expect(withinStyle(-0.13, 'GROWTH', 0.05, 0.05, -0.12)).toBe(false);
    expect(withinStyle(0.01, 'GROWTH', 0.05, 0.05)).toBe(true);
    expect(withinStyle(-0.01, 'GROWTH', 0.05, 0.05)).toBe(false);
    expect(withinStyle(0.09, 'BLEND', 0.05, 0.05)).toBe(true);
    expect(withinStyle(0.11, 'BLEND', 0.05, 0.05)).toBe(false);
    expect(withinStyle(null, 'VALUE', 0.05, 0.05, -0.12)).toBe(true);
  });
  it('reads a mid-size fund at -0.12 as blend, where a rule without centres reads it as value', () => {
    const steady = history([80, 81, 80, 79, 80], [-0.12, -0.11, -0.12, -0.13, -0.12]);
    const v = styleConsistency(steady, '2026-10-01', rule);
    expect(v.consistent).toBe(true);
    expect(v.reference).toMatchObject({ size: 'MID', style: 'BLEND' });
    expect(v.latest).toMatchObject({ size: 'MID', style: 'BLEND' });
    expect(v.note).toBe("Holdings for June 2026 are mid-cap blend, in line with the fund's mid-cap blend position over 4 earlier reports, June 2025 to March 2026");
    const before = styleConsistency(steady, '2026-10-01', { ...rule, styleCentres: null });
    expect(before.reference).toMatchObject({ size: 'MID', style: 'VALUE' });
  });
  it('marks a mid-size blend fund that moved to value by more than the tolerance, and not one that crossed the line by a hair', () => {
    expect(styleConsistency(history([80, 81, 80, 79, 80], [-0.12, -0.12, -0.12, -0.12, -0.21]), '2026-10-01', rule).consistent).toBe(true);
    const moved = styleConsistency(history([80, 81, 80, 79, 80], [-0.12, -0.12, -0.12, -0.12, -0.23]), '2026-10-01', rule);
    expect(moved.consistent).toBe(false);
    expect(moved.note).toMatch(/are mid-cap value; the fund was mid-cap blend over 4 earlier reports[\s\S]*Moved on style \(score -0\.23 against a median of -0\.12\)$/);
    const small = styleConsistency(history([95, 96, 94, 95, 95], [-0.03, -0.03, -0.03, -0.03, 0.03]), '2026-10-01', rule);
    expect(small.reference).toMatchObject({ size: 'SMALL', style: 'BLEND' });
    expect(small.latest).toMatchObject({ size: 'SMALL', style: 'GROWTH' });
    expect(small.consistent).toBe(true);
  });
  it('judges the latest score against the centre of the box the fund has been in: a move in size alone is marked for size alone', () => {
    const v = styleConsistency(history([40, 42, 41, 40, 82], [0.02, 0.02, 0.02, 0.02, 0.02]), '2026-10-01', rule);
    expect(v.consistent).toBe(false);
    expect(v.reference).toMatchObject({ size: 'LARGE', style: 'BLEND' });
    expect(v.latest).toMatchObject({ size: 'MID', style: 'GROWTH' });
    expect(v.note).toMatch(/are mid-cap growth; the fund was large-cap blend over 4 earlier reports[\s\S]*Moved on size \(percentile 82 against a median of 41\)$/);
  });
});

describe('10. index proxies: the S&P mid-cap and small-cap names written with a hyphen', () => {
  it('resolves "Mid-Cap 400" and "Small-Cap 600", with value and growth, to the fund that tracks each', () => {
    const cases: Array<[string, string]> = [
      ['S&P Mid-Cap 400 Growth', 'IJK'], ['S&P Mid-Cap 400 Value', 'IJJ'], ['S&P Mid-Cap 400', 'IJH'],
      ['S&P Small-Cap 600 Growth', 'IJT'], ['S&P Small-Cap 600 Value', 'IJS'], ['S&P Small-Cap 600', 'IJR'],
      ['S&P Mid-Cap 400 Growth Index', 'IJK'], ['S&P Small-Cap 600 Value Index (reflects no deduction for fees)', 'IJS'], ['S&P Small-Cap 600 Index', 'IJR'],
      ['S&P MidCap 400 Growth Index', 'IJK'], ['S&P Mid Cap 400 Index', 'IJH'], ['S&P SmallCap 600 Index', 'IJR'], ['S&P 400 Value', 'IJJ'], ['S&P 600', 'IJR'],
      ['Russell Mid-Cap Growth Index', 'IWP'], ['Russell Mid-Cap Value Index', 'IWS'], ['Russell Mid-Cap Index', 'IWR'], ['Russell Midcap Index', 'IWR'],
    ];
    for (const [index, ticker] of cases) expect(indexProxyFor(index)?.ticker, index).toBe(ticker);
    expect(indexProxyFor('S&P Mid-Cap 400 Growth')).toMatchObject({ ticker: 'IJK', index: 'S&P MidCap 400 Growth' });
    expect(indexProxyFor('S&P Small-Cap 600 Value')).toMatchObject({ ticker: 'IJS', index: 'S&P SmallCap 600 Value' });
  });
});

describe("4. global balanced funds", () => {
  it('asks only balanced funds: a bond fund with a little stock is not a global balanced fund for its foreign bonds', () => {
    expect(place({ name: 'Acme Global Income Fund', mix: mix({ equityPct: 10, bondPct: 85, cashPct: 5, usPct: 40, foreignPct: 60 }) }).code).toBe('BOND_MULTISECTOR');
    expect(place({ name: 'Acme Balanced Fund', mix: mix({ equityPct: 60, bondPct: 38, cashPct: 2 }) }).code).toBe('ALLOC_BALANCED');
  });
});
