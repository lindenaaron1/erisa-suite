import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../src/config/settings.js';
import { assignPeerGroup, isWholeUsMarket, peerGroupForIndexName, segmentNamed, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import { narrowIndexOf, trackedIndexOf, type IndexName } from '../src/funds/index-names.js';

const s = defaultSettings().peers;
const mix: AssetMix = { equityPct: 98, bondPct: 0, cashPct: 2, otherPct: 0, usPct: 97, foreignPct: 3, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 };
const fund = (o: Partial<FundFacts>): FundFacts => ({ name: 'Acme Fund', isTargetDate: null, isIndex: false, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix, sizePercentile: null, styleScore: null, ...o } as FundFacts);
const code = (o: Partial<FundFacts>, rules = s): string | null => assignPeerGroup(fund(o), rules).code;

describe('the company size in an index name', () => {
  const groups: Array<[string, string[]]> = [
    ['US_MID_BLEND', ['Russell 2500 Index', 'Russell 2500™ Index', 'S&P 1000 Index', 'S & P 1000', 'Dow Jones U.S. Extended Equity Market Index', 'S&P Completeness Index', 'MSCI US Small + Mid Cap 2200 Index', 'Russell Small-Mid Cap Index', 'MSCI USA SMID Cap Index', 'Wilshire 4500 Completion Index', 'S&P MidCap 400 Index', 'Russell Midcap Index']],
    ['US_MID_GROWTH', ['Russell 2500 Growth Index', 'Russell Midcap Growth Index']],
    ['US_MID_VALUE', ['Russell 2500 Value Index']],
    ['US_LARGE_BLEND', ['S&P 500 Index', 'S&P 100 Index', 'S&P Composite 1500 Index', 'Russell 1000 Index', 'Russell 3000 Index', 'S&P 900 Index', 'Dow Jones Wilshire 5000 Index', 'MSCI KLD 400 Social Index', 'Bloomberg US Large & Mid Cap Index', 'Large/Mid Cap Equity Index', 'Dow Jones U.S. Total Stock Market Index', 'S&P 500 Equal Weight Index', 'MSCI U.S. Investable Market 2500 Index', 'S&P 500 Quality, Value & Momentum Top 90% Multi-Factor Index']],
    ['US_LARGE_GROWTH', ['Nasdaq-100 Index', 'NASDAQ 100 Total Return Index', 'Russell 1000 Growth Index']],
    ['US_LARGE_BLEND', ['Nasdaq-100 Equal Weighted Index', 'NASDAQ-100 Ex-Tech Sector Index', 'S&P 500 Ex-Energy Index', 'S&P 500 Ex-Financials and Real Estate Index', 'Acme Global Climate 500 North America Select Index', 'S&P 500 Ex-Information Technology Index', 'S&P 500 Ex-Health Care Index', 'Acme US Large Cap Dividend Multiplier Index - Series 400']],
    ['BOND_HIGH_YIELD', ['Bloomberg US HY Fallen Angel 3% Capped Index']],
    ['US_SMALL_VALUE', ['Russell 2000 Focused Value Factor Index']],
    ['REAL_ESTATE', ['S&P Global ex-U.S. Property Index', 'Acme US Mortgage REITs Index', 'Acme Industrial Real Estate Index', 'Acme Data & Infrastructure Real Estate Index', 'International Developed Real Estate ex-US Index']],
    ['US_MID_VALUE', ['S&P MidCap 400 High Momentum Value Index']],
    ['US_LARGE_VALUE', ['Russell 1000 Value Index']],
    ['US_SMALL_BLEND', ['Russell 2000 Index', 'S&P SmallCap 600 Index', 'CRSP US Small Cap Index', 'Russell Microcap Index', 'Russell 2000 Dividend Growth Index']],
    ['INTL', ['MSCI AC World ex USA Index', 'MSCI AC World Index ex USA Net (USD)', 'MSCI ACW Ex-US Index', 'MSCI ACW IndexSM Ex-U.S.', 'MSCI AC World ex USA Small Cap Index']],
    ['GLOBAL', ['MSCI AC World Index', 'MSCI AC World Small Cap Index (net)', 'MSCI AC World Mid Cap Growth Index', 'MSCI ACW Index (Net)']],
    ['US_SMALL_GROWTH', ['Russell 2000 Growth Index', 'S&P SmallCap 600 Growth Index']],
    ['INTL', ['MSCI World ex United States Index', 'FTSE Developed ex the United States Index', 'MSCI ACWI ex United States Index', 'Dow Jones Global ex-U.S. Select Index', 'Acme Foreign Small/Mid Growth Average']],
    ['GLOBAL', ['MSCI Global Small/Mid Cap Index', 'Acme Global Market Large Mid Index']],
    ['EMERGING', ['Bloomberg EM Large, Mid, and Small Cap Index']],
    ['CASH', ['ICE 0-3 Month US Treasury Securities Index', 'Bloomberg U.S. Treasury 3-6 Month Index']],
  ];
  for (const [group, names] of groups) it(`gives ${group} for ${names.length} names`, () => {
    for (const name of names) expect(peerGroupForIndexName(name), name).toBe(group);
  });
  it('finds none in a name that only says stocks, or in a part of a longer number', () => {
    for (const name of ['Acme Equity Funds Index', 'Acme Midwest Stock Index', 'Acme 15000 Stock Index']) expect(segmentNamed(name), name).toBeNull();
    expect(segmentNamed('Russell 2500 Index')).toBe('US_MID_BLEND');
    expect(segmentNamed('Acme Global Cash Leaders 100 Index')).toBeNull();
  });
  it('knows the names of the whole U.S. market', () => {
    expect(['S&P 500 Index', 'Russell 3000 Index', 'Russell 1000 Total Return Index'].map(isWholeUsMarket)).toEqual([true, true, true]);
    expect(['Russell 2500 Index', 'Russell 1000 Value Index', null].map(isWholeUsMarket)).toEqual([false, false, false]);
  });
});

describe('a report that gives the fund\'s own part of the market as its broad index', () => {
  const small = { broadIndex: 'Russell 2000 Growth Index', narrowIndex: 'Russell 3000 Index', sizePercentile: 97, styleScore: 0.5 };
  it('places the fund by that part, not by the whole market', () => {
    expect(code(small)).toBe('US_SMALL_GROWTH');
    expect(code(small, { ...s, ownStocksBeforeWholeMarket: false })).toBe('US_LARGE_BLEND');
    expect(code({ ...small, isIndex: true, name: 'Acme Aristocrats ETF', indexTracked: 'S&P 500 Index', broadIndex: 'S&P MidCap 400 Index', narrowIndex: 'S&P 500 Index', sizePercentile: 88, styleScore: -0.1 })).toBe('US_MID_BLEND');
  });
  it('lets the name of an index fund that says a part count more than the whole market', () => {
    const f = { isIndex: true, name: 'Acme Mid Cap Growth ETF', indexTracked: 'S&P Composite 1500 Index', broadIndex: 'S&P Composite 1500 Index', sizePercentile: 88, styleScore: 0.5 };
    expect(code(f)).toBe('US_MID_GROWTH');
    expect(code({ ...f, name: 'Acme Total Market ETF', sizePercentile: 48, styleScore: 0 })).toBe('US_LARGE_BLEND');
  });
  it('takes the index an index fund is compared with when its own names no group', () => {
    const bonds = { ...mix, equityPct: 0, bondPct: 97, cashPct: 3 };
    expect(assignPeerGroup(fund({ isIndex: true, name: 'Acme Rising Stars ETF', indexTracked: 'Acme Rising Stars Index', narrowIndex: 'Bloomberg U.S. Corporate High Yield Index', broadIndex: 'Bloomberg U.S. Aggregate Bond Index', mix: bonds }), s)).toMatchObject({ code: 'BOND_HIGH_YIELD', reason: expect.stringContaining('compares it with') });
  });
  it('gives a fund that holds stocks and bonds no bond group for the bond index of its report', () => {
    const balanced = { name: 'Acme Conservative Income Portfolio', broadIndex: 'S&P 500 Index', narrowIndex: 'Bloomberg U.S. Aggregate Bond Index', mix: { ...mix, equityPct: 37, bondPct: 55, cashPct: 6 } };
    expect(code(balanced)).toBe('ALLOC_MODERATE');
    expect(code(balanced, { ...s, ownStocksBeforeWholeMarket: false })).toBe('BOND_CORE');
    expect(code({ ...balanced, narrowIndex: 'ICE BofA US High Yield Index', mix: { ...mix, equityPct: 27, bondPct: 66, cashPct: 6 } })).toBe('BOND_HIGH_YIELD');
  });
  it('gives a fund that holds a good part in bonds no stock group for the stock index of its report', () => {
    const balanced = { name: 'Acme Total Return Portfolio', broadIndex: 'S&P 500 Index', narrowIndex: 'MSCI ACWI ex USA Index', mix: { ...mix, equityPct: 64, bondPct: 30, cashPct: 6 } };
    expect(code(balanced)).toBe('ALLOC_BALANCED');
    expect(code({ ...balanced, narrowIndex: 'S&P 500 Index', mix: { ...mix, equityPct: 42, bondPct: 58, cashPct: 0 } })).toBe('ALLOC_MODERATE');
    expect(code(balanced, { ...s, ownStocksBeforeWholeMarket: false })).toMatch(/^INTL/);
    // a few bonds beside the stocks change nothing, and an index of one sector or of real estate still says what it is
    expect(code({ ...balanced, narrowIndex: 'Russell 1000 Value Index', mix: { ...mix, equityPct: 74, bondPct: 24, cashPct: 2 } })).toBe('US_LARGE_VALUE');
    expect(code({ ...balanced, narrowIndex: 'MSCI US REIT Index', mix: { ...mix, equityPct: 65, bondPct: 30, cashPct: 5 } })).toBe('REAL_ESTATE');
  });
  it('gives an index without a style the style of the index it is compared with, when the fund holds such stocks', () => {
    const cows = { isIndex: true, name: 'Acme Cash Leaders 100 ETF', indexTracked: 'Acme US Cash Leaders 100 Index', broadIndex: 'S&P 500 Index', narrowIndex: 'Russell 1000 Value Index', sizePercentile: 60, styleScore: -0.6 };
    expect(assignPeerGroup(fund(cows), s)).toMatchObject({ code: 'US_LARGE_VALUE', reason: expect.stringContaining('Acme US Cash Leaders 100 Index') });
    expect(code({ ...cows, styleScore: 0.1 })).toBe('US_LARGE_BLEND');
    // the style over three years counts before the one of the latest report, as everywhere
    expect(code({ ...cows, styleScore: 0.1, longerTerm: { sizePercentile: 60, styleScore: -0.6, styleReports: 12, equityShare: null, foreignPct: null, mixReports: null } })).toBe('US_LARGE_VALUE');
    expect(code({ ...cows, narrowIndex: 'Russell 2000 Value Index' })).toBe('US_LARGE_BLEND');
    expect(code({ ...cows, indexTracked: 'S&P 500 Index' })).toBe('US_LARGE_BLEND');
  });
  it('does not place a flexible bond fund among ultra-short bonds because it wants to beat Treasury bills', () => {
    const bonds = (o: Partial<FundFacts>) => code({ name: 'Acme Strategic Income Fund', narrowIndex: 'ICE BofA 3-Month U.S. Treasury Bill Index', broadIndex: 'Bloomberg U.S. Aggregate Bond Index', mix: { ...mix, equityPct: 1, bondPct: 93, cashPct: 6 }, durationYears: 4, ...o });
    expect(bonds({})).toBe('BOND_CORE');
    expect(bonds({ durationYears: 0.9 })).toBe('CASH');
    expect(bonds({ durationYears: 0.9, highYieldPct: 80 })).not.toBe('CASH');
    expect(bonds({ name: 'Acme Ultra-Short Income Fund', durationYears: 2.9 })).toBe('CASH');
    expect(bonds({ durationYears: null })).toBe('CASH');
  });
  it('changes nothing for the usual report, or for a foreign or bond index', () => {
    expect(code({ broadIndex: 'Russell 3000 Index', narrowIndex: 'Russell 2000 Growth Index', sizePercentile: 97, styleScore: 0.5 })).toBe('US_SMALL_GROWTH');
    expect(code({ broadIndex: 'Russell 1000 Index', narrowIndex: 'S&P 500 Index', sizePercentile: 40, styleScore: 0 })).toBe('US_LARGE_BLEND');
  });
});

describe('an index name that only says stocks', () => {
  it('leaves the group to the stocks the fund holds', () => {
    expect(code({ narrowIndex: 'Acme Equity Income Funds Index', broadIndex: 'S&P 500 Index', sizePercentile: 30, styleScore: -0.6 })).toBe('US_LARGE_VALUE');
  });
  it('still gives a group when nothing is known of the stocks', () => {
    expect(code({ narrowIndex: 'Acme Equity Income Funds Index', broadIndex: 'S&P 500 Index' })).toBe('US_LARGE_BLEND');
  });
});

describe('the index chosen from a fund\'s filings', () => {
  const names = (kind: string, ...all: string[]): IndexName[] => all.map((index_name) => ({ index_kind: kind, index_name }));
  it('takes the narrower additional index, and one that only says stocks last', () => {
    expect(narrowIndexOf(names('additional', 'S&P 500 Index', 'Acme U.S. Leveraged Stock Linked Index', 'Russell Midcap Index'))).toBe('Russell Midcap Index');
    // any other name keeps its place: the blended index of an allocation fund stands before its parts
    expect(narrowIndexOf(names('additional', 'Acme Moderate Blended Index', 'Bloomberg U.S. Corporate Bond Index'))).toBe('Acme Moderate Blended Index');
    expect(narrowIndexOf(names('additional', 'Russell 3000 Index'))).toBe('Russell 3000 Index');
    expect(narrowIndexOf(names('broad', 'Russell 3000 Index'))).toBeNull();
  });
  it('knows the index of the whole world written in words as a whole market', () => {
    expect(trackedIndexOf([...names('broad', 'MSCI All Country World Index (Net)'), ...names('additional', 'MSCI World Index (Net)')], 'Example MSCI World ETF')).toBe('MSCI World Index (Net)');
    expect(trackedIndexOf([...names('broad', 'MSCI AC World Index'), ...names('additional', 'MSCI World Small Cap Index (Net)')], 'Example MSCI World Small-Cap ETF')).toBe('MSCI World Small Cap Index (Net)');
    expect(narrowIndexOf(names('additional', 'MSCI All Country World Index', 'Russell 2000 Growth Index'))).toBe('Russell 2000 Growth Index');
    expect(narrowIndexOf(names('additional', 'MSCI All Country World ex US Index', 'MSCI All Country World ex US Value Index'))).toBe('MSCI All Country World ex US Value Index');
    // a mix made for the fund to be compared with is not one market
    expect(narrowIndexOf(names('additional', '60% MSCI All Country World Index / 40% Example World Bond Index', 'Example World Bond Index'))).toBe('60% MSCI All Country World Index / 40% Example World Bond Index');
  });
  it('follows the index of the prospectus when it says more of the fund\'s words than the broad one', () => {
    expect(trackedIndexOf([...names('broad', 'Bloomberg US Treasury Index'), ...names('prospectus', 'Bloomberg US Treasury Index', 'Bloomberg US Treasury 10 Year Duration Index')], 'Example Bloomberg Ten Year Target Duration US Treasury ETF')).toBe('Bloomberg US Treasury 10 Year Duration Index');
    expect(trackedIndexOf([...names('broad', 'MSCI Emerging Markets Index'), ...names('prospectus', 'MSCI Emerging Markets Value Index', 'Acme Emerging Markets High Dividend Index')], 'Acme Emerging Markets High Dividend Fund')).toBe('Acme Emerging Markets High Dividend Index');
    // as many words: the broad index of the report, which is newer
    expect(trackedIndexOf([...names('broad', 'Example Clean Water Index'), ...names('prospectus', 'Example Clean Water Index (Old)')], 'Example Clean Water ETF')).toBe('Example Clean Water Index');
  });
  it('follows the index in the fund\'s own words before one it is only compared with', () => {
    expect(trackedIndexOf([...names('additional', 'Russell 1000 Value Index'), ...names('broad', 'Acme US Cash Leaders 100 Index')], 'Acme US Cash Leaders 100 ETF')).toBe('Acme US Cash Leaders 100 Index');
    expect(trackedIndexOf([...names('additional', 'Example Growth Leaders Index'), ...names('broad', 'Example Leaders Index')], 'Example Growth Leaders ETF')).toBe('Example Growth Leaders Index');
    expect(trackedIndexOf([...names('additional', 'Acme Midstream Index', 'Acme Clean Water Index'), ...names('broad', 'S&P 500 Index')], 'Example Clean Water ETF')).toBe('Acme Clean Water Index');
    expect(trackedIndexOf([...names('additional', 'S&P 500 Index'), ...names('broad', 'S&P MidCap 400 Dividend Aristocrats Index')], 'Example S&P MidCap 400 Dividend Aristocrats ETF')).toBe('S&P MidCap 400 Dividend Aristocrats Index');
    expect(trackedIndexOf([...names('broad', 'S&P 500 Index')], 'Example 500 Index Fund')).toBe('S&P 500 Index');
    expect(trackedIndexOf([], 'Example 500 Index Fund')).toBeNull();
    // a part of the S&P 500 is not the whole market, and "MidCap" is "Mid Cap"
    expect(trackedIndexOf([...names('additional', 'S&P 500 TR USD'), ...names('broad', 'S&P 500 Dividend Aristocrats Index')], 'Example S&P 500 Dividend Aristocrats ETF')).toBe('S&P 500 Dividend Aristocrats Index');
    expect(trackedIndexOf([...names('additional', 'S&P Composite 1500 Index'), ...names('broad', 'S&P MidCap 400 Growth Index')], 'Mid-Cap Example')).toBe('S&P MidCap 400 Growth Index');
  });
});
