import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { pinnedDecision, resolveOverride } from '../src/engine/classify.js';
import { assignPeerGroups, pinMovedWhy } from '../src/ingest/universe.js';
import { applyPeerRunIn } from '../src/peers/in-effect.js';
import { manualGroupKept } from '../src/manual/manual-funds.js';
import type { JobContext } from '../src/jobs/types.js';

const peers = defaultSettings().peers;
const facts = (name: string, o: Record<string, unknown> = {}) => ({ name, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, highYieldHint: false, muniPct: null, tipsPct: null, sectorConcentration: null, sectorTop: null, ...o }) as never;
const NAT_LONG = { code: 'BOND_MUNI_NATIONAL_LONG', rule: 'holdings' as const, reason: 'municipal bonds by its holdings (made up)', range: 'LONG' as const };

describe('the decision a fund pinned to a new municipal group goes into the merging with', () => {
  it('a pin to a named-state group of one maturity: in that group, with the group\'s own maturity', () => {
    expect(pinnedDecision('BOND_MUNI_CA_LONG', {}, NAT_LONG, facts('Acme Municipal Bond Fund (made up)', { avgYearsToMaturity: 14 }), peers)).toMatchObject({ code: 'BOND_MUNI_CA_LONG', range: 'LONG' });
    const natInt = { ...NAT_LONG, code: 'BOND_MUNI_NATIONAL_INTERMEDIATE', range: 'INTERMEDIATE' as const };
    expect(pinnedDecision('BOND_MUNI_CA_LONG', {}, natInt, facts('Acme Municipal Bond Fund (made up)', { avgYearsToMaturity: 8 }), peers)).toMatchObject({ code: 'BOND_MUNI_CA_LONG', range: 'LONG' });
    expect(pinnedDecision('BOND_MUNI_NATIONAL_SHORT', {}, NAT_LONG, facts('x'), peers)).toMatchObject({ code: 'BOND_MUNI_NATIONAL_SHORT', range: 'SHORT' });
  });
  it('a pin to the high-yield group: the group its own state and maturity give it, where that group\'s funds go when it is thin', () => {
    expect(pinnedDecision('BOND_MUNI_HIGH_YIELD', {}, NAT_LONG, facts('Acme Municipal Bond Fund (made up)'), peers)).toMatchObject({ code: 'BOND_MUNI_HIGH_YIELD', fallback: 'BOND_MUNI_NATIONAL_LONG', range: 'LONG' });
    const hy = { code: 'BOND_MUNI_HIGH_YIELD', rule: 'holdings' as const, reason: 'r', fallback: 'BOND_MUNI_NY_INTERMEDIATE', range: 'INTERMEDIATE' as const };
    expect(pinnedDecision('BOND_MUNI_HIGH_YIELD', {}, hy, facts('x'), peers)).toMatchObject({ code: 'BOND_MUNI_HIGH_YIELD', fallback: 'BOND_MUNI_NY_INTERMEDIATE', range: 'INTERMEDIATE' });
  });
  it('a pin to a state group of every maturity: the fund\'s own maturity', () => {
    expect(pinnedDecision('BOND_MUNI_OH', {}, NAT_LONG, facts('Acme Municipal Bond Fund (made up)'), peers)).toMatchObject({ code: 'BOND_MUNI_OH', range: 'LONG' });
  });
  it('the one broad municipal group keeps its own path (no decision here)', () => {
    expect(pinnedDecision('BOND_MUNI', {}, NAT_LONG, facts('x'), peers)).toBeNull();
  });
  it('the pin then takes the group the merging gave: its own when it stands, the one it went into when it did not', () => {
    expect(resolveOverride('BOND_MUNI_CA_LONG', 'BOND_MUNI_NATIONAL_LONG', () => 'X')).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(resolveOverride('BOND_MUNI_HIGH_YIELD', 'BOND_MUNI_NATIONAL_LONG', () => 'X')).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(resolveOverride('BOND_MUNI_OH', 'BOND_MUNI_STATE_LONG', () => 'X')).toBe('BOND_MUNI_STATE_LONG');
    expect(resolveOverride('BOND_MUNI_CA_LONG', 'BOND_MUNI_CA_LONG', () => 'X')).toBe('BOND_MUNI_CA_LONG');
    expect(resolveOverride('BOND_MUNI', 'US_LARGE_BLEND', () => 'BOND_MUNI_NATIONAL_SHORT')).toBe('BOND_MUNI_NATIONAL_SHORT');
    expect(resolveOverride('BOND_CORE', 'BOND_MUNI_NATIONAL_LONG', () => 'X')).toBe('BOND_CORE');
  });
});

