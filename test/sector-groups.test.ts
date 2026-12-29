import { describe, it, expect } from 'vitest';
import * as C from '../src/engine/classify.js';
import { SECTORS } from '../src/engine/sectors.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { indexLimitKindOfGroup, indexKindOfGroup } from '../src/plans/screen-job.js';
import { outsideAssetClassPct } from '../src/engine/score.js';
import { SECTOR_TABLE, facts, mix } from './helpers/sector-table.js';

const peers = defaultSettings().peers;
const place = (over: Parameters<typeof facts>[0]) => C.assignPeerGroup(facts(over), peers);
const NEW = ['SECTOR_TECHNOLOGY', 'SECTOR_HEALTH', 'SECTOR_FINANCIAL', 'SECTOR_ENERGY', 'SECTOR_ENERGY_LP', 'SECTOR_NATURAL_RESOURCES', 'SECTOR_PRECIOUS_METALS',
  'SECTOR_UTILITIES', 'SECTOR_INDUSTRIALS', 'SECTOR_INFRASTRUCTURE', 'SECTOR_COMMUNICATIONS', 'SECTOR_CONSUMER_DISCRETIONARY', 'SECTOR_CONSUMER_STAPLES', 'SECTOR_DIGITAL_ASSETS', 'SECTOR_INDUSTRIAL_METALS', 'SECTOR_ALTERNATIVE_ENERGY'];

