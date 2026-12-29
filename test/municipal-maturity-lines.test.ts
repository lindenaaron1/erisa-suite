import { describe, it, expect } from 'vitest';
import * as C from '../src/engine/classify.js';
import { assignPeerGroup, municipalGroup, muniMaturity, peerGroupForIndexName, isMunicipalGroup, type FundFacts } from '../src/engine/classify.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { lastAnchoredLines, measureMuniLines, muniLinesFrom, muniLinesOfRun, withMuniLines } from '../src/peers/muni-lines.js';
import { suggestPeerGroup } from '../src/manual/manual-funds.js';
import type { Queryable } from '../src/db/pool.js';

const s = defaultSettings().peers;
const base: FundFacts = {
  name: null, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null,
  mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null,
};
const bonds = { equityPct: 0, bondPct: 97, cashPct: 3, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 };
const muni = (name: string, years: number | null, extra: Partial<FundFacts> = {}): FundFacts => ({ ...base, name, mix: bonds, muniPct: 96, avgYearsToMaturity: years, ...extra });
const ANCHORED = { ...s, muniShortMaxYears: 9.3, muniLongMinYears: 18.7 };
const I70 = { broad: ['MUB', 'SCMB', 'VTEB', 'TFI', 'FMUN', 'BIDAX'], short: ['SUB', 'SHM', 'VTES', 'SMB'], long: ['LMUB', 'PZA', 'MLN'] };
const I71 = { broad: [...I70.broad, 'TAXT'], short: [...I70.short, 'TAXS'], long: [...I70.long, 'VTEL'] };