describe('the reason the fund carries (printed on the fund sheet)', () => {
  it('a group of one maturity: it follows its group (the sentence of the sector and alternatives pins)', () => {
    expect(pinMovedWhy('BOND_MUNI_CA_LONG', 'BOND_MUNI_NATIONAL_LONG', 5, 36)).toBe('; its group "Municipal bonds, California, long-term" has fewer than 5 funds with 36 months of history, so the fund follows it into "Municipal bonds, national, long-term"');
  });
  it('the high-yield group and a state group of every maturity, whose funds go each its own way: said so', () => {
    expect(pinMovedWhy('BOND_MUNI_HIGH_YIELD', 'BOND_MUNI_CA_LONG', 5, 36)).toBe('; its group "Municipal bonds, high yield" has fewer than 5 funds with 36 months of history, so the fund is placed as that group\'s funds are, each by its own state and maturity: "Municipal bonds, California, long-term"');
    expect(pinMovedWhy('BOND_MUNI_OH', 'BOND_MUNI_STATE_LONG', 5, 36)).toBe('; its group "Municipal bonds, Ohio" has fewer than 5 funds with 36 months of history, so the fund is placed as that group\'s funds are, each by its own maturity: "Municipal bonds, single state, long-term"');
  });
});

const muniRow = (id: string, name: string, group: string, years = 14) => ({
  series_id: id, current_group: group, name, is_target_date: false, is_index: false, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 0, bond_pct: 97, cash_pct: 3, other_pct: 0, fund_of_funds_pct: 0, us_pct: 100, foreign_pct: 0, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: 96, tips_pct: 0, high_yield_hint: false, avg_years_to_maturity: years, size_percentile: null, style_score: null,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: 0, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 300,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: 0, corp_pct: 0, plus_sector_pct: 0,
});
const nationals = Array.from({ length: 6 }, (_, i) => muniRow(`S_NAT_${i}`, `Acme Municipal Bond Fund ${i} (made up)`, 'BOND_MUNI_NATIONAL_LONG'));
type Pin = { series_id: string; group_code: string; reason: string };

async function universe(funds: ReturnType<typeof muniRow>[], pins: Pin[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) return { rows: funds, rowCount: funds.length };
      if (/FROM peer_overrides o WHERE o\.active/.test(t) || /FROM peer_overrides WHERE active/.test(t)) return { rows: pins, rowCount: pins.length };
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 81 }], rowCount: 1 };
      if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const settings = defaultSettings();
  const ctx = { db, settings: { ...settings, peers: { ...settings.peers, sizeScale: 'fixed' as const } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  await assignPeerGroups(ctx, '2026-12-02');
  const a = calls.find((c) => /INSERT INTO peer_assignments/.test(c.sql))!;
  const ids = a.params[1] as string[]; const groups = a.params[3] as string[]; const reasons = a.params[6] as string[]; const overrides = a.params[7] as boolean[];
  const of = (id: string) => { const i = ids.indexOf(id); return { group: groups[i], reason: reasons[i], override: overrides[i] }; };
  return { logs, of };
}

describe('municipal pins through the universe run', () => {
  const pinned = (group: string) => muniRow('S_PIN', 'Acme Municipal Bond Fund P (made up)', group);
  it('a fund pinned to a California long-term group too small to stand follows it, through the single-state group, into the national long-term group', async () => {
    const r = await universe([...nationals, pinned('BOND_MUNI_CA_LONG')], [{ series_id: 'S_PIN', group_code: 'BOND_MUNI_CA_LONG', reason: 'by hand (made up)' }]);
    expect(r.of('S_PIN')).toEqual({ group: 'BOND_MUNI_NATIONAL_LONG', override: true, reason: 'Override: by hand (made up); its group "Municipal bonds, California, long-term" has fewer than 5 funds with 36 months of history, so the fund follows it into "Municipal bonds, national, long-term"' });
    expect(r.logs).toContain('1 override pins a fund to a group that has too few funds after this run\'s merging; each fund follows its group: S_PIN from "Municipal bonds, California, long-term" into "Municipal bonds, national, long-term"');
  });
  it('the pinned fund counts towards its group\'s five, as a sector pin does: four California funds and the pin stand together', async () => {
    const ca = Array.from({ length: 4 }, (_, i) => muniRow(`S_CA_${i}`, `Acme California Municipal Bond Fund ${i} (made up)`, 'BOND_MUNI_CA_LONG'));
    const r = await universe([...nationals, ...ca, pinned('BOND_MUNI_CA_LONG')], [{ series_id: 'S_PIN', group_code: 'BOND_MUNI_CA_LONG', reason: 'by hand (made up)' }]);
    expect(r.of('S_PIN')).toEqual({ group: 'BOND_MUNI_CA_LONG', override: true, reason: 'Override: by hand (made up)' });
    for (const c of ca) expect(r.of(c.series_id).group).toBe('BOND_MUNI_CA_LONG');
  });
  it('a fund pinned to a thin high-yield group goes where that group\'s funds go, by its own state and maturity', async () => {
    const r = await universe([...nationals, pinned('BOND_MUNI_HIGH_YIELD')], [{ series_id: 'S_PIN', group_code: 'BOND_MUNI_HIGH_YIELD', reason: 'by hand (made up)' }]);
    expect(r.of('S_PIN')).toEqual({ group: 'BOND_MUNI_NATIONAL_LONG', override: true, reason: 'Override: by hand (made up); its group "Municipal bonds, high yield" has fewer than 5 funds with 36 months of history, so the fund is placed as that group\'s funds are, each by its own state and maturity: "Municipal bonds, national, long-term"' });
  });
  it('a fund pinned to a thin state group of every maturity goes by its own maturity', async () => {
    const r = await universe([...nationals, pinned('BOND_MUNI_OH')], [{ series_id: 'S_PIN', group_code: 'BOND_MUNI_OH', reason: 'by hand (made up)' }]);
    expect(r.of('S_PIN')).toEqual({ group: 'BOND_MUNI_NATIONAL_LONG', override: true, reason: 'Override: by hand (made up); its group "Municipal bonds, Ohio" has fewer than 5 funds with 36 months of history, so the fund is placed as that group\'s funds are, each by its own maturity: "Municipal bonds, national, long-term"' });
  });
  it('a pin to a group that stands keeps the fund there', async () => {
    const r = await universe([...nationals, pinned('BOND_MUNI_NATIONAL_LONG')], [{ series_id: 'S_PIN', group_code: 'BOND_MUNI_NATIONAL_LONG', reason: 'by hand (made up)' }]);
    expect(r.of('S_PIN')).toEqual({ group: 'BOND_MUNI_NATIONAL_LONG', override: true, reason: 'Override: by hand (made up)' });
    expect(r.logs.some((l) => l.includes('each fund follows its group'))).toBe(false);
  });
});

const pinPattern = (sql: string): RegExp => new RegExp(/o\.group_code ~ '([^']+)'/.exec(sql)![1]!);
const COUNTED = ['SECTOR_HEALTH', 'ALT_MACRO', 'BOND_MUNI_CA_LONG', 'BOND_MUNI_HIGH_YIELD', 'BOND_MUNI_OH', 'BOND_MUNI_NATIONAL_SHORT'];
const NOT_COUNTED = ['BOND_MUNI', 'BOND_CORE', 'US_LARGE_BLEND', 'BOND_HIGH_YIELD'];

