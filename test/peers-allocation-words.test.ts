import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { assignPeerGroup, allocationNameWords, optionIncomeNameWords, type AssetMix, type FundFacts, type PeerDecision } from '../src/engine/classify.js';

const p = defaultSettings().peers;
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix> = {}): AssetMix => ({ equityPct: 99, bondPct: 0, cashPct: 1, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const fund = (name: string, o: Partial<FundFacts> = {}) => ({ ...base, name, mix: mix(), ...o }) as FundFacts;
const placedAt = (code: string, rule: PeerDecision['rule'] = 'holdings'): PeerDecision => ({ code, rule, reason: 'the rules' });

describe('the settings: off by default', () => {
  it('both switches off', () => { expect(p.allocationNameWords).toBe(false); expect(p.optionIncomeNameWords).toBe(false); });
  it('off: a fund either rule would move stays where the other rules place it; on: it moves', () => {
    // mostly stocks, so its holdings alone read as a stock fund
    const balanced = fund('Acme Balanced Fund', { mix: mix({ equityPct: 85, bondPct: 10, cashPct: 5 }) });
    const off = assignPeerGroup(balanced, p);
    expect(off.code).toMatch(/^US_/);
    expect(off.reason).not.toMatch(/in its own name/);
    const on = assignPeerGroup(balanced, { ...p, allocationNameWords: true });
    expect(on.code).toMatch(/^ALLOC_/);
    expect(on.reason).toMatch(/in its own name/);
    const weekly = fund('Acme WeeklyPay Universe ETF');
    const split = { ...p, alternativesSplit: true };
    expect(assignPeerGroup(weekly, split).code).not.toMatch(/^ALT_/);
    expect(assignPeerGroup(weekly, { ...split, optionIncomeNameWords: true }).code).toBe('ALT_LEVERAGED_OTHER');
    // the second rule works only with the alternatives groups split
    expect(assignPeerGroup(weekly, { ...p, optionIncomeNameWords: true }).code).toBe(assignPeerGroup(weekly, p).code);
  });
});

describe('rule 1: allocation words of a fund\'s own name', () => {
  const m = mix({ equityPct: 60, bondPct: 35, cashPct: 5 });
  it('Allocation, Balanced, Multi-Asset, Risk Parity and 60/40 move a stock-group fund with bonds or cash to its allocation band', () => {
    for (const n of ['Acme Growth Allocation Fund', 'Acme Balanced Fund', 'Acme Multi-Asset Fund', 'Acme Risk Parity Fund', 'Acme 60/40 Fund']) {
      const d = allocationNameWords(fund(n, { mix: m }), p, placedAt('US_LARGE_BLEND'));
      expect(d?.code, n).toMatch(/^ALLOC_/);
      expect(d?.reason).toMatch(/in its own name: an allocation fund(, with 60% stocks beside 40% bonds and cash| at that split of stocks and bonds; its latest holdings read)/);
    }
  });
  it('not Tactical, Rotation or Income Builder (they are split), nor a stock allocation ("Equity Allocation")', () => {
    for (const n of ['Acme Tactical Fund', 'Acme Rotation Fund', 'Acme Income Builder Fund', 'Acme Equity Allocation Fund', 'Acme Sector Allocation Fund'])
      expect(allocationNameWords(fund(n, { mix: m }), p, placedAt('US_LARGE_BLEND')), n).toBeNull();
  });
  it('the holdings must hold stocks beside bonds or cash, read for most of the fund, and not be municipal', () => {
    expect(allocationNameWords(fund('Acme Balanced Fund', { mix: mix({ equityPct: 95, bondPct: 0, cashPct: 5 }) }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(allocationNameWords(fund('Acme Balanced Fund', { mix: mix({ equityPct: 5, bondPct: 90, cashPct: 5 }) }), p, placedAt('BOND_CORE'))).toBeNull();
    expect(allocationNameWords(fund('Acme Balanced Fund', { mix: mix({ equityPct: 40, bondPct: 10, cashPct: 5, otherPct: 45 }) }), p, placedAt('OTHER'))).toBeNull();
    expect(allocationNameWords(fund('Acme Balanced Fund', { mix: m, muniPct: 60 }), p, placedAt('BOND_CORE'))).toBeNull();
  });
  it('never a fund the rules placed with the alternatives', () => {
    for (const c of ['ALTERNATIVES', 'ALT_EQUITY_HEDGED', 'ALT_DERIVATIVE_INCOME']) expect(allocationNameWords(fund('Acme Balanced Fund', { mix: m }), p, placedAt(c)), c).toBeNull();
  });
  it('never a fund already in an allocation, target-date, cash, money market or municipal group', () => {
    for (const c of ['ALLOC_BALANCED', 'TDF_2050', 'CASH', 'MONEY_MARKET', 'BOND_MUNI_NATIONAL_INTERMEDIATE']) expect(allocationNameWords(fund('Acme Balanced Fund', { mix: m }), p, placedAt(c)), c).toBeNull();
  });
  it('on, through assignPeerGroup', () => {
    const d = assignPeerGroup(fund('Acme Balanced Fund', { mix: m }), { ...p, allocationNameWords: true });
    expect(d.code).toMatch(/^ALLOC_/);
  });
});

describe('rule 1b: a stock and bond split in the name', () => {
  it('"45/55", "60/40", "75/25": the band of that split, even when the holdings read all stocks', () => {
    const all = mix({ equityPct: 100, bondPct: 0, cashPct: 0 });
    expect(allocationNameWords(fund('Acme Magnus 45/55 Fund', { mix: all }), p, placedAt('US_LARGE_BLEND'))?.code).toMatch(/^ALLOC_/);
    expect(allocationNameWords(fund('Acme 75/25 Strategy ETF', { mix: all }), p, placedAt('US_LARGE_BLEND'))?.reason).toMatch(/"75\/25" in its own name: an allocation fund at that split/);
  });
  it('banded by the name\'s split, not by a three-year stock share on file', () => {
    const f = fund('Acme 75/25 Strategy ETF', { mix: mix({ equityPct: 100, bondPct: 0, cashPct: 0 }), longerTerm: { sizePercentile: null, styleScore: null, styleReports: null, equityShare: 99, foreignPct: 0, mixReports: 12 } as never });
    const d = allocationNameWords(f, p, placedAt('US_LARGE_BLEND'));
    expect(d?.code).toBe('ALLOC_GROWTH');
    expect(d?.reason).toMatch(/at that split of stocks and bonds; its latest holdings read 100% stocks, 0% bonds and cash/);
  });
  it('not a pair that does not add to 100, nor an extreme split', () => {
    const all = mix({ equityPct: 100, bondPct: 0, cashPct: 0 });
    expect(allocationNameWords(fund('Acme 20/20 Fund', { mix: all }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(allocationNameWords(fund('Acme 95/05 Fund', { mix: all }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
  });
});

describe('rule 2: option income words of a fund\'s own name', () => {
  it('WeeklyPay: the single-stock trading funds of that family', () => {
    expect(optionIncomeNameWords(fund('Acme WeeklyPay Universe ETF'), placedAt('US_LARGE_GROWTH'))?.code).toBe('ALT_LEVERAGED_OTHER');
  });
  it('Autocallable: an option income fund', () => {
    expect(optionIncomeNameWords(fund('Acme Autocallable Income ETF'), placedAt('BOND_SHORT'))?.code).toBe('ALT_DERIVATIVE_INCOME');
  });
  it('the option income words: only with equity derivatives or options held, and only a fund placed with stocks', () => {
    const f = fund('Acme Nasdaq Premium Income ETF', { equityDerivCount: 3 });
    expect(optionIncomeNameWords(f, placedAt('US_LARGE_GROWTH'))?.code).toBe('ALT_DERIVATIVE_INCOME');
    expect(optionIncomeNameWords(fund('Acme Nasdaq Premium Income ETF'), placedAt('US_LARGE_GROWTH'))).toBeNull();
    for (const c of ['BOND_CORE', 'BOND_LONG', 'CASH', 'COMMODITIES', 'OTHER']) expect(optionIncomeNameWords(fund('Acme Treasury Enhanced Income ETF', { equityDerivCount: 3 }), placedAt(c)), c).toBeNull();
  });
  it('never a fund the rules placed with the one alternatives group (buffer, leveraged and inverse words decide there), nor one with a strong leveraged mark', () => {
    expect(optionIncomeNameWords(fund('Acme Equity Buffer & Premium Income ETF - March', { equityDerivCount: 3 }), placedAt('ALTERNATIVES'))).toBeNull();
    expect(optionIncomeNameWords(fund('Acme 2x Nasdaq Option Income ETF', { equityDerivCount: 3 }), placedAt('US_LARGE_GROWTH'))).toBeNull();
    expect(optionIncomeNameWords(fund('Acme Target Income Allocation', { equityDerivCount: 3 }), placedAt('ALLOC_MODERATE'))).toBeNull();
  });
  it('never a fund already with the option income, buffer, leveraged or inverse funds', () => {
    for (const c of ['ALT_DERIVATIVE_INCOME', 'ALT_DEFINED_OUTCOME', 'ALT_LEVERAGED_EQUITY', 'ALT_INVERSE_EQUITY']) expect(optionIncomeNameWords(fund('Acme Premium Income ETF', { equityDerivCount: 3 }), placedAt(c)), c).toBeNull();
  });
  it('on, through assignPeerGroup, only with the alternatives split', () => {
    const f = fund('Acme WeeklyPay Universe ETF');
    expect(assignPeerGroup(f, { ...p, optionIncomeNameWords: true, alternativesSplit: true }).code).toBe('ALT_LEVERAGED_OTHER');
    expect(assignPeerGroup(f, { ...p, optionIncomeNameWords: true, alternativesSplit: false }).code).not.toBe('ALT_LEVERAGED_OTHER');
  });
});

import { derivExposurePlacement, type DerivExposure } from '../src/engine/classify.js';
describe('exposure through derivatives and short sales', () => {
  const ex = (o: Partial<DerivExposure> = {}): DerivExposure => ({ eqNet: 0, eqGross: 0, commNet: 0, commGross: 0, rateNet: 0, creditNet: 0, fxGross: 0, shortEq: 0, shortDebt: 0, rows: 1, ...o });
  it('the switch is off by default, with its lines', () => {
    expect(p.derivExposurePlacement).toBe(false);
    expect([p.derivLeveragedMinExposurePct, p.derivInverseMinExposurePct, p.derivLongShortMinShortPct]).toEqual([145, 50, 40]);
  });
  it('a stock fund with one-way equity derivatives taking it to 145% or more: leveraged', () => {
    const f = fund('Acme Nova Fund', { mix: mix({ equityPct: 88, bondPct: 8, cashPct: 4 }), derivExposure: ex({ eqNet: 62, eqGross: 62 }) });
    expect(derivExposurePlacement(f, p, placedAt('US_LARGE_BLEND'))?.code).toBe('ALT_LEVERAGED_EQUITY');
  });
  it('not an overlay pointing both ways, nor past 400% gross, nor a fund the rules place with allocation funds', () => {
    expect(derivExposurePlacement(fund('Acme Multi-Asset', { mix: mix({ equityPct: 88 }), derivExposure: ex({ eqNet: 62, eqGross: 300 }) }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(derivExposurePlacement(fund('Acme Macro', { mix: mix({ equityPct: 88 }), derivExposure: ex({ eqNet: 900, eqGross: 950 }) }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(derivExposurePlacement(fund('Acme Dynamic Allocation', { mix: mix({ equityPct: 60, bondPct: 40, cashPct: 0 }), derivExposure: ex({ eqNet: 100, eqGross: 100 }) }), p, placedAt('ALLOC_BALANCED'))).toBeNull();
  });
  it('-50% or less in all: inverse', () => {
    const f = fund('Acme Short ETF', { mix: mix({ equityPct: 0, bondPct: 0, cashPct: 100 }), derivExposure: ex({ eqNet: -100, eqGross: 100 }) });
    expect(derivExposurePlacement(f, p, placedAt('CASH'))?.code).toBe('ALT_INVERSE_EQUITY');
  });
  it('40% to 150% sold short beside its stocks: long/short; under 20% net, market neutral', () => {
    expect(derivExposurePlacement(fund('Acme Long Short', { mix: mix({ equityPct: 92 }), derivExposure: ex({ shortEq: 45 }) }), p, placedAt('US_LARGE_BLEND'))?.code).toBe('ALT_LONG_SHORT');
    expect(derivExposurePlacement(fund('Acme Neutral', { mix: mix({ equityPct: 100 }), derivExposure: ex({ shortEq: 95 }) }), p, placedAt('US_LARGE_GROWTH'))?.code).toBe('ALT_MARKET_NEUTRAL');
    expect(derivExposurePlacement(fund('Acme Defensive', { mix: mix({ equityPct: 100 }), derivExposure: ex({ shortEq: 35 }) }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
  });
  it('a fund with stock exposure through futures beside bonds stays where the rules put it', () => {
    const f = fund('Acme Enhanced U.S. Large Company', { mix: mix({ equityPct: 0, bondPct: 94, cashPct: 3 }), derivExposure: ex({ eqNet: 100, eqGross: 100 }) });
    expect(derivExposurePlacement(f, p, placedAt('BOND_SHORT'))).toBeNull();
  });
  it('a reading with a field that is not a number is not read, and never throws', () => {
    expect(derivExposurePlacement(fund('Acme', { mix: mix({ equityPct: 88 }), derivExposure: {} as DerivExposure }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(derivExposurePlacement(fund('Acme', { mix: mix({ equityPct: 88 }), derivExposure: ex({ eqNet: null as unknown as number }) }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
  });
  it('never a municipal fund', () => {
    expect(derivExposurePlacement(fund('Acme Muni', { mix: mix({ equityPct: 0, bondPct: 99 }), derivExposure: ex({ eqNet: -100, eqGross: 100 }) }), p, placedAt('BOND_MUNI_NATIONAL_INTERMEDIATE'))).toBeNull();
  });
  it('no reading, or a target-date, money market or already-trading fund: nothing', () => {
    expect(derivExposurePlacement(fund('Acme Fund', { mix: mix({ equityPct: 88 }) }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(derivExposurePlacement(fund('Acme 2x Fund', { mix: mix({ equityPct: 88 }), derivExposure: ex({ eqNet: 100, eqGross: 100 }) }), p, placedAt('ALT_LEVERAGED_EQUITY'))).toBeNull();
  });
});

import { strategyTextAllocation, digitalAssetFund, metalsEnergySector, PEER_GROUPS } from '../src/engine/classify.js';
describe('the switches: off by default', () => {
  it('each off', () => { for (const k of ['strategyTextAllocation', 'mergerNameWords', 'digitalAssetGroup', 'metalsEnergyGroups'] as const) expect(p[k], k).toBe(false); });
  it('the three new groups are listed, with their classes; "Balanced, global" has no figure', () => {
    for (const [c, cls] of [['ALT_DIGITAL_ASSETS', 'other'], ['SECTOR_INDUSTRIAL_METALS', 'equity'], ['SECTOR_ALTERNATIVE_ENERGY', 'equity']]) expect(PEER_GROUPS.find((g) => g.code === c)?.assetClass, c).toBe(cls);
    expect(PEER_GROUPS.find((g) => g.code === 'ALLOC_GLOBAL')?.name).toBe('Balanced, global');
  });
});
describe('a stock-group fund of funds whose strategy names stocks and bonds', () => {
  const ff = (name: string, text: string | null, o: Partial<AssetMix> = {}) => fund(name, { mix: mix({ equityPct: 97, bondPct: 0, cashPct: 3, fundOfFundsPct: 95, ...o }), strategyText: text });
  it('its allocation band, with the strategy words in the reason', () => {
    const d = strategyTextAllocation(ff('Acme Dynamic Portfolio', 'The fund invests in ETFs that hold equities and fixed income securities.'), p, placedAt('US_LARGE_BLEND'));
    expect(d?.code).toMatch(/^ALLOC_/);
    expect(d?.reason).toMatch(/its prospectus strategy names "equities and fixed income": an allocation fund/);
  });
  it('not without the text, not under half in other funds, not a stock word in the name, not outside the stock groups', () => {
    expect(strategyTextAllocation(ff('Acme Dynamic Portfolio', null), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(strategyTextAllocation(ff('Acme Dynamic Portfolio', 'equities and bonds', { fundOfFundsPct: 20 }), p, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(strategyTextAllocation(ff('Acme Global Equity Portfolio', 'equities and bonds'), p, placedAt('GLOBAL'))).toBeNull();
    expect(strategyTextAllocation(ff('Acme Dynamic Portfolio', 'equities and bonds'), p, placedAt('BOND_CORE'))).toBeNull();
  });
});
describe('the merger words, through assignPeerGroup', () => {
  it('on with the split: the event-driven funds; off, or without the split: not', () => {
    const f = fund('Acme Merger Fund', { mix: mix({ equityPct: 80, bondPct: 0, cashPct: 20 }) });
    expect(assignPeerGroup(f, { ...p, mergerNameWords: true, alternativesSplit: true }).code).toBe('ALT_EVENT_DRIVEN');
    expect(assignPeerGroup(f, { ...p, mergerNameWords: false, alternativesSplit: true }).code).not.toBe('ALT_EVENT_DRIVEN');
    expect(assignPeerGroup(f, { ...p, mergerNameWords: true, alternativesSplit: false }).code).not.toBe('ALT_EVENT_DRIVEN');
  });
});
describe('the digital-asset funds', () => {
  it('a coin in the name, under half in stocks, placed with commodities or option income: the digital-asset group', () => {
    expect(digitalAssetFund(fund('Acme Bitcoin Trust ETF', { mix: mix({ equityPct: 0, bondPct: 0, cashPct: 2, otherPct: 98 }) }), placedAt('COMMODITIES'))?.code).toBe('ALT_DIGITAL_ASSETS');
    expect(digitalAssetFund(fund('Acme Ethereum Covered Call ETF', { mix: mix({ equityPct: 0, bondPct: 0, cashPct: 100 }) }), placedAt('ALT_DERIVATIVE_INCOME'))?.code).toBe('ALT_DIGITAL_ASSETS');
  });
  it('not a fund of crypto companies, not a leveraged one, not a stock-group fund', () => {
    expect(digitalAssetFund(fund('Acme Crypto Industry ETF', { mix: mix({ equityPct: 95 }) }), placedAt('SECTOR_DIGITAL_ASSETS'))).toBeNull();
    expect(digitalAssetFund(fund('Acme 2x Bitcoin Strategy ETF', { mix: mix({ equityPct: 0, cashPct: 100 }) }), placedAt('ALT_LEVERAGED_OTHER'))).toBeNull();
    expect(digitalAssetFund(fund('Acme Bitcoin Trust ETF', { mix: mix({ equityPct: 0, cashPct: 100 }) }), placedAt('US_LARGE_BLEND'))).toBeNull();
  });
});
describe('the metals and alternative-energy groups', () => {
  it('a sector fund named for industrial metals, or for alternative energy', () => {
    expect(metalsEnergySector(fund('Acme Copper Miners ETF'), placedAt('SECTOR'))?.code).toBe('SECTOR_INDUSTRIAL_METALS');
    expect(metalsEnergySector(fund('Acme Solar ETF'), placedAt('SECTOR_ENERGY'))?.code).toBe('SECTOR_ALTERNATIVE_ENERGY');
  });
  it('not gold or silver miners, not a natural resources fund, not outside the sector funds', () => {
    expect(metalsEnergySector(fund('Acme Gold Miners ETF'), placedAt('SECTOR_PRECIOUS_METALS'))).toBeNull();
    expect(metalsEnergySector(fund('Acme Natural Resources and Clean Energy Fund'), placedAt('SECTOR_NATURAL_RESOURCES'))).toBeNull();
    expect(metalsEnergySector(fund('Acme Solar Income Fund'), placedAt('BOND_CORE'))).toBeNull();
  });
});

import { hiddenUntilSwitched } from '../src/engine/classify.js';
describe('the new steps through assignPeerGroup', () => {
  const sec = { ...p, sectorRules: true, alternativesSplit: true } as typeof p;
  const stocks = (name: string, o: Partial<FundFacts> = {}) => fund(name, { mix: mix({ equityPct: 98, bondPct: 0, cashPct: 2 }), ...o });
  it('the metals group: a copper miners fund leaves the sector funds for industrial metals; off, it does not', () => {
    const f = stocks('Acme Copper Miners ETF');
    const off = assignPeerGroup(f, sec); const on = assignPeerGroup(f, { ...sec, metalsEnergyGroups: true });
    expect(off.code).not.toBe('SECTOR_INDUSTRIAL_METALS');
    if (/^SECTOR(_NATURAL_RESOURCES|_ENERGY)?$/.test(off.code)) { expect(on.code).toBe('SECTOR_INDUSTRIAL_METALS'); expect(on.reason.startsWith(off.reason.split('; ')[0])).toBe(true); }
  });
  it('a bitcoin miners fund stays with the digital-asset companies; a 2X uranium fund never goes to the new groups', () => {
    expect(assignPeerGroup(stocks('Acme Bitcoin Miners ETF'), { ...sec, metalsEnergyGroups: true }).code).not.toBe('SECTOR_INDUSTRIAL_METALS');
    for (const split of [true, false]) expect(assignPeerGroup(stocks('Acme Daily Uranium Industry Bull 2X Shares'), { ...sec, alternativesSplit: split, metalsEnergyGroups: true }).code, String(split)).not.toMatch(/^SECTOR_(INDUSTRIAL_METALS|ALTERNATIVE_ENERGY)$/);
  });
  it('each switch off: the same decision as with every switch off', () => {
    const fs = [stocks('Acme Bitcoin Trust', { mix: mix({ equityPct: 0, cashPct: 2, otherPct: 98 }) }), stocks('Acme Solar ETF'), stocks('Acme Dynamic Portfolio', { mix: mix({ equityPct: 97, cashPct: 3, fundOfFundsPct: 95 }), strategyText: 'equities and fixed income' })];
    for (const f of fs) expect(assignPeerGroup(f, sec), f.name ?? '').toEqual(assignPeerGroup(f, { ...sec, digitalAssetGroup: false, metalsEnergyGroups: false, strategyTextAllocation: false, mergerNameWords: false }));
  });
  it('the digital group needs holdings on file', () => {
    expect(digitalAssetFund(fund('Acme Crypto Fund'), placedAt('COMMODITIES'))).toBeNull();
  });
  it('the catalog and the group rows: hidden until their own switch is on', () => {
    expect(hiddenUntilSwitched('ALT_DIGITAL_ASSETS', {})).toBe(true);
    expect(hiddenUntilSwitched('ALT_DIGITAL_ASSETS', { digitalAssetGroup: true })).toBe(false);
    for (const c of ['SECTOR_INDUSTRIAL_METALS', 'SECTOR_ALTERNATIVE_ENERGY']) { expect(hiddenUntilSwitched(c, {})).toBe(true); expect(hiddenUntilSwitched(c, { metalsEnergyGroups: true })).toBe(false); }
    expect(hiddenUntilSwitched('SECTOR_ENERGY', {})).toBe(false);
  });
});

import { preferredStockFund } from '../src/engine/classify.js';
describe('the Preferred Stock group', () => {
  it('off by default, hidden until switched, a group of its own with the bond benchmark', () => {
    expect(p.preferredStockGroup).toBe(false);
    expect(hiddenUntilSwitched('PREFERRED', {})).toBe(true);
    expect(hiddenUntilSwitched('PREFERRED', { preferredStockGroup: true })).toBe(false);
    expect(PEER_GROUPS.find((g) => g.code === 'PREFERRED')).toEqual({ code: 'PREFERRED', name: 'Preferred stock', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' });
  });
  it('a fund named for preferred securities goes to it, wherever the rules placed it', () => {
    for (const c of ['US_LARGE_VALUE', 'BOND_CORPORATE', 'BOND_MULTISECTOR', 'SECTOR_FINANCIAL']) expect(preferredStockFund(fund('Acme Preferred Securities Fund'), placedAt(c))?.code, c).toBe('PREFERRED');
    expect(preferredStockFund(fund('Acme Preferred Stock ETF'), placedAt('US_LARGE_VALUE'))?.reason).toMatch(/"Preferred" in its own name: a preferred stock fund/);
  });
  it('never a money market, target-date, leveraged or inverse fund; nothing without the word', () => {
    expect(preferredStockFund(fund('Acme Preferred Government Money Market Fund', { isMoneyMarket: true }), placedAt('MONEY_MARKET'))).toBeNull();
    expect(preferredStockFund(fund('Acme 2X Preferred ETF'), placedAt('US_LARGE_VALUE'))).toBeNull();
    expect(preferredStockFund(fund('Acme Income Fund'), placedAt('BOND_CORPORATE'))).toBeNull();
  });
  it('through assignPeerGroup: on, the group; off, unchanged', () => {
    const f = fund('Acme Preferred Securities Fund', { mix: mix({ equityPct: 80, bondPct: 15, cashPct: 5 }) });
    expect(assignPeerGroup(f, { ...p, preferredStockGroup: true }).code).toBe('PREFERRED');
    expect(assignPeerGroup(f, p)).toEqual(assignPeerGroup(f, { ...p, preferredStockGroup: false }));
    expect(assignPeerGroup(f, p).code).not.toBe('PREFERRED');
  });
});

import { finalPlacements, groupActive, groupShown, manualGroupChoice, overrideRefusal, parentGroup, pinnedDecision, programGroupRow, resolveOverride, suggestionInEffect } from '../src/engine/classify.js';
import { mergedReason, overlayPinsOffLine, pinMovedWhy, preferredPinsOffLine } from '../src/ingest/universe.js';
import { isListedGroup } from '../src/lists/best-funds.js';
import { outsideAssetClassPct, compositionOf } from '../src/engine/score.js';
describe('the Preferred Stock group through its steps', () => {
  const on = { ...p, preferredStockGroup: true };
  const known = new Set(PEER_GROUPS.map((g) => g.code));
  it('a pin to it is refused while it is not in use, in the words of the new groups', () => {
    expect(overrideRefusal('PREFERRED', new Set(['BOND_CORPORATE']), known)).toBe('The peer group "Preferred stock" is not in use (its switch is off, no peer run has used it yet, or it has too few funds): choose one of the groups in use.');
    expect(overrideRefusal('PREFERRED', new Set(['PREFERRED']), known)).toBeNull();
  });
  it('the hand-entry form: not in use, the group the rules give with its switch off', () => {
    expect(suggestionInEffect('PREFERRED', new Set(['US_LARGE_VALUE']), undefined, undefined, { code: 'US_LARGE_VALUE' })).toBe('US_LARGE_VALUE');
    expect(suggestionInEffect('PREFERRED', new Set(['PREFERRED']), undefined, undefined, { code: 'US_LARGE_VALUE' })).toBe('PREFERRED');
    expect(suggestionInEffect('PREFERRED', new Set(['SECTOR']), undefined, undefined, { code: 'SECTOR_FINANCIAL' })).toBe('SECTOR');
    expect(manualGroupChoice('PREFERRED', { known, active: new Set(['BOND_CORPORATE']), inEffect: null, rulesOff: 'BOND_CORPORATE' })).toEqual({ code: 'BOND_CORPORATE', replaced: true });
    expect(manualGroupChoice('PREFERRED', { known, active: new Set(['BOND_CORPORATE']), inEffect: 'PREFERRED', stored: 'PREFERRED', rulesOff: 'BOND_CORPORATE' })).toEqual({ code: 'BOND_CORPORATE', replaced: true });
    expect(manualGroupChoice('PREFERRED', { known, active: new Set(['PREFERRED']), inEffect: null, rulesOff: 'BOND_CORPORATE' })).toEqual({ code: 'PREFERRED' });
    expect(manualGroupChoice('PREFERRED', { known, active: new Set(['BOND_CORPORATE']), inEffect: null })).toHaveProperty('error');
  });
  it('switched off when the run takes effect that leaves no fund in it, as the new sector and alternatives groups (every group of its own switch)', () => {
    for (const c of ['PREFERRED', 'ALT_DIGITAL_ASSETS', 'SECTOR_INDUSTRIAL_METALS', 'SECTOR_ALTERNATIVE_ENERGY']) {
      expect(groupActive(c, true, false, 'run'), c).toBe(false);
      expect(groupActive(c, true, false, 'save'), c).toBe(true);
      expect(groupActive(c, false, true, 'run'), c).toBe(true);
      expect(groupActive(c, false, false, 'save'), c).toBe(false);
    }
  });
  it('a pin: switch on, counted in its group and follows it; switch off, the rules place the fund, and the log names it', () => {
    const f = fund('Acme Preferred Securities Fund', { mix: mix({ equityPct: 80, bondPct: 15, cashPct: 5 }) });
    const d0 = assignPeerGroup(f, p);
    expect(pinnedDecision('PREFERRED', {}, assignPeerGroup(f, on), f, on)?.code).toBe('PREFERRED');
    expect(pinnedDecision('PREFERRED', {}, d0, f, p)).toBeNull();
    expect(resolveOverride('PREFERRED', 'BOND_CORPORATE', () => 'BOND_MUNI_NATIONAL_INTERMEDIATE')).toBe('BOND_CORPORATE');
    expect(resolveOverride('PREFERRED', d0.code, () => 'BOND_MUNI_NATIONAL_INTERMEDIATE')).toBe(d0.code);
    expect(pinMovedWhy('PREFERRED', 'US_LARGE_VALUE', 5, 36, false, p)).toBe('; the override names "Preferred stock", whose switch is off, so the rules place the fund: "U.S. large value"'.replace('U.S. large value', PEER_GROUPS.find((g) => g.code === 'US_LARGE_VALUE')!.name));
    expect(pinMovedWhy('PREFERRED', 'BOND_CORPORATE', 5, 36, false, on)).toBe('; its group "Preferred stock" has fewer than 5 funds with 36 months of history, so the fund follows it into "Corporate bonds"');
    expect(preferredPinsOffLine([])).toBeNull();
    expect(preferredPinsOffLine([{ series_id: 'S000000001', group: 'Corporate bonds' }])).toBe('1 override names "Preferred stock", whose switch (peers.preferredStockGroup) is off: the rules place the fund: S000000001 in "Corporate bonds"');
    expect(preferredPinsOffLine([{ series_id: 'S1', group: 'A' }, { series_id: 'S2', group: 'B' }])).toMatch(/^2 overrides name "Preferred stock", whose switch \(peers\.preferredStockGroup\) is off: the rules place each fund: S1 in "A", S2 in "B"$/);
  });
  it('thin: its funds merge into corporate bonds, counted as the new groups are', () => {
    expect(parentGroup('PREFERRED')).toBe('BOND_CORPORATE');
    expect(programGroupRow('PREFERRED')?.parent_code).toBe('BOND_CORPORATE');
    const rows = (code: string, n: number, counted = true) => Array.from({ length: n }, (_, i) => ({ id: `${code}${counted ? '' : 'u'}${i}`, code, counted }));
    let r = finalPlacements([...rows('PREFERRED', 3), ...rows('PREFERRED', 2, false), ...rows('BOND_CORPORATE', 6)], 5);
    expect([...r.final.entries()].filter(([id]) => id.startsWith('PREFERRED')).map(([, c]) => c)).toEqual(Array(5).fill('BOND_CORPORATE'));
    expect(r.merged.PREFERRED).toBe('BOND_CORPORATE');
    r = finalPlacements([...rows('PREFERRED', 2, false), ...rows('BOND_CORPORATE', 6)], 5);
    expect(r.final.get('PREFERREDu0')).toBe('BOND_CORPORATE');
    r = finalPlacements([...rows('PREFERRED', 2), ...rows('BOND_CORPORATE', 1), ...rows('BOND_CORE', 10)], 5);
    expect(r.final.get('PREFERRED0')).toBe('BOND_CORE');
    r = finalPlacements([...rows('PREFERRED', 5), ...rows('BOND_CORPORATE', 6)], 5);
    expect(r.final.get('PREFERRED0')).toBe('PREFERRED');
    expect(mergedReason('x', 'PREFERRED', 'BOND_CORPORATE', 5, 36)).toBe('x; ranked with the funds of "Corporate bonds" because its own group, "Preferred stock", has fewer than 5 funds with 36 months of history');
  });
  it('best funds list picks in it, as for any bond group', () => {
    expect(isListedGroup('PREFERRED')).toBe(true);
  });
  it('no figure outside the asset class (as the alternatives groups), and not in the composition criterion', () => {
    const facts = { equityPct: 80, bondPct: 15, cashPct: 5, foreignPct: 10, emergingPct: 0 };
    expect(outsideAssetClassPct('fixed_income', 'PREFERRED', facts)).toBeNull();
    expect(compositionOf('fixed_income', 'PREFERRED', { ...facts, usEquityPct: 70, foreignEquityPct: 10, foreignBondPct: 0 } as never)).toBeNull();
    expect(defaultSettings().scoring.compositionGroups).not.toContain('PREFERRED');
  });
  it('the step: never a municipal, cash or money market placement, nor a target-date or inverse fund; "Preferreds" too', () => {
    for (const c of ['BOND_MUNI', 'BOND_MUNI_NATIONAL_INTERMEDIATE', 'CASH', 'MONEY_MARKET']) expect(preferredStockFund(fund('Acme Preferred Securities Fund'), placedAt(c)), c).toBeNull();
    expect(preferredStockFund(fund('Acme Preferred Securities Fund', { isMoneyMarket: false }), placedAt('MONEY_MARKET'))).toBeNull();
    expect(preferredStockFund(fund('Acme 2040 Preferred Fund', { isTargetDate: true }), placedAt('US_LARGE_VALUE'))).toBeNull();
    expect(preferredStockFund(fund('Acme Inverse Preferred ETF'), placedAt('US_LARGE_VALUE'))).toBeNull();
    expect(preferredStockFund(fund('Acme Preferreds ETF'), placedAt('US_LARGE_VALUE'))?.code).toBe('PREFERRED');
  });
  it('intended: a weak leverage mark does not keep a fund out; an option income fund named Preferred goes to it too', () => {
    expect(preferredStockFund(fund('Acme Leveraged Preferred Income Fund'), placedAt('BOND_CORPORATE'))?.code).toBe('PREFERRED');
    expect(preferredStockFund(fund('Acme Preferred Premium Income Covered Call ETF'), placedAt('ALT_DERIVATIVE_INCOME'))?.code).toBe('PREFERRED');
  });
  it('through assignPeerGroup with the other new switches on: still the group, and no learned word moves it out', () => {
    const all = { ...p, alternativesSplit: true, leveragedToAlternatives: true, optionFundsByHoldings: true, calibratedPlacement: true, optionIncomeNameWords: true, allocationNameWords: true, mergerNameWords: true, digitalAssetGroup: true, metalsEnergyGroups: true, strategyTextAllocation: true, derivExposurePlacement: true, fundOfFundsAllocation: true, optionOverlaysByHoldings: true, indexIncomeWordsToOptionIncome: true } as typeof p;
    const f = fund('Acme Preferred Securities Fund', { mix: mix({ equityPct: 80, bondPct: 15, cashPct: 5 }) });
    expect(assignPeerGroup(f, { ...all, preferredStockGroup: true }).code).toBe('PREFERRED');
    const local = fund('Acme Local Preferred Securities Fund', { mix: mix({ equityPct: 80, bondPct: 15, cashPct: 5 }) });
    expect(assignPeerGroup(local, { ...all, preferredStockGroup: true }).code).toBe('PREFERRED');
    const fs = [f, local, fund('Acme Preferreds ETF'), fund('Acme Preferred Premium Income Covered Call ETF'), fund('Acme Large Value Fund'), fund('Acme Corporate Bond Fund', { mix: mix({ equityPct: 0, bondPct: 97, cashPct: 3 }) })];
    for (const x of fs) {
      const d = assignPeerGroup(x, { ...all, preferredStockGroup: false });
      expect(d.code, x.name ?? '').not.toBe('PREFERRED');
      const { preferredStockGroup: _drop, ...unset } = all;
      expect(d, x.name ?? '').toEqual(assignPeerGroup(x, unset as typeof p));
    }
  });
  it('the lists show it with its switch on, or while it is on in peer_groups', () => {
    expect(groupShown('PREFERRED', {}, new Set())).toBe(false);
    expect(groupShown('PREFERRED', { preferredStockGroup: true }, new Set())).toBe(true);
    expect(groupShown('PREFERRED', { preferredStockGroup: false }, new Set(['PREFERRED']))).toBe(true);
  });
});

describe('a pin to a group of its own switch, when the run takes effect and in the pins-moved count', () => {
  it('every group hiddenUntilSwitched knows is a group of its own switch, and no other', async () => {
    const { OWN_SWITCH_GROUPS, hiddenUntilSwitched, PEER_GROUPS } = await import('../src/engine/classify.js');
    expect(PEER_GROUPS.map((g) => g.code).filter((c) => hiddenUntilSwitched(c, {})).sort()).toEqual([...OWN_SWITCH_GROUPS].sort());
  });
  it('the clause both statements read names PREFERRED and every group of its own switch', async () => {
    const { PIN_PLACED_BY_RUN_SQL } = await import('../src/peers/in-effect.js');
    const { OWN_SWITCH_GROUPS } = await import('../src/engine/classify.js');
    const listed = [...(/IN \(([^)]*)\)/.exec(PIN_PLACED_BY_RUN_SQL)![1]!.matchAll(/'([^']+)'/g))].map((m) => m[1]!);
    const pattern = new RegExp(/o\.group_code ~ '([^']+)'/.exec(PIN_PLACED_BY_RUN_SQL)![1]!);
    for (const c of [...OWN_SWITCH_GROUPS, 'SECTOR', 'ALTERNATIVES']) expect(listed.includes(c) || pattern.test(c), c).toBe(true);
    for (const c of ['BOND_CORPORATE', 'US_LARGE_BLEND', 'BOND_MUNI']) expect(listed.includes(c) || pattern.test(c), c).toBe(false);
  });
});

import { multiAssetOverlayFund, overlayWords, OVERLAY_MAX_READING_PCT, OVERLAY_MIN_CORE_PCT, OVERLAY_MIN_TOTAL_PCT } from '../src/engine/classify.js';
describe('the multi-asset overlay group (peers.multiAssetOverlayGroup)', () => {
  const ex = (o: Partial<DerivExposure> = {}): DerivExposure => ({ eqNet: 0, eqGross: 0, commNet: 0, commGross: 0, rateNet: 0, creditNet: 0, fxGross: 0, shortEq: 0, shortDebt: 0, rows: 1, ...o });
  const on = { ...p, alternativesSplit: true, multiAssetOverlayGroup: true };
  const known = new Set(PEER_GROUPS.map((g) => g.code));
  const stacked = fund('Acme Return Stacked U.S. Stocks & Bonds ETF', { mix: mix({ equityPct: 96, bondPct: 0, cashPct: 4 }), derivExposure: ex({ rateNet: 95 }) });
  const core = fund('Acme Strategic Growth Fund', { mix: mix({ equityPct: 85, bondPct: 5, cashPct: 10 }), derivExposure: ex({ rateNet: 40, commNet: 25 }) });
  it('off by default, hidden until switched, a group of its own of the alternatives with the balanced benchmark', () => {
    expect(p.multiAssetOverlayGroup).toBe(false);
    expect(hiddenUntilSwitched('ALT_MULTI_ASSET_OVERLAY', {})).toBe(true);
    expect(hiddenUntilSwitched('ALT_MULTI_ASSET_OVERLAY', { multiAssetOverlayGroup: true })).toBe(false);
    expect(PEER_GROUPS.find((g) => g.code === 'ALT_MULTI_ASSET_OVERLAY')).toEqual({ code: 'ALT_MULTI_ASSET_OVERLAY', name: 'Alternatives, multi-asset overlay funds', assetClass: 'other', benchmark: 'BALANCED_60_40' });
  });
  it('by its own name with exposure in two asset classes reaching 140% in all; by the exposure alone from a stock or allocation group', () => {
    expect(multiAssetOverlayFund(stacked, placedAt('US_LARGE_BLEND'))).toMatchObject({ code: 'ALT_MULTI_ASSET_OVERLAY', rule: 'name' });
    expect(multiAssetOverlayFund(stacked, placedAt('US_LARGE_BLEND'))!.reason).toMatch(/"Return Stacked" in its own name.*191% of its net assets in all: a multi-asset overlay fund$/);
    expect(multiAssetOverlayFund(fund('Acme Fusion Fund', { mix: mix({ equityPct: 30, bondPct: 50, cashPct: 20 }), derivExposure: ex({ eqNet: 40, rateNet: 30 }) }), placedAt('OTHER'))?.code).toBe('ALT_MULTI_ASSET_OVERLAY');
    expect(multiAssetOverlayFund(core, placedAt('US_LARGE_GROWTH'))).toMatchObject({ code: 'ALT_MULTI_ASSET_OVERLAY', rule: 'holdings' });
    expect(multiAssetOverlayFund(core, placedAt('ALLOC_AGGRESSIVE'))?.code).toBe('ALT_MULTI_ASSET_OVERLAY');
  });
  it('not under its lines: 140% in all, two asset classes for the name, a stock core of 40% and 50% of other futures for the exposure alone', () => {
    expect([OVERLAY_MIN_TOTAL_PCT, OVERLAY_MIN_CORE_PCT, OVERLAY_MAX_READING_PCT]).toEqual([140, 40, 500]);
    expect(multiAssetOverlayFund(fund('Acme Stacked Fund', { mix: mix({ equityPct: 96, cashPct: 4 }), derivExposure: ex({ rateNet: 30 }) }), placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund(fund('Acme Stacked Fund', { mix: mix({ equityPct: 96, cashPct: 4 }), derivExposure: ex({ eqNet: 60 }) }), placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund(fund('Acme Growth Fund', { mix: mix({ equityPct: 85, bondPct: 5, cashPct: 10 }), derivExposure: ex({ rateNet: 40 }) }), placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund(fund('Acme Growth Fund', { mix: mix({ equityPct: 35, bondPct: 55, cashPct: 10 }), derivExposure: ex({ rateNet: 80, commNet: 40 }) }), placedAt('ALLOC_BALANCED'))).toBeNull();
    expect(multiAssetOverlayFund(fund('Acme Growth Fund', { mix: mix({ equityPct: 40, bondPct: 50, cashPct: 10 }), derivExposure: ex({ rateNet: 60, commNet: 40 }) }), placedAt('ALLOC_BALANCED'))?.code).toBe('ALT_MULTI_ASSET_OVERLAY');
    expect(multiAssetOverlayFund(fund('Acme Enhanced Large Company', { mix: mix({ equityPct: 0, bondPct: 95, cashPct: 5 }), derivExposure: ex({ eqNet: 100 }) }), placedAt('BOND_SHORT'))).toBeNull();
    expect(multiAssetOverlayFund(core, placedAt('ALT_MACRO'))).toBeNull();
    expect(multiAssetOverlayFund(core, placedAt('BOND_CORE'))).toBeNull();
  });
  it('a short overlay counts at its size, as a long one; the reason names long and short', () => {
    const short = fund('Acme Dynamic Allocation Fund', { mix: mix({ equityPct: 98, bondPct: 0, cashPct: 2 }), derivExposure: ex({ eqNet: -10, rateNet: -170 }) });
    const d = multiAssetOverlayFund(short, placedAt('US_LARGE_BLEND'))!;
    expect(d).toMatchObject({ code: 'ALT_MULTI_ASSET_OVERLAY', rule: 'holdings' });
    expect(d.reason).toMatch(/^its latest report holds 98% in stocks with futures and swaps on bonds, credit and commodities laid over them, 170% of its net assets counted at their size \(stocks 108% \(98% held; 10% short through futures and swaps, counted at its size\), bonds 170% \(0% held; 170% short through futures and swaps, counted at its size\), commodities 0% \(none through futures and swaps\): 278% of its net assets in all\): a multi-asset overlay fund$/);
    const mixed = multiAssetOverlayFund(fund('Acme Tactical Fund', { mix: mix({ equityPct: 78, bondPct: 0, cashPct: 22 }), derivExposure: ex({ eqNet: 10, rateNet: 215, creditNet: -24 }) }), placedAt('GLOBAL'))!;
    expect(mixed.reason).toContain('bonds 239% (0% held; 215% long and 24% short through futures and swaps, counted at their size)');
    expect(overlayWords([30, -5, 0])).toBe('30% long and 5% short through futures and swaps, counted at their size');
    expect(overlayWords([12])).toBe('12% long through futures and swaps');
    expect(overlayWords([0, 0])).toBe('none through futures and swaps');
  });
  it('a reading of one class over 500% of net assets is taken as unread: nothing; a fund in a leveraged or inverse trading group stays there', () => {
    expect(multiAssetOverlayFund({ ...stacked, derivExposure: ex({ rateNet: 501 }) }, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund({ ...stacked, derivExposure: ex({ rateNet: 95, eqNet: -600 }) }, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund({ ...stacked, derivExposure: ex({ rateNet: 500 }) }, placedAt('US_LARGE_BLEND'))?.code).toBe('ALT_MULTI_ASSET_OVERLAY');
    expect(multiAssetOverlayFund(stacked, placedAt('ALT_LEVERAGED_EQUITY'))).toBeNull();
    expect(multiAssetOverlayFund(stacked, placedAt('ALT_INVERSE_BOND'))).toBeNull();
  });
  it('an inverse fund the ladder finds by its holdings stays with the inverse stock funds', () => {
    const inv = fund('Acme Stacked Fund', { mix: mix({ equityPct: 2, bondPct: 10, cashPct: 88 }), equityDerivCount: 2, shortDerivCount: 2, derivExposure: ex({ eqNet: -100, eqGross: 100, rateNet: 60 }) });
    const off = assignPeerGroup(inv, { ...p, alternativesSplit: true });
    expect(off.code).toBe('ALT_INVERSE_EQUITY');
    expect(assignPeerGroup(inv, { ...p, alternativesSplit: true, multiAssetOverlayGroup: true })).toEqual(off);
  });
  it('never a money market, target-date, municipal, leveraged or inverse fund; nothing with no reading or an unread equity future', () => {
    expect(multiAssetOverlayFund({ ...stacked, isMoneyMarket: true }, placedAt('MONEY_MARKET'))).toBeNull();
    expect(multiAssetOverlayFund({ ...stacked, isTargetDate: true }, placedAt('TDF_2040'))).toBeNull();
    expect(multiAssetOverlayFund(stacked, placedAt('BOND_MUNI_NATIONAL_INTERMEDIATE'))).toBeNull();
    expect(multiAssetOverlayFund({ ...stacked, name: 'Acme 2X Stacked ETF' }, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund({ ...stacked, derivExposure: null }, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund({ ...stacked, derivExposure: ex({ rateNet: 95, unreadEq: 1 }) }, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(multiAssetOverlayFund({ ...stacked, derivExposure: {} as DerivExposure }, placedAt('US_LARGE_BLEND'))).toBeNull();
  });
  it('through assignPeerGroup: on with the split, the group; off (or the split off), unchanged, and the same as with it unset', () => {
    const all = { ...p, alternativesSplit: true, leveragedToAlternatives: true, optionFundsByHoldings: true, calibratedPlacement: true, optionIncomeNameWords: true, allocationNameWords: true, mergerNameWords: true, digitalAssetGroup: true, metalsEnergyGroups: true, strategyTextAllocation: true, derivExposurePlacement: true, fundOfFundsAllocation: true, optionOverlaysByHoldings: true, indexIncomeWordsToOptionIncome: true, preferredStockGroup: true } as typeof p;
    expect(assignPeerGroup(stacked, { ...all, multiAssetOverlayGroup: true }).code).toBe('ALT_MULTI_ASSET_OVERLAY');
    expect(assignPeerGroup(core, { ...all, multiAssetOverlayGroup: true }).code).toBe('ALT_MULTI_ASSET_OVERLAY');
    expect(assignPeerGroup(stacked, { ...all, alternativesSplit: false, multiAssetOverlayGroup: true }).code).not.toBe('ALT_MULTI_ASSET_OVERLAY');
    for (const x of [stacked, core, fund('Acme Large Value Fund'), fund('Acme Fusion Fund')]) {
      const d = assignPeerGroup(x, { ...all, multiAssetOverlayGroup: false });
      expect(d.code, x.name ?? '').not.toBe('ALT_MULTI_ASSET_OVERLAY');
      const { multiAssetOverlayGroup: _drop, ...unset } = all as typeof p;
      expect(d, x.name ?? '').toEqual(assignPeerGroup(x, unset as typeof p));
    }
    expect(assignPeerGroup(stacked, on).code).toBe('ALT_MULTI_ASSET_OVERLAY');
  });
  it('a pin to it is refused while it is not in use; switched off when the run takes effect that leaves no fund in it', () => {
    expect(overrideRefusal('ALT_MULTI_ASSET_OVERLAY', new Set(['ALT_MACRO']), known)).toMatch(/is not in use/);
    expect(overrideRefusal('ALT_MULTI_ASSET_OVERLAY', new Set(['ALT_MULTI_ASSET_OVERLAY']), known)).toBeNull();
    expect(groupActive('ALT_MULTI_ASSET_OVERLAY', true, false, 'run')).toBe(false);
    expect(groupActive('ALT_MULTI_ASSET_OVERLAY', false, true, 'run')).toBe(true);
  });
  it('a pin: switch on, counted in it; off, the rules place the fund, and the log says so', () => {
    const d0 = assignPeerGroup(stacked, p);
    expect(pinnedDecision('ALT_MULTI_ASSET_OVERLAY', {}, assignPeerGroup(stacked, on), stacked, on)?.code).toBe('ALT_MULTI_ASSET_OVERLAY');
    expect(pinnedDecision('ALT_MULTI_ASSET_OVERLAY', {}, d0, stacked, p)).toBeNull();
    expect(overlayPinsOffLine([])).toBeNull();
    expect(overlayPinsOffLine([{ series_id: 'S000000001', group: 'Alternatives, macro strategies' }])).toBe('1 override names "Alternatives, multi-asset overlay funds", whose switch (peers.multiAssetOverlayGroup) is off: the rules place the fund: S000000001 in "Alternatives, macro strategies"');
    expect(pinMovedWhy('ALT_MULTI_ASSET_OVERLAY', 'US_LARGE_BLEND', 5, 36, false, p)).toMatch(/^; the override names "Alternatives, multi-asset overlay funds", whose switch is off, so the rules place the fund: "/);
  });
  it('thin: its funds merge into the macro strategies group, and on with it as the alternatives groups do', () => {
    expect(parentGroup('ALT_MULTI_ASSET_OVERLAY')).toBe('ALT_MACRO');
    expect(programGroupRow('ALT_MULTI_ASSET_OVERLAY')?.parent_code).toBe('ALT_MACRO');
    const rows = (code: string, n: number, counted = true) => Array.from({ length: n }, (_, i) => ({ id: `${code}${counted ? '' : 'u'}${i}`, code, counted }));
    let r = finalPlacements([...rows('ALT_MULTI_ASSET_OVERLAY', 3), ...rows('ALT_MULTI_ASSET_OVERLAY', 2, false), ...rows('ALT_MACRO', 6)], 5);
    expect([...r.final.entries()].filter(([id]) => id.startsWith('ALT_MULTI')).map(([, c]) => c)).toEqual(Array(5).fill('ALT_MACRO'));
    expect(r.merged.ALT_MULTI_ASSET_OVERLAY).toBe('ALT_MACRO');
    r = finalPlacements([...rows('ALT_MULTI_ASSET_OVERLAY', 2), ...rows('ALT_MACRO', 2), ...rows('ALTERNATIVES', 10)], 5);
    expect(r.final.get('ALT_MULTI_ASSET_OVERLAY0')).toBe('ALTERNATIVES');
    r = finalPlacements([...rows('ALT_MULTI_ASSET_OVERLAY', 5), ...rows('ALT_MACRO', 6)], 5);
    expect(r.final.get('ALT_MULTI_ASSET_OVERLAY0')).toBe('ALT_MULTI_ASSET_OVERLAY');
    expect(mergedReason('x', 'ALT_MULTI_ASSET_OVERLAY', 'ALT_MACRO', 5, 36)).toMatch(/^x; ranked with the funds of "Alternatives, macro/);
  });
  it('the lists show it with its switch on, or while it is on in peer_groups', () => {
    expect(groupShown('ALT_MULTI_ASSET_OVERLAY', {}, new Set())).toBe(false);
    expect(groupShown('ALT_MULTI_ASSET_OVERLAY', { multiAssetOverlayGroup: true }, new Set())).toBe(true);
    expect(groupShown('ALT_MULTI_ASSET_OVERLAY', {}, new Set(['ALT_MULTI_ASSET_OVERLAY']))).toBe(true);
  });
});

import { tacticalAllocationFund, OWN_SWITCH_GROUPS } from '../src/engine/classify.js';
import { tacticalPinsOffLine } from '../src/ingest/universe.js';
describe('the tactical allocation group', () => {
  const on = { ...p, tacticalAllocationGroup: true };
  const tac = fund('Acme Tactical Allocation Fund', { mix: mix({ equityPct: 55, bondPct: 35, cashPct: 10 }) });
  const fofTac = fund('Acme Dynamic Allocation Fund', { mix: mix({ equityPct: 0, bondPct: 0, cashPct: 2, fundOfFundsPct: 98 }) });
  it('off by default, hidden until switched, an allocation group with the 60/40 benchmark, of its own switch', () => {
    expect(p.tacticalAllocationGroup).toBe(false);
    expect(hiddenUntilSwitched('ALLOC_TACTICAL', {})).toBe(true);
    expect(hiddenUntilSwitched('ALLOC_TACTICAL', { tacticalAllocationGroup: true })).toBe(false);
    expect(PEER_GROUPS.find((g) => g.code === 'ALLOC_TACTICAL')).toEqual({ code: 'ALLOC_TACTICAL', name: 'Balanced, tactical (the mix moves by design)', assetClass: 'allocation', benchmark: 'BALANCED_60_40' });
    expect(OWN_SWITCH_GROUPS).toContain('ALLOC_TACTICAL');
    expect(parentGroup('ALLOC_TACTICAL')).toBe('ALLOC_BALANCED');
    expect(groupShown('ALLOC_TACTICAL', {}, new Set())).toBe(false);
    expect(groupShown('ALLOC_TACTICAL', { tacticalAllocationGroup: true }, new Set())).toBe(true);
  });
  it('"Tactical" in its own name, from a stock, allocation, cash or unclassified group', () => {
    for (const g of ['US_LARGE_BLEND', 'GLOBAL', 'ALLOC_BALANCED', 'OTHER', 'CASH', 'INTL_LARGE_BLEND']) expect(tacticalAllocationFund(tac, placedAt(g)), g).toMatchObject({ code: 'ALLOC_TACTICAL', rule: 'name' });
    expect(tacticalAllocationFund(tac, placedAt('US_LARGE_BLEND'))!.reason).toMatch(/^"Tactical" in its own name: a tactical allocation fund/);
    expect(tacticalAllocationFund(fund('Acme Tactically Managed Growth Fund', { mix: mix({ equityPct: 70 }) }), placedAt('ALLOC_GROWTH'))?.code).toBe('ALLOC_TACTICAL');
  });
  it('a fund of funds also by "Dynamic Allocation", "Thermostat" or "All Asset"; a fund holding stocks directly not by those words', () => {
    expect(tacticalAllocationFund(fofTac, placedAt('ALLOC_MODERATE'))?.reason).toMatch(/^"Dynamic Allocation" in its own name/);
    expect(tacticalAllocationFund(fund('Acme Thermostat Fund', { mix: mix({ equityPct: 0, fundOfFundsPct: 100 }) }), placedAt('ALLOC_MODERATE'))?.code).toBe('ALLOC_TACTICAL');
    expect(tacticalAllocationFund(fund('Acme All Asset Fund', { mix: mix({ equityPct: 5, fundOfFundsPct: 90 }) }), placedAt('OTHER'))?.code).toBe('ALLOC_TACTICAL');
    expect(tacticalAllocationFund(fund('Acme Dynamic Allocation Fund', { mix: mix({ equityPct: 60, bondPct: 35, fundOfFundsPct: 0 }) }), placedAt('ALLOC_BALANCED'))).toBeNull();
  });
  it('not beside a stock, income or sector word; never a bond-named fund, one placed with bonds or alternatives, or one with too few stocks', () => {
    for (const n of ['Acme Tactical Equity Fund', 'Acme Tactical Dividend ETF', 'Acme Tactical Sector ETF', 'Acme Tactical Income Fund', 'Acme Tactical Yield Fund', 'Acme Market Tactical Beta ETF', 'Acme Tactical Enhanced ETF', 'Acme Tactical Stock Fund'])
      expect(tacticalAllocationFund({ ...tac, name: n }, placedAt('US_LARGE_BLEND')), n).toBeNull();
    for (const n of ['Acme Tactical Bond Fund', 'Acme Tactical Municipal Fund', 'Acme Tactical Credit Fund', 'Acme Tactical Treasury Fund', 'Acme Tactical High Yield Fund'])
      expect(tacticalAllocationFund({ ...tac, name: n }, placedAt('OTHER')), n).toBeNull();
    for (const g of ['BOND_MULTISECTOR', 'BOND_SHORT', 'ALT_MACRO', 'ALT_EQUITY_HEDGED', 'SECTOR_TECHNOLOGY', 'COMMODITIES', 'BOND_MUNI_NATIONAL_INTERMEDIATE']) expect(tacticalAllocationFund(tac, placedAt(g)), g).toBeNull();
    expect(tacticalAllocationFund({ ...tac, mix: mix({ equityPct: 5, bondPct: 90, fundOfFundsPct: 10 }) }, placedAt('OTHER'))).toBeNull();
    expect(tacticalAllocationFund({ ...tac, mix: null }, placedAt('OTHER'))).toBeNull();
  });
  it('never a money market, target-date, index, leveraged or inverse fund; one already in the group is left', () => {
    expect(tacticalAllocationFund({ ...tac, isMoneyMarket: true }, placedAt('CASH'))).toBeNull();
    expect(tacticalAllocationFund({ ...tac, isTargetDate: true }, placedAt('ALLOC_BALANCED'))).toBeNull();
    expect(tacticalAllocationFund({ ...tac, isIndex: true }, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(tacticalAllocationFund({ ...tac, name: 'Acme 2X Tactical ETF' }, placedAt('US_LARGE_BLEND'))).toBeNull();
    expect(tacticalAllocationFund(tac, placedAt('ALLOC_TACTICAL'))).toBeNull();
  });
  it('through assignPeerGroup: on, the group; off, unchanged and the same as with it unset', () => {
    expect(assignPeerGroup(tac, on).code).toBe('ALLOC_TACTICAL');
    expect(assignPeerGroup(fofTac, on).code).toBe('ALLOC_TACTICAL');
    for (const x of [tac, fofTac, fund('Acme Large Value Fund')]) {
      expect(assignPeerGroup(x, { ...p, tacticalAllocationGroup: false })).toEqual(assignPeerGroup(x, p));
      expect(assignPeerGroup(x, p).code).not.toBe('ALLOC_TACTICAL');
    }
    expect(assignPeerGroup(fund('Acme Large Value Fund'), on)).toEqual(assignPeerGroup(fund('Acme Large Value Fund'), p));
  });
  it('counted towards its five; thin, its funds go to the middle balanced group; five counted, it stands', () => {
    const rows = (code: string, n: number, counted = true) => Array.from({ length: n }, (_, i) => ({ id: `${code}${counted ? '' : 'u'}${i}`, code, counted }));
    let r = finalPlacements([...rows('ALLOC_TACTICAL', 4), ...rows('ALLOC_TACTICAL', 3, false), ...rows('ALLOC_BALANCED', 6)], 5);
    expect([...r.final.entries()].filter(([id]) => id.startsWith('ALLOC_TACTICAL')).map(([, c]) => c)).toEqual(Array(7).fill('ALLOC_BALANCED'));
    expect(r.merged.ALLOC_TACTICAL).toBe('ALLOC_BALANCED');
    r = finalPlacements([...rows('ALLOC_TACTICAL', 5), ...rows('ALLOC_TACTICAL', 2, false), ...rows('ALLOC_BALANCED', 6)], 5);
    expect([...r.final.entries()].filter(([id]) => id.startsWith('ALLOC_TACTICAL')).map(([, c]) => c)).toEqual(Array(7).fill('ALLOC_TACTICAL'));
    expect(r.merged.ALLOC_TACTICAL).toBeUndefined();
    expect(mergedReason('x', 'ALLOC_TACTICAL', 'ALLOC_BALANCED', 5, 36)).toBe('x; ranked with the funds of "Balanced (50 to 70% stocks)" because its own group, "Balanced, tactical (the mix moves by design)", has fewer than 5 funds with 36 months of history');
  });
  it('a pin follows the group where the merging sends it; refused, and offered as the rules\' group, while the group is not in use', () => {
    const known = new Set(PEER_GROUPS.map((g) => g.code));
    expect(resolveOverride('ALLOC_TACTICAL', 'ALLOC_BALANCED', () => 'BOND_MUNI_NATIONAL_INTERMEDIATE')).toBe('ALLOC_BALANCED');
    expect(resolveOverride('ALLOC_TACTICAL', 'ALLOC_TACTICAL', () => 'BOND_MUNI_NATIONAL_INTERMEDIATE')).toBe('ALLOC_TACTICAL');
    expect(overrideRefusal('ALLOC_TACTICAL', new Set(['ALLOC_BALANCED']), known)).toBe('The peer group "Balanced, tactical (the mix moves by design)" is not in use (its switch is off, no peer run has used it yet, or it has too few funds): choose one of the groups in use.');
    expect(overrideRefusal('ALLOC_TACTICAL', new Set(['ALLOC_TACTICAL']), known)).toBeNull();
    expect(suggestionInEffect('ALLOC_TACTICAL', new Set(['US_LARGE_BLEND']), undefined, undefined, { code: 'US_LARGE_BLEND' })).toBe('US_LARGE_BLEND');
    expect(suggestionInEffect('ALLOC_TACTICAL', new Set(['ALLOC_BALANCED']))).toBe('ALLOC_BALANCED');
    expect(suggestionInEffect('ALLOC_TACTICAL', new Set(['ALLOC_TACTICAL']))).toBe('ALLOC_TACTICAL');
    expect(manualGroupChoice('ALLOC_TACTICAL', { known, active: new Set(['ALLOC_GROWTH']), inEffect: null, rulesOff: 'ALLOC_GROWTH' })).toEqual({ code: 'ALLOC_GROWTH', replaced: true });
    expect(manualGroupChoice('ALLOC_TACTICAL', { known, active: new Set(['ALLOC_TACTICAL']), inEffect: null, rulesOff: 'ALLOC_GROWTH' })).toEqual({ code: 'ALLOC_TACTICAL' });
    expect(manualGroupChoice('ALLOC_TACTICAL', { known, active: new Set(['ALLOC_GROWTH']), inEffect: null })).toHaveProperty('error');
  });
  it('a hyphenated "Fixed-Income" name is a bond name; the reason quotes the word as the name has it', () => {
    expect(tacticalAllocationFund({ ...tac, name: 'Acme Tactical Fixed-Income Allocation Fund' }, placedAt('OTHER'))).toBeNull();
    expect(tacticalAllocationFund(fund('Acme Tactically Managed Growth Fund', { mix: mix({ equityPct: 70 }) }), placedAt('ALLOC_GROWTH'))?.reason).toMatch(/^"Tactically" in its own name/);
    expect(tacticalAllocationFund({ ...tac, name: 'ACME TACTICAL ALLOCATION FUND' }, placedAt('OTHER'))?.reason).toMatch(/^"TACTICAL" in its own name/);
  });
  it('a pin to the group: taken while on; off, the rules place the fund, and the run log names it', () => {
    const d0 = placedAt('ALLOC_BALANCED');
    expect(pinnedDecision('ALLOC_TACTICAL', {} as never, d0, tac, on)?.code).toBe('ALLOC_TACTICAL');
    expect(pinnedDecision('ALLOC_TACTICAL', {} as never, d0, tac, p)).toBeNull();
    expect(pinMovedWhy('ALLOC_TACTICAL', 'ALLOC_BALANCED', 5, 36, false, {})).toMatch(/whose switch is off, so the rules place the fund: "Balanced/);
    expect(pinMovedWhy('ALLOC_TACTICAL', 'ALLOC_BALANCED', 5, 36, false, { tacticalAllocationGroup: true })).toMatch(/fewer than 5 funds with 36 months/);
    expect(tacticalPinsOffLine([])).toBeNull();
    expect(tacticalPinsOffLine([{ series_id: 'S000000001', group: 'Balanced' }])).toMatch(/^1 override names "Balanced, tactical \(the mix moves by design\)", whose switch \(peers.tacticalAllocationGroup\) is off/);
  });
});
