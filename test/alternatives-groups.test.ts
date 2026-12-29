import { describe, it, expect } from 'vitest';
import * as C from '../src/engine/classify.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { isListedGroup } from '../src/lists/best-funds.js';
import { outsideAssetClassPct } from '../src/engine/score.js';
import { mergedReason } from '../src/ingest/universe.js';
import { ALT_TABLE, facts, mix } from './helpers/alternatives-table.js';

const off = defaultSettings().peers;
const on = { ...off, alternativesSplit: true };
const place = (over: Parameters<typeof facts>[0], s = on) => C.assignPeerGroup(facts(over), s);
const NEW = ['ALT_LEVERAGED_EQUITY', 'ALT_INVERSE_EQUITY', 'ALT_LEVERAGED_BOND', 'ALT_INVERSE_BOND', 'ALT_LEVERAGED_COMMODITY', 'ALT_INVERSE_COMMODITY', 'ALT_LEVERAGED_OTHER', 'ALT_DIGITAL_ASSETS',
  'ALT_LONG_SHORT', 'ALT_DERIVATIVE_INCOME', 'ALT_EQUITY_HEDGED', 'ALT_DEFINED_OUTCOME', 'ALT_MACRO', 'ALT_EVENT_DRIVEN', 'ALT_RELATIVE_VALUE', 'ALT_MULTISTRATEGY', 'ALT_MARKET_NEUTRAL', 'ALT_SYSTEMATIC_TREND',
  'ALT_MULTI_ASSET_OVERLAY'];
const TRADING = NEW.slice(0, 7);

function expandPattern(src: string): string[] {
  let i = 0;
  const alts = (): string[] => { const out = [...seq()]; while (src[i] === '|') { i++; out.push(...seq()); } return out; };
  const seq = (): string[] => {
    let acc = [''];
    while (i < src.length && src[i] !== '|' && src[i] !== ')') {
      let piece: string[];
      if (src[i] === '(') { i++; piece = alts(); if (src[i] !== ')') throw new Error(`unclosed group at ${i}`); i++; }
      else if (src[i] === '[') { const j = src.indexOf(']', i); piece = src.slice(i + 1, j).replace(/\\/g, '').split(''); i = j + 1; }
      else if (src[i] === '\\') { const c = src[i + 1]; i += 2; piece = c === 'b' ? [''] : [c!]; }
      else if (/[a-z0-9 &\-/]/i.test(src[i]!)) { piece = [src[i]!]; i++; }
      else throw new Error(`unexpected "${src[i]}" at ${i} in the pattern`);
      if (src[i] === '?') { i++; piece = [...piece, '']; }
      acc = acc.flatMap((a) => piece.map((p) => a + p));
    }
    return acc;
  };
  const out = alts();
  if (i !== src.length) throw new Error(`stopped at ${i}`);
  return [...new Set(out.map((w) => w.replace(/\s+/g, ' ').trim()).filter(Boolean))];
}

