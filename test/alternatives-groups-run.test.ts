import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { assignPeerGroups } from '../src/ingest/universe.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { JobContext } from '../src/jobs/types.js';

type Call = { sql: string; params: unknown[] };
const fundRow = (id: string, name: string, cash = 3) => ({
  series_id: id, current_group: 'ALTERNATIVES', name, is_target_date: false, is_index: true, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 100 - cash, bond_pct: 0, cash_pct: cash, other_pct: 0, fund_of_funds_pct: 0, us_pct: 98, foreign_pct: 2, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: null, tips_pct: null, high_yield_hint: false, avg_years_to_maturity: null, size_percentile: 20, style_score: 0,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: null, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 60,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: null, corp_pct: null, plus_sector_pct: null,
});
const some = (n: number, prefix: string, name: string) => Array.from({ length: n }, (_, i) => fundRow(`${prefix}_${i}`, `${name} ${i} (made up)`));
const FUNDS = [...some(5, 'S_ALT_BUF', 'Acme U.S. Equity Buffer ETF'), ...some(2, 'S_ALT_MAC', 'Acme Global Macro Fund'), ...some(5, 'S_ALT_ABS', 'Acme Absolute Return Fund')];
type Pin = { series_id: string; group_code: string; reason: string };

async function run(split: boolean, funds = FUNDS, pins: Pin[] = [], inEffect: { muni: boolean; sector: boolean } | null = null) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) return { rows: funds, rowCount: funds.length };
      if (/FROM peer_overrides o WHERE o\.active/.test(t)) return { rows: pins, rowCount: pins.length };
      if (/^SELECT bool_or\(a\.group_code ~ '\^BOND_MUNI_'\) AS muni/.test(t)) return inEffect ? { rows: [inEffect], rowCount: 1 } : { rows: [], rowCount: 0 };
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 79 }], rowCount: 1 };
      if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const settings = defaultSettings();
  const ctx = { db, settings: { ...settings, peers: { ...settings.peers, sizeScale: 'fixed' as const, alternativesSplit: split } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  await assignPeerGroups(ctx, '2026-11-28');
  const seed = calls.find((c) => /INSERT INTO peer_groups/.test(c.sql))!;
  const a = calls.find((c) => /INSERT INTO peer_assignments/.test(c.sql))!;
  const ids = a.params[1] as string[]; const groups = a.params[3] as string[]; const reasons = a.params[6] as string[];
  const of = (id: string) => { const i = ids.indexOf(id); return { group: groups[i], reason: reasons[i] }; };
  return { logs, of, seeded: seed.params[0] as string[], names: seed.params[1] as string[], calls };
}

describe('the alternatives split through the universe run', () => {
  it('with the setting off: no new group row, no new name, every fund as the first rules place it, with their reason, no new statement, no warning', async () => {
    const r = await run(false);
    expect(r.seeded.some((c) => c.startsWith('ALT_'))).toBe(false);
    expect(r.names[r.seeded.indexOf('ALTERNATIVES')]).toBe('Alternatives (options-based, buffer, leveraged, long/short)');
    for (const f of FUNDS) {
      expect(r.of(f.series_id).group, f.series_id).toBe('ALTERNATIVES');
      expect(r.of(f.series_id).reason, f.series_id).toMatch(/: an options-based, buffer, leveraged, inverse or long\/short strategy$/);
    }
    expect(r.calls.some((c) => /bool_or\(a\.group_code/.test(c.sql))).toBe(false);
    expect(r.logs.some((l) => l.includes('alternatives split') || l.includes('alternatives group'))).toBe(false);
  });
  it('with it on: the rows are written, the funds placed and merged', async () => {
    const r = await run(true);
    expect(r.seeded.filter((c) => c.startsWith('ALT_'))).toHaveLength(17);
    expect(r.of('S_ALT_BUF_0').group).toBe('ALT_DEFINED_OUTCOME');
    expect(r.of('S_ALT_MAC_0')).toMatchObject({ group: 'ALTERNATIVES' });
    expect(r.of('S_ALT_MAC_0').reason).toContain('; ranked with the other alternative funds because its own group, "Alternatives, macro strategies", has fewer than 5 funds with 36 months of history');
    expect(r.of('S_ALT_ABS_0').group).toBe('ALTERNATIVES');
  });
  it('counts a pin towards its new group, lets a pin follow its thin group, and logs pins to the one group with where the rules would place them', async () => {
    const funds = [...some(4, 'S_ALT_BUF', 'Acme U.S. Equity Buffer ETF'), fundRow('S_PIN_BUF', 'Acme Absolute Return Fund P (made up)'), fundRow('S_PIN_MAC', 'Acme Absolute Return Fund Q (made up)'), fundRow('S_PIN_ONE', 'Acme Covered Call ETF (made up)'), ...some(5, 'S_ALT_ABS', 'Acme Absolute Return Fund')];
    const pins = [{ series_id: 'S_PIN_BUF', group_code: 'ALT_DEFINED_OUTCOME', reason: 'by hand (made up)' }, { series_id: 'S_PIN_MAC', group_code: 'ALT_MACRO', reason: 'by hand (made up)' }, { series_id: 'S_PIN_ONE', group_code: 'ALTERNATIVES', reason: 'by hand (made up)' }];
    const r = await run(true, funds, pins, { muni: true, sector: true });
    expect(r.of('S_ALT_BUF_0').group).toBe('ALT_DEFINED_OUTCOME');
    expect(r.of('S_PIN_MAC').group).toBe('ALTERNATIVES');
    expect(r.of('S_PIN_MAC').reason).toBe('Override: by hand (made up); its group "Alternatives, macro strategies" has fewer than 5 funds with 36 months of history, so the fund follows it into "Alternatives, other strategies"');
    expect(r.logs).toContain('1 override pins a fund to a group that has too few funds after this run\'s merging; each fund follows its group: S_PIN_MAC from "Alternatives, macro strategies" into "Alternatives (options-based, buffer, leveraged, long/short)"');
    expect(r.logs).toContain('1 override names "Alternatives (options-based, buffer, leveraged, long/short)": each fund stays there, as the override says; after this run\'s merging the rules would place: S_PIN_ONE in "Alternatives (options-based, buffer, leveraged, long/short)"');
  });
});
