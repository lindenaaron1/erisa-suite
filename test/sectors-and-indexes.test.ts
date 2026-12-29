import { describe, it, expect } from 'vitest';
import { sectorForSic, normalizeIssuerName } from '../src/engine/sectors.js';
import { assignPeerGroup, peerGroupForIndexName, PEER_GROUPS, parentGroup, type FundFacts } from '../src/engine/classify.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

const peers = defaultSettings().peers;
const facts = (over: Partial<FundFacts>): FundFacts => ({
  name: 'Test Fund', isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null,
  mix: { equityPct: 97, bondPct: 0, cashPct: 3, otherPct: 0, usPct: 98, foreignPct: 2, emergingPct: 0, realEstatePct: 2, fundOfFundsPct: 0 },
  sizePercentile: 10, styleScore: 0, avgYearsToMaturity: null, highYieldPct: null, highYieldHint: false, muniPct: null, tipsPct: null, sectorConcentration: null,
  durationYears: null, derivCount: 0, equityDerivCount: 0, commodityDerivCount: 0, shortDerivCount: 0, holdingsCount: 100,
  ...over,
} as FundFacts);

describe('sectors from SIC codes', () => {
  it('maps the common codes', () => {
    expect(sectorForSic(7372)).toBe('Technology');
    expect(sectorForSic(7370)).toBe('Communication');
    expect(sectorForSic(3674)).toBe('Technology');
    expect(sectorForSic(2834)).toBe('Health care');
    expect(sectorForSic(2836)).toBe('Health care');
    expect(sectorForSic(3841)).toBe('Health care');
    expect(sectorForSic(6021)).toBe('Financials');
    expect(sectorForSic(6331)).toBe('Financials');
    expect(sectorForSic(1311)).toBe('Energy');
    expect(sectorForSic(2911)).toBe('Energy');
    expect(sectorForSic(4911)).toBe('Utilities');
    expect(sectorForSic(6798)).toBe('Real estate');
    expect(sectorForSic(3312)).toBe('Materials');
    expect(sectorForSic(2810)).toBe('Materials');
    expect(sectorForSic(3711)).toBe('Consumer discretionary');
    expect(sectorForSic(5961)).toBe('Consumer discretionary');
    expect(sectorForSic(2080)).toBe('Consumer staples');
    expect(sectorForSic(5411)).toBe('Consumer staples');
    expect(sectorForSic(4813)).toBe('Communication');
    expect(sectorForSic(7841)).toBe('Communication');
    expect(sectorForSic(3721)).toBe('Industrials');
    expect(sectorForSic(4512)).toBe('Industrials');
    expect(sectorForSic(7389)).toBe('Communication');
  });
  it('gives no sector to shells, blank checks and unknown codes', () => {
    expect(sectorForSic(6770)).toBeNull();
    expect(sectorForSic(6189)).toBeNull();
    expect(sectorForSic(0)).toBeNull();
    expect(sectorForSic(null)).toBeNull();
    expect(sectorForSic('')).toBeNull();
  });
  it('normalizes issuer names to their distinguishing words', () => {
    expect(normalizeIssuerName('JAKKS PACIFIC INC')).toBe('JAKKS PACIFIC');
    expect(normalizeIssuerName('Avis Budget Group Inc')).toBe('AVIS BUDGET');
    expect(normalizeIssuerName('Bumble Inc. Class A')).toBe('BUMBLE');
    expect(normalizeIssuerName('Mitsui Chemicals Inc')).toBe('MITSUI CHEMICALS');
    expect(normalizeIssuerName('AT&T Inc')).toBe('AT AND T');
    expect(normalizeIssuerName('Co')).toBeNull();
  });
});