describe('the groups', () => {
  it('lists the one group and the new ones, with their benchmarks, asset classes and parents', () => {
    expect([...C.ALT_GROUPS]).toEqual(['ALTERNATIVES', ...NEW]);
    const want: Record<string, [string, string]> = {
      ALT_LEVERAGED_EQUITY: ['equity', 'US_LARGE_BLEND'], ALT_INVERSE_EQUITY: ['equity', 'US_LARGE_BLEND'], ALT_LEVERAGED_BOND: ['fixed_income', 'US_AGG_BOND'], ALT_INVERSE_BOND: ['fixed_income', 'US_AGG_BOND'],
      ALT_LEVERAGED_COMMODITY: ['real_assets', 'COMMODITY'], ALT_INVERSE_COMMODITY: ['real_assets', 'COMMODITY'], ALT_LEVERAGED_OTHER: ['other', 'BALANCED_60_40'],
      ALT_LONG_SHORT: ['equity', 'US_LARGE_BLEND'], ALT_DERIVATIVE_INCOME: ['equity', 'US_LARGE_BLEND'], ALT_EQUITY_HEDGED: ['equity', 'US_LARGE_BLEND'], ALT_DEFINED_OUTCOME: ['equity', 'US_LARGE_BLEND'],
      ALT_MACRO: ['other', 'BALANCED_60_40'], ALT_EVENT_DRIVEN: ['other', 'BALANCED_60_40'], ALT_RELATIVE_VALUE: ['other', 'BALANCED_60_40'], ALT_MULTISTRATEGY: ['other', 'BALANCED_60_40'], ALT_DIGITAL_ASSETS: ['other', 'BALANCED_60_40'],
      ALT_MARKET_NEUTRAL: ['other', 'BALANCED_60_40'], ALT_SYSTEMATIC_TREND: ['other', 'BALANCED_60_40'], ALT_MULTI_ASSET_OVERLAY: ['other', 'BALANCED_60_40'],
    };
    for (const code of NEW) {
      const g = C.PEER_GROUPS.find((x) => x.code === code)!;
      expect([g.assetClass, g.benchmark], code).toEqual(want[code]);
      expect(g.name, code).toMatch(/^Alternatives, [a-z]/);
      
      expect(C.parentGroup(code), code).toBe(code === 'ALT_MULTI_ASSET_OVERLAY' ? 'ALT_MACRO' : TRADING.includes(code) && code !== 'ALT_LEVERAGED_OTHER' ? 'ALT_LEVERAGED_OTHER' : 'ALTERNATIVES');
    }
    expect(C.PEER_GROUPS.find((x) => x.code === 'ALTERNATIVES')!.name).toBe('Alternatives (options-based, buffer, leveraged, long/short)');
    expect(C.parentGroup('ALTERNATIVES')).toBe('OTHER');
  });
  it('tells the groups apart', () => {
    for (const c of ['ALTERNATIVES', ...NEW]) expect(C.isAltGroup(c), c).toBe(true);
    for (const c of NEW) expect(C.isNewAltGroup(c), c).toBe(true);
    expect(C.isNewAltGroup('ALTERNATIVES')).toBe(false);
    for (const c of TRADING) expect(C.isTradingGroup(c), c).toBe(true);
    for (const c of ['ALT_MACRO', 'ALTERNATIVES', 'ALLOC_BALANCED', 'SECTOR', null]) { expect(C.isTradingGroup(c), String(c)).toBe(false); }
    for (const c of ['ALLOC_BALANCED', 'ALLOC_GLOBAL', 'SECTOR', 'OTHER', null, undefined]) expect(C.isAltGroup(c), String(c)).toBe(false);
  });
  it('measures alpha against the asset class\'s broad index', () => {
    const want: Record<string, string> = { ALT_LEVERAGED_EQUITY: 'US_LARGE_BLEND', ALT_INVERSE_EQUITY: 'US_LARGE_BLEND', ALT_LEVERAGED_BOND: 'US_AGG_BOND', ALT_INVERSE_BOND: 'US_AGG_BOND',
      ALT_LEVERAGED_COMMODITY: 'COMMODITY', ALT_INVERSE_COMMODITY: 'COMMODITY', ALT_LEVERAGED_OTHER: 'GLOBAL', ALT_LONG_SHORT: 'US_LARGE_BLEND', ALT_DERIVATIVE_INCOME: 'US_LARGE_BLEND',
      ALT_EQUITY_HEDGED: 'US_LARGE_BLEND', ALT_DEFINED_OUTCOME: 'US_LARGE_BLEND', ALT_MACRO: 'GLOBAL', ALT_EVENT_DRIVEN: 'GLOBAL', ALT_RELATIVE_VALUE: 'GLOBAL', ALT_MULTISTRATEGY: 'GLOBAL',
      ALT_MARKET_NEUTRAL: 'GLOBAL', ALT_SYSTEMATIC_TREND: 'GLOBAL', ALT_MULTI_ASSET_OVERLAY: 'GLOBAL', ALTERNATIVES: 'GLOBAL' };
    for (const [c, a] of Object.entries(want)) expect(C.alphaBenchmarkCode(c, C.PEER_GROUPS.find((x) => x.code === c)?.assetClass ?? 'other'), c).toBe(a);
  });
});

describe('the setting', () => {
  it('is off by default, and with it off every fund of the table is placed as the first rules place it', () => {
    expect(off.alternativesSplit).toBe(false);
    for (const r of ALT_TABLE) expect(place(r.f, off).code, r.id).toBe(r.off);
  });
  it('with it on: a fund reaches a new alternatives group exactly when those rules say Alternatives, or Sector with a strong leveraged mark; a weak-mark sector fund takes its sector group; nothing else changes', () => {
    for (const r of ALT_TABLE) {
      const code = place(r.f).code;
      expect(code, r.id).toBe(r.want);
      if (C.isNewAltGroup(code)) expect(r.off === 'ALTERNATIVES' || r.off === 'SECTOR', r.id).toBe(true);
      else if (r.off !== 'SECTOR') expect(code, r.id).toBe(r.off);
    }
  });
});

