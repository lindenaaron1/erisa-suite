import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import * as U from '../src/ingest/universe.js';
import { assignPeerGroup, type AssetMix, type FundFacts, type OptionReading } from '../src/engine/classify.js';

const p = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix> = {}): AssetMix => ({ equityPct: 98, bondPct: 0, cashPct: 2, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const opts = (o: Partial<OptionReading> = {}): OptionReading => ({ writtenCalls: 4, purchasedPuts: 4, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 98, unplainOptions: 0, purchasedPutCoverPct: 97, expirations: 3, strikes: 8, lowestWrittenCallStrike: 7200, highestPurchasedPutStrike: 6400, ...o });
const on = (o: Record<string, unknown> = {}) => ({ ...p, optionOverlaysByHoldings: true, ...o }) as typeof p;
const split = { alternativesSplit: true };
const collar = (o: Partial<FundFacts> = {}) => ({ ...base, name: 'Acme Large Cap Fund', mix: mix(), equityDerivCount: 8, derivCount: 8, options: opts(), ...o }) as FundFacts;
const calls = (o: Partial<FundFacts> = {}) => ({ ...base, name: 'Acme Weekly Distribution ETF', mix: mix({ equityPct: 0, bondPct: 0, cashPct: 100 }), equityDerivCount: 2, derivCount: 2,
  options: opts({ writtenCalls: 1, purchasedPuts: 0, purchasedCalls: 2, writtenCallCoverPct: 101, purchasedPutCoverPct: 0, highestPurchasedPutStrike: null }), ...o }) as FundFacts;

describe('the setting: off by default', () => {
  it('peers.optionOverlaysByHoldings off', () => {
    expect(p.optionOverlaysByHoldings).toBe(false);
  });
  it('it reads the option reading: the profile build keeps that reading while the switch is on', () => {
    const s = defaultSettings();
    expect(U.readingRuleOn('options', s, null)).toBeNull();
    expect(U.readingRuleOn('options', { ...s, peers: { ...s.peers, optionOverlaysByHoldings: true } }, null)).toBe('peers.optionOverlaysByHoldings');
  });
});

describe('a collar: a stock fund that writes calls and buys puts covering its stocks', () => {
  it('off: with the stock funds, as without the rule', () => {
    expect(assignPeerGroup(collar(), p).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(collar(), { ...p, ...split, optionFundsByHoldings: true }).code).toBe('US_LARGE_BLEND');
  });
  it('on: the hedged stock funds with the split, the one alternatives group without, with the reason in words', () => {
    const d = assignPeerGroup(collar(), on(split));
    expect(d.code).toBe('ALT_EQUITY_HEDGED');
    expect(d.rule).toBe('holdings');
    expect(d.reason).toBe(`${assignPeerGroup(collar(), p).reason}; its written call options cover 98% of its net assets and its purchased put options 97% (its Form N-PORT report), with 98% of its holdings in stocks: a collar on the stocks it holds, ranked with the equity hedged funds`);
    expect(assignPeerGroup(collar(), on()).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup(collar(), on()).reason).toMatch(/: a collar on the stocks it holds, ranked with the alternative funds$/);
  });
  it('not moved: calls or puts covering under half its net assets, or over the lines; no puts; terms not plain; no reading; under half in stocks', () => {
    for (const o of [{ writtenCallCoverPct: 30 }, { purchasedPutCoverPct: 20 }, { writtenCallCoverPct: 400 }, { purchasedPutCoverPct: 900 }, { purchasedPuts: 0, purchasedPutCoverPct: 0 }, { unplainOptions: 2 }, { writtenCallCoverPct: null }, { purchasedPutCoverPct: null }])
      expect(assignPeerGroup(collar({ options: opts(o) }), on(split)).code, JSON.stringify(o)).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(collar({ options: null }), on(split)).code).toBe('US_LARGE_BLEND');
    expect(assignPeerGroup(collar({ options: undefined }), on(split)).code).toBe('US_LARGE_BLEND');
  });
  it('not moved: a fund placed by its index, a sector fund, or a fund the alternatives step already reads', () => {
    const idx = collar({ isIndex: true, indexTracked: 'S&P 500 Index' });
    expect(assignPeerGroup(idx, on(split))).toEqual(assignPeerGroup(idx, { ...p, ...split }));
    const named = collar({ name: 'Acme Covered Call Fund' });
    expect(assignPeerGroup(named, on(split))).toEqual(assignPeerGroup(named, { ...p, ...split }));
  });
});

describe('written calls on stocks, held beside bonds or cash as collateral', () => {
  it('off: with the cash or bond funds its collateral places it with', () => {
    expect(assignPeerGroup(calls(), p).code).toBe('CASH');
  });
  it('on: the option income funds with the split, the one alternatives group without, with the reason in words', () => {
    const d = assignPeerGroup(calls(), on(split));
    expect(d.code).toBe('ALT_DERIVATIVE_INCOME');
    expect(d.rule).toBe('holdings');
    expect(d.reason).toBe(`${assignPeerGroup(calls(), p).reason}; its written equity call options cover 101% of its net assets, beside purchased calls or other equity derivatives and with no put options, with 0% of its holdings in stocks (its Form N-PORT report): calls written on stocks it does not hold, its bonds and cash their collateral, as option income funds write calls`);
    expect(assignPeerGroup(calls({ mix: mix({ equityPct: 9.96, bondPct: 88, cashPct: 2.04 }), avgYearsToMaturity: 0.3 }), on(split)).reason).toMatch(/with 9\.96% of its holdings in stocks/);
    expect(assignPeerGroup(calls(), on()).code).toBe('ALTERNATIVES');
    const bonds = calls({ mix: mix({ equityPct: 0, bondPct: 97, cashPct: 3 }), avgYearsToMaturity: 0.3 });
    expect(assignPeerGroup(bonds, p).code).not.toMatch(/^ALT/);
    expect(assignPeerGroup(bonds, on(split)).code).toBe('ALT_DERIVATIVE_INCOME');
  });
  it('not moved: written puts beside them (a put spread, an iron condor, a box), puts alone, cover outside the lines, stocks of 10% or more', () => {
    for (const o of [{ writtenPuts: 2 }, { writtenCalls: 0, writtenCallCoverPct: 0, purchasedPuts: 3, purchasedPutCoverPct: 90 }, { writtenCallCoverPct: 30 }, { writtenCallCoverPct: 800 }, { unplainOptions: 1 }])
      expect(assignPeerGroup(calls({ options: opts({ writtenCalls: 1, purchasedPuts: 0, purchasedCalls: 2, writtenCallCoverPct: 101, purchasedPutCoverPct: 0, ...o }) }), on(split)).code, JSON.stringify(o)).toBe('CASH');
    expect(assignPeerGroup(calls({ equityDerivCount: 0 }), on(split)).code).toBe('CASH');
    expect(assignPeerGroup(calls({ options: null }), on(split)).code).toBe('CASH');
  });
});

describe('every other fund: as without the rule, word for word', () => {
  it('a stock fund with no options, a bond fund with no options', () => {
    const s = { ...base, name: 'Acme Growth Fund', mix: mix() } as FundFacts;
    expect(assignPeerGroup(s, on(split))).toEqual(assignPeerGroup(s, { ...p, ...split }));
    const b = { ...base, name: 'Acme Bond Fund', mix: mix({ equityPct: 0, bondPct: 98, cashPct: 2 }), avgYearsToMaturity: 7 } as FundFacts;
    expect(assignPeerGroup(b, on(split))).toEqual(assignPeerGroup(b, { ...p, ...split }));
  });
});

describe('more cases', () => {
  it('a fund of funds with a collar goes to the hedged stock funds with the funds-of-funds switch on as well', () => {
    const f = collar({ name: 'Acme Large Cap Moderate Fund', mix: mix({ fundOfFundsPct: 99 }) });
    expect(assignPeerGroup(f, { ...p, ...split, fundOfFundsAllocation: true }).code).toBe('ALLOC_AGGRESSIVE');
    expect(assignPeerGroup(f, on({ ...split, fundOfFundsAllocation: true })).code).toBe('ALT_EQUITY_HEDGED');
  });
  it('calls written on collateral need a long leg and no put: naked calls, a synthetic short, a synthetic collar are not moved', () => {
    const shape = (o: Partial<OptionReading>, ed = 2) => assignPeerGroup(calls({ equityDerivCount: ed, options: opts({ writtenCalls: 1, purchasedPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 101, purchasedPutCoverPct: 0, ...o }) }), on(split)).code;
    expect(shape({}, 0)).toBe('CASH');
    expect(shape({ purchasedPuts: 1, purchasedPutCoverPct: 100 }, 1)).toBe('CASH');
    expect(shape({ purchasedPuts: 1, purchasedCalls: 1, purchasedPutCoverPct: 100 })).toBe('CASH');
    expect(shape({ purchasedCalls: 2 })).toBe('ALT_DERIVATIVE_INCOME');
    expect(shape({}, 1)).toBe('ALT_DERIVATIVE_INCOME');
  });
  it('the option load is checked while the switch is on', () => {
    const s = defaultSettings();
    expect(U.loadRuleOn('options', { ...s, peers: { ...s.peers, optionOverlaysByHoldings: true } }, null)).toBe('peers.optionOverlaysByHoldings');
    expect(U.readingRuleOn('options', s, { optionOverlaysByHoldings: true })).toBe('peers.optionOverlaysByHoldings (the peer run in effect)');
  });
  it('a municipal bond fund is not read', () => {
    const muni = calls({ mix: mix({ equityPct: 0, bondPct: 97, cashPct: 3 }), muniPct: 95 });
    expect(assignPeerGroup(muni, on(split))).toEqual(assignPeerGroup(muni, { ...p, ...split }));
  });
  it('international and emerging collars; a sector fund, a bond fund placed by its index and a reading of unknown plainness are not moved', () => {
    expect(assignPeerGroup(collar({ mix: mix({ usPct: 0, foreignPct: 100 }) }), on(split)).code).toBe('ALT_EQUITY_HEDGED');
    const sector = collar({ sectorTop: 'Technology', sectorConcentration: 95 });
    expect(assignPeerGroup(sector, on(split))).toEqual(assignPeerGroup(sector, { ...p, ...split }));
    const bidx = calls({ isIndex: true, indexTracked: 'Bloomberg US Treasury Bill 1-3 Month Index', mix: mix({ equityPct: 0, bondPct: 98, cashPct: 2 }) });
    expect(assignPeerGroup(bidx, on(split))).toEqual(assignPeerGroup(bidx, { ...p, ...split }));
    const { unplainOptions: _u, ...old } = opts();
    expect(assignPeerGroup(collar({ options: old as OptionReading }), on(split)).code).toBe('US_LARGE_BLEND');
  });
});