describe('sector funds by holdings', () => {
  it('places a stock fund with most of its stock value in one sector in Sector and specialty', () => {
    const d = assignPeerGroup(facts({ name: 'Breakthrough Medicine Fund', sectorConcentration: 82, sectorTop: 'Health care' }), peers);
    expect(d.code).toBe('SECTOR_HEALTH');
    expect(d.rule).toBe('holdings');
    expect(d.reason).toContain('Health care');
  });
  it('leaves a diversified stock fund alone below the line, including a growth fund that is two-thirds technology by SIC', () => {
    expect(assignPeerGroup(facts({ name: 'Broad Growth Fund', sectorConcentration: 48, sectorTop: 'Technology' }), peers).code).toMatch(/^US_/);
    expect(assignPeerGroup(facts({ name: 'Growth Company Fund', sectorConcentration: 66, sectorTop: 'Technology' }), peers).code).toMatch(/^US_/);
  });
  it('sends a fund that is mostly real estate by SIC to the real estate group', () => {
    const d = assignPeerGroup(facts({ name: 'Realty Income Portfolio', sectorConcentration: 72, sectorTop: 'Real estate' }), peers);
    expect(d.code).toBe('REAL_ESTATE');
  });
  it('keeps an index fund whose index names a market segment in that segment even when half its holdings are one sector', () => {
    const d = assignPeerGroup(facts({ name: 'Large Growth Index Fund', isIndex: true, indexTracked: 'Russell 1000 Growth Index', sectorConcentration: 74, sectorTop: 'Technology' }), peers);
    expect(d.code).toBe('US_LARGE_GROWTH');
  });
  it('keeps an index fund whose own name says growth in the growth group when the filings name no index', () => {
    const d = assignPeerGroup(facts({ name: 'Vanguard Growth Index Fund', isIndex: true, indexTracked: null, sectorConcentration: 74, sectorTop: 'Technology' }), peers);
    expect(d.code).toMatch(/^US_LARGE/);
  });
  it('places an index fund whose index is not recognized by its holdings', () => {
    const d = assignPeerGroup(facts({ name: 'Smart Theme Index Fund', isIndex: true, indexTracked: 'Proprietary Theme Composite', sectorConcentration: 71, sectorTop: 'Technology' }), peers);
    expect(d.code).toBe('SECTOR_TECHNOLOGY');
  });
  it('does not apply to bond or balanced funds', () => {
    const d = assignPeerGroup(facts({ name: 'Income Fund', mix: { equityPct: 30, bondPct: 65, cashPct: 5, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 }, sectorConcentration: 90 }), peers);
    expect(d.code).not.toMatch(/^SECTOR/);
  });
});

describe('bond index providers', () => {
  it('reads ICE BofA indexes as bond indexes, broad market included', () => {
    expect(peerGroupForIndexName('ICE BofA US Broad Market Index')).toBe('BOND_CORE');
    expect(peerGroupForIndexName('ICE BofA US High Yield Index')).toBe('BOND_HIGH_YIELD');
    expect(peerGroupForIndexName('ICE BofA 1-3 Year US Treasury Index')).toBe('BOND_SHORT');
  });
});

describe('an index that contradicts the holdings is ignored', () => {
  const bondMix = { equityPct: 0, bondPct: 99, cashPct: 1, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 };
  it('does not put a Treasury ETF in large blend because its report names a stock index', () => {
    const d = assignPeerGroup(facts({ name: 'iBonds Dec 2026 Term Treasury ETF', isIndex: true, indexTracked: 'S&P 500 Index', broadIndex: 'S&P 500 Index', mix: bondMix, avgYearsToMaturity: 1.1, durationYears: 1.0 }), peers);
    expect(d.code).toMatch(/^BOND_|^CASH$/);
  });
  it('still places a bond index fund by a bond index', () => {
    const d = assignPeerGroup(facts({ name: 'Short Treasury Index Fund', isIndex: true, indexTracked: 'Bloomberg US Treasury 1-3 Year Index', mix: bondMix }), peers);
    expect(d.code).toBe('BOND_SHORT');
  });
  it('does not put a REIT ETF in large blend by a stock market index when it is all real estate', () => {
    const d = assignPeerGroup(facts({ name: 'Realty Portfolio ETF', isIndex: true, indexTracked: 'S&P 500 Index', mix: { equityPct: 99, bondPct: 0, cashPct: 1, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 97, fundOfFundsPct: 0 }, sectorConcentration: 96, sectorTop: 'Real estate' }), peers);
    expect(d.code).toBe('REAL_ESTATE');
  });
});