describe('leveraged and inverse funds', () => {
  it('reads a strong mark from every match of the readers\' own patterns, and "leveraged" or "bear" alone as weak', () => {
    const m = (t: string) => C.leverageMarks([t]);
    expect(m('ProShares UltraPro Short QQQ').strong).not.toBeNull();
    expect(m('Acme Leveraged 3X Fund').strong).toBe('3X');
    expect(m('Acme S&P 500 Bear 1X Shares').strong).not.toBeNull();
    expect(m('Acme Ultra Bull Fund').strong).not.toBeNull();
    expect(m('Acme Inverse S&P 500 Fund').strong).not.toBeNull();
    expect(m('Acme Leveraged Company Stock Fund')).toMatchObject({ strong: null, weak: 'Leveraged' });
    expect(m('Acme Energy Bear Fund')).toMatchObject({ strong: null, weak: 'Bear' });
    expect(m('Acme Daily S&P 500 Bull Fund')).toMatchObject({ strong: null, weak: null });
    expect(m('Acme Non-Leveraged Index Fund')).toMatchObject({ strong: null, weak: null });
    expect(m('Acme Inverse Volatility Weighted Index Fund')).toMatchObject({ strong: null, weak: null });
  });
  it('reads the direction from the whole text', () => {
    const d = (t: string) => C.leverageDirection([t]);
    expect(d('ProShares UltraPro Short QQQ')).toBe('INVERSE');
    expect(d('Direxion Daily S&P 500 Bear 3X Shares')).toBe('INVERSE');
    expect(d('Acme S&P 500 -1x Shares')).toBe('INVERSE');
    expect(d('ProShares Rising Rates Opportunity ETF')).toBe('INVERSE');
    expect(d('ProShares Ultra VIX Short-Term Futures ETF')).toBe('LEVERAGED');
    expect(d('Acme Short Duration 2X Fund')).toBe('LEVERAGED');
    expect(d('ProShares UltraPro QQQ')).toBe('LEVERAGED');
  });
  it('reads what it trades from its words and index only, never the mix', () => {
    const a = (name: string, over: Parameters<typeof facts>[0] = {}, fromSector = false) => C.tradingAsset(facts({ name, ...over }), [name, over.indexTracked ?? null], fromSector);
    expect(a('Direxion Daily S&P 500 Bull 3X Shares', { mix: mix({ equityPct: 8, bondPct: 85, cashPct: 7 }) })).toBe('EQUITY');
    expect(a('ProShares UltraShort 20+ Year Treasury')).toBe('BOND');
    expect(a('ProFunds Government Money Plus ProFund')).toBe('BOND');
    expect(a('ProShares Ultra Bloomberg Crude Oil')).toBe('COMMODITY');
    expect(a('Acme 2X Fund', { commodityDerivCount: 4 })).toBe('COMMODITY');
    expect(a('Acme Oil & Gas 2X Shares')).toBe('EQUITY');
    expect(a('Acme 2x Bitcoin Strategy ETF')).toBe('OTHER');
    expect(a('Acme Crypto Industry 2X ETF')).toBe('OTHER');
    expect(a('ProShares UltraShort Euro')).toBe('OTHER');
    expect(a('ProShares Ultra VIX Short-Term Futures ETF')).toBe('OTHER');
    expect(a('Acme Sector ETF', { indexTracked: 'Bloomberg US Treasury 7-10 Year Index' })).toBe('BOND');
    expect(a('Acme Precious Metals UltraSector ProFund', {}, true)).toBe('EQUITY');
  });
  it('places the trading funds, a fund pinned to nothing else changing', () => {
    expect(place({ name: 'Acme Inverse S&P 500 Fund', isIndex: true }).code).toBe('ALT_INVERSE_EQUITY');
    expect(place({ name: 'Acme Ultra Bull Fund', isIndex: true }).code).toBe('ALT_LEVERAGED_EQUITY');
    expect(place({ name: 'Acme Crypto Industry 2X ETF', isIndex: true }).code).toBe('ALT_LEVERAGED_OTHER');
  });
});

