import { describe, expect, it } from 'vitest';
import { assignPeerGroup, stocksThroughDerivatives, type AssetMix, type DerivExposure, type FundFacts, type PeerDecision } from '../src/engine/classify.js';
import { defaultSettings } from '../src/config/settings.js';

const s = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (equityPct: number, bondPct: number, cashPct: number): AssetMix => ({ equityPct, bondPct, cashPct, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 });
const ex = (o: Partial<DerivExposure> = {}): DerivExposure => ({ eqNet: 0, eqGross: 0, commNet: 0, commGross: 0, rateNet: 0, creditNet: 0, fxGross: 0, shortEq: 0, shortDebt: 0, rows: 1, unreadEq: 0, ...o });
const fund = (name: string, m: AssetMix, eqNet: number, o: Partial<FundFacts> = {}): FundFacts => ({ ...base, name, mix: m, derivExposure: ex({ eqNet, eqGross: Math.abs(eqNet) }), ...o });
const at = (code: string, rule: PeerDecision['rule'] = 'holdings'): PeerDecision => ({ code, rule, reason: 'the rules' });

describe('a fund that holds its stocks through futures and swaps', () => {
  it('through all the rules: 24% stocks, Treasury bills and swaps on stocks for 78% is no balanced fund', () => {
    const seven = fund('Acme Seven Stocks ETF', mix(24, 59, 17), 77.5);
    const before = assignPeerGroup(seven, { ...s, derivStockFundToAlternatives: false });
    expect(before.code).toMatch(/^ALLOC_/);
    const now = assignPeerGroup(seven, s);
    expect(now.code).toBe('ALTERNATIVES');
    expect(now.reason).toMatch(/24% of its net assets are stocks it holds, and equity futures and swaps add 78%.*a stock exposure of 102%.*no balanced fund/);
  });
  it('bonds with the whole stock market laid over them by swaps: with the alternatives, never in a stock group', () => {
    const f = fund('Acme Enhanced Large Company Portfolio', mix(0, 94, 6), 100, { avgYearsToMaturity: 1, broadIndex: 'S&P 500 Index' });
    expect(assignPeerGroup(f, { ...s, derivStockFundToAlternatives: false }).code).toMatch(/^BOND_|^CASH$/);
    expect(assignPeerGroup(f, s).code).toBe('ALTERNATIVES');
  });
  it('a real balanced fund and a real bond fund stay, with a few futures too', () => {
    for (const f of [fund('Acme Income Builder', mix(45, 50, 5), 0), fund('Acme Income Builder', mix(45, 50, 5), 20), fund('Acme Income Builder', mix(30, 60, 10), 40),
      fund('Acme Core Bond Fund', mix(0, 97, 3), 0, { avgYearsToMaturity: 8 }), fund('Acme Core Bond Fund', mix(0, 97, 3), 10, { avgYearsToMaturity: 8 })]) {
      expect(assignPeerGroup(f, s)).toEqual(assignPeerGroup(f, { ...s, derivStockFundToAlternatives: false }));
    }
  });
  it('the two lines: 80% stock exposure in all, 35% of it through futures and swaps', () => {
    const code = (equity: number, net: number) => stocksThroughDerivatives(fund('Acme Fund', mix(equity, 95 - equity, 5), net), s, at('ALLOC_MODERATE'))?.code ?? null;
    expect(code(30, 50)).toBe('ALTERNATIVES');
    expect(code(30, 49.9)).toBeNull();
    expect(code(45, 35)).toBe('ALTERNATIVES');
    expect(code(60, 34.9)).toBeNull();
  });
  it('stocks sold short count against it', () => {
    const f = fund('Acme Fund', mix(45, 50, 5), 40);
    expect(stocksThroughDerivatives(f, s, at('ALLOC_MODERATE'))?.code).toBe('ALTERNATIVES');
    expect(stocksThroughDerivatives({ ...f, derivExposure: ex({ eqNet: 40, eqGross: 40, shortEq: 10 }) }, s, at('ALLOC_MODERATE'))).toBeNull();
  });
  it('left alone: placed by name or index, an allocation fund by its own name, a stock, municipal or target-date fund', () => {
    const f = fund('Acme Fund', mix(20, 70, 10), 90);
    expect(stocksThroughDerivatives(f, s, at('ALLOC_MODERATE', 'narrow-index'))).toBeNull();
    expect(stocksThroughDerivatives(f, s, at('ALLOC_TACTICAL', 'name'))).toBeNull();
    expect(stocksThroughDerivatives({ ...f, name: 'Acme Dynamic Allocation Fund' }, s, at('ALLOC_MODERATE'))).toBeNull();
    for (const c of ['US_LARGE_BLEND', 'BOND_MUNI', 'BOND_MUNI_NATIONAL_INTERMEDIATE', 'TDF_2040', 'OTHER', 'ALT_LONG_SHORT']) expect(stocksThroughDerivatives(f, s, at(c)), c).toBeNull();
    expect(stocksThroughDerivatives({ ...f, isTargetDate: true }, s, at('ALLOC_MODERATE'))).toBeNull();
    expect(stocksThroughDerivatives({ ...f, isMoneyMarket: true }, s, at('CASH'))).toBeNull();
  });
  it('a bond fund whose own index is a bond index stays: its swaps are on bond funds', () => {
    const f = fund('Acme Income ETF', mix(0, 99, 1), 99);
    expect(stocksThroughDerivatives({ ...f, broadIndex: 'Bloomberg U.S. Aggregate Bond Index' }, s, at('BOND_SHORT'))).toBeNull();
    expect(stocksThroughDerivatives({ ...f, broadIndex: 'S&P 500 Index' }, s, at('BOND_SHORT'))?.reason).toMatch(/no bond fund/);
  });
  it('a report that could not be read whole decides nothing', () => {
    const f = fund('Acme Fund', mix(20, 70, 10), 90);
    expect(stocksThroughDerivatives({ ...f, derivExposure: ex({ eqNet: 90, unreadEq: 1 }) }, s, at('ALLOC_MODERATE'))).toBeNull();
    expect(stocksThroughDerivatives({ ...f, derivExposure: {} as DerivExposure }, s, at('ALLOC_MODERATE'))).toBeNull();
    expect(stocksThroughDerivatives({ ...f, derivExposure: null }, s, at('ALLOC_MODERATE'))).toBeNull();
    expect(stocksThroughDerivatives({ ...f, mix: null }, s, at('ALLOC_MODERATE'))).toBeNull();
  });
});
