import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { assignPeerGroup, type AssetMix, type FundFacts } from '../src/engine/classify.js';

const p = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix> = {}): AssetMix => ({ equityPct: 99, bondPct: 0, cashPct: 1, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const on = (o: Record<string, unknown> = {}) => ({ ...p, indexIncomeWordsToOptionIncome: true, ...o }) as typeof p;
const split = { alternativesSplit: true };
const idx = (name: string, indexTracked: string, o: Partial<FundFacts> = {}) => ({ ...base, name, isIndex: true, indexTracked, mix: mix(), ...o }) as FundFacts;

describe('the setting: off by default', () => {
  it('peers.indexIncomeWordsToOptionIncome off', () => {
    expect(p.indexIncomeWordsToOptionIncome).toBe(false);
  });
});

describe('a fund placed by its stock index whose own name or index names an option income strategy', () => {
  const f = idx('Acme S&P 500 High Income ETF', 'S&P 500 Index');
  it('off: with the stock funds by its index, as without the rule', () => {
    expect(assignPeerGroup(f, p)).toMatchObject({ code: 'US_LARGE_BLEND', rule: 'index' });
    expect(assignPeerGroup(f, { ...p, ...split }).code).toBe('US_LARGE_BLEND');
  });
  it('on: the option income funds with the split, the one alternatives group without, with the reason in words', () => {
    const d = assignPeerGroup(f, on(split));
    expect(d.code).toBe('ALT_DERIVATIVE_INCOME');
    expect(d.rule).toBe('index');
    expect(d.reason).toMatch(/; "High Income" in its name or index, beside the stock index it is built on, names an option income strategy: not a stock fund of that index$/);
    expect(assignPeerGroup(f, on()).code).toBe('ALTERNATIVES');
  });
  it('"Risk Managed Income" and "Target Income", in the name or in the index', () => {
    expect(assignPeerGroup(idx('Acme Nasdaq 100 Risk Managed Income ETF', 'Nasdaq-100 Index'), on(split)).code).toBe('ALT_DERIVATIVE_INCOME');
    expect(assignPeerGroup(idx('Acme Dividend Aristocrats Fund', 'S&P 500 Dividend Aristocrats Target Income Index'), on(split)).code).toBe('ALT_DERIVATIVE_INCOME');
    expect(assignPeerGroup(idx('Acme Small Cap Fund', 'Russell 2000 Premium-Income Index'), { ...p, ...split }).code).toBe('US_SMALL_BLEND');
    expect(assignPeerGroup(idx('Acme Small Cap Fund', 'Russell 2000 Premium-Income Index'), on(split)).code).toBe('ALT_DERIVATIVE_INCOME');
    expect(assignPeerGroup(idx('Acme S&P 500 High‑Income ETF', 'S&P 500 Index'), on(split)).code).toBe('ALT_DERIVATIVE_INCOME');
    expect(assignPeerGroup(idx('Acme Nasdaq-100 Enhanced Income ETF', 'Nasdaq-100 Index'), on(split)).code).toBe('ALT_DERIVATIVE_INCOME');
  });
});

describe('not moved', () => {
  it('a fund placed by its holdings, whatever its name says (a stock income fund, a high income bond fund)', () => {
    const own = { ...base, name: 'Acme Equity High Income Fund', mix: mix() } as FundFacts;
    expect(assignPeerGroup(own, on(split))).toEqual(assignPeerGroup(own, { ...p, ...split }));
    const bond = { ...base, name: 'Acme High Income Fund', mix: mix({ equityPct: 0, bondPct: 96, cashPct: 4 }), highYieldPct: 80 } as FundFacts;
    expect(assignPeerGroup(bond, on(split))).toEqual(assignPeerGroup(bond, { ...p, ...split }));
  });
  it('a fund placed by a bond index (a high income bond index fund)', () => {
    const b = idx('Acme High Income Bond ETF', 'Bloomberg US Corporate High Yield Index', { mix: mix({ equityPct: 0, bondPct: 98, cashPct: 2 }), highYieldPct: 90 });
    expect(assignPeerGroup(b, on(split))).toEqual(assignPeerGroup(b, { ...p, ...split }));
  });
  it('an income word that names no option strategy: "Equity Income", "Dividend Income"', () => {
    for (const [n, i] of [['Acme Equity Income ETF', 'S&P 500 Equity Income Index'], ['Acme Dividend Income ETF', 'S&P 500 Dividend Income Index']])
      expect(assignPeerGroup(idx(n, i), on(split))).toEqual(assignPeerGroup(idx(n, i), { ...p, ...split }));
  });
  it('a fund placed by its index with no such words', () => {
    const f = idx('Acme 500 Index Fund', 'S&P 500 Index');
    expect(assignPeerGroup(f, on(split))).toEqual(assignPeerGroup(f, { ...p, ...split }));
  });
});

describe('more cases', () => {
  it('the words are read only in a text that is itself a stock index or a stock index fund\'s name: a closed-end fund high income index placed by the broad index is not moved', () => {
    const f = { ...base, name: 'Acme High Income ETF', isIndex: true, indexTracked: 'Acme Closed-End Fund High Income Index', broadIndex: 'S&P 500 Index', mix: mix({ equityPct: 40, bondPct: 5, cashPct: 2, otherPct: 53, fundOfFundsPct: 95 }) } as FundFacts;
    expect(assignPeerGroup(f, on(split))).toEqual(assignPeerGroup(f, { ...p, ...split }));
  });
  it('an active fund compared with a stock index in its shareholder report: not moved by its own income words', () => {
    const f = { ...base, name: 'Acme Equity High Income Fund', narrowIndex: 'Russell 1000 Value Index', mix: mix() } as FundFacts;
    expect(assignPeerGroup(f, on(split))).toEqual(assignPeerGroup(f, { ...p, ...split }));
  });
  it('a fund the option reading places (optionFundsByHoldings with the split) keeps that place and its reason', () => {
    const outcome = { writtenCalls: 1, purchasedPuts: 1, writtenPuts: 1, purchasedCalls: 1, writtenCallCoverPct: 104, unplainOptions: 0, purchasedPutCoverPct: 98, expirations: 1, strikes: 4, lowestWrittenCallStrike: 6900, highestPurchasedPutStrike: 6000 };
    const f = idx('Acme S&P 500 Enhanced Income ETF', 'S&P 500 Index', { mix: mix({ equityPct: 0, bondPct: 0, cashPct: 100 }), options: outcome });
    const opt = { ...split, optionFundsByHoldings: true };
    expect(assignPeerGroup(f, on(opt))).toEqual(assignPeerGroup(f, { ...p, ...opt }));
  });
  it('a strong leveraged or inverse mark goes to the trading groups, not to option income', () => {
    const f = idx('Acme S&P 500 1.5X High Income ETF', 'S&P 500 Index');
    expect(assignPeerGroup(f, on({ ...split, leveragedToAlternatives: true })).code).toBe(assignPeerGroup(f, { ...p, ...split, leveragedToAlternatives: true }).code);
  });
  it('with the strategy words on as well, a family-named target income index fund goes to option income', () => {
    const f = idx('FT Vest Acme Dividend Target Income ETF', 'Acme S&P 500 Dividend Target Income Index', { equityDerivCount: 0, shortDerivCount: 0, derivCount: 0 });
    expect(assignPeerGroup(f, on({ ...split, strategyWordsYieldToHoldings: true })).code).toBe('ALT_DERIVATIVE_INCOME');
  });
  it('international index funds; a sector index fund is not moved', () => {
    expect(assignPeerGroup(idx('Acme MSCI EAFE High Income ETF', 'MSCI EAFE Index', { mix: mix({ usPct: 0, foreignPct: 100 }) }), on(split)).code).toBe('ALT_DERIVATIVE_INCOME');
    const sec = idx('Acme Technology High Income ETF', 'Technology Select Sector Index');
    expect(assignPeerGroup(sec, on(split))).toEqual(assignPeerGroup(sec, { ...p, ...split }));
  });
});
