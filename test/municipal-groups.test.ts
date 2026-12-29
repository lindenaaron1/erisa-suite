import { describe, it, expect } from 'vitest';
import { MUNI_GROUPS, PEER_GROUPS, RETIRED_GROUPS, alphaBenchmarkCode, assignPeerGroup, consolidateGroups, groupListed, isMunicipalGroup, muniMaturity, muniStateNamed, municipalGroup, municipalMaturityOfGroup, parentGroup, peerGroupOf, peerGroupForIndexName, finalPlacements, groupActive, overrideRefusal, resolveOverride, suggestionInEffect, manualGroupChoice, standingMunicipalGroup, overrideSeenByRun, programGroupRow, type FundFacts } from '../src/engine/classify.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { buildSettings } from '../src/config/settings.js';
import { buildWhere, parseFilters } from '../src/engine/universe-filters.js';
import { suggestPeerGroup } from '../src/manual/manual-funds.js';

const s = defaultSettings().peers;
const codes = PEER_GROUPS.map((g) => g.code);
const base: FundFacts = {
  name: null, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null,
  mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null,
};
const bonds = { equityPct: 0, bondPct: 97, cashPct: 3, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 };
const muni = (name: string, years: number | null, extra: Partial<FundFacts> = {}): FundFacts => ({ ...base, name, mix: bonds, muniPct: 96, avgYearsToMaturity: years, ...extra });

const NEW = [
  'BOND_MUNI_NATIONAL_SHORT', 'BOND_MUNI_NATIONAL_INTERMEDIATE', 'BOND_MUNI_NATIONAL_LONG',
  'BOND_MUNI_STATE_SHORT', 'BOND_MUNI_STATE_INTERMEDIATE', 'BOND_MUNI_STATE_LONG',
  'BOND_MUNI_CA_INTERMEDIATE', 'BOND_MUNI_CA_LONG', 'BOND_MUNI_NY_INTERMEDIATE', 'BOND_MUNI_NY_LONG',
  'BOND_MUNI_MA', 'BOND_MUNI_MN', 'BOND_MUNI_NJ', 'BOND_MUNI_OH', 'BOND_MUNI_PA',
  'BOND_MUNI_HIGH_YIELD',
];

