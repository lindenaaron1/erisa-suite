import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../src/config/settings.js';
import { assignPeerGroup, peerGroupForIndexName, sectorNamed, sectorOfText, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import { withCalibratedLines } from '../src/peers/calibration.js';

const s = withCalibratedLines(defaultSettings().peers);
const before = { ...s, ownStocksBeforeWholeMarket: false };
/** A stock fund with so many percent of its net assets in U.S. stocks, so many abroad, and of those so many in emerging markets. */
const stocks = (us: number, foreign: number, emergingPct = 0, more: Partial<AssetMix> = {}): Partial<FundFacts> => ({
  usEquityPct: us, foreignEquityPct: foreign,
  mix: { equityPct: us + foreign, bondPct: 0, cashPct: 100 - us - foreign, otherPct: 0, usPct: (100 * us) / (us + foreign), foreignPct: (100 * foreign) / (us + foreign), emergingPct, realEstatePct: 0, fundOfFundsPct: 0, ...more },
});
const fund = (o: Partial<FundFacts>): FundFacts => ({ name: 'Acme Fund', isTargetDate: null, isIndex: false, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null,
  avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null, ...o });
const place = (o: Partial<FundFacts>, rules = s) => assignPeerGroup(fund(o), rules);
const code = (o: Partial<FundFacts>, rules = s): string | null => place(o, rules).code;

describe('an index a fund is only compared with, and the countries of its own stocks', () => {
  const us = { broadIndex: 'S&P 500 Index', sizePercentile: 45, styleScore: -0.04 };
  it('a foreign index does not send a fund abroad that holds most of its stocks in the U.S. and is shown against its market', () => {
    const f = { ...us, ...stocks(70, 27), narrowIndex: 'MSCI ACWI ex USA Index' };
    expect([code(f, before), code(f)]).toEqual([expect.stringMatching(/^INTL_LARGE_/), 'GLOBAL']);
    expect(code({ ...f, ...stocks(30, 67) })).toMatch(/^INTL_LARGE_/);
  });
  it('a foreign index stays when the report shows the fund against a world or foreign market', () => {
    for (const broadIndex of ['MSCI ACWI Index', 'MSCI EAFE Index', 'MSCI Emerging Markets Index']) expect(code({ ...us, ...stocks(51, 47), broadIndex, narrowIndex: 'MSCI EAFE Index' }), broadIndex).toMatch(/^INTL_/);
  });
  it('a world index holds no fund of U.S. stocks and none of emerging markets', () => {
    const f = { ...us, ...stocks(85, 13), narrowIndex: 'MSCI World Index' };
    expect([code(f, before), code(f)]).toEqual(['GLOBAL', 'US_LARGE_BLEND']);
    const em = { ...stocks(14, 81, 64), broadIndex: 'MSCI Emerging Markets Index', narrowIndex: 'MSCI ACWI Index' };
    expect([code(em, before), code(em)]).toEqual(['GLOBAL', 'EMERGING']);
    expect(code({ ...us, ...stocks(60, 38), narrowIndex: 'MSCI World Index' })).toBe('GLOBAL');
  });
  it('a U.S. index holds no fund with most of its stocks abroad', () => {
    const f = { ...stocks(2, 94, 81), broadIndex: 'MSCI Emerging Markets Index', narrowIndex: 'Russell 1000 Value Index', sizePercentile: 63, styleScore: -0.1 };
    expect([code(f, before), code(f)]).toEqual(['US_LARGE_VALUE', 'EMERGING']);
  });
  it('the index an index fund tracks still decides', () => {
    expect(code({ ...us, ...stocks(88, 9), isIndex: true, name: 'Acme World ETF', indexTracked: 'MSCI World Index' })).toBe('GLOBAL');
    expect(code({ ...stocks(0, 98, 100), isIndex: true, name: 'Acme NewBoard ETF', indexTracked: 'NewBoard Index', narrowIndex: 'NewBoard Index', broadIndex: 'MSCI ACWI Index' })).toBe('EMERGING');
  });
});

describe('words of index names', () => {
  it('"(ex-US)" in parentheses belongs to the name, other parentheses do not', () => {
    for (const n of ['MSCI All Country World (ex-US) Growth Index (net div)', 'MSCI All Country World (ex-U.S.) Small Mid Cap Index', 'MSCI All Country World (excluding United States) Index']) expect(peerGroupForIndexName(n), n).toBe('INTL');
    expect(peerGroupForIndexName('MSCI ACWI (All Country World Index)')).toBe('GLOBAL');
    expect(peerGroupForIndexName('Russell 1000 Index (includes no emerging markets)')).toBe('US_LARGE_BLEND');
  });
  it('"frontier" names a market only as frontier markets, and a series number is no index family', () => {
    for (const n of ['MSCI Frontier Markets Index', 'MSCI Frontier 100 Index', 'MSCI Frontier Emerging Markets Index', 'MSCI Argentina Index']) expect(peerGroupForIndexName(n), n).toBe('EMERGING');
    expect(peerGroupForIndexName('Acme New Frontier U.S. Dividend Select 500 Index')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('Acme Pacific Dynamix Composite Index')).toBeNull();
    expect(peerGroupForIndexName('MSCI Pacific Index')).toBe('INTL_REGION');
    expect(peerGroupForIndexName('Acme Nasdaq-100 Dividend Multiplier Index Series 600')).toBe('US_LARGE_BLEND');
  });
});

describe('an index that picks its stocks by dividends, sales, cash flow, price rise or swings', () => {
  const f = { ...stocks(98, 1), isIndex: true, broadIndex: 'S&P 500 Index', sizePercentile: 62, styleScore: -0.23 };
  it('leaves size and style to the stocks of the fund', () => {
    for (const [name, indexTracked] of [['Acme U.S. Dividend ETF', 'Dow Jones U.S. Dividend 100 Index'], ['Acme S&P 500 Revenue ETF', 'S&P 500 Revenue-Weighted Index'], ['Acme S&P 500 High Dividend ETF', 'S&P 500 High Dividend Index']] as const)
      expect([code({ ...f, name, indexTracked }, before), code({ ...f, name, indexTracked })], name).toEqual(['US_LARGE_BLEND', 'US_LARGE_VALUE']);
    expect(code({ ...f, name: 'Acme S&P 500 Momentum ETF', indexTracked: 'S&P 500 Momentum Index', styleScore: 0.15 })).toBe('US_LARGE_GROWTH');
    expect(code({ ...f, name: 'Acme S&P 500 Low Volatility ETF', indexTracked: 'S&P 500 Low Volatility Index', sizePercentile: 80, styleScore: -0.15 })).toBe('US_MID_BLEND');
  });
  it('still decides when it says a style, and so does an index of the plain market', () => {
    expect(code({ ...f, name: 'Acme Growth ETF', indexTracked: 'Russell 1000 Growth Momentum Index', styleScore: 0.1 })).toBe('US_LARGE_GROWTH');
    expect(code({ ...f, name: 'Acme S&P 500 Index Fund', indexTracked: 'S&P 500 Index' })).toBe('US_LARGE_BLEND');
  });
  it('decides when nothing is known of the stocks', () => {
    expect(code({ ...f, name: 'Acme U.S. Dividend ETF', indexTracked: 'Dow Jones U.S. Dividend 100 Index', sizePercentile: null, styleScore: null })).toBe('US_LARGE_BLEND');
  });
});

describe('an index fund whose own name says a part of the market and whose filing names the whole', () => {
  const f = { ...stocks(92, 1), isIndex: true, name: 'Acme Small-Cap ETF', indexTracked: 'Bloomberg US 1000 Index', sizePercentile: 97, styleScore: -0.02 };
  it('goes by its name, also when the whole market is Bloomberg\'s', () => {
    expect([code(f, before), code(f)]).toEqual(['US_LARGE_BLEND', 'US_SMALL_BLEND']);
    expect(code({ ...f, indexTracked: 'S&P SmallCap 600 Value Index' })).toBe('US_SMALL_VALUE');
    expect(code({ ...f, name: 'Acme Stock ETF', indexTracked: 'S&P SmallCap 600 Value Index' })).toBe('US_SMALL_VALUE');
  });
});

describe('the style in a fund\'s own name beside an index that names only a size', () => {
  const f = { ...stocks(95, 2), name: 'Acme Small Cap Value Fund', broadIndex: 'Russell 3000 Index', narrowIndex: 'Russell 2000 Index', sizePercentile: 97, styleScore: -0.27 };
  it('counts when the stocks say the same, past the band of blend', () => {
    expect([code(f, before), code(f)]).toEqual(['US_SMALL_BLEND', 'US_SMALL_VALUE']);
    expect(place(f).reason).toContain('value by its own name');
    expect(code({ ...f, styleScore: -0.15 })).toBe('US_SMALL_BLEND');
    expect(code({ ...f, styleScore: 0.2 })).toBe('US_SMALL_BLEND');
    expect(code({ ...f, name: 'Acme Small Cap Fund' })).toBe('US_SMALL_BLEND');
  });
});

describe('a fund that holds mostly other funds', () => {
  const f = { ...stocks(4, 86, 22, { fundOfFundsPct: 88 }), name: 'Acme International Country Rotation ETF', broadIndex: 'MSCI ACWI ex USA Index', sectorTop: 'Technology', sectorConcentration: 80, topCountry: 'TW', topCountryPct: 80 };
  it('gets neither sector nor country from the few stocks it holds itself', () => {
    expect([code(f, before), code(f)]).toEqual(['SECTOR_TECHNOLOGY', 'INTL_LARGE_BLEND']);
    expect(code({ ...f, ...stocks(4, 86, 22, { fundOfFundsPct: 20 }) })).toBe('SECTOR_TECHNOLOGY');
  });
  it('nor its size and style', () => {
    const us = { ...stocks(90, 6, 0, { fundOfFundsPct: 96 }), name: 'Acme Equity Allocation Fund', sizePercentile: 86, styleScore: -0.4 };
    expect([code(us, before), code(us)]).toEqual(['US_MID_VALUE', 'US_LARGE_BLEND']);
  });
});

describe('words of sectors', () => {
  it('gold and commodity stock funds are sector funds', () => {
    const f = stocks(26, 71);
    expect(code({ ...f, name: 'Acme Gold Equity Fund' })).toBe('SECTOR_PRECIOUS_METALS');
    expect(code({ ...f, name: 'Acme Gold Explorers ETF', isIndex: true })).toBe('SECTOR_PRECIOUS_METALS');
    expect(code({ ...f, name: 'Acme Global Commodity Stock Fund' })).toBe('SECTOR_NATURAL_RESOURCES');
    expect(code({ ...f, name: 'Acme Resources Fund', narrowIndex: 'MSCI ACWI Commodity Producers Index' })).toBe('SECTOR_NATURAL_RESOURCES');
  });
  it('companies that carry oil and gas stand with the energy partnerships', () => {
    for (const n of ['Acme Midstream Fund', 'Acme Energy Infrastructure Fund', 'Acme North American Pipeline ETF']) expect(sectorOfText(n, { ownName: true }).group, n).toBe('SECTOR_ENERGY_LP');
    expect(sectorOfText('Acme Global Infrastructure Fund', { ownName: true }).group).toBe('SECTOR_INFRASTRUCTURE');
    expect(sectorOfText('Acme Energy Fund', { ownName: true }).group).toBe('SECTOR_ENERGY');
  });
  it('a bond fund of one industry is no stock fund of it', () => {
    expect(sectorNamed('Acme USD High Yield Bond Energy Sector ETF')).toBeNull();
    expect(code({ name: 'Acme USD High Yield Bond Energy Sector ETF', isIndex: true, indexTracked: 'ICE Diversified US Cash Pay High Yield Energy Index' })).toBe('BOND_HIGH_YIELD');
    expect(sectorNamed('Acme High Yield Equity Energy Fund')).toBe('Energy');
    expect(sectorNamed('Acme Variable Insurance Strategy Funds Trust')).toBeNull();
  });
  it('"Tech Leaders" of the Dorsey Wright indexes are technical leaders', () => {
    const f = { ...stocks(0, 97, 90), isIndex: true, name: 'Acme Emerging Markets Momentum ETF', indexTracked: 'Dorsey Wright Emerging Markets Tech Leaders Index (Net)' };
    expect(code(f)).toBe('EMERGING');
    expect(sectorNamed('Acme Tech Leaders ETF')).toBe('Tech Leaders');
  });
  it('"Comm Services" are communication services', () => {
    expect(code({ ...stocks(69, 30), name: 'Acme Global Comm Services ETF' })).toBe('SECTOR_COMMUNICATIONS');
  });
});

describe('the learned word "Markets Equity"', () => {
  it('means emerging markets only where no other markets are named', () => {
    const f = { ...stocks(1, 97), narrowIndex: 'MSCI EAFE Index' };
    for (const n of ['Acme International Developed Markets Equity ETF', 'Acme All International Markets Equity ETF']) expect(code({ ...f, name: n }), n).toBe('INTL_LARGE_BLEND');
    expect(code({ ...f, name: 'Acme Emerging Markets Equity Fund' })).toBe('EMERGING');
  });
});