describe('convertibles and factor funds', () => {
  it('gives convertible securities funds their own group, with multi-sector bonds as the fallback parent', () => {
    const d = assignPeerGroup(facts({ name: 'NYLI MacKay Convertible Fund', mix: { equityPct: 13, bondPct: 80, cashPct: 7, otherPct: 0, usPct: 95, foreignPct: 5, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 } }), peers);
    expect(d.code).toBe('CONVERTIBLES');
    expect(PEER_GROUPS.find((g) => g.code === 'CONVERTIBLES')?.benchmark).toBe('CONVERTIBLE');
    expect(parentGroup('CONVERTIBLES')).toBe('BOND_MULTISECTOR');
  });
  it('sends a convertible arbitrage fund to Alternatives and leaves non-convertible wording alone', () => {
    expect(assignPeerGroup(facts({ name: 'Convertible Arbitrage Fund' }), peers).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(facts({ name: 'Non-Convertible Preferred Income Fund', mix: { equityPct: 5, bondPct: 90, cashPct: 5, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 } }), peers).code).not.toBe('CONVERTIBLES');
  });
  it('strips every low-volatility phrase, not just the first, before looking for alternative words', () => {
    const d = assignPeerGroup(facts({ name: 'State Street SPDR US Small Cap Low Volatility Index ETF', isIndex: true, indexTracked: 'State Street US Small Cap Low Volatility Index/Russell 2000 Low Volatility Index', broadIndex: 'S&amp;P 500 Index', sizePercentile: 92 }), peers);
    expect(d.code).toBe('US_SMALL_BLEND');
  });
  it('ignores XBRL member codes left in an index field and reads the fund name instead', () => {
    const d = assignPeerGroup(facts({ name: 'Schwab U.S. REIT ETF', isIndex: true, indexTracked: 'cik0001454889_SP500Index319Member', mix: { equityPct: 99, bondPct: 0, cashPct: 1, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 97, fundOfFundsPct: 0 } }), peers);
    expect(d.code).toBe('REAL_ESTATE');
  });
  it('lets a sector named in the fund name beat a broad market index listed in its report', () => {
    const d = assignPeerGroup(facts({ name: 'Sprott Gold Miners ETF', isIndex: true, indexTracked: 'S&P 500 Total Return Index' }), peers);
    expect(d.code).toBe('SECTOR_PRECIOUS_METALS');
  });
  it('reads filing text with stray HTML by its words', () => {
    const d = assignPeerGroup(facts({ name: 'State Street SPDR US Small Cap Low Volatility Index ETF', isIndex: true, indexTracked: 'State Street<sup style="font-size: 12px">®</sup> US Small Cap Low<sup>®</sup> Volatility Index', sizePercentile: 92 }), peers);
    expect(d.code).toBe('US_SMALL_BLEND');
  });
  it('keeps low-volatility and other factor stock funds with stock funds by size and style', () => {
    expect(assignPeerGroup(facts({ name: 'US Small Cap Low Volatility Index ETF', isIndex: true, indexTracked: 'SSGA US Small Cap Low Volatility Index', sizePercentile: 92 }), peers).code).toBe('US_SMALL_BLEND');
    expect(assignPeerGroup(facts({ name: 'Minimum Volatility Fund', sizePercentile: 10 }), peers).code).toMatch(/^US_LARGE/);
    expect(assignPeerGroup(facts({ name: 'Quality Momentum Factor Fund', sizePercentile: 10 }), peers).code).toMatch(/^US_LARGE/);
  });
});