describe('the municipal bond groups', () => {
  it('lists sixteen municipal groups, each a bond group under the program\'s own name, and retires the one broad group', () => {
    expect([...MUNI_GROUPS].sort()).toEqual([...NEW].sort());
    for (const c of NEW) {
      const g = PEER_GROUPS.find((x) => x.code === c);
      expect(g, c).toBeDefined();
      expect(g!.assetClass, c).toBe('fixed_income');
      expect(g!.name, c).toMatch(/^Municipal bonds, /);
      expect(isMunicipalGroup(c), c).toBe(true);
    }
    expect(codes).not.toContain('BOND_MUNI');
    expect(RETIRED_GROUPS).toContain('BOND_MUNI');
    for (const c of ['BOND_CORE', 'BOND_SHORT', 'BOND_LONG', 'BOND_MULTISECTOR', 'MONEY_MARKET', null, undefined]) expect(isMunicipalGroup(c), String(c)).toBe(false);
    expect(isMunicipalGroup('BOND_MUNI')).toBe(true);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('carries the published lines for average maturity as settings: under 5 years short-term, over 12 long-term', () => {
    expect(s.muniShortMaxYears).toBe(5);
    expect(s.muniLongMinYears).toBe(12);
  });

  it('reads the state a fund names, by its full name, never a fund family that shares a state\'s name', () => {
    const cases: Array<[string, string | null]> = [
      ['Vanguard California Long-Term Tax-Exempt Fund', 'CA'], ['BlackRock California Municipal Opportunities Fund', 'CA'], ['iShares California Muni Bond ETF', 'CA'],
      ['Fidelity New York Municipal Income Fund', 'NY'], ['BNY Mellon NY AMT-Free Municipal Bond Fund', 'NY'],
      ['Columbia Minnesota Tax-Exempt Fund', 'MN'], ['Sit Minnesota Tax-Free Income Fund', 'MN'],
      ['Delaware Tax-Free Pennsylvania Fund', 'PA'], ['Nuveen Ohio Municipal Bond Fund', 'OH'], ['Nuveen New Jersey Municipal Bond Fund', 'NJ'], ['Fidelity Massachusetts Municipal Income Fund', 'MA'],
      ['Nuveen Kansas Municipal Bond Fund', 'KS'], ['Franklin Arkansas Tax-Free Income', 'AR'], ['Nuveen Virginia Municipal Bond Fund', 'VA'], ['Franklin West Virginia Tax-Free', 'WV'],
      ['Nuveen New Mexico Municipal Bond Fund', 'NM'], ['Oppenheimer Rochester Hawaiian Tax-Free', 'HI'], ['Nuveen North Carolina Municipal Bond Fund', 'NC'],
      ['Thornburg Washington Tax-Free Fund', 'WA'], ['Delaware Tax-Free Delaware Fund', 'DE'], ['Franklin Puerto Rico Tax-Free Income', 'PR'],
      ['Delaware Tax-Free USA Fund', null], ['Delaware National High-Yield Municipal Bond Fund', null], ['Columbia Tax-Exempt Fund', null],
      ['Vanguard Intermediate-Term Tax-Exempt Fund', null], ['MainStay MacKay Tax Free Bond Fund', null], ['American High-Income Municipal Bond Fund', null],
      ['iShares National Muni Bond ETF', null], [ 'Washington Mutual Investors Fund', null ], ['Nuveen Pennsylvania and New Jersey Municipal Fund', null],
    ];
    for (const [name, want] of cases) expect(muniStateNamed(name), name).toBe(want);
    expect(muniStateNamed('SPDR Nuveen Municipal Bond ETF', 'S&P New York AMT-Free Municipal Bond Index')).toBe('NY');
    expect(muniStateNamed(null, null)).toBe(null);
  });

  it('reads the maturity range from the fund\'s own name first, else from the average years to maturity of its bonds', () => {
    const r = (f: FundFacts) => muniMaturity(f, s).range;
    expect(r(muni('X Municipal Bond Fund', 3.2))).toBe('SHORT');
    expect(r(muni('X Municipal Bond Fund', 4.99))).toBe('SHORT');
    expect(r(muni('X Municipal Bond Fund', 5))).toBe('INTERMEDIATE');
    expect(r(muni('X Municipal Bond Fund', 12))).toBe('INTERMEDIATE');
    expect(r(muni('X Municipal Bond Fund', 12.01))).toBe('LONG');
    expect(r(muni('X Municipal Bond Fund', null))).toBe('INTERMEDIATE');
    expect(r(muni('X Short-Term Municipal Bond Fund', 8))).toBe('SHORT');
    expect(r(muni('X Limited-Term Tax-Exempt Fund', 6))).toBe('SHORT');
    expect(r(muni('X Short-Term Municipal Bond Fund', 15))).toBe('SHORT');
    expect(r(muni('X Long-Term Tax-Exempt Fund', 9))).toBe('LONG');
    expect(r(muni('X Long-Term Tax-Exempt Fund', 3))).toBe('SHORT');
    expect(r(muni('X Intermediate-Term Tax-Exempt Fund', 13.5))).toBe('INTERMEDIATE');
    expect(r(muni('X Municipal Index ETF', 14, { isIndex: true, indexTracked: 'ICE Short Maturity AMT-Free US National Municipal Index' }))).toBe('SHORT');
    expect(r(muni('X Municipal Index ETF', 3, { isIndex: true, indexTracked: 'Bloomberg Municipal Bond 1-5 Year Blend Index' }))).toBe('SHORT');
    expect(muniMaturity(muni('X Municipal Bond Fund', 7.4), s).how).toContain('7.4 years');
  });

  it('places national, single-state and named-state funds in their groups; California and New York short-term funds join the single-state short-term group', () => {
    const g = (f: FundFacts) => municipalGroup(f, s).code;
    expect(g(muni('X Municipal Bond Fund', 3))).toBe('BOND_MUNI_NATIONAL_SHORT');
    expect(g(muni('X Municipal Bond Fund', 8))).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
    expect(g(muni('X Municipal Bond Fund', 18))).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(g(muni('X California Tax-Free Income Fund', 18))).toBe('BOND_MUNI_CA_LONG');
    expect(g(muni('X California Tax-Free Income Fund', 8))).toBe('BOND_MUNI_CA_INTERMEDIATE');
    expect(g(muni('X California Short-Term Tax-Free Fund', 2))).toBe('BOND_MUNI_STATE_SHORT');
    expect(g(muni('X New York Tax-Free Income Fund', 20))).toBe('BOND_MUNI_NY_LONG');
    expect(g(muni('X New York Short-Term Tax-Free Fund', 2))).toBe('BOND_MUNI_STATE_SHORT');
    for (const [st, code] of [['Massachusetts', 'BOND_MUNI_MA'], ['Minnesota', 'BOND_MUNI_MN'], ['New Jersey', 'BOND_MUNI_NJ'], ['Ohio', 'BOND_MUNI_OH'], ['Pennsylvania', 'BOND_MUNI_PA']] as const) {
      expect(g(muni(`X ${st} Tax-Free Fund`, 2)), st).toBe(code);
      expect(g(muni(`X ${st} Tax-Free Fund`, 18)), st).toBe(code);
    }
    expect(g(muni('X Texas Tax-Free Fund', 3))).toBe('BOND_MUNI_STATE_SHORT');
    expect(g(muni('X Arizona Tax-Free Fund', 9))).toBe('BOND_MUNI_STATE_INTERMEDIATE');
    expect(g(muni('X Oregon Tax-Free Fund', 16))).toBe('BOND_MUNI_STATE_LONG');
  });

  it('reads the maturity range a municipal group stands for from its code; a state group of every maturity and other groups have none', () => {
    expect(municipalMaturityOfGroup('BOND_MUNI_NATIONAL_SHORT')).toBe('SHORT');
    expect(municipalMaturityOfGroup('BOND_MUNI_CA_LONG')).toBe('LONG');
    expect(municipalMaturityOfGroup('BOND_MUNI_NY_INTERMEDIATE')).toBe('INTERMEDIATE');
    expect(municipalMaturityOfGroup('BOND_MUNI_STATE_SHORT')).toBe('SHORT');
    expect(municipalMaturityOfGroup('BOND_MUNI_OH')).toBeNull();
    expect(municipalMaturityOfGroup('BOND_MUNI')).toBeNull();
    expect(municipalMaturityOfGroup('BOND_CORE')).toBeNull();
    expect(municipalMaturityOfGroup('BOND_SHORT')).toBeNull();
    expect(municipalMaturityOfGroup(null)).toBeNull();
    // every municipal group with a range in its code is read, and the ranges are the three the settings carry lines for
    const ranges = MUNI_GROUPS.map((g) => municipalMaturityOfGroup(g));
    expect(MUNI_GROUPS.filter((g, i) => /_(SHORT|INTERMEDIATE|LONG)$/.test(g) !== (ranges[i] !== null))).toEqual([]);
  });

  it('gives a fund in a state group of its own the single-state group of its maturity, for when that group is too small', () => {
    expect(municipalGroup(muni('X Ohio Tax-Free Fund', 18), s).fallback).toBe('BOND_MUNI_STATE_LONG');
    expect(municipalGroup(muni('X Ohio Tax-Free Fund', 2), s).fallback).toBe('BOND_MUNI_STATE_SHORT');
    expect(municipalGroup(muni('X California Short-Term Tax-Free Fund', 2), s).fallback).toBeUndefined();
    expect(municipalGroup(muni('X California Tax-Free Fund', 18), s).fallback).toBe('BOND_MUNI_STATE_LONG');
    expect(municipalGroup(muni('X Municipal Bond Fund', 8), s).fallback).toBeUndefined();
  });

  it('places every municipal fund through the ladder into one of the new groups, with its reason', () => {
    const holdings = assignPeerGroup(muni('X Municipal Bond Fund', 18), s);
    expect(holdings).toMatchObject({ code: 'BOND_MUNI_NATIONAL_LONG', rule: 'holdings' });
    expect(holdings.reason).toContain('96% municipal bonds');
    expect(holdings.reason).toMatch(/long-term/);
    const byIndex = assignPeerGroup(muni('iShares Short-Term National Muni Bond ETF', 3, { isIndex: true, indexTracked: 'ICE Short Maturity AMT-Free US National Municipal Index' }), s);
    expect(byIndex).toMatchObject({ code: 'BOND_MUNI_NATIONAL_SHORT', rule: 'index' });
    const stateIndex = assignPeerGroup(muni('iShares California Muni Bond ETF', 16, { isIndex: true, indexTracked: 'ICE AMT-Free California Municipal Index' }), s);
    expect(stateIndex.code).toBe('BOND_MUNI_CA_LONG');
    expect(stateIndex.reason).toContain('California');
    const hy = assignPeerGroup(muni('Some High Yield Municipal Index Fund', 19, { isIndex: true, indexTracked: 'Bloomberg Municipal Bond Index' }), s);
    expect(isMunicipalGroup(hy.code)).toBe(true);
    expect(hy.code).not.toBe('BOND_MUNI');
    expect(assignPeerGroup({ ...base, name: 'X', mix: bonds, avgYearsToMaturity: 8.5 }, s).code).toBe('BOND_CORE');
    expect(peerGroupForIndexName('Bloomberg Municipal Bond Index')).toBe('BOND_MUNI');
  });

  it('measures alpha for every municipal group against the national municipal index, the retired group included', () => {
    for (const c of [...NEW, 'BOND_MUNI']) expect(alphaBenchmarkCode(c, 'fixed_income'), c).toBe('US_MUNI_BOND');
  });

  it('applies the composition criterion to every municipal group wherever the list names municipal bonds, a saved list included', () => {
    for (const c of NEW) expect(groupListed(defaultSettings().scoring.compositionGroups, c), c).toBe(true);
    expect(groupListed(['BOND_CORE', 'BOND_MUNI'], 'BOND_MUNI_CA_LONG')).toBe(true);
    expect(groupListed(['BOND_CORE'], 'BOND_MUNI_CA_LONG')).toBe(false);
    expect(groupListed(['BOND_CORE'], 'BOND_CORE')).toBe(true);
    expect(groupListed(['BOND_MUNI'], 'BOND_CORE')).toBe(false);
    expect(groupListed(['BOND_MUNI_CA_LONG'], 'BOND_MUNI_CA_LONG')).toBe(true);
  });

  it('merges a thin municipal group down a line that ends in a municipal group, never a retired one', () => {
    const parents: Record<string, string | null> = {
      BOND_MUNI_NATIONAL_SHORT: 'BOND_MUNI_NATIONAL_INTERMEDIATE', BOND_MUNI_NATIONAL_LONG: 'BOND_MUNI_NATIONAL_INTERMEDIATE', BOND_MUNI_NATIONAL_INTERMEDIATE: 'BOND_CORE',
      BOND_MUNI_STATE_SHORT: 'BOND_MUNI_NATIONAL_SHORT', BOND_MUNI_STATE_INTERMEDIATE: 'BOND_MUNI_NATIONAL_INTERMEDIATE', BOND_MUNI_STATE_LONG: 'BOND_MUNI_NATIONAL_LONG',
      BOND_MUNI_CA_INTERMEDIATE: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_CA_LONG: 'BOND_MUNI_STATE_LONG', BOND_MUNI_NY_INTERMEDIATE: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_NY_LONG: 'BOND_MUNI_STATE_LONG',
      BOND_MUNI_MA: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_MN: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_NJ: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_OH: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_PA: 'BOND_MUNI_STATE_INTERMEDIATE',
    };
    for (const [c, p] of Object.entries(parents)) { expect(parentGroup(c), c).toBe(p); if (p) expect(RETIRED_GROUPS, c).not.toContain(p); }
    const r = consolidateGroups({ BOND_MUNI_OH: 3, BOND_MUNI_STATE_INTERMEDIATE: 40, BOND_MUNI_NY_LONG: 2, BOND_MUNI_STATE_LONG: 1, BOND_MUNI_NATIONAL_LONG: 90, BOND_MUNI_NATIONAL_INTERMEDIATE: 200 }, 5, parentGroup);
    expect(r.merged).toEqual({ BOND_MUNI_OH: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_STATE_LONG: 'BOND_MUNI_NATIONAL_LONG' });
    expect(r.flagged).toEqual(['BOND_MUNI_NY_LONG']);
  });

  it('switches a retired group off only when no fund in effect is still in it', () => {
    expect(groupActive('BOND_MUNI', true, false, 'save')).toBe(false);
    expect(groupActive('BOND_MUNI', true, true, 'save')).toBe(true);
    expect(groupActive('BOND_MUNI', true, false, 'run')).toBe(false);
  });

  it('resolves the municipal kind an index name reads as to the national intermediate group, for its benchmark', () => {
    expect(peerGroupOf('BOND_MUNI')?.code).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
    expect(peerGroupOf('BOND_MUNI')?.benchmark).toBe('US_AGG_BOND');
    expect(peerGroupOf('BOND_CORE')?.code).toBe('BOND_CORE');
    expect(peerGroupOf('NO_SUCH')).toBeUndefined();
  });

});

describe('more cases', () => {
  type Row = { id: string; code: string; fallback?: string; counted: boolean };
  const many = (n: number, code: string, extra: Partial<Row> = {}): Row[] => Array.from({ length: n }, (_, i) => ({ id: `${code}-${i}`, code, counted: true, ...extra }));
  const holdsMinimum = (rows: Row[], r: ReturnType<typeof finalPlacements>) => {
    const n = new Map<string, { all: number; counted: number }>();
    for (const x of rows) { const c = r.final.get(x.id)!; const v = n.get(c) ?? { all: 0, counted: 0 }; v.all += 1; if (x.counted) v.counted += 1; n.set(c, v); }
    for (const [code, v] of n) if (!r.flagged.includes(code)) expect(v.counted, `${code} holds ${v.all} funds, ${v.counted} counted`).toBeGreaterThanOrEqual(5);
  };

  it('a merged state group\'s funds go to the single-state group of their maturity only when that group stands, counted with them', () => {
    const rows: Row[] = [
      { id: 'oh-short', code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_SHORT', counted: true },
      { id: 'oh-long-1', code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_LONG', counted: true },
      { id: 'oh-long-2', code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_LONG', counted: true },
      ...many(40, 'BOND_MUNI_STATE_INTERMEDIATE'), ...many(3, 'BOND_MUNI_STATE_LONG'), ...many(90, 'BOND_MUNI_NATIONAL_LONG'),
      ...many(20, 'BOND_MUNI_NATIONAL_SHORT'), ...many(200, 'BOND_MUNI_NATIONAL_INTERMEDIATE'),
    ];
    const r = finalPlacements(rows, 5);
    expect(r.final.get('oh-long-1')).toBe('BOND_MUNI_STATE_LONG');
    expect(r.final.get('oh-short')).toBe('BOND_MUNI_NATIONAL_SHORT');
    holdsMinimum(rows, r);
  });

  it('a thin group whose parent is thin too climbs to national', () => {
    const rows: Row[] = [...many(2, 'BOND_MUNI_NY_LONG', { fallback: 'BOND_MUNI_STATE_LONG' }), ...many(1, 'BOND_MUNI_STATE_LONG'), ...many(90, 'BOND_MUNI_NATIONAL_LONG'), ...many(200, 'BOND_MUNI_NATIONAL_INTERMEDIATE')];
    const r = finalPlacements(rows, 5);
    expect(r.final.get('BOND_MUNI_NY_LONG-0')).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(r.final.get('BOND_MUNI_STATE_LONG-0')).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(r.flagged).toEqual([]);
    holdsMinimum(rows, r);
  });

  it('no fund is left in a group where no counted fund is (funds without three years of history alone)', () => {
    const rows: Row[] = [...many(3, 'BOND_MUNI_MN', { fallback: 'BOND_MUNI_STATE_LONG', counted: false }), ...many(12, 'BOND_MUNI_STATE_LONG'), ...many(200, 'BOND_MUNI_NATIONAL_INTERMEDIATE')];
    const r = finalPlacements(rows, 5);
    expect(r.final.get('BOND_MUNI_MN-0')).toBe('BOND_MUNI_STATE_LONG');
    holdsMinimum(rows, r);
  });

  it('a state group that stands keeps its funds; other groups merge by the standing rule, unchanged', () => {
    const rows: Row[] = [...many(6, 'BOND_MUNI_MA', { fallback: 'BOND_MUNI_STATE_LONG' }), ...many(200, 'BOND_MUNI_NATIONAL_INTERMEDIATE'),
      ...many(3, 'US_SMALL_VALUE'), ...many(20, 'US_SMALL_BLEND'), ...many(1, 'CASH'), ...many(2, 'BOND_TIPS'), ...many(50, 'BOND_CORE')];
    const r = finalPlacements(rows, 5);
    expect(r.final.get('BOND_MUNI_MA-0')).toBe('BOND_MUNI_MA');
    expect(r.final.get('US_SMALL_VALUE-0')).toBe('US_SMALL_BLEND');
    expect(r.final.get('BOND_TIPS-0')).toBe('BOND_CORE');
    expect(r.final.get('CASH-0')).toBe('CASH');
    expect(r.flagged).toEqual(['CASH']);
    expect(r.merged).toMatchObject({ US_SMALL_VALUE: 'US_SMALL_BLEND', BOND_TIPS: 'BOND_CORE' });
  });

  it('a fund that calls itself short, limited or ultra-short is never moved to long-term by stated maturities', () => {
    const r = (f: FundFacts) => muniMaturity(f, s).range;
    expect(r(muni('X Ultra-Short Municipal Income Fund', 14))).toBe('SHORT');
    expect(r(muni('X Limited-Term Tax-Exempt Fund', 22))).toBe('SHORT');
  });

  it('"core", "aggregate", "total bond" and "total return" state no maturity for a municipal fund: its bonds decide', () => {
    const r = (f: FundFacts) => muniMaturity(f, s).range;
    expect(r(muni('X Municipal Total Return Fund', 20))).toBe('LONG');
    expect(r(muni('X Municipal Bond Fund', 20, { narrowIndex: 'Bloomberg Municipal Bond Total Return Index' }))).toBe('LONG');
    expect(r(muni('X Core Municipal Fund', 3))).toBe('SHORT');
    expect(r(muni('X Aggregate Municipal Fund', 8))).toBe('INTERMEDIATE');
    expect(r(muni('X Core Municipal Fund', null))).toBe('INTERMEDIATE');
    expect(r(muni('X Intermediate Municipal Fund', 13.5))).toBe('INTERMEDIATE');
  });

  it('the fund\'s own name is read before its index', () => {
    expect(muniMaturity(muni('X Long-Term Municipal Fund', 9, { indexTracked: 'Bloomberg Municipal Bond 1-5 Year Index' }), s).range).toBe('LONG');
  });

  it('the maturity of high-yield and target-maturity names comes from their bonds', () => {
    const r = (f: FundFacts) => muniMaturity(f, s).range;
    expect(r(muni('X High-Yield Municipal Fund', 19))).toBe('LONG');
    expect(r(muni('iShares iBonds Dec 2027 Term Muni Bond ETF', 1.1))).toBe('SHORT');
    expect(r(muni('Invesco BulletShares 2030 Municipal Bond ETF', 4.2))).toBe('SHORT');
  });

  it('the seven named states\' postal codes and short forms count in the fund\'s own name, as whole words', () => {
    const cases: Array<[string, string | null]> = [
      ['X CA Municipal Bond Fund', 'CA'], ['X MA Tax-Free Fund', 'MA'], ['X NJ Municipal Fund', 'NJ'], ['X PA Tax-Free Fund', 'PA'],
      ['X MN Tax-Exempt Fund', 'MN'], ['X OH Municipal Fund', 'OH'], ['X Mass. Tax-Free Fund', 'MA'], ['X Penn. Tax-Free Fund', 'PA'],
      ['X Minn. Tax-Free Fund', 'MN'], ['Calif. Tax-Free Income Fund', 'CA'], ['N.Y. Tax-Free Income Fund', 'NY'],
      ['X NY, Tax-Free Fund', 'NY'], ['X NY-AMT Free Municipal Fund', 'NY'],
      ['Penn Series Municipal Fund', null], ['MassMutual Municipal Fund', null], ['X Capital Municipal Fund', null], ['PACE Municipal Fixed Income', null],
      ['Ohioan Municipal Fund', null], ['X MAX Municipal Fund', null],
    ];
    for (const [name, want] of cases) expect(muniStateNamed(name), name).toBe(want);
    expect(muniStateNamed('X Municipal Index ETF', 'CA Municipal Index')).toBe(null);
  });

  it('family names, BNY and NYLI, and the name before the index', () => {
    const cases: Array<[string, string | null]> = [
      ['BNY Mellon Municipal Bond Fund', null], ['NYLI MacKay Tax Free Bond Fund', null], ['New York Life Tax Free Bond Fund', null],
      ['Ohio National Municipal Fund', null], ['Minnesota Life Municipal Fund', null], ['Kansas City Life Tax-Free Fund', null],
      ['Washington Trust Municipal Fund', null], ['George Washington Municipal Fund', null], ['Macquarie Delaware Tax-Free USA Fund', null],
    ];
    for (const [name, want] of cases) expect(muniStateNamed(name), name).toBe(want);
    expect(muniStateNamed('Nuveen Pennsylvania and New Jersey Municipal Fund', 'S&P New York AMT-Free Municipal Bond Index')).toBe(null);
    expect(muniStateNamed('X California Tax-Free Fund', 'S&P New York AMT-Free Municipal Bond Index')).toBe('CA');
  });

  it('the two maturity lines are bounded and the short line stays below the long line', () => {
    expect(() => buildSettings({ peers: { muniShortMaxYears: 12, muniLongMinYears: 5 } })).toThrow();
    expect(() => buildSettings({ peers: { muniShortMaxYears: 7, muniLongMinYears: 7 } })).toThrow();
    expect(() => buildSettings({ peers: { muniShortMaxYears: 0 } })).toThrow();
    expect(() => buildSettings({ peers: { muniLongMinYears: 31 } })).toThrow();
    expect(buildSettings({ peers: { muniShortMaxYears: 4, muniLongMinYears: 10 } }).peers).toMatchObject({ muniShortMaxYears: 4, muniLongMinYears: 10 });
  });

  it('which groups are switched on, while a run is not finished and when the run takes effect', () => {
    expect(groupActive('BOND_MUNI_CA_LONG', false, false, 'save')).toBe(false);
    expect(groupActive('BOND_MUNI_CA_LONG', false, false, 'run')).toBe(false);
    expect(groupActive('BOND_MUNI_CA_LONG', false, true, 'run')).toBe(true);
    expect(groupActive('CONVERTIBLES', true, false, 'save')).toBe(true);
    expect(groupActive('CONVERTIBLES', true, false, 'run')).toBe(true);
    for (const c of ['INTL_DEVELOPED', 'INTL_ALL']) for (const m of ['save', 'run'] as const) expect(groupActive(c, true, true, m), `${c} ${m}`).toBe(false);
    expect(groupActive('TDF_2025', true, true, 'save')).toBe(true);
    expect(groupActive('TDF_2025', true, false, 'save')).toBe(true);
    expect(groupActive('TDF_2025', true, false, 'run')).toBe(false);
    expect(groupActive('TDF_2075', false, false, 'save')).toBe(false);
    expect(groupActive('TDF_2075', false, true, 'run')).toBe(true);
  });

  it('an override to the one municipal group means "municipal bonds": the fund takes its municipal group by maturity and state', () => {
    expect(resolveOverride('BOND_MUNI', 'BOND_MUNI_CA_LONG', () => 'BOND_MUNI_NATIONAL_INTERMEDIATE')).toBe('BOND_MUNI_CA_LONG');
    expect(resolveOverride('BOND_MUNI', 'BOND_CORE', () => 'BOND_MUNI_NATIONAL_INTERMEDIATE')).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
    expect(resolveOverride('US_LARGE_BLEND', 'BOND_CORE', () => 'X')).toBe('US_LARGE_BLEND');
  });

  it('a new override to a retired group that is switched off, or to a group, is refused', () => {
    expect(overrideRefusal('INTL_ALL', new Set(['INTL_ALL']))).toMatch(/no longer in use/);
    expect(overrideRefusal('BOND_MUNI', new Set(['BOND_CORE']))).toMatch(/no longer in use/);
    expect(overrideRefusal('BOND_MUNI', new Set(['BOND_MUNI']))).toBeNull();
    expect(overrideRefusal('BOND_CORE', new Set(['BOND_CORE']))).toBeNull();
  });

  it('a suggested municipal group not yet switched on is offered as the one municipal group (the next run places it)', () => {
    expect(suggestionInEffect('BOND_MUNI_CA_LONG', new Set(['BOND_MUNI', 'BOND_CORE']))).toBe('BOND_MUNI');
    expect(suggestionInEffect('BOND_MUNI_CA_LONG', new Set(['BOND_MUNI_CA_LONG']))).toBe('BOND_MUNI_CA_LONG');
    expect(suggestionInEffect('BOND_CORE', new Set(['BOND_CORE']))).toBe('BOND_CORE');
  });

  it('a saved screen that names the one municipal group finds every municipal fund', () => {
    const w = buildWhere(parseFilters({ groups: 'BOND_MUNI,BOND_CORE' }), 1, '$0');
    const arr = w.params.find((p) => Array.isArray(p)) as string[];
    for (const c of ['BOND_MUNI', 'BOND_CORE', ...MUNI_GROUPS]) expect(arr, c).toContain(c);
    const plain = buildWhere(parseFilters({ groups: 'BOND_CORE' }), 1, '$0').params.find((p) => Array.isArray(p)) as string[];
    expect(plain).toEqual(['BOND_CORE']);
  });


});

describe('more cases', () => {
  type Row = { id: string; code: string; fallback?: string; counted: boolean };
  const many = (n: number, code: string): Row[] => Array.from({ length: n }, (_, i) => ({ id: `${code}-${i}`, code, counted: true }));

  it('a named state group\'s merge names every destination, the same whatever the order of the funds', () => {
    const ohio: Row[] = [
      { id: 'oh-short', code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_SHORT', counted: true },
      { id: 'oh-long-1', code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_LONG', counted: true },
      { id: 'oh-long-2', code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_LONG', counted: true },
    ];
    const rest = [...many(8, 'BOND_MUNI_STATE_SHORT'), ...many(8, 'BOND_MUNI_STATE_LONG'), ...many(200, 'BOND_MUNI_NATIONAL_INTERMEDIATE')];
    const a = finalPlacements([...ohio, ...rest], 5);
    const b = finalPlacements([...rest, ...[...ohio].reverse()], 5);
    expect(a.merged.BOND_MUNI_OH).toBe('BOND_MUNI_STATE_LONG, BOND_MUNI_STATE_SHORT');
    expect(b.merged).toEqual(a.merged);
    expect([...b.final].sort()).toEqual([...a.final].sort());
  });

  it('a suggested group that is off goes to a municipal group that is on, when the one municipal group is off too', () => {
    expect(suggestionInEffect('BOND_MUNI_MN', new Set(['BOND_MUNI_STATE_INTERMEDIATE', 'BOND_CORE']), 'BOND_MUNI_STATE_INTERMEDIATE')).toBe('BOND_MUNI_STATE_INTERMEDIATE');
    expect(suggestionInEffect('BOND_MUNI_NY_LONG', new Set(['BOND_MUNI_NATIONAL_LONG']))).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(suggestionInEffect('BOND_MUNI_NY_LONG', new Set(['BOND_MUNI', 'BOND_MUNI_NATIONAL_LONG']))).toBe('BOND_MUNI');
  });

  it('the hand-entry save takes a group that exists and is not a retired group that is off; a stored BOND_MUNI that is off becomes the fund\'s group in effect', () => {
    const known = new Set(['BOND_MUNI', 'BOND_CORE', 'BOND_MUNI_CA_LONG', 'INTL_ALL', 'BOND_MUNI_NATIONAL_LONG']);
    const after = new Set(['BOND_CORE', 'BOND_MUNI_CA_LONG', 'BOND_MUNI_NATIONAL_LONG']);
    expect(manualGroupChoice('BOND_CORE', { known, active: after, inEffect: null })).toEqual({ code: 'BOND_CORE' });
    expect(manualGroupChoice('BOND_MUNI', { known, active: after, inEffect: 'BOND_MUNI_CA_LONG' })).toEqual({ code: 'BOND_MUNI_CA_LONG', replaced: true });
    expect(manualGroupChoice('BOND_MUNI', { known, active: after, inEffect: null })).toMatchObject({ error: expect.stringMatching(/no longer in use/) });
    expect(manualGroupChoice('BOND_MUNI', { known, active: after, inEffect: 'BOND_MUNI' })).toMatchObject({ error: expect.stringMatching(/no longer in use/) });
    expect(manualGroupChoice('INTL_ALL', { known, active: after, inEffect: 'INTL_ALL' })).toMatchObject({ error: expect.stringMatching(/no longer in use/) });
    expect(manualGroupChoice('NO_SUCH_GROUP', { known, active: after, inEffect: null })).toMatchObject({ error: expect.stringMatching(/no peer group/) });
    expect(manualGroupChoice('BOND_MUNI', { known, active: new Set(['BOND_MUNI']), inEffect: null })).toEqual({ code: 'BOND_MUNI' });
  });

  it('an override to a code that is no group at all is refused', () => {
    const known = new Set(['BOND_CORE', 'BOND_MUNI']);
    expect(overrideRefusal('BOND_CRE', new Set(['BOND_CORE']), known)).toMatch(/no peer group/);
    expect(overrideRefusal('BOND_CORE', new Set(['BOND_CORE']), known)).toBeNull();
  });

  it('a late override to the one municipal group goes to a municipal group the run holds', () => {
    const g = { code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_LONG' };
    expect(standingMunicipalGroup(g, new Set(['BOND_MUNI_OH', 'BOND_MUNI_STATE_LONG']))).toBe('BOND_MUNI_OH');
    expect(standingMunicipalGroup(g, new Set(['BOND_MUNI_STATE_LONG']))).toBe('BOND_MUNI_STATE_LONG');
    expect(standingMunicipalGroup(g, new Set(['BOND_MUNI_NATIONAL_LONG']))).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(standingMunicipalGroup({ code: 'BOND_MUNI_NATIONAL_SHORT' }, new Set(['BOND_MUNI_NATIONAL_INTERMEDIATE']))).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
    expect(standingMunicipalGroup({ code: 'BOND_MUNI_CA_INTERMEDIATE', fallback: 'BOND_MUNI_STATE_SHORT' }, new Set(['BOND_MUNI_NATIONAL_SHORT']))).toBe('BOND_MUNI_NATIONAL_SHORT');
  });

});

describe('more cases', () => {
  it('with a run made before the new groups (it holds the one municipal group and none of the new ones), a late override stays in BOND_MUNI', () => {
    expect(standingMunicipalGroup({ code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_INTERMEDIATE' }, new Set(['BOND_MUNI', 'BOND_CORE']))).toBe('BOND_MUNI');
    expect(standingMunicipalGroup({ code: 'BOND_MUNI_NATIONAL_LONG' }, new Set(['BOND_MUNI', 'BOND_CORE']))).toBe('BOND_MUNI');
    expect(standingMunicipalGroup({ code: 'BOND_MUNI_NATIONAL_LONG' }, new Set(['BOND_MUNI', 'BOND_MUNI_NATIONAL_LONG']))).toBe('BOND_MUNI_NATIONAL_LONG');
  });

  it('the run saw an override to the one municipal group only when its own row for the fund is an override row in a municipal group', () => {
    expect(overrideSeenByRun(null)).toBe(false);
    expect(overrideSeenByRun({ is_override: true, group_code: 'BOND_CORE' })).toBe(false);
    expect(overrideSeenByRun({ is_override: false, group_code: 'BOND_MUNI_CA_LONG' })).toBe(false);
    expect(overrideSeenByRun({ is_override: true, group_code: 'BOND_MUNI_CA_LONG' })).toBe(true);
    expect(overrideSeenByRun({ is_override: true, group_code: 'BOND_MUNI' })).toBe(true);
  });

  it('an edit that keeps a hand-entered fund\'s stored group is not refused for it; only a newly chosen retired group that is off is', () => {
    const known = new Set(['BOND_CORE', 'INTL_ALL', 'BOND_MUNI']);
    const active = new Set(['BOND_CORE']);
    expect(manualGroupChoice('INTL_ALL', { known, active, inEffect: 'INTL_ALL', stored: 'INTL_ALL' })).toEqual({ code: 'INTL_ALL' });
    expect(manualGroupChoice('INTL_ALL', { known, active, inEffect: 'BOND_CORE', stored: 'BOND_CORE' })).toMatchObject({ error: expect.stringMatching(/no longer in use/) });
    expect(manualGroupChoice('BOND_MUNI', { known, active, inEffect: 'BOND_MUNI_CA_LONG', stored: 'BOND_MUNI' })).toMatchObject({ error: expect.stringMatching(/no longer in use/) });
  });

  it('a code the program itself knows as a group is not refused for having no row yet; one it does not know is', () => {
    const rows = new Set(['BOND_CORE']);
    expect(overrideRefusal('BOND_MUNI_MN', rows, rows)).toMatch(/is not in use/);
    expect(overrideRefusal('BOND_MUNI_MN', rows, rows)).not.toMatch(/no peer group/);
    expect(overrideRefusal('TDF_2075', rows, rows)).toBeNull();
    expect(overrideRefusal('TDF_2076', rows, rows)).toMatch(/no peer group/);
    expect(overrideRefusal('NO_SUCH', rows, rows)).toMatch(/no peer group/);
    expect(manualGroupChoice('TDF_2075', { known: rows, active: rows, inEffect: null, stored: null })).toEqual({ code: 'TDF_2075' });
    expect(programGroupRow('BOND_MUNI_MN')).toMatchObject({ code: 'BOND_MUNI_MN', name: 'Municipal bonds, Minnesota', asset_class: 'fixed_income', parent_code: 'BOND_MUNI_STATE_INTERMEDIATE' });
    expect(programGroupRow('TDF_2075')).toMatchObject({ code: 'TDF_2075', asset_class: 'target_date', parent_code: 'TDF_2070' });
    expect(programGroupRow('NO_SUCH')).toBeNull();
  });

  it('a target-date vintage is known only when its digits are written the standard way (no zero-padded code)', () => {
    expect(programGroupRow('TDF_0')).toMatchObject({ code: 'TDF_0', asset_class: 'target_date' });
    expect(programGroupRow('TDF_2030')).toMatchObject({ code: 'TDF_2030', asset_class: 'target_date' });
    for (const code of ['TDF_00', 'TDF_000', 'TDF_0000', 'TDF_02030', 'TDF_2030 ', 'TDF_+2030']) expect(programGroupRow(code)).toBeNull();
  });

  it('the suggestion for a group that is off follows the fund\'s own maturity and never offers a taxable group', () => {
    expect(suggestionInEffect('BOND_MUNI_OH', new Set(['BOND_MUNI_STATE_INTERMEDIATE', 'BOND_MUNI_STATE_LONG']), 'BOND_MUNI_STATE_LONG')).toBe('BOND_MUNI_STATE_LONG');
    expect(suggestionInEffect('BOND_MUNI_OH', new Set(['BOND_MUNI_NATIONAL_LONG']), 'BOND_MUNI_STATE_LONG')).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(suggestionInEffect('BOND_MUNI_MN', new Set(['BOND_MUNI_STATE_INTERMEDIATE', 'BOND_CORE']))).toBe('BOND_MUNI_NATIONAL_INTERMEDIATE');
    const t = suggestionInEffect('BOND_MUNI_OH', new Set(['BOND_CORE']), 'BOND_MUNI_STATE_LONG');
    expect(isMunicipalGroup(t) && t !== 'BOND_MUNI').toBe(true);
    const g = suggestPeerGroup({ name: 'X Ohio Municipal Index Fund', fund_type: 'index', holdings_mix: { bond_pct: 97, cash_pct: 3 }, index_name: 'S&P Ohio Municipal Bond Index' } as never, s);
    expect(g).toMatchObject({ code: 'BOND_MUNI_OH', fallback: 'BOND_MUNI_STATE_INTERMEDIATE' });
  });

});