describe('the strategy words', () => {
  it('reads every word the ladder\'s alternatives pattern can match, from the pattern itself; no word in two rows', () => {
    const inner = /^\\b\((.*)\)\\b$/.exec(C.ALTERNATIVE_WORDS.source)![1]!;
    const words = expandPattern(inner);
    expect(words.length).toBeGreaterThan(60);
    for (const w of words) expect(C.altOfText(w, { ownName: true }).why, w).not.toBe('nothing');
    const all = C.ALT_READER_WORDS.flatMap((r) => r.words);
    expect(new Set(all).size).toBe(all.length);
  });
  it('gives each group its words, family words alone none, two groups\' words none, and the pairs one', () => {
    const g = (t: string) => C.altOfText(t, { ownName: true });
    expect(g('Acme U.S. Equity Buffer ETF').group).toBe('ALT_DEFINED_OUTCOME');
    expect(g('Acme Covered Call ETF').group).toBe('ALT_DERIVATIVE_INCOME');
    expect(g('Acme Hedged Equity Fund').group).toBe('ALT_EQUITY_HEDGED');
    expect(g('Acme Long/Short Equity Fund').group).toBe('ALT_LONG_SHORT');
    expect(g('Acme Long/Short Credit Fund').group).toBe(null);
    expect(g('Acme Market Neutral Fund').group).toBe('ALT_MARKET_NEUTRAL');
    expect(g('Acme Global Macro Fund').group).toBe('ALT_MACRO');
    expect(g('Acme Merger Arbitrage Fund').group).toBe('ALT_EVENT_DRIVEN');
    expect(g('Acme Convertible Arbitrage Fund').group).toBe('ALT_RELATIVE_VALUE');
    expect(g('Acme Arbitrage Fund')).toMatchObject({ group: null, why: 'left' });
    expect(g('Acme Managed Futures Fund').group).toBe('ALT_SYSTEMATIC_TREND');
    expect(g('Acme Multi-Strategy Alternative Fund').group).toBe('ALT_MULTISTRATEGY');
    for (const t of ['FT Vest Laddered Target Income ETF', 'Innovator IBD 50 ETF', 'TrueShares Technology ETF', 'Acme PutWrite Fund', 'Acme Absolute Return Fund', 'Acme Volatility Fund', 'Acme Risk Parity Fund'])
      expect(g(t), t).toMatchObject({ group: null });
    expect(g('Acme Buffer and Covered Call Fund')).toMatchObject({ group: null, why: 'two' });
    expect(g('Acme Low Volatility Fund')).toMatchObject({ group: null, why: 'nothing' });
  });
});

describe('more cases', () => {
  it('a cash benchmark is not read for what a fund trades or which way', () => {
    expect(C.tradingAsset(facts({ name: 'Acme 2X Long Shares' }), ['Acme 2X Long Shares', 'ICE BofA US 3-Month Treasury Bill Index'], false)).toBe('EQUITY');
    expect(C.leverageDirection(['Acme 2X Long Shares', 'Bloomberg Short Treasury Index'])).toBe('LEVERAGED');
  });
  it('inverse by holdings is an inverse stock fund, and no sentence prints "null"', () => {
    const d = place({ name: 'Acme Managed Volatility Fund', mix: mix({ equityPct: 0, bondPct: 10, cashPct: 90 }), equityDerivCount: 2, shortDerivCount: 2 });
    expect(d.code).toBe('ALT_INVERSE_EQUITY');
    expect(d.reason).toMatch(/; inverse stock fund, by its holdings$/);
    for (const r of ALT_TABLE) expect(place(r.f).reason, r.id).not.toMatch(/\bnull\b|\bundefined\b/);
  });
  it('a strategy word with a number run on ("Buffer10")', () => {
    expect(C.altOfText('AllianzIM U.S. Large Cap Buffer10 Jan ETF', { ownName: true }).group).toBe('ALT_DEFINED_OUTCOME');
  });
  it('a long-short word beside a bond word says so; the "other" sentence names what was read; a low-volatility index is not volatility', () => {
    expect(place({ name: 'Acme Long/Short Credit Fund', mix: mix({ equityPct: 0, bondPct: 96, cashPct: 4 }) }).reason).toMatch(/; no single strategy: its name names a long-short strategy of bonds \("Long\/Short", "Credit"\), which has no group of its own; ranked with the other alternative funds$/);
    expect(place({ name: 'Acme Crypto Industry 2X ETF', isIndex: true }).reason).toMatch(/; other leveraged and inverse funds: "2X" in its name or index reads as a leveraged fund, of digital-asset companies or assets by its words$/);
    expect(place({ name: 'ProShares UltraShort Euro', isIndex: true }).reason).toMatch(/reads as an inverse fund, of a currency by its words$/);
    expect(place({ name: 'Acme 2X Fund', isIndex: true, indexTracked: 'S&P 500 Low Volatility Index' }).code).toBe('ALT_LEVERAGED_EQUITY');
  });
  it('the composition figure stays as the one group\'s (none) for every alternatives group', () => {
    for (const c of ['ALTERNATIVES', ...NEW]) expect(outsideAssetClassPct(C.PEER_GROUPS.find((g) => g.code === c)!.assetClass, c, { equityPct: 2, bondPct: 0, cashPct: 98, foreignPct: 0, emergingPct: 0 }), c).toBe(null);
  });
});