function expandPattern(src: string): string[] {
  let i = 0;
  const alts = (): string[] => { const out: string[] = []; let cur = seq(); out.push(...cur); while (src[i] === '|') { i++; cur = seq(); out.push(...cur); } return out; };
  const seq = (): string[] => {
    let acc = [''];
    while (i < src.length && src[i] !== '|' && src[i] !== ')') {
      let piece: string[];
      if (src[i] === '(') { i++; piece = alts(); if (src[i] !== ')') throw new Error(`unclosed group at ${i}`); i++; }
      else if (src[i] === '[') { const j = src.indexOf(']', i); piece = src.slice(i + 1, j).split(''); i = j + 1; }
      else if (/[a-z &]/i.test(src[i]!)) { piece = [src[i]!]; i++; }
      else throw new Error(`unexpected "${src[i]}" at ${i} in the sector pattern`);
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
  it('lists the one sector group and the new ones, each equity with the one group\'s benchmark', () => {
    expect([...C.SECTOR_GROUPS]).toEqual(['SECTOR', ...NEW]);
    for (const code of NEW) {
      const g = C.PEER_GROUPS.find((x) => x.code === code)!;
      expect(g, code).toBeDefined();
      expect(g.assetClass, code).toBe('equity');
      expect(g.benchmark, code).toBe('US_LARGE_BLEND');
      expect(g.name, code).toMatch(/^Sector stocks, [a-z]/);
      
    }
    expect(C.PEER_GROUPS.find((x) => x.code === 'SECTOR')!.name).toBe('Sector and specialty stocks');
  });
  it('tells a sector group by its code, and a new one apart from the one group', () => {
    for (const c of ['SECTOR', ...NEW]) expect(C.isSectorGroup(c), c).toBe(true);
    for (const c of NEW) expect(C.isNewSectorGroup(c), c).toBe(true);
    expect(C.isNewSectorGroup('SECTOR')).toBe(false);
    for (const c of ['REAL_ESTATE', 'BOND_MULTISECTOR', 'US_LARGE_BLEND', 'SECTORS', null, undefined]) { expect(C.isSectorGroup(c), String(c)).toBe(false); expect(C.isNewSectorGroup(c), String(c)).toBe(false); }
  });
  it('merges a new group into the one sector group; the one group and real estate keep their parents', () => {
    for (const c of NEW) expect(C.parentGroup(c), c).toBe('SECTOR');
    expect(C.parentGroup('SECTOR')).toBe('US_LARGE_BLEND');
    expect(C.parentGroup('REAL_ESTATE')).toBe('SECTOR');
    for (const c of NEW) expect(C.programGroupRow(c), c).toMatchObject({ code: c, asset_class: 'equity', benchmark_code: 'US_LARGE_BLEND', parent_code: 'SECTOR' });
  });
});

describe('the reader of the published definitions\' words', () => {
  const SAMPLES = ['technology', 'information technology', 'tech leaders', 'tech sector', 'tech select', 'semiconductor', 'semiconductors', 'software', 'internet',
    'cyber security', 'cybersecurity', 'cloud computing', 'artificial intelligence', 'robotics', 'digital asset', 'digital assets', 'digital transformation', 'digital economy',
    'digital infrastructure', 'fintech', 'health care', 'healthcare', 'health sciences', 'medical devices', 'medical technology', 'pharmaceutical', 'pharmaceuticals', 'pharma',
    'biotech', 'biotechnology', 'genomic', 'genomics', 'life sciences', 'financial', 'financials', 'financial services', 'financial sector', 'bank', 'banks', 'banking',
    'regional banks', 'insurance', 'capital markets', 'energy', 'oil', 'oil & gas', 'oil&gas', 'natural gas', 'mlp', 'mlps', 'midstream', 'pipeline', 'pipelines', 'utilities',
    'utility', 'materials', 'chemicals', 'metals & mining', 'metals and mining', 'mining', 'steel', 'miners', 'gold miner', 'gold miners', 'silver miner', 'silver miners',
    'industrial', 'industrials', 'aerospace', 'defense', 'defence', 'transportation', 'airline', 'airlines', 'homebuilder', 'homebuilders', 'construction',
    'consumer discretionary', 'consumer staples', 'consumer services', 'consumer goods', 'retail etf', 'retail sector', 'retail fund', 'leisure', 'travel', 'media',
    'entertainment', 'gaming', 'video game', 'video games', 'telecommunication', 'telecommunications', 'telecom', 'communication services', 'communication', 'communications',
    'infrastructure', 'natural resources', 'agribusiness', 'water', 'clean energy', 'solar', 'wind energy', 'lithium', 'battery', 'uranium', 'nuclear', 'cannabis',
    'blockchain', 'timber', 'forestry', 'shipping', 'auto', 'autos', 'automotive', 'electric vehicle', 'electric vehicles', 'space', 'drone', 'drones',
    'comm services', 'gold equity', 'gold explorers', 'silver producers', 'precious metals equity', 'commodity stock', 'commodity producers'];
  it('holds every sector word of the ladder in exactly one row of its table, and no word in two rows', () => {
    const rowsOf = (w: string) => C.SECTOR_READER_WORDS.filter((r) => r.words.includes(w)).length;
    for (const w of SAMPLES) { expect(C.SECTOR_WORDS.test(w), `${w} is a sector word`).toBe(true); expect(rowsOf(w), w).toBe(1); }
    const all = C.SECTOR_READER_WORDS.flatMap((r) => r.words);
    expect(new Set(all).size).toBe(all.length);
  });
  it('reads every word the ladder\'s sector pattern can match, taken from the pattern itself', () => {
    const inner = /^\\b\((.*)\)\\b$/.exec(C.SECTOR_WORDS.source)![1]!;
    const words = expandPattern(inner);
    expect(words.length).toBeGreaterThan(100);
    for (const w of words) expect(C.sectorOfText(w, { ownName: true }).why, w).not.toBe('nothing');
  });
  it('gives each group its own words', () => {
    const cases: Array<[string, string]> = [
      ['Acme Software Fund', 'SECTOR_TECHNOLOGY'], ['Acme Artificial Intelligence and Robotics ETF', 'SECTOR_TECHNOLOGY'], ['Acme Cloud Computing ETF', 'SECTOR_TECHNOLOGY'],
      ['Acme Biotechnology Fund', 'SECTOR_HEALTH'], ['Acme Medical Technology Fund', 'SECTOR_HEALTH'], ['Acme Regional Banks ETF', 'SECTOR_FINANCIAL'],
      ['Acme Insurance Fund', 'SECTOR_FINANCIAL'], ['Acme Oil & Gas Exploration ETF', 'SECTOR_ENERGY'], ['Acme Clean Energy ETF', 'SECTOR_ENERGY'], ['Acme Pipelines Fund', 'SECTOR_ENERGY_LP'], ['Acme Midstream Fund', 'SECTOR_ENERGY_LP'], ['Acme Energy Infrastructure Fund', 'SECTOR_ENERGY_LP'],
      ['Acme MLP Fund', 'SECTOR_ENERGY_LP'], ['Acme Master Limited Partnership Fund', 'SECTOR_ENERGY_LP'], ['Acme Natural Resources Fund', 'SECTOR_NATURAL_RESOURCES'],
      ['Acme Metals & Mining ETF', 'SECTOR_NATURAL_RESOURCES'], ['Acme Timber ETF', 'SECTOR_NATURAL_RESOURCES'], ['Acme Gold Miners ETF', 'SECTOR_PRECIOUS_METALS'],
      ['Acme Utilities Fund', 'SECTOR_UTILITIES'], ['Acme Transportation ETF', 'SECTOR_INDUSTRIALS'], ['Acme Automotive ETF', 'SECTOR_INDUSTRIALS'],
      ['Acme Global Infrastructure Fund', 'SECTOR_INFRASTRUCTURE'], ['Acme Media and Entertainment Fund', 'SECTOR_COMMUNICATIONS'], ['Acme Telecom ETF', 'SECTOR_COMMUNICATIONS'],
      ['Acme Consumer Cyclical Fund', 'SECTOR_CONSUMER_DISCRETIONARY'], ['Acme Leisure and Travel Fund', 'SECTOR_CONSUMER_DISCRETIONARY'],
      ['Acme Consumer Defensive Fund', 'SECTOR_CONSUMER_STAPLES'], ['Acme Blockchain ETF', 'SECTOR_DIGITAL_ASSETS'], ['Acme Crypto Industry ETF', 'SECTOR_DIGITAL_ASSETS'],
    ];
    for (const [t, g] of cases) expect(C.sectorOfText(t, { ownName: true }).group, t).toBe(g);
  });
  it('leaves the words the definitions tie to no one group, and two groups\' words, to the next source', () => {
    for (const t of ['Acme Fintech ETF', 'Acme Chemicals Fund', 'Acme Water Fund', 'Acme Cannabis ETF', 'Acme Uranium Miners ETF', 'Acme Shipping ETF', 'Acme Digital Infrastructure ETF', 'Acme Space ETF'])
      expect(C.sectorOfText(t, { ownName: true }), t).toMatchObject({ group: null, why: 'left' });
    expect(C.sectorOfText('Acme Health Care and Technology Fund', { ownName: true })).toMatchObject({ group: null, why: 'two' });
    expect(C.sectorOfText('Acme Growth Fund', { ownName: true })).toMatchObject({ group: null, why: 'nothing' });
  });
  it('reads the longest phrase first', () => {
    expect(C.sectorOfText('Acme Medical Technology Fund', { ownName: true }).group).toBe('SECTOR_HEALTH');
    expect(C.sectorOfText('Acme Information Technology ETF', { ownName: true }).group).toBe('SECTOR_TECHNOLOGY');
    expect(C.sectorOfText('Acme Natural Gas ETF', { ownName: true }).group).toBe('SECTOR_ENERGY');
    expect(C.sectorOfText('Acme Consumer Defensive Fund', { ownName: true }).group).toBe('SECTOR_CONSUMER_STAPLES');
    expect(C.sectorOfText('Acme Digital Infrastructure ETF', { ownName: true }).group).toBe(null);
  });
  it('reads the published definitions\' own pairs as one category', () => {
    expect(C.sectorOfText('Acme MLP & Energy Infrastructure ETF', { ownName: true }).group).toBe('SECTOR_ENERGY_LP');
    expect(C.sectorOfText('Acme Midstream MLP Fund', { ownName: true }).group).toBe('SECTOR_ENERGY_LP');
    expect(C.sectorOfText('Acme Blockchain Technology ETF', { ownName: true }).group).toBe('SECTOR_DIGITAL_ASSETS');
    expect(C.sectorOfText('Acme Bitcoin Miners ETF', { ownName: true }).group).toBe('SECTOR_DIGITAL_ASSETS');
    expect(C.sectorOfText('Acme Gold Mining and Metals & Mining Fund', { ownName: true }).group).toBe('SECTOR_PRECIOUS_METALS');
    expect(C.sectorOfText('Acme Precious Metals Mining Fund', { ownName: true }).group).toBe('SECTOR_PRECIOUS_METALS');
    expect(C.sectorOfText('Acme Infrastructure and Utilities Fund', { ownName: true }).group).toBe('SECTOR_INFRASTRUCTURE');
    expect(C.sectorOfText('Acme Infrastructure, Transportation and Construction Fund', { ownName: true }).group).toBe('SECTOR_INFRASTRUCTURE');
    expect(C.sectorOfText('Acme Energy & Natural Resources Fund', { ownName: true }).group).toBe('SECTOR_NATURAL_RESOURCES');
    expect(C.sectorOfText('Acme Natural Resources and Chemicals Fund', { ownName: true }).group).toBe('SECTOR_NATURAL_RESOURCES');
    expect(C.sectorOfText('Acme Crypto Mining ETF', { ownName: true }).group).toBe('SECTOR_DIGITAL_ASSETS');
    expect(C.sectorOfText('Acme Digital Assets Mining ETF', { ownName: true }).group).toBe('SECTOR_DIGITAL_ASSETS');
    expect(C.sectorOfText('Acme Cryptocurrency Infrastructure Fund', { ownName: true }).group).toBe('SECTOR_DIGITAL_ASSETS');
    expect(C.sectorOfText('Acme MetalsandMining ETF', { ownName: true }).group).toBe('SECTOR_NATURAL_RESOURCES');
    expect(C.sectorOfText('Acme MLP Blockchain Fund', { ownName: true })).toMatchObject({ group: null, why: 'two' });
    expect(C.sectorOfText('Acme Infrastructure and Aerospace Fund', { ownName: true })).toMatchObject({ group: null, why: 'two' });
  });
  it('reads a text as the sector rule reads it: sponsor words removed, stray markup read through, member codes skipped', () => {
    expect(C.sectorOfText('Lincoln Financial Global Technology Fund', { ownName: true }).group).toBe('SECTOR_TECHNOLOGY');
    expect(C.sectorOfText('Dow Jones Industrial Average', { ownName: false }).group).toBe(null);
    expect(C.sectorOfText('Variable Insurance Trust Health Care Portfolio', { ownName: true }).group).toBe('SECTOR_HEALTH');
    expect(C.sectorOfText('Bank of America Technology Leaders Index', { ownName: false }).group).toBe('SECTOR_TECHNOLOGY');
    expect(C.sectorOfText('Bank of New York Mellon Technology Index', { ownName: false }).group).toBe('SECTOR_TECHNOLOGY');
    expect(C.sectorOfText('S&amp;P Health Care Select Sector Index', { ownName: false }).group).toBe('SECTOR_HEALTH');
    expect(C.sectorOfText('cik0001454889_HealthCareIndex319Member', { ownName: false }).group).toBe(null);
    expect(C.sectorOfText('Acme Energy Floating Rate Loan Fund', { ownName: true }).group).toBe(null);
  });
  it('reads gold, silver and precious metals in the fund\'s own name only, and the commodity words on the commodity path', () => {
    expect(C.sectorOfText('Acme Global Gold Equity Fund', { ownName: true }).group).toBe('SECTOR_PRECIOUS_METALS');
    expect(C.sectorOfText('NYSE Arca Gold BUGS Index', { ownName: false }).group).toBe(null);
    expect(C.sectorOfText('NYSE Arca Gold BUGS Index', { ownName: false, commodity: true }).group).toBe('SECTOR_PRECIOUS_METALS');
    expect(C.sectorOfText('Acme Brent Crude Oil Fund', { ownName: true, commodity: true }).group).toBe('SECTOR_ENERGY');
    expect(C.sectorOfText('Acme Ethereum Fund', { ownName: true, commodity: true }).group).toBe('SECTOR_DIGITAL_ASSETS');
    expect(C.sectorOfText('Acme Ethereum Fund', { ownName: true }).group).toBe(null);
    expect(C.sectorOfText('Acme Industrial Metals Fund', { ownName: true, commodity: true })).toMatchObject({ group: null });
    expect(C.sectorOfText('Acme Gold & Energy Fund', { ownName: true, commodity: true })).toMatchObject({ group: null, why: 'two' });
  });
});

describe('placing the sector funds', () => {
  it('the whole table: a fund reaches a new sector group exactly when the code before the split put it in the one group, and every other fund keeps its group', () => {
    for (const r of SECTOR_TABLE) {
      const code = place(r.f).code;
      expect(code, r.id).toBe(r.want);
      if (r.off === 'SECTOR') expect(C.isSectorGroup(code), r.id).toBe(true);
      else expect(code, r.id).toBe(r.off);
    }
  });
  it('public sector index funds read their own sector (names as such funds write them, facts made up)', () => {
    const sel: Array<[string, string, string]> = [
      ['The Technology Select Sector SPDR Fund', 'Technology Select Sector Index', 'SECTOR_TECHNOLOGY'],
      ['The Health Care Select Sector SPDR Fund', 'Health Care Select Sector Index', 'SECTOR_HEALTH'],
      ['The Financial Select Sector SPDR Fund', 'Financial Select Sector Index', 'SECTOR_FINANCIAL'],
      ['The Energy Select Sector SPDR Fund', 'Energy Select Sector Index', 'SECTOR_ENERGY'],
      ['The Utilities Select Sector SPDR Fund', 'Utilities Select Sector Index', 'SECTOR_UTILITIES'],
      ['The Industrial Select Sector SPDR Fund', 'Industrial Select Sector Index', 'SECTOR_INDUSTRIALS'],
      ['The Materials Select Sector SPDR Fund', 'Materials Select Sector Index', 'SECTOR_NATURAL_RESOURCES'],
      ['The Consumer Discretionary Select Sector SPDR Fund', 'Consumer Discretionary Select Sector Index', 'SECTOR_CONSUMER_DISCRETIONARY'],
      ['The Consumer Staples Select Sector SPDR Fund', 'Consumer Staples Select Sector Index', 'SECTOR_CONSUMER_STAPLES'],
      ['The Communication Services Select Sector SPDR Fund', 'Communication Services Select Sector Index', 'SECTOR_COMMUNICATIONS'],
      ['VanEck Gold Miners ETF', 'NYSE Arca Gold Miners Index', 'SECTOR_PRECIOUS_METALS'],
      ['Alerian MLP ETF', 'Alerian MLP Infrastructure Index', 'SECTOR_ENERGY_LP'],
      ['iShares Global Infrastructure ETF', 'S&P Global Infrastructure Index', 'SECTOR_INFRASTRUCTURE'],
      ['Amplify Transformational Data Sharing ETF', 'Blockchain Leaders Index', 'SECTOR_DIGITAL_ASSETS'],
    ];
    for (const [name, index, want] of sel) expect(place({ name, isIndex: true, indexTracked: index }).code, name).toBe(want);
  });
  it('places by holdings each of the ten broad sectors, and leaves real estate and a share under 70% in the one group', () => {
    const want: Record<string, string> = { Technology: 'SECTOR_TECHNOLOGY', 'Health care': 'SECTOR_HEALTH', Financials: 'SECTOR_FINANCIAL', Energy: 'SECTOR_ENERGY', Utilities: 'SECTOR_UTILITIES',
      Materials: 'SECTOR_NATURAL_RESOURCES', Industrials: 'SECTOR_INDUSTRIALS', 'Consumer discretionary': 'SECTOR_CONSUMER_DISCRETIONARY', 'Consumer staples': 'SECTOR_CONSUMER_STAPLES', Communication: 'SECTOR_COMMUNICATIONS', 'Real estate': 'SECTOR' };
    expect(Object.keys(want).sort()).toEqual([...SECTORS].sort());
    for (const top of SECTORS) expect(place({ name: 'Acme Cannabis Fund', sectorTop: top, sectorConcentration: 80 }).code, top).toBe(want[top]);
    expect(place({ name: 'Acme Cannabis Fund', sectorTop: 'Utilities', sectorConcentration: 70 }).code).toBe('SECTOR_UTILITIES');
    expect(place({ name: 'Acme Cannabis Fund', sectorTop: 'Utilities', sectorConcentration: 69.9 }).code).toBe('SECTOR');
    expect(place({ name: 'Acme Cannabis Fund', sectorTop: 'Unknown sector', sectorConcentration: 90 }).code).toBe('SECTOR');
    expect(place({ name: 'Acme Cannabis Fund', sectorTop: null, sectorConcentration: null }).code).toBe('SECTOR');
  });
  it('lets a name that names one group decide over holdings of another, except natural resources with 70% energy, from the name or the index', () => {
    expect(place({ name: 'Acme Global Technology Fund', sectorTop: 'Financials', sectorConcentration: 80 }).code).toBe('SECTOR_TECHNOLOGY');
    expect(place({ name: 'Acme Natural Resources Fund', sectorTop: 'Energy', sectorConcentration: 80 }).code).toBe('SECTOR_ENERGY');
    expect(place({ name: 'Acme Natural Resources Fund', sectorTop: 'Energy', sectorConcentration: 69 }).code).toBe('SECTOR_NATURAL_RESOURCES');
    expect(place({ name: 'Acme Sector ETF', isIndex: true, indexTracked: 'S&P Global Natural Resources Index', sectorTop: 'Energy', sectorConcentration: 80 }).code).toBe('SECTOR_ENERGY');
  });
  it('reads the sources in order: the name, the index the fund was placed by, an index fund\'s tracked index; never a broad index it was not placed by', () => {
    expect(place({ name: 'Acme Health Care and Technology ETF', isIndex: true, indexTracked: 'Acme Health Care Index' }).code).toBe('SECTOR_HEALTH');
    expect(place({ name: 'Acme Innovators Fund', broadIndex: 'Dow Jones Industrial Average', sectorTop: 'Technology', sectorConcentration: 72 }).code).toBe('SECTOR_TECHNOLOGY');
    expect(place({ name: 'Acme Innovators Fund', broadIndex: 'S&P Utilities Select Sector Index', sectorTop: 'Technology', sectorConcentration: 72 }).code).toBe('SECTOR_TECHNOLOGY');
    expect(place({ name: 'Acme Sector ETF', isIndex: true, indexTracked: 'Proprietary Composite', broadIndex: 'S&P Health Care Select Sector Index' }).code).toBe('SECTOR_HEALTH');
    expect(place({ name: 'Acme Opportunity Fund', narrowIndex: 'S&P North American Technology Sector Index' }).code).toBe('SECTOR_TECHNOLOGY');
  });
  it('places a commodity-producers fund by its commodity word, wherever it stood, with the name\'s words', () => {
    expect(place({ name: 'Acme Gold and Precious Metals Fund', mix: mix({ equityPct: 90, cashPct: 10 }) }).code).toBe('SECTOR_PRECIOUS_METALS');
    expect(place({ name: 'Acme Global Crude Oil Fund', mix: mix({ equityPct: 60, cashPct: 40 }) }).code).toBe('SECTOR_ENERGY');
    expect(place({ name: 'Acme Bitcoin Fund', mix: mix({ equityPct: 80, cashPct: 20 }) }).code).toBe('SECTOR_DIGITAL_ASSETS');
    expect(place({ name: 'Acme Agriculture Fund', mix: mix({ equityPct: 70, cashPct: 30 }) }).code).toBe('SECTOR');
    expect(place({ name: 'Acme Agriculture Fund', mix: mix({ equityPct: 70, cashPct: 30 }), sectorTop: 'Consumer staples', sectorConcentration: 75 }).code).toBe('SECTOR_CONSUMER_STAPLES');
    const d = place({ name: 'Acme Resources Fund', narrowIndex: 'NYSE Arca Gold BUGS Index', mix: mix({ equityPct: 85, cashPct: 15 }) });
    expect(d.code).toBe('SECTOR_PRECIOUS_METALS');
    expect(d.reason).toContain('; sector: precious-metals mining, by "Gold" in its additional index "NYSE Arca Gold BUGS Index"');
    expect(place({ name: 'Acme Gold & Energy Fund', mix: mix({ equityPct: 80, cashPct: 20 }) }).code).toBe('SECTOR');
    expect(place({ name: 'Acme Bitcoin Miners ETF', isIndex: true }).code).toBe('SECTOR_DIGITAL_ASSETS');
    expect(place({ name: 'Acme Copper Miners ETF', isIndex: true }).code).toBe('SECTOR');
    expect(place({ name: 'Acme Global Gold Equity Fund', sectorTop: 'Materials', sectorConcentration: 85 }).code).toBe('SECTOR_PRECIOUS_METALS');
  });
  it('says where each fund went in plain words, with no group code and no decision number', () => {
    const add = (over: Parameters<typeof facts>[0]) => { const d = place(over); return d.reason; };
    expect(add({ name: 'Acme Select Software and IT Services Portfolio' })).toBe('"Software" in the fund\'s name: a sector or industry fund; sector: technology, by "Software" in its name');
    expect(add({ name: 'Acme Sector ETF', isIndex: true, indexTracked: 'PHLX Semiconductor Sector Index' })).toBe('Index fund tracking "PHLX Semiconductor Sector Index"; sector: technology, by "Semiconductor" in its index "PHLX Semiconductor Sector Index"');
    expect(add({ name: 'Acme Gold and Precious Metals Fund', mix: mix({ equityPct: 90, cashPct: 10 }) })).toBe('"Gold" in the fund\'s name, but 90% stocks: a fund of commodity producers (sector); sector: precious-metals mining, by "Precious Metals" in its name');
    expect(add({ name: 'Breakthrough Medicine Fund', sectorTop: 'Health care', sectorConcentration: 82 })).toBe('82% of stock holdings in one sector (Health care); sector: health care, by its holdings: 82% of its stock holdings are health care companies by their SEC industry codes (70% needed)');
    expect(add({ name: 'Acme Natural Resources Fund', sectorTop: 'Energy', sectorConcentration: 81 })).toBe('"Natural Resources" in the fund\'s name: a sector or industry fund; sector: energy: "Natural Resources" in its name, but 81% of its stock holdings are energy companies by their SEC industry codes, so it is ranked with the energy funds');
    expect(add({ name: 'Acme Health Care and Technology Fund', sectorTop: 'Technology', sectorConcentration: 55 })).toBe('"Health Care" in the fund\'s name: a sector or industry fund; no single sector: its name names more than one sector ("Health Care", "Technology"), and its largest sector by holdings, technology, is 55% of its stock holdings (70% needed); ranked with the other sector and specialty funds');
    expect(add({ name: 'Acme Cannabis Fund', sectorTop: 'Energy', sectorConcentration: 69.9 })).toBe('"Cannabis" in the fund\'s name: a sector or industry fund; no single sector: its name names no sector that has a group of its own ("Cannabis"), and its largest sector by holdings, energy, is 69.9% of its stock holdings (70% needed); ranked with the other sector and specialty funds');
    expect(add({ name: 'Acme Cannabis Fund', sectorTop: 'Real estate', sectorConcentration: 75 })).toBe('"Cannabis" in the fund\'s name: a sector or industry fund; no single sector: its name names no sector that has a group of its own ("Cannabis"), and its largest sector by holdings is real estate (75% of its stock holdings), whose funds have a group of their own outside the sector funds; ranked with the other sector and specialty funds');
    expect(add({ name: 'Acme Agriculture Fund', mix: mix({ equityPct: 70, cashPct: 30 }) })).toBe('"Agriculture" in the fund\'s name, but 70% stocks: a fund of commodity producers (sector); no single sector: its name and index name no sector that has a group of its own, and no sector by holdings is known; ranked with the other sector and specialty funds');
    expect(add({ name: 'Acme Semiconductor 1.5X ETF', isIndex: true })).toBe('"Semiconductor" in the fund\'s name: a sector or industry fund; not placed in its sector\'s group: "1.5X" in its name or index reads as a leveraged or inverse fund; ranked with the other sector and specialty funds');
    for (const r of SECTOR_TABLE) {
      const reason = place(r.f).reason;
      expect(reason, r.id).not.toMatch(/\b[A-Z]{2,}_[A-Z0-9_]+\b/);
      if (r.off === 'SECTOR') expect(reason, r.id).not.toMatch(/\bD-\d{3}\b/);
    }
  });
  it('keeps a leveraged or inverse sector fund in the one group', () => {
    for (const name of ['Acme Semiconductor 1.5X ETF', 'Acme Biotechnology -1x Shares', 'Acme Technology UltraSector ProFund', 'Acme Financials Plus ProFund'])
      expect(place({ name, isIndex: true }).code, name).toBe('SECTOR');
    expect(place({ name: 'Acme Sector ETF', isIndex: true, indexTracked: 'Acme Semiconductor 1.5X Daily Index' }).code).toBe('SECTOR');
    expect(place({ name: 'Acme Semiconductor ETF', isIndex: true }).code).toBe('SECTOR_TECHNOLOGY');
  });
  it('keeps the decision free of the ladder\'s own bookkeeping', () => {
    const d = place({ name: 'Acme Software Fund' });
    expect(Object.keys(d).sort()).toEqual(['code', 'reason', 'rule']);
  });
});

describe('around the groups', () => {
  it('measures alpha against MSCI World for every sector group, as for the one group', () => {
    for (const c of ['SECTOR', ...NEW]) expect(C.alphaBenchmarkCode(c, 'equity'), c).toBe('WORLD_DEVELOPED');
  });
  it('does not widen a list or a saved screen naming the one group: it stays that one group', () => {
    expect(C.groupListed(['SECTOR'], 'SECTOR_ENERGY')).toBe(false);
    expect(C.groupListed(['SECTOR'], 'SECTOR')).toBe(true);
    expect(C.expandGroupCodes(['SECTOR'])).toEqual(['SECTOR']);
    expect(defaultSettings().scoring.compositionGroups.some((c) => C.isSectorGroup(c))).toBe(false);
  });
  it('the index-limit and composition helpers read a new sector group as the one group', () => {
    for (const c of NEW) {
      expect(indexLimitKindOfGroup(c), c).toBe(indexLimitKindOfGroup('SECTOR'));
      expect(indexKindOfGroup('equity', c), c).toBe(indexKindOfGroup('equity', 'SECTOR'));
      const p = { equityPct: 97, bondPct: 0, cashPct: 3, foreignPct: 40, emergingPct: 0 };
      expect(outsideAssetClassPct('equity', c, p), c).toBe(outsideAssetClassPct('equity', 'SECTOR', p));
    }
  });
  it('a new sector group is off until the run that puts a fund in it; the one group stays on', () => {
    for (const c of NEW) {
      expect(C.groupActive(c, false, false, 'save'), c).toBe(false);
      expect(C.groupActive(c, false, true, 'run'), c).toBe(true);
    }
    expect(C.groupActive('SECTOR', true, false, 'run')).toBe(true);
    for (const c of NEW) {
      expect(C.groupActive(c, true, false, 'run'), c).toBe(false);
      expect(C.groupActive(c, true, false, 'save'), c).toBe(true);
      expect(C.groupActive(c, true, true, 'run'), c).toBe(true);
    }
    expect(C.suggestionInEffect('SECTOR_DIGITAL_ASSETS', new Set(['SECTOR']))).toBe('SECTOR');
  });
  it('offers the one group on the hand-entry form for a sector group that is off', () => {
    expect(C.suggestionInEffect('SECTOR_TECHNOLOGY', new Set(['SECTOR']))).toBe('SECTOR');
    expect(C.suggestionInEffect('SECTOR_TECHNOLOGY', new Set(['SECTOR', 'SECTOR_TECHNOLOGY']))).toBe('SECTOR_TECHNOLOGY');
    expect(C.suggestionInEffect('SECTOR', new Set(['SECTOR']))).toBe('SECTOR');
  });
});

describe('the merging of thin sector groups', () => {
  const rows = (code: string, n: number, counted = true, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `${code}-${from + i}`, code, counted }));
  it('sends a new group under five counted funds to the one group, which then stands with what it received', () => {
    const r = C.finalPlacements([...rows('SECTOR_ENERGY_LP', 4), ...rows('SECTOR', 2), ...rows('SECTOR_TECHNOLOGY', 5), ...rows('US_LARGE_BLEND', 20)], 5);
    expect(r.final.get('SECTOR_ENERGY_LP-0')).toBe('SECTOR');
    expect(r.final.get('SECTOR-0')).toBe('SECTOR');
    expect(r.final.get('SECTOR_TECHNOLOGY-0')).toBe('SECTOR_TECHNOLOGY');
    expect(r.merged.SECTOR_ENERGY_LP).toBe('SECTOR');
    expect(r.merged.SECTOR).toBeUndefined();
  });
  it('sends a new group with funds but no counted fund to the one group', () => {
    const r = C.finalPlacements([...rows('SECTOR_DIGITAL_ASSETS', 3, false), ...rows('SECTOR', 6)], 5);
    expect(r.final.get('SECTOR_DIGITAL_ASSETS-0')).toBe('SECTOR');
  });
  it('keeps the usual rule for the one group: with funds but no counted fund it is not merged away', () => {
    const r = C.finalPlacements([...rows('SECTOR', 3, false), ...rows('US_LARGE_BLEND', 20)], 5);
    expect(r.final.get('SECTOR-0')).toBe('SECTOR');
    expect(r.merged.SECTOR).toBeUndefined();
  });
  it('still merges a thin real estate group into the one group, counted with what the one group received', () => {
    const r = C.finalPlacements([...rows('REAL_ESTATE', 2), ...rows('SECTOR_UTILITIES', 3), ...rows('SECTOR', 2), ...rows('US_LARGE_BLEND', 20)], 5);
    expect(r.final.get('SECTOR_UTILITIES-0')).toBe('SECTOR');
    expect(r.final.get('REAL_ESTATE-0')).toBe('SECTOR');
    expect(r.final.get('SECTOR-0')).toBe('SECTOR');
  });
  it('when the one group is thin itself, it and what it received merge into U.S. large blend, as without the rule', () => {
    const r = C.finalPlacements([...rows('SECTOR_UTILITIES', 2), ...rows('SECTOR', 1), ...rows('US_LARGE_BLEND', 20)], 5);
    expect(r.final.get('SECTOR_UTILITIES-0')).toBe('US_LARGE_BLEND');
    expect(r.final.get('SECTOR-0')).toBe('US_LARGE_BLEND');
    expect(r.merged).toMatchObject({ SECTOR_UTILITIES: 'SECTOR', SECTOR: 'US_LARGE_BLEND' });
  });
  it('leaves the municipal steps as they were', () => {
    const r = C.finalPlacements([...rows('BOND_MUNI_OH', 3), ...rows('BOND_MUNI_STATE_INTERMEDIATE', 6), ...rows('SECTOR_HEALTH', 6)], 5);
    expect(r.final.get('BOND_MUNI_OH-0')).toBe('BOND_MUNI_STATE_INTERMEDIATE');
    expect(r.final.get('SECTOR_HEALTH-0')).toBe('SECTOR_HEALTH');
  });
});

