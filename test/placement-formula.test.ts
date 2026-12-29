import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { assignPeerGroup, PEER_GROUPS, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import { withCalibratedLines, learnedWordGroup, nameTokens, LEARNED_WORDS, CALIBRATED_LINES, STYLE_CENTRE_SHIFT, CALIBRATED_SECTOR_SPLIT_PCT } from '../src/peers/calibration.js';

const p = defaultSettings().peers;
const on = (o: Record<string, unknown> = {}) => ({ ...p, calibratedPlacement: true, ...o }) as typeof p;
const classOf = (code: string) => PEER_GROUPS.find((g) => g.code === code)?.assetClass ?? null;
const mix = (o: Partial<AssetMix> = {}): AssetMix => ({ equityPct: 99, bondPct: 0, cashPct: 1, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });

describe('the settings: off by default', () => {
  it('peers.calibratedPlacement off, and no sector split line set', () => {
    expect(p.calibratedPlacement).toBe(false);
    expect(p.sectorSplitMinPct).toBeUndefined();
  });
});

describe('withCalibratedLines', () => {
  it('off: the very same settings', () => {
    expect(withCalibratedLines(p)).toBe(p);
  });
  it('on: the twelve calibrated values, the sector split line, the style centres shifted, the entry line kept', () => {
    const s = withCalibratedLines(on({ styleBlendCentres: { large: -0.043, mid: -0.133, small: -0.065 } }));
    for (const [k, v] of Object.entries(CALIBRATED_LINES)) expect((s as Record<string, unknown>)[k]).toBe(v);
    expect(s.sectorSplitMinPct).toBe(CALIBRATED_SECTOR_SPLIT_PCT);
    expect(s.sectorMinPct).toBe(p.sectorMinPct);
    expect(STYLE_CENTRE_SHIFT).toBe(-0.04);
    expect(s.styleBlendCentres).toEqual({ large: -0.083, mid: -0.173, small: -0.105 });
  });
});

describe('the learned words', () => {
  it('the table: 130 entries, a word and its group each, every group known, every word in upper case', () => {
    expect(LEARNED_WORDS.length).toBe(130);
    for (const row of LEARNED_WORDS) { const [w, g] = row; expect(row).toHaveLength(2); expect(classOf(g) !== null || /^TDF_\d{4}$/.test(g)).toBe(true); expect(w).toBe(w.toUpperCase()); }
  });
  it('the name reading: words and two-word phrases, upper case, without the common words', () => {
    const t = nameTokens('Acme Small-Cap Value Fund, Class I');
    expect(t.has('ACME')).toBe(true); expect(t.has('SMALL-CAP VALUE')).toBe(true); expect(t.has('FUND')).toBe(false); expect(t.has('I')).toBe(false);
  });
  it('a word moves a fund only within its broad class', () => {
    const [word, group] = LEARNED_WORDS.find(([, g]) => classOf(g) === 'equity')!;
    const other = PEER_GROUPS.find((g) => g.assetClass === 'equity' && g.code !== group)!.code;
    expect(learnedWordGroup(`Acme ${word} Fund`, other, classOf)).toEqual({ word, group });
    const bond = PEER_GROUPS.find((g) => g.assetClass === 'fixed_income')!.code;
    expect(learnedWordGroup(`Acme ${word} Fund`, bond, classOf)).toBeNull();
    expect(learnedWordGroup(`Acme ${word} Fund`, group, classOf)).toBeNull();
    expect(learnedWordGroup('Acme Nothing Learned Here Fund', other, classOf)).toBeNull();
  });
  it('never a target-date or cash decision, and never into a target-date group (they are placed by series, not in PEER_GROUPS)', () => {
    const [word] = LEARNED_WORDS[0];
    expect(learnedWordGroup(`Acme ${word} Fund`, 'TDF_2050', classOf)).toBeNull();
    expect(learnedWordGroup(`Acme ${word} Fund`, 'MONEY_MARKET', classOf)).toBeNull();
    const [tw] = LEARNED_WORDS.find(([, g]) => /^TDF_/.test(g))!;
    expect(learnedWordGroup(`Acme ${tw} Fund`, 'US_LARGE_BLEND', classOf)).toBeNull();
  });
});

describe('assignPeerGroup with the switch', () => {
  const [word, group] = LEARNED_WORDS.find(([w, g]) => g === 'US_LARGE_GROWTH' || (classOf(g) === 'equity' && /^US_/.test(g)))!;
  const f: FundFacts = { name: `Acme ${word} Fund`, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, mix: mix(), sizePercentile: 10, styleScore: 0 } as unknown as FundFacts;
  it('off: the rules alone', () => {
    const d = assignPeerGroup(f, p);
    expect(d.reason).not.toMatch(/calibrated placement/);
  });
  it('on: the learned word, when its group is of the rules\' broad class and differs, with the reason in words', () => {
    const rules = assignPeerGroup(f, { ...p, calibratedPlacement: false });
    const d = assignPeerGroup(f, on());
    if (rules.code !== group && classOf(rules.code) === classOf(group)) {
      expect(d.code).toBe(group);
      expect(d.reason).toMatch(new RegExp(`"${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" in its name: funds with that word are ranked with .* \\(the placement formula\\); the rules read ${rules.code}`));
    } else expect(d.code).toBe(rules.code);
  });
});

import { sectorGroup, isNewAltGroup, isMunicipalGroup } from '../src/engine/classify.js';
import { styleLinesFor } from '../src/peers/calibration.js';

describe('the style lines follow the run in effect', () => {
  it('a run made without the calibrated placement, or none: the lines as given', () => {
    expect(styleLinesFor(p, null)).toBe(p);
    expect(styleLinesFor(p, { calibratedPlacement: false })).toBe(p);
  });
  it('a run made with it: the calibrated band, centres and international lines, whatever the usual switch says', () => {
    const s = styleLinesFor({ ...p, styleBlendCentres: { large: -0.043, mid: -0.133, small: -0.065 } }, { calibratedPlacement: true });
    expect(s.valueGrowthNeutralBand).toBe(CALIBRATED_LINES.valueGrowthNeutralBand);
    expect(s.intlLargeMaxPct).toBe(CALIBRATED_LINES.intlLargeMaxPct);
    expect(s.styleBlendCentres).toEqual({ large: -0.083, mid: -0.173, small: -0.105 });
  });
});

describe('the calibrated values are real settings, and the input is not changed', () => {
  it('every key of CALIBRATED_LINES is a placement setting', () => {
    for (const k of Object.keys(CALIBRATED_LINES)) expect(k in p, k).toBe(true);
  });
  it('withCalibratedLines returns a new object and leaves its input as it was', () => {
    const input = on({ styleBlendCentres: { large: -0.043, mid: -0.133, small: -0.065 } });
    const copy = JSON.parse(JSON.stringify(input));
    withCalibratedLines(input);
    expect(input).toEqual(copy);
  });
});

describe('the learned words never reach a new alternatives group with the split off, nor a municipal group', () => {
  const stocks = mix();
  it('with the split off, no word places a fund in a new alternatives group', () => {
    for (const [w, g] of LEARNED_WORDS.filter(([, g]) => isNewAltGroup(g))) {
      const f = { name: `Acme ${w} Fund`, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, mix: stocks, sizePercentile: 10, styleScore: 0 } as unknown as FundFacts;
      const d = assignPeerGroup(f, on({ alternativesSplit: false }));
      expect(isNewAltGroup(d.code) && !isNewAltGroup(assignPeerGroup(f, { ...p, alternativesSplit: false }).code), `${w} -> ${g}`).toBe(false);
    }
  });
  it('no word moves a fund into or out of a municipal group', () => {
    for (const [w] of LEARNED_WORDS.filter(([, g]) => isMunicipalGroup(g))) {
      const f = { name: `Acme ${w} Fund`, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, mix: mix({ equityPct: 0, bondPct: 99 }), muniPct: 95, sizePercentile: null, styleScore: null } as unknown as FundFacts;
      const rules = assignPeerGroup(f, p); const d = assignPeerGroup(f, on());
      expect(d.code, w).toBe(rules.code);
    }
  });
});

describe('the sector split line', () => {
  const f = { name: 'Acme Thematic Opportunities Fund', isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, mix: mix(), sectorTop: 'Technology', sectorConcentration: 62 } as unknown as FundFacts;
  it('absent: the sector line of 70% decides the split', () => {
    expect(sectorGroup(f, p, { via: 'holdings' } as never).code).toBe('SECTOR');
  });
  it('the calibrated split line, 60%: a sector fund whose largest sector is 62% goes to that sector\'s group', () => {
    expect(sectorGroup(f, withCalibratedLines(on()), { via: 'holdings' } as never).code).toBe('SECTOR_TECHNOLOGY');
    expect(withCalibratedLines(on()).sectorMinPct).toBe(70);
  });
});