describe('the sentences, with no code and no decision number', () => {
  it('says where each fund went in plain words', () => {
    const r = (over: Parameters<typeof facts>[0]) => place(over).reason;
    expect(r({ name: 'Acme Daily S&P 500 Bull 3X Shares', isIndex: true })).toBe('"Bull 3X" in the fund\'s name or index: an options-based, buffer, leveraged, inverse or long/short strategy; leveraged stock fund: "3X" in its name or index reads as a leveraged fund, ranked with other such trading funds');
    expect(r({ name: 'ProShares UltraShort 20+ Year Treasury', isIndex: true })).toContain('; inverse bond fund: "ProShares UltraShort" in its name or index reads as an inverse fund, ranked with other such trading funds');
    expect(r({ name: 'Acme 2x Bitcoin Strategy ETF', isIndex: true })).toContain('; other leveraged and inverse funds: "2x" in its name or index reads as a leveraged fund, of digital-asset companies or assets by its words');
    expect(r({ name: 'Acme Market Fund', mix: mix({ equityPct: 0, bondPct: 10, cashPct: 90 }), equityDerivCount: 2, shortDerivCount: 2 })).toBe('90% cash held against short equity derivative positions (an inverse fund); inverse stock fund, by its holdings');
    expect(r({ name: 'Acme U.S. Equity Buffer ETF', isIndex: true })).toBe('"Buffer" in the fund\'s name or index: an options-based, buffer, leveraged, inverse or long/short strategy; buffer and defined-outcome funds, by "Buffer" in its name');
    expect(r({ name: 'Acme Leveraged Company Stock Fund' })).toBe('"Leveraged" in the fund\'s name or index: an options-based, buffer, leveraged, inverse or long/short strategy; "Leveraged" in its name or index alone does not say it is a leveraged trading fund; ranked with the other alternative funds');
    expect(r({ name: 'Acme Absolute Return Fund' })).toBe('"Absolute Return" in the fund\'s name or index: an options-based, buffer, leveraged, inverse or long/short strategy; no single strategy: its name names none that has a group of its own ("Absolute Return"); ranked with the other alternative funds');
    expect(r({ name: 'Acme Equity Strategy Fund', mix: mix({ equityPct: 0, bondPct: 10, cashPct: 90 }), equityDerivCount: 5 })).toBe('5 equity derivative positions held against 90% cash: an options-based or defined-outcome strategy; no single strategy: its name and index name none that has a group of its own; ranked with the other alternative funds');
    for (const row of ALT_TABLE) {
      const reason = place(row.f).reason;
      expect(reason, row.id).not.toMatch(/\b[A-Z]{2,}_[A-Z0-9_]+\b/);
      if (row.off === 'ALTERNATIVES') expect(reason, row.id).not.toMatch(/\bD-\d{3}\b/);
    }
  });
  it('tells a merged fund where it went', () => {
    expect(mergedReason('x', 'ALT_LEVERAGED_COMMODITY', 'ALT_LEVERAGED_OTHER', 5, 36)).toBe('x; ranked with the other leveraged and inverse funds because its own group, "Alternatives, leveraged commodity funds", has fewer than 5 funds with 36 months of history');
    expect(mergedReason('x', 'ALT_MACRO', 'ALTERNATIVES', 5, 36)).toBe('x; ranked with the other alternative funds because its own group, "Alternatives, macro strategies", has fewer than 5 funds with 36 months of history');
    expect(mergedReason('x', 'ALT_INVERSE_COMMODITY', 'ALTERNATIVES', 5, 36)).toBe('x; ranked with the other alternative funds because its own group, "Alternatives, inverse commodity funds", has fewer than 5 funds with 36 months of history');
  });
});