describe('the maturity lines anchored on the public municipal index funds, with a margin', () => {
  const A = { broad: ['MUB', 'VTEB'], short: ['SUB', 'SHM'], long: ['MLN'] };
  const AS_OF = '2026-11-28';
  const KEPT = { shortMax: 9.1, longMin: 18.2, source: 'the lines of peer run 40, the last run whose lines were anchored' };
  const SET = { shortMax: 5, longMin: 12, source: "the settings' lines (no run has anchored lines yet)" };
  const R = (ticker: string, years: number | null, as_of = '2026-09-30') => ({ ticker, years, as_of });
  const full = [R('MUB', 13.6), R('VTEB', 14.4), R('SUB', 3.3), R('SHM', 6.0), R('MLN', 23.4)];
  const without = (t: string) => full.filter((r) => r.ticker !== t);

  it('carries the anchor funds, the margin and the anchored rule as settings; 5 and 12 stay as the lines before any anchored run', () => {
    expect(s.muniMaturityLines).toBe('anchored');
    expect(s.muniMaturityAnchors).toEqual(I71);
    for (const k of ['broad', 'short', 'long'] as const) for (const t of A[k]) expect(I71[k], t).toContain(t);
    expect(s.muniMaturityMarginYears).toBe(0.5);
    expect(s.muniShortMaxYears).toBe(5);
    expect(s.muniLongMinYears).toBe(12);
  });

  it('sets each line halfway between the anchor sets on either side of it, from the funds\' own readings', () => {
    const l = muniLinesFrom(full, A, { asOf: AS_OF, fallback: SET });
    expect(l.anchored).toBe(true);
    expect(l.shortMax).toBe(9.3);
    expect(l.longMin).toBe(18.7);
    expect(l.means!.short).toBeCloseTo(4.65, 5);
    expect(l.means!.broad).toBeCloseTo(14.0, 5);
    expect(l.means!.long).toBeCloseTo(23.4, 5);
    for (const t of ['MUB 13.6', 'VTEB 14.4', 'SUB 3.3', 'SHM 6.0', 'MLN 23.4', 'short-term under 9.3', 'long-term over 18.7']) expect(l.why, t).toContain(t);
    expect(l.why).toContain('the long-term line rests on one fund (MLN)');
    expect(muniLinesFrom([...full, R('HYD', 25)], A, { asOf: AS_OF, fallback: SET })).toMatchObject({ shortMax: 9.3, longMin: 18.7 });
  });

  it('a set goes on with the funds it has; a set with none keeps the last recorded lines, 5 and 12 only before any', () => {
    const noShm = muniLinesFrom(without('SHM'), A, { asOf: AS_OF, fallback: KEPT });
    expect(noShm).toMatchObject({ anchored: true, shortMax: 8.7, longMin: 18.7 });
    expect(noShm.why).toContain('SHM');
    expect(muniLinesFrom(full.map((r) => (r.ticker === 'VTEB' ? R('VTEB', null) : r)), A, { asOf: AS_OF, fallback: KEPT })).toMatchObject({ anchored: true, shortMax: 9.1, longMin: 18.5 });
    const noLong = muniLinesFrom(without('MLN'), A, { asOf: AS_OF, fallback: KEPT });
    expect(noLong).toMatchObject({ anchored: false, shortMax: 9.1, longMin: 18.2 });
    expect(noLong.why).toContain('MLN');
    expect(noLong.why).toContain('peer run 40');
    const none = muniLinesFrom([], A, { asOf: AS_OF, fallback: SET });
    expect(none).toMatchObject({ anchored: false, shortMax: 5, longMin: 12 });
    expect(none.why).toContain("the settings' lines");
    const upside = muniLinesFrom(full.map((r) => (r.ticker === 'SUB' ? R('SUB', 15) : r.ticker === 'SHM' ? R('SHM', 16) : r)), A, { asOf: AS_OF, fallback: KEPT });
    expect(upside).toMatchObject({ anchored: false, shortMax: 9.1, longMin: 18.2 });
    expect(upside.why).toContain('order');
  });

  it('each anchor fund reads its own range on the lines it set, or the lines are not moved', () => {
    const odd = [R('MUB', 10.0), R('VTEB', 18.6), R('SUB', 3.3), R('SHM', 6.0), R('MLN', 19.0)];
    const l = muniLinesFrom(odd, A, { asOf: AS_OF, fallback: KEPT });
    expect(l).toMatchObject({ anchored: false, shortMax: 9.1, longMin: 18.2 });
    expect(l.why).toContain('VTEB');
    expect(l.why).toContain('own range');
  });

  it('a report more than twelve months older than the run is not read', () => {
    const oldShm = muniLinesFrom(full.map((r) => (r.ticker === 'SHM' ? R('SHM', 6.0, '2025-10-31') : r)), A, { asOf: AS_OF, fallback: KEPT });
    expect(oldShm).toMatchObject({ anchored: true, shortMax: 8.7 });
    expect(oldShm.why).toContain('SHM');
    expect(oldShm.why).toContain('older than twelve months');
    expect(muniLinesFrom(full.map((r) => (r.ticker === 'SHM' ? R('SHM', 6.0, '2025-11-30') : r)), A, { asOf: AS_OF, fallback: KEPT })).toMatchObject({ shortMax: 9.3 });
    expect(muniLinesFrom(full.map((r) => (r.ticker === 'MLN' ? R('MLN', 23.4, '2025-01-31') : r)), A, { asOf: AS_OF, fallback: KEPT })).toMatchObject({ anchored: false, longMin: 18.2 });
  });

  it('the lines last recorded: those of the newest run in effect whose lines were anchored, else the settings\' lines', () => {
    const rows = [
      { run_id: 42, lines: { short_max: 5, long_min: 12, anchored: false, why: 'x' } },
      { run_id: 40, lines: { short_max: 9.1, long_min: 18.2, anchored: true, why: 'y' } },
      { run_id: 39, lines: { short_max: 9.0, long_min: 18.0, anchored: true, why: 'z' } },
    ];
    const k = lastAnchoredLines(rows, s);
    expect(k).toMatchObject({ shortMax: 9.1, longMin: 18.2 });
    expect(k.source).toContain('peer run 40');
    expect(lastAnchoredLines([], s)).toMatchObject({ shortMax: 5, longMin: 12 });
    expect(lastAnchoredLines([], s).source).toContain("the settings' lines");
    expect(lastAnchoredLines([{ run_id: 41, lines: null }, { run_id: 40, lines: { short_max: 'x', long_min: 18, anchored: true } }, { run_id: 38, lines: { short_max: 20, long_min: 18, anchored: true } }], s)).toMatchObject({ shortMax: 5, longMin: 12 });
  });

  it('applies the lines to the placement settings, and the finish of a run uses the lines of the run that takes effect', () => {
    const p = withMuniLines(s, { shortMax: 9.3, longMin: 18.7 });
    expect(p.muniShortMaxYears).toBe(9.3);
    expect(p.muniLongMinYears).toBe(18.7);
    expect(p.minFunds).toBe(s.minFunds);
    expect(muniLinesOfRun(s, { ...s, muniShortMaxYears: 9.3, muniLongMinYears: 18.7 })).toMatchObject({ muniShortMaxYears: 9.3, muniLongMinYears: 18.7 });
    expect(muniLinesOfRun(s, null)).toMatchObject({ muniShortMaxYears: 5, muniLongMinYears: 12 });
    expect(muniLinesOfRun(s, { muniShortMaxYears: 'x', muniLongMinYears: 18 })).toMatchObject({ muniShortMaxYears: 5, muniLongMinYears: 12 });
    expect(muniLinesOfRun(s, { muniShortMaxYears: 20, muniLongMinYears: 18 })).toMatchObject({ muniShortMaxYears: 5, muniLongMinYears: 12 });
  });

  it('reads the anchors from their latest holdings profiles and the last recorded lines, or nothing when the setting says fixed', async () => {
    const seen: Array<{ sql: string; params: unknown[] }> = [];
    const answer = (readings: typeof full) => ({ query: async (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      if (/fund_profile/.test(sql)) return { rows: readings.map((r) => ({ ticker: r.ticker, years: r.years, as_of: r.as_of })) };
      if (/FROM peer_runs/.test(sql)) return { rows: [{ run_id: 40, lines: { short_max: 9.1, long_min: 18.2, anchored: true } }] };
      return { rows: [] };
    } }) as unknown as Queryable;
    expect(await measureMuniLines(answer(full), s, AS_OF)).toMatchObject({ anchored: true, shortMax: 9.3, longMin: 18.7 });
    expect(seen.find((c) => /fund_profile/.test(c.sql))!.params[0]).toEqual([...I71.broad, ...I71.short, ...I71.long]);
    expect(await measureMuniLines(answer(without('MLN')), s, AS_OF)).toMatchObject({ anchored: false, shortMax: 9.1, longMin: 18.2 });
    const none = { query: async () => { throw new Error('no read when the lines are fixed'); } } as unknown as Queryable;
    const fixed = await measureMuniLines(none, { ...s, muniMaturityLines: 'fixed' }, AS_OF);
    expect(fixed).toMatchObject({ anchored: false, shortMax: 5, longMin: 12 });
    expect(fixed.why).toContain('fixed');
  });

  it('holds a fund near a line in its range until it is more than the margin past it; a first placement takes the lines as they are', () => {
    const p = { ...s, muniShortMaxYears: 5, muniLongMinYears: 12, muniMaturityMarginYears: 0.5 };
    const r = (years: number, currentGroup: string | null, name = 'X Municipal Bond Fund', q = p) => muniMaturity(muni(name, years, { currentGroup }), q);
    expect(r(12.4, 'BOND_MUNI_NATIONAL_INTERMEDIATE').range).toBe('INTERMEDIATE');
    expect(r(12.5, 'BOND_MUNI_NATIONAL_INTERMEDIATE').range).toBe('INTERMEDIATE');
    expect(r(12.6, 'BOND_MUNI_NATIONAL_INTERMEDIATE').range).toBe('LONG');
    expect(r(11.6, 'BOND_MUNI_NATIONAL_LONG').range).toBe('LONG');
    expect(r(11.4, 'BOND_MUNI_NATIONAL_LONG').range).toBe('INTERMEDIATE');
    expect(r(5.4, 'BOND_MUNI_STATE_SHORT').range).toBe('SHORT');
    expect(r(5.6, 'BOND_MUNI_STATE_SHORT').range).toBe('INTERMEDIATE');
    expect(r(4.6, 'BOND_MUNI_NATIONAL_INTERMEDIATE').range).toBe('INTERMEDIATE');
    expect(r(4.4, 'BOND_MUNI_NATIONAL_INTERMEDIATE').range).toBe('SHORT');
    expect(r(11.8, 'BOND_MUNI_CA_LONG', 'X California Tax-Free Fund').range).toBe('LONG');
    expect(r(12.4, 'BOND_MUNI_NATIONAL_INTERMEDIATE', 'X Municipal Bond Fund', { ...p, muniMaturityMarginYears: 0 }).range).toBe('LONG');
    expect(r(12.4, null).range).toBe('LONG');
    expect(r(12.4, 'BOND_MUNI').range).toBe('LONG');
    expect(r(12.4, 'BOND_CORE').range).toBe('LONG');
    expect(r(12.4, null).how).not.toContain('kept');
    expect(r(11, 'BOND_MUNI_NATIONAL_LONG', 'X Short-Term Municipal Bond Fund').range).toBe('SHORT');
    expect(municipalGroup(muni('X California Tax-Free Fund', 12.3, { currentGroup: 'BOND_MUNI_CA_INTERMEDIATE' }), p).code).toBe('BOND_MUNI_CA_INTERMEDIATE');
  });

  it('the margin holds on every path, long-term to short-term and short-term to long-term included', () => {
    const p = { ...ANCHORED, muniMaturityMarginYears: 0.5 };
    const r = (years: number, currentGroup: string, name = 'X Municipal Bond Fund') => muniMaturity(muni(name, years, { currentGroup }), p).range;
    expect(r(9.0, 'BOND_MUNI_NATIONAL_LONG', 'X Long-Term Municipal Bond Fund')).toBe('LONG');
    expect(r(8.7, 'BOND_MUNI_NATIONAL_LONG', 'X Long-Term Municipal Bond Fund')).toBe('SHORT');
    expect(r(9.0, 'BOND_MUNI_NATIONAL_LONG')).toBe('INTERMEDIATE');
    expect(r(8.7, 'BOND_MUNI_NATIONAL_LONG')).toBe('SHORT');
    expect(r(19.0, 'BOND_MUNI_NATIONAL_SHORT')).toBe('INTERMEDIATE');
    expect(r(19.3, 'BOND_MUNI_NATIONAL_SHORT')).toBe('LONG');
  });

});

