import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import * as U from '../src/ingest/universe.js';
import { assignPeerGroup, type AssetMix, type FundFacts } from '../src/engine/classify.js';

const p = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix> = {}): AssetMix => ({ equityPct: 97, bondPct: 0, cashPct: 3, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const plain = (name: string, o: Partial<FundFacts> = {}): FundFacts => ({ ...base, name, mix: mix(), equityDerivCount: 0, shortDerivCount: 0, derivCount: 0, ...o });
const on = (o: Record<string, unknown> = {}) => ({ ...p, strategyWordsYieldToHoldings: true, ...o }) as typeof p;
const split = { alternativesSplit: true };
const isAlt = (code: string) => code === 'ALTERNATIVES' || code.startsWith('ALT_');

describe('the setting: off by default, with its line', () => {
  it('peers.strategyWordsYieldToHoldings off; 90% or more in stocks', () => {
    expect(p).toMatchObject({ strategyWordsYieldToHoldings: false, strategyWordsMinStockPct: 90 });
  });
});

describe('a word that names a family, a theme or a style yields to holdings that are plainly a long-only stock fund', () => {
  it('off: with the alternative funds, as without the rule; on: placed by the rest of the ladder, with the word named in the reason', () => {
    const f = plain('Acme Trend Fund');
    expect(assignPeerGroup(f, p).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(f, { ...p, strategyWordsYieldToHoldings: false })).toEqual(assignPeerGroup(f, p));
    const d = assignPeerGroup(f, on());
    expect(d.code).toMatch(/^US_LARGE_/);
    expect(d.rule).toBe('holdings');
    expect(d.reason).toMatch(/; "Trend Fund" in the fund's name or index set aside: a word that names a strategy, but its holdings read as a stock fund with no strategy of derivatives: 97% stocks, and in its latest report no derivative on stocks or short derivative of a value above zero and no option on file \(short sales are not read\)$/);
    expect(isAlt(assignPeerGroup(f, on(split)).code)).toBe(false);
    expect(isAlt(assignPeerGroup(f, { ...p, ...split }).code)).toBe(true);
  });
  it('"Multi-Strategy", a plain "Leveraged", "Volatility", and the buffer families\' own names', () => {
    for (const name of ['Acme Small Cap Multi-Strategy Fund', 'Acme Leveraged Company Stock Fund', 'Acme Volatility Advantage Fund', 'Innovator Acme Frontier Tech ETF', 'TrueShares Acme Technology ETF', 'AllianzIM Acme Equity ETF', 'FT Vest Acme Dividend ETF']) {
      expect(isAlt(assignPeerGroup(plain(name), p).code), name).toBe(true);
      expect(isAlt(assignPeerGroup(plain(name), on()).code), name).toBe(false);
    }
  });
  it('"Hedged Equity" after a region or a currency word: a currency-hedged stock fund', () => {
    const f = plain('Acme Japan Hedged Equity Fund', { mix: mix({ usPct: 0, foreignPct: 100 }) });
    expect(isAlt(assignPeerGroup(f, p).code)).toBe(true);
    expect(assignPeerGroup(f, on()).code).toMatch(/^INTL_/);
  });
});

describe('not moved', () => {
  it('a word that names the strategy itself: hedged equity with no region, long/short, buffer, covered call, market neutral', () => {
    for (const name of ['Acme Hedged Equity Fund', 'Acme Long/Short Equity Fund', 'Acme U.S. Equity Buffer ETF', 'Acme Covered Call ETF', 'Acme Market Neutral Fund', 'Acme Managed Futures Strategy'])
      expect(assignPeerGroup(plain(name), on())).toEqual(assignPeerGroup(plain(name), p));
  });
  it('a buffer family\'s fund whose name also says buffer, or a trend fund whose name also says long/short', () => {
    for (const name of ['Innovator U.S. Equity Buffer ETF', 'Acme Trend Long/Short Fund', 'TrueShares Structured Outcome ETF'])
      expect(isAlt(assignPeerGroup(plain(name), on()).code), name).toBe(true);
  });
  it('a strong leveraged or inverse mark', () => {
    for (const name of ['Acme 2X Leveraged Technology ETF', 'Acme Daily Leveraged Bull 3X Fund'])
      expect(isAlt(assignPeerGroup(plain(name), on()).code), name).toBe(true);
  });
  it('holdings not plainly long-only stocks: under 90% stocks, stock derivatives, a short position, options, or derivatives not read', () => {
    const name = 'Acme Small Cap Multi-Strategy Fund';
    expect(assignPeerGroup(plain(name, { mix: mix({ equityPct: 85, bondPct: 10, cashPct: 5 }) }), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(plain(name, { equityDerivCount: 2, derivCount: 2 }), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(plain(name, { shortDerivCount: 1, derivCount: 1 }), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(plain(name, { options: { writtenCalls: 3, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 40, unplainOptions: 0 } as FundFacts['options'] }), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(plain(name, { equityDerivCount: null }), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(plain(name, { equityDerivCount: undefined }), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(plain(name, { mix: null }), on()).code).toBe('ALTERNATIVES');
  });
  it('a word in the index the fund tracks names the strategy of the index: the index rules still read it', () => {
    const f = plain('Acme Equity ETF', { isIndex: true, indexTracked: 'Acme U.S. Large Cap Buffer Index' });
    expect(assignPeerGroup(f, on())).toEqual(assignPeerGroup(f, p));
  });
  it('a fund the alternatives step does not read: as without the rule, word for word', () => {
    const f = plain('Acme Growth Fund');
    expect(assignPeerGroup(f, on())).toEqual(assignPeerGroup(f, p));
  });
});

describe('more cases', () => {
  it('the rule reads the option reading, so the profile build keeps it, and the option load is checked, while the switch is on', () => {
    const s = defaultSettings();
    const withIt = { ...s, peers: { ...s.peers, strategyWordsYieldToHoldings: true } };
    expect(U.readingRuleOn('options', s, null)).toBeNull();
    expect(U.readingRuleOn('options', withIt, null)).toBe('peers.strategyWordsYieldToHoldings');
    expect(U.loadRuleOn('options', withIt, null)).toBe('peers.strategyWordsYieldToHoldings');
  });
  it('the reason quotes the fund\'s name and index whole; only the text the word stood in is read without it', () => {
    const f = plain('Acme Japan Hedged Equity Fund', { isIndex: true, indexTracked: 'Acme Japan Hedged Equity Index', mix: mix({ usPct: 0, foreignPct: 100 }) });
    const d = assignPeerGroup(f, on());
    expect(isAlt(d.code)).toBe(false);
    expect(d.reason).not.toMatch(/ {2}/);
    expect(d.reason).not.toMatch(/"Acme Japan +(Fund|Index)"/);
    const t2 = plain('Acme Trend Fund', { narrowIndex: 'S&P 500 Low Volatility Index' });
    const d2 = assignPeerGroup(t2, on());
    expect(d2.reason).not.toMatch(/"S&P 500 Low +Index"/);
  });
  it('the word is set aside as a whole word, never inside "Low Volatility", "Leveraged Loan" or another word', () => {
    const f = plain('Acme Volatility Fund', { isIndex: true, indexTracked: 'S&P 500 Minimum Volatility Index' });
    expect(isAlt(assignPeerGroup(f, on()).code)).toBe(false);
    expect(assignPeerGroup(f, on()).reason).toMatch(/^Index fund tracking "S&P 500 Minimum Volatility Index"/);
  });
  it('"Hedged Equity" in the index the fund tracks is read with the region before it in that index', () => {
    const f = plain('Acme Japan Equity Fund', { isIndex: true, indexTracked: 'Acme Japan Hedged Equity Index', mix: mix({ usPct: 0, foreignPct: 100 }) });
    expect(isAlt(assignPeerGroup(f, p).code)).toBe(true);
    expect(isAlt(assignPeerGroup(f, on()).code)).toBe(false);
  });
  it('only into a stock, sector or real estate group', () => {
    expect(assignPeerGroup(plain('Acme Allocation Trend Fund', { mix: mix({ equityPct: 92, bondPct: 6, cashPct: 2 }) }), on({ allocationMultiAssetBand: true })).code).toBe('ALTERNATIVES');
  });
  it('a short derivative not read is not read as none; other derivatives beside the stocks keep the word', () => {
    expect(assignPeerGroup(plain('Acme Trend Fund', { shortDerivCount: null }), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(plain('Acme Trend Fund', { derivCount: 3, commodityDerivCount: 3 }), on()).code).toBe('ALTERNATIVES');
    expect(isAlt(assignPeerGroup(plain('Acme Japan Hedged Equity Fund', { derivCount: 8, mix: mix({ usPct: 0, foreignPct: 100 }) }), on()).code)).toBe(false);
  });
  it('the line, at its edge and from the settings', () => {
    expect(assignPeerGroup(plain('Acme Trend Fund', { mix: mix({ equityPct: 89.9, cashPct: 10.1 }) }), on()).code).toBe('ALTERNATIVES');
    expect(isAlt(assignPeerGroup(plain('Acme Trend Fund', { mix: mix({ equityPct: 90, cashPct: 10 }) }), on()).code)).toBe(false);
    expect(isAlt(assignPeerGroup(plain('Acme Trend Fund', { mix: mix({ equityPct: 89.9, cashPct: 10.1 }) }), on({ strategyWordsMinStockPct: 85 })).code)).toBe(false);
  });
  it('two yielding words in one name, "Trend Following", a weak "Bear", "International Hedged Equity" with options', () => {
    expect(isAlt(assignPeerGroup(plain('Acme Trend Multi-Strategy Fund'), on()).code)).toBe(false);
    expect(assignPeerGroup(plain('Acme Trend Following Fund'), on()).code).toBe('ALTERNATIVES');
    expect(isAlt(assignPeerGroup(plain('Acme Bear Fund'), on()).code)).toBe(isAlt(assignPeerGroup(plain('Acme Bear Fund'), p).code));
    const intl = plain('Acme International Hedged Equity Fund', { equityDerivCount: 6, derivCount: 6, options: { writtenCalls: 2, purchasedPuts: 2, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 90, unplainOptions: 0 } as FundFacts['options'] });
    expect(isAlt(assignPeerGroup(intl, on()).code)).toBe(true);
  });
  it('with the other switches on: the boundary, the leveraged rule, the completed look-through, funds of funds', () => {
    const all = on({ alternativesBoundary: true, leveragedToAlternatives: true, lookThroughComplete: true, fundOfFundsAllocation: true, alternativesSplit: true });
    expect(isAlt(assignPeerGroup(plain('Acme Trend Fund'), all).code)).toBe(false);
    expect(isAlt(assignPeerGroup(plain('Acme 3X Leveraged Trend Fund'), all).code)).toBe(true);
    expect(isAlt(assignPeerGroup(plain('Acme Trend Fund', { fullMix: { equityPct: 97, bondPct: 0, cashPct: 3, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, foreignPctByCurrency: 0, usEquityPct: 97, foreignEquityPct: 0, lookThroughPct: 40, leiPct: 0, mmfPct: 0, altFundsPct: 20, settled: true } }), all).code)).toBe(true);
  });
  it('off: every name of the lists placed as with the default settings', () => {
    for (const name of ['Acme Trend Fund', 'Acme Small Cap Multi-Strategy Fund', 'Acme Leveraged Company Stock Fund', 'Acme Volatility Advantage Fund', 'Innovator Acme Frontier Tech ETF', 'TrueShares Acme Technology ETF', 'AllianzIM Acme Equity ETF', 'FT Vest Acme Dividend ETF', 'Acme Japan Hedged Equity Fund'])
      expect(assignPeerGroup(plain(name), { ...p, strategyWordsYieldToHoldings: false, strategyWordsMinStockPct: 0 })).toEqual(assignPeerGroup(plain(name), p));
  });
});