describe('the merging', () => {
  const rows = (code: string, n: number, counted = true) => Array.from({ length: n }, (_, i) => ({ id: `${code}-${i}`, code, counted }));
  it('a thin trading group into the other leveraged and inverse group, which then stands with what it received', () => {
    const r = C.finalPlacements([...rows('ALT_LEVERAGED_COMMODITY', 3), ...rows('ALT_LEVERAGED_OTHER', 2), ...rows('ALTERNATIVES', 8), ...rows('OTHER', 5)], 5);
    expect(r.final.get('ALT_LEVERAGED_COMMODITY-0')).toBe('ALT_LEVERAGED_OTHER');
    expect(r.final.get('ALT_LEVERAGED_OTHER-0')).toBe('ALT_LEVERAGED_OTHER');
  });
  it('then into the one group when that is thin too; a thin strategy group into the one group', () => {
    const r = C.finalPlacements([...rows('ALT_INVERSE_COMMODITY', 1), ...rows('ALT_LEVERAGED_OTHER', 2), ...rows('ALT_MACRO', 3), ...rows('ALTERNATIVES', 4), ...rows('OTHER', 5)], 5);
    expect(r.final.get('ALT_INVERSE_COMMODITY-0')).toBe('ALTERNATIVES');
    expect(r.final.get('ALT_LEVERAGED_OTHER-0')).toBe('ALTERNATIVES');
    expect(r.final.get('ALT_MACRO-0')).toBe('ALTERNATIVES');
    expect(r.final.get('ALTERNATIVES-0')).toBe('ALTERNATIVES');
  });
  it('the one group, thin itself, into Other, as without the rule', () => {
    const r = C.finalPlacements([...rows('ALT_MACRO', 1), ...rows('ALTERNATIVES', 2), ...rows('OTHER', 10)], 5);
    expect(r.final.get('ALT_MACRO-0')).toBe('OTHER');
    expect(r.final.get('ALTERNATIVES-0')).toBe('OTHER');
  });
});

describe('around the groups', () => {
  it('a new group comes on when the run takes effect that puts a fund in it and goes off when it empties; the one group stays on', () => {
    for (const c of NEW) {
      expect(C.groupActive(c, false, false, 'save'), c).toBe(false);
      expect(C.groupActive(c, false, true, 'run'), c).toBe(true);
      expect(C.groupActive(c, true, false, 'run'), c).toBe(false);
    }
    expect(C.groupActive('ALTERNATIVES', true, false, 'run')).toBe(true);
  });
  it('refuses a pin to a new group that is not on, and offers the one group for it', () => {
    expect(C.overrideRefusal('ALT_MACRO', new Set(['ALTERNATIVES']), new Set(['ALTERNATIVES']))).toMatch(/is not in use \(the alternatives split is off, no peer run has used it yet, or it has too few funds\)/);
    expect(C.overrideRefusal('ALT_MACRO', new Set(['ALTERNATIVES', 'ALT_MACRO']), new Set(['ALTERNATIVES', 'ALT_MACRO']))).toBe(null);
    expect(C.suggestionInEffect('ALT_MACRO', new Set(['ALTERNATIVES']))).toBe('ALTERNATIVES');
    expect(C.suggestionInEffect('ALT_MACRO', new Set(['ALTERNATIVES', 'ALT_MACRO']))).toBe('ALT_MACRO');
    expect(C.manualGroupChoice('ALT_MACRO', { known: new Set(['ALTERNATIVES']), active: new Set(['ALTERNATIVES']), inEffect: null })).toMatchObject({ error: expect.stringMatching(/is not in use \(the alternatives split is off/) });
  });
  it('does not widen a list or a saved screen naming the one group', () => {
    expect(C.expandGroupCodes(['ALTERNATIVES'])).toEqual(['ALTERNATIVES']);
    expect(C.groupListed(['ALTERNATIVES'], 'ALT_MACRO')).toBe(false);
  });
  it('leaves the trading groups out of the best funds list by group', () => {
    for (const c of TRADING) expect(isListedGroup(c), c).toBe(false);
    for (const c of ['SECTOR_TECHNOLOGY', 'US_LARGE_BLEND']) expect(isListedGroup(c), c).toBe(true);
    for (const c of ['ALT_DEFINED_OUTCOME', 'ALT_MACRO', 'ALTERNATIVES']) expect(isListedGroup(c), c).toBe(false);
  });
});