describe('"municipal" is read first in an index name, and a fund that is half or more municipal bonds is municipal', () => {
  it('reads an index that names municipal bonds as municipal, before high yield, short or long', () => {
    expect(peerGroupForIndexName('Bloomberg Municipal High Yield Bond Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('Custom Invesco Short Duration High Yield Municipal Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('ICE BofA 1-3 Year US Municipal Securities Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('ICE BofA 22+ Year US Municipal Securities Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('ICE US Select High Yield Crossover Municipal Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('Bloomberg Municipal Bond Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('Bloomberg US Corporate High Yield Index')).toBe('BOND_HIGH_YIELD');
    expect(peerGroupForIndexName('ICE BofA 1-3 Year US Treasury Index')).toBe('BOND_SHORT');
    expect(peerGroupForIndexName('S&P Communication Services Select Sector Index')).not.toBe('BOND_MUNI');
    expect(peerGroupForIndexName('Bloomberg US Community Bond Index')).not.toBe('BOND_MUNI');
  });

  it('places a bond fund with half or more of its bonds in municipal bonds by the municipal rule, whatever its index or name reads as', () => {
    const vteb = assignPeerGroup(muni('VANGUARD TAX-EXEMPT BOND INDEX FUND', 14.4, { isIndex: true, muniPct: 99 }), s);
    expect(isMunicipalGroup(vteb.code)).toBe(true);
    expect(vteb.rule).toBe('holdings');
    expect(vteb.reason).toContain('99% of its bonds are municipal bonds, so it is placed with the municipal bond funds whatever its index or name suggests');
    expect(isMunicipalGroup(assignPeerGroup(muni('X Short Duration Muni ETF', 2, { isIndex: true, indexTracked: 'Bloomberg US Treasury 1-3 Year Index', muniPct: 98 }), s).code)).toBe(true);
    expect(isMunicipalGroup(assignPeerGroup(muni('X Tax-Free Income Fund', 18, { narrowIndex: 'Bloomberg US Corporate High Yield Index', muniPct: 80 }), s).code)).toBe(true);
    expect(isMunicipalGroup(assignPeerGroup({ ...base, name: 'X Balanced Fund', mix: { ...bonds, equityPct: 30, bondPct: 55, cashPct: 15 }, muniPct: 90 }, s).code)).toBe(false);
    expect(isMunicipalGroup(assignPeerGroup(muni('X Bond Fund', 8, { muniPct: 40 }), s).code)).toBe(false);
    expect(assignPeerGroup(muni('X High Yield Bond ETF', 6, { isIndex: true, indexTracked: 'Bloomberg US Corporate High Yield Index', muniPct: 0 }), s).code).toBe('BOND_HIGH_YIELD');
  });
});

describe('the states with groups of their own, from the published category definitions', () => {
  it('lists the seven states the published categories name, one line each: California and New York by maturity, five whole', () => {
    expect((C as Record<string, unknown>).MUNI_STATES_WITH_GROUPS).toEqual({ CA: 'by maturity', NY: 'by maturity', MA: 'whole', MN: 'whole', NJ: 'whole', OH: 'whole', PA: 'whole' });
    expect(municipalGroup(muni('X Florida Tax-Free Fund', 16), s).code).toBe('BOND_MUNI_STATE_LONG');
  });

  it('puts a California or New York short-term fund with the single-state short-term funds; their intermediate groups are intermediate only', () => {
    const g = (f: FundFacts) => municipalGroup(f, s);
    expect(g(muni('X California Short-Term Tax-Free Fund', 2)).code).toBe('BOND_MUNI_STATE_SHORT');
    expect(g(muni('X New York Short-Term Tax-Free Fund', 2)).code).toBe('BOND_MUNI_STATE_SHORT');
    expect(g(muni('X California Tax-Free Fund', 3)).code).toBe('BOND_MUNI_STATE_SHORT');
    expect(g(muni('X California Tax-Free Fund', 8)).code).toBe('BOND_MUNI_CA_INTERMEDIATE');
    expect(g(muni('X New York Tax-Free Fund', 20)).code).toBe('BOND_MUNI_NY_LONG');
    expect(C.PEER_GROUPS.find((x) => x.code === 'BOND_MUNI_CA_INTERMEDIATE')!.name).toBe('Municipal bonds, California, intermediate');
    expect(C.PEER_GROUPS.find((x) => x.code === 'BOND_MUNI_NY_INTERMEDIATE')!.name).toBe('Municipal bonds, New York, intermediate');
  });
});

describe('a high-yield municipal group by name; no target-maturity group', () => {
  it('is a municipal group like the others: its row, name, asset class, benchmark, alpha and parent', () => {
    const g = C.PEER_GROUPS.find((x) => x.code === 'BOND_MUNI_HIGH_YIELD');
    expect(g).toEqual({ code: 'BOND_MUNI_HIGH_YIELD', name: 'Municipal bonds, high yield', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' });
    expect(C.MUNI_GROUPS).toContain('BOND_MUNI_HIGH_YIELD');
    expect(C.alphaBenchmarkCode('BOND_MUNI_HIGH_YIELD', 'fixed_income')).toBe('US_MUNI_BOND');
    expect(C.parentGroup('BOND_MUNI_HIGH_YIELD')).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
    expect(C.programGroupRow('BOND_MUNI_HIGH_YIELD')).toEqual({ code: 'BOND_MUNI_HIGH_YIELD', name: 'Municipal bonds, high yield', asset_class: 'fixed_income', benchmark_code: 'US_AGG_BOND', parent_code: 'BOND_MUNI_NATIONAL_INTERMEDIATE' });
    expect(C.groupListed(defaultSettings().scoring.compositionGroups, 'BOND_MUNI_HIGH_YIELD')).toBe(true);
    expect(C.manualGroupChoice('BOND_MUNI_HIGH_YIELD', { known: new Set(['BOND_CORE', 'BOND_MUNI_HIGH_YIELD']), active: new Set(['BOND_CORE', 'BOND_MUNI_HIGH_YIELD']), inEffect: null })).toEqual({ code: 'BOND_MUNI_HIGH_YIELD' });
    expect(C.manualGroupChoice('BOND_MUNI_HIGH_YIELD', { known: new Set(['BOND_CORE']), active: new Set(['BOND_CORE']), inEffect: null })).toMatchObject({ error: expect.stringMatching(/is not in use/) });
    expect(C.PEER_GROUPS.some((x) => /TARGET/.test(x.code) && isMunicipalGroup(x.code))).toBe(false);
  });

  it('places a municipal fund whose own name says high yield in it, whatever its state or maturity, with its own group to fall back on', () => {
    expect(municipalGroup(muni('Nuveen High Yield Municipal Bond Fund', 22), s)).toMatchObject({ code: 'BOND_MUNI_HIGH_YIELD', fallback: 'BOND_MUNI_NATIONAL_LONG', range: 'LONG' });
    expect(municipalGroup(muni('X California High Yield Municipal Bond Fund', 20), s)).toMatchObject({ code: 'BOND_MUNI_HIGH_YIELD', fallback: 'BOND_MUNI_CA_LONG' });
    expect(municipalGroup(muni('X High-Yield Tax-Free Fund', 9), s)).toMatchObject({ code: 'BOND_MUNI_HIGH_YIELD', fallback: 'BOND_MUNI_NATIONAL_INTERMEDIATE' });
    expect(municipalGroup(muni('X High Yield Municipal Bond Fund', 22), s).how).toContain('high yield by its own name');
    expect(municipalGroup(muni('American High-Income Municipal Bond Fund', 22), s).code).toBe('BOND_MUNI_HIGH_YIELD');
    expect(municipalGroup(muni('iShares iBonds Dec 2028 Term Muni Bond ETF', 2), s).code).toBe('BOND_MUNI_NATIONAL_SHORT');
    expect(assignPeerGroup(muni('X High Yield Muni ETF', 21, { isIndex: true, indexTracked: 'Bloomberg Municipal High Yield Bond Index', muniPct: 97 }), s).code).toBe('BOND_MUNI_HIGH_YIELD');
    expect(suggestPeerGroup({ name: 'X High Yield Muni Index Fund', fund_type: 'index', holdings_mix: { equity_pct: 0, bond_pct: 97, cash_pct: 3 }, index_name: 'Bloomberg Municipal High Yield Bond Index' } as Parameters<typeof suggestPeerGroup>[0], s))
      .toMatchObject({ code: 'BOND_MUNI_HIGH_YIELD', name: 'Municipal bonds, high yield' });
  });


});

describe('the smaller points', () => {
  it('index names run together, and "MuniYield", read as municipal; "Munich" and "COMMUNICATION" do not; "Taxable Municipal" reads as taxed bonds', () => {
    expect(peerGroupForIndexName('BloombergMunicipalBondIndex')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('X MuniYield Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('Bloomberg Munis 1-15 Year Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('S&P Muni-Bond Intermediate Index')).toBe('BOND_MUNI');
    expect(peerGroupForIndexName('MSCI Munich Re Index')).not.toBe('BOND_MUNI');
    expect(peerGroupForIndexName('S&P COMMUNICATION SERVICES SELECT SECTOR INDEX')).not.toBe('BOND_MUNI');
    expect(peerGroupForIndexName('Bloomberg Taxable Municipal Bond Index')).toBe('BOND_CORE');
  });

  it('each half of the bond-fund line on its own, and the 50% line itself', () => {
    const at = (mix: Partial<typeof bonds>, muniPct: number) => assignPeerGroup({ ...base, name: 'X Fund', mix: { ...bonds, ...mix }, muniPct, avgYearsToMaturity: 8 }, s).code;
    expect(isMunicipalGroup(at({ bondPct: 59, equityPct: 0, cashPct: 41 }, 90))).toBe(false);
    expect(isMunicipalGroup(at({ bondPct: 60, equityPct: 0, cashPct: 40 }, 90))).toBe(true);
    expect(isMunicipalGroup(at({ bondPct: 85, equityPct: 10, cashPct: 5 }, 90))).toBe(false);
    expect(isMunicipalGroup(at({ bondPct: 85, equityPct: 9, cashPct: 6 }, 90))).toBe(true);
    expect(isMunicipalGroup(at({}, 50))).toBe(true);
    expect(isMunicipalGroup(at({}, 49))).toBe(false);
  });

  it('the placement reason in plain words: no decision number, no fallback for a fund in its own group, the margin only where it held', () => {
    const hy = assignPeerGroup(muni('Nuveen High Yield Municipal Bond Fund', 22), ANCHORED);
    expect(hy.reason).toBe('96% municipal bonds; municipal bonds, high yield by its own name, whatever its state or maturity');
    const kept = muniMaturity(muni('X Municipal Bond Fund', 12.4, { currentGroup: 'BOND_MUNI_NATIONAL_INTERMEDIATE' }), { ...s, muniMaturityMarginYears: 0.5 }).how;
    expect(kept).toContain('kept in the intermediate range: its bonds are not more than 0.5 years past the long-term line of 12 years');
    const named = muniMaturity(muni('X Long-Term Municipal Bond Fund', 3), s).how;
    expect(named).toContain('its name or index says long-term, but its bonds read short-term');
    for (const f of [muni('Nuveen High Yield Municipal Bond Fund', 22), muni('VANGUARD TAX-EXEMPT BOND INDEX FUND', 14.4, { isIndex: true, muniPct: 99 }), muni('X California Tax-Free Fund', 12.4, { currentGroup: 'BOND_MUNI_CA_INTERMEDIATE' }), muni('X Long-Term Municipal Bond Fund', 3)])
      expect(assignPeerGroup(f, ANCHORED).reason, f.name!).not.toMatch(/\bD-\d{3}\b|if that group is too small/);
  });
});

describe('more cases', () => {
  const p = { ...ANCHORED, muniMaturityMarginYears: 0.5 };
  it('a fund that crossed a whole range is not told it was kept; the reason says where it came from and where it went', () => {
    const fromLong = muniMaturity(muni('X Municipal Bond Fund', 9.0, { currentGroup: 'BOND_MUNI_NATIONAL_LONG' }), p);
    expect(fromLong.range).toBe('INTERMEDIATE');
    expect(fromLong.how).not.toContain('kept');
    expect(fromLong.how).toContain('moved from the long-term range to the intermediate range: its bonds are under the long-term line of 18.7 years and not more than 0.5 years under the short-term line of 9.3 years');
    const fromShort = muniMaturity(muni('X Municipal Bond Fund', 19.0, { currentGroup: 'BOND_MUNI_NATIONAL_SHORT' }), p);
    expect(fromShort.range).toBe('INTERMEDIATE');
    expect(fromShort.how).not.toContain('kept');
    expect(fromShort.how).toContain('moved from the short-term range to the intermediate range: its bonds are over the short-term line of 9.3 years and not more than 0.5 years over the long-term line of 18.7 years');
    expect(muniMaturity(muni('X Municipal Bond Fund', 18.9, { currentGroup: 'BOND_MUNI_NATIONAL_INTERMEDIATE' }), p).how).toContain('kept in the intermediate range: its bonds are not more than 0.5 years past the long-term line of 18.7 years');
  });

  it('with the margin at 0, a fund exactly on a line takes the lines as they are, whatever its current range', () => {
    const q = { ...ANCHORED, muniMaturityMarginYears: 0 };
    expect(muniMaturity(muni('X Municipal Bond Fund', 9.3, { currentGroup: 'BOND_MUNI_NATIONAL_SHORT' }), q).range).toBe('INTERMEDIATE');
    expect(muniMaturity(muni('X Municipal Bond Fund', 18.7, { currentGroup: 'BOND_MUNI_NATIONAL_LONG' }), q).range).toBe('INTERMEDIATE');
  });

  it('the run-together test sets the parentheses aside, as the rest of the index rule does', () => {
    expect(peerGroupForIndexName('Bloomberg U.S. Aggregate Bond Index (excludes Municipal securities)')).toBe('BOND_CORE');
    expect(peerGroupForIndexName('BloombergMunicipalBondIndex (total return)')).toBe('BOND_MUNI');
  });

});

describe('the named anchors', () => {
  const R = (ticker: string, years: number) => ({ ticker, years, as_of: '2026-09-30' });
  const today = [R('MUB', 13.6), R('SCMB', 14.0), R('VTEB', 14.4), R('TFI', 15.0), R('FMUN', 15.4), R('BIDAX', 16.4), R('SUB', 3.3), R('SHM', 6.0), R('VTES', 4.3), R('SMB', 7.9), R('LMUB', 20.7), R('PZA', 22.5), R('MLN', 23.4)];
  const opts = { asOf: '2026-11-28', fallback: { shortMax: 5, longMin: 12, source: "the settings' lines" } };

  it('the named anchor sets, halfway between; every anchor in its own range', () => {
    const l = muniLinesFrom(today, I70, opts);
    expect(l).toMatchObject({ anchored: true, shortMax: 10.1, longMin: 18.5 });
    expect(l.readings.map((r) => r.ticker).sort()).toEqual([...I70.broad, ...I70.short, ...I70.long].sort());
    expect(l.notes).toEqual([]);
    const withEtmux = muniLinesFrom([...today, R('ETMUX', 9.3)], { ...I70, broad: [...I70.broad, 'ETMUX'] }, opts);
    expect(withEtmux.anchored).toBe(false);
    expect(withEtmux.why).toContain('ETMUX');
    expect(withEtmux.why).toContain('own range');
  });


  it('ETMUX is still refused among the sixteen (with it in, the short line is about 9.5, above its 9.3)', () => {
    const sixteen = [...today, R('TAXT', 13.4), R('TAXS', 3.6), R('VTEL', 19.7)];
    const withEtmux = muniLinesFrom([...sixteen, R('ETMUX', 9.3)], { ...s.muniMaturityAnchors, broad: [...s.muniMaturityAnchors.broad, 'ETMUX'] }, opts);
    expect(withEtmux.anchored).toBe(false);
    expect(withEtmux.why).toContain('ETMUX');
    expect(withEtmux.why).toContain('short-term under 9.5');
    expect(withEtmux.why).toContain('own range');
  });


  it('a municipal fund whose name says "high income" is in the high-yield group; a taxable "high income" fund is not caught', () => {
    for (const n of ['American High-Income Municipal Bond Fund', 'X High Income Tax-Free Fund', 'X Municipal High Income Fund'])
      expect(municipalGroup(muni(n, 20), s).code, n).toBe('BOND_MUNI_HIGH_YIELD');
    expect(municipalGroup(muni('X High Income Municipal Fund', 20), s).how).toContain('high income by its own name');
    const taxable = assignPeerGroup({ ...base, name: 'X High Income Bond Fund', mix: bonds, muniPct: 0, highYieldPct: 60, avgYearsToMaturity: 6 }, s);
    expect(isMunicipalGroup(taxable.code)).toBe(false);
    expect(taxable.code).toBe('BOND_HIGH_YIELD');
  });

});

describe('more cases', () => {

  it('"high income" and "high yield" read at a word start ("Lehigh Income" is not); a person\'s override into the municipal group reaches the rule too', () => {
    expect(municipalGroup(muni('Lehigh Income Municipal Fund', 20), s).code).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(municipalGroup(muni('Highyield Municipal Fund', 20), s).code).toBe('BOND_MUNI_HIGH_YIELD');
    const taxable: FundFacts = { ...base, name: 'X High Income Bond Fund', mix: bonds, muniPct: 0, highYieldPct: 60, avgYearsToMaturity: 6 };
    expect(C.resolveOverride('BOND_MUNI', assignPeerGroup(taxable, s).code, () => municipalGroup(taxable, s).code)).toBe('BOND_MUNI_HIGH_YIELD');
  });

});