describe('municipal pins when the run takes effect', () => {
  it('the finish of a run does not put back a municipal pin the run placed as it stands now: the fund stays where its group went', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const tx = { query: async (sql: string, params: unknown[] = []) => { calls.push({ sql, params }); const t = sql.trim(); if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 1 }], rowCount: 1 }; if (/^SELECT COUNT/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 }; return { rows: [], rowCount: 0 }; } };
    await applyPeerRunIn(tx as never, 91);
    const u = calls.find((c) => /^UPDATE funds f SET peer_group_code = o\.group_code/.test(c.sql.trim()))!;
    expect(u.sql).toContain("AND a.is_override AND o.created_at <= COALESCE((r.summary->>'pins_read_at')::timestamptz, r.started_at) AND (o.group_code IN ('SECTOR', 'ALTERNATIVES', 'PREFERRED', 'ALLOC_TACTICAL') OR o.group_code ~ '^(SECTOR|ALT|BOND_MUNI)_'))");
    const p = pinPattern(u.sql);
    for (const c of COUNTED) expect(p.test(c), c).toBe(true);
    for (const c of NOT_COUNTED) expect(p.test(c), c).toBe(false);
    expect(u.params).toEqual([['BOND_MUNI'], 91]);
  });
  it('a later save of a hand-entered fund stored in a municipal group that merged away keeps it where its group went', () => {
    expect(manualGroupKept('BOND_MUNI_CA_LONG', 'BOND_MUNI_CA_LONG', 'BOND_MUNI_NATIONAL_LONG')).toBe('BOND_MUNI_NATIONAL_LONG');
    expect(manualGroupKept('BOND_MUNI_HIGH_YIELD', 'BOND_MUNI_HIGH_YIELD', 'BOND_MUNI_CA_LONG')).toBe('BOND_MUNI_CA_LONG');
    expect(manualGroupKept('BOND_MUNI_NY_LONG', 'BOND_MUNI_CA_LONG', 'BOND_MUNI_NATIONAL_LONG')).toBe('BOND_MUNI_NY_LONG');
    expect(manualGroupKept('BOND_MUNI', 'BOND_MUNI', 'BOND_MUNI_NATIONAL_LONG')).toBe('BOND_MUNI');
    expect(manualGroupKept('BOND_MUNI_CA_LONG', 'BOND_MUNI_CA_LONG', 'BOND_CORE')).toBe('BOND_MUNI_CA_LONG');
  });
});
