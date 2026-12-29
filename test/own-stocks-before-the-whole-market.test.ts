import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../src/config/settings.js';
import { assignPeerGroup, peerGroupForIndexName, type AssetMix, type FundFacts } from '../src/engine/classify.js';

const s = defaultSettings().peers;
const before = { ...s, ownStocksBeforeWholeMarket: false };
const mix = (equityPct: number, bondPct: number, cashPct: number): AssetMix => ({ equityPct, bondPct, cashPct, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 });
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: mix(99, 0, 1), sizePercentile: null, styleScore: null } as FundFacts;
const index = (o: Partial<FundFacts>): FundFacts => ({ ...base, isIndex: true, broadIndex: 'S&P 500 Index', ...o });
const active = (o: Partial<FundFacts>): FundFacts => ({ ...base, isIndex: false, ...o });
const code = (f: FundFacts, rules = s) => assignPeerGroup(f, rules).code;

describe('an index fund whose own index names no group', () => {
  it('goes by its own name, not by the market its report is shown against', () => {
    for (const [name, group] of [['Acme Mid Cap Index Fund', 'US_MID_BLEND'], ['Acme Small Cap Index Fund', 'US_SMALL_BLEND'], ['Acme Mega Cap Growth Index Fund', 'US_LARGE_GROWTH'], ['Acme Real Estate Index Fund', 'REAL_ESTATE']] as const) {
      const f = index({ name, broadIndex: 'Russell 3000 Index' });
      expect(code(f, before), name).toBe('US_LARGE_BLEND');
      expect(code(f), name).toBe(group);
    }
    const bonds = index({ name: 'Acme Long-Term Treasury Fund', indexTracked: 'Index10Member', broadIndex: 'Bloomberg U.S. Aggregate Bond Index', mix: mix(0, 99, 1) });
    expect([code(bonds, before), code(bonds)]).toEqual(['BOND_CORE', 'BOND_LONG']);
  });
  it('goes by its stocks when its name says nothing either', () => {
    const f = index({ name: 'Acme Dividend Achievers ETF', indexTracked: 'Acme Dividend Achievers Index', sizePercentile: 97, styleScore: -0.1 });
    expect([code(f, before), code(f)]).toEqual(['US_LARGE_BLEND', expect.stringMatching(/^US_SMALL_/)]);
    // a name that only says that the fund holds stocks says nothing of their size
    expect(code({ ...f, name: 'Acme Equity Income Index ETF' })).toMatch(/^US_SMALL_/);
  });
  it('stays with the market when its name says so, or when nothing is known of its stocks', () => {
    for (const f of [index({ name: 'Acme S&P 500 Index Fund', indexTracked: 'cik1_SP500Index311Member', sizePercentile: 44, styleScore: -0.01 }), index({ name: 'Acme Total Stock Market Index Fund', sizePercentile: 48, styleScore: -0.02 }), index({ name: 'Acme Achievers ETF' })]) {
      expect(code(f)).toBe('US_LARGE_BLEND');
      expect(code(f, before)).toBe('US_LARGE_BLEND');
    }
  });
  it('changes nothing for a fund whose own index names a group', () => {
    const f = index({ name: 'Acme Small Cap Index Fund', indexTracked: 'Russell 1000 Growth Index', sizePercentile: 97, styleScore: -0.1 });
    expect(assignPeerGroup(f, s)).toEqual(assignPeerGroup(f, before));
  });
});

describe('an active fund whose report names the whole U.S. market and no other index', () => {
  const growth = active({ name: 'Acme Focus Fund', narrowIndex: 'S&P 500 Index', sizePercentile: 30, styleScore: 0.6 });
  it('goes by its stocks', () => expect([code(growth, before), code(growth)]).toEqual(['US_LARGE_BLEND', 'US_LARGE_GROWTH']));
  it('keeps the group of an index it names beside a broader one, or of a narrower one', () => {
    expect(code({ ...growth, broadIndex: 'Russell 3000 Index' })).toBe('US_LARGE_BLEND');
    expect(code({ ...growth, narrowIndex: 'Russell 1000 Value Index' })).toBe('US_LARGE_VALUE');
  });
  it('keeps it too when nothing is known of its stocks', () => expect(code({ ...growth, mix: null, sizePercentile: null, styleScore: null })).toBe('US_LARGE_BLEND'));
});

it('reads Tokyo as Japan, and a mega cap index as one of large companies', () => {
  expect(peerGroupForIndexName('Tokyo Stock Price Index (TOPIX)')).toBe('INTL_REGION');
  expect(['', ' Growth', ' Value'].map((x) => peerGroupForIndexName(`CRSP US Mega Cap${x} Index`))).toEqual(['US_LARGE_BLEND', 'US_LARGE_GROWTH', 'US_LARGE_VALUE']);
});
