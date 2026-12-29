import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { assignPeerGroups } from '../src/ingest/universe.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { JobContext } from '../src/jobs/types.js';

type Call = { sql: string; params: unknown[] };

const fundRow = (id: string, name: string) => ({
  series_id: id, current_group: 'SECTOR', name, is_target_date: false, is_index: false, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 97, bond_pct: 0, cash_pct: 3, other_pct: 0, fund_of_funds_pct: 0, us_pct: 98, foreign_pct: 2, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: null, tips_pct: null, high_yield_hint: false, avg_years_to_maturity: null, size_percentile: 20, style_score: 0,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: null, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 60,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: null, corp_pct: null, plus_sector_pct: null,
});
const some = (n: number, prefix: string, name: string) => Array.from({ length: n }, (_, i) => fundRow(`${prefix}_${i}`, `${name} ${i} (made up)`));
type Pin = { series_id: string; group_code: string; reason: string };

async function run(funds: ReturnType<typeof fundRow>[], pins: Pin[]) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) return { rows: funds, rowCount: funds.length };
      if (/FROM peer_overrides o WHERE o\.active/.test(t)) return { rows: pins, rowCount: pins.length };
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 78 }], rowCount: 1 };
      if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const settings = defaultSettings();
  const ctx = { db, settings: { ...settings, peers: { ...settings.peers, sizeScale: 'fixed' as const } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  await assignPeerGroups(ctx, '2026-11-28');
  const a = calls.find((c) => /INSERT INTO peer_assignments/.test(c.sql))!;
  const ids = a.params[1] as string[]; const groups = a.params[3] as string[]; const rules = a.params[5] as string[]; const reasons = a.params[6] as string[];
  const of = (id: string) => { const i = ids.indexOf(id); return { group: groups[i], rule: rules[i], reason: reasons[i] }; };
  const summary = calls.find((c) => /UPDATE peer_runs SET finished_at = now\(\), summary/.test(c.sql))!;
  return { logs, of, summary: JSON.parse(String(summary.params[1])) };
}

describe('the sector split through the universe run', () => {
  it('places, merges, keeps an override, logs it with the group after the merging and records the sector groups', async () => {
    const r = await run([
      ...some(5, 'S_SEC_TECH', 'Acme Software Fund'), ...some(2, 'S_SEC_MLP', 'Acme MLP Fund'), ...some(3, 'S_SEC_CANN', 'Acme Cannabis Fund'),
      fundRow('S_SEC_OVR', 'Acme Global Technology Fund (made up)'), fundRow('S_SEC_OVR_MLP', 'Acme MLP Income Fund (made up)'),
    ], [{ series_id: 'S_SEC_OVR', group_code: 'SECTOR', reason: 'pinned by hand (made up)' }, { series_id: 'S_SEC_OVR_MLP', group_code: 'SECTOR', reason: 'pinned by hand (made up)' }]);
    for (let i = 0; i < 5; i++) expect(r.of(`S_SEC_TECH_${i}`).group).toBe('SECTOR_TECHNOLOGY');
    expect(r.of('S_SEC_MLP_0').group).toBe('SECTOR');
    expect(r.of('S_SEC_MLP_0').reason).toBe('"MLP" in the fund\'s name: a sector or industry fund; sector: energy limited partnerships, by "MLP" in its name; ranked with the sector and specialty funds because its own group, "Sector stocks, energy limited partnerships", has fewer than 5 funds with 36 months of history');
    expect(r.of('S_SEC_CANN_0').group).toBe('SECTOR');
    expect(r.of('S_SEC_OVR')).toMatchObject({ group: 'SECTOR', rule: 'override' });
    expect(r.logs).toContain('2 overrides name "Sector and specialty stocks": each fund stays there, as the override says; after this run\'s merging the sector rules would place: S_SEC_OVR in "Sector stocks, technology", S_SEC_OVR_MLP in "Sector and specialty stocks"');
    expect(r.summary.sector_groups).toEqual({ SECTOR: 7, SECTOR_TECHNOLOGY: 5 });
    expect(r.logs).toContain('sector groups (funds placed): SECTOR 7, SECTOR_TECHNOLOGY 5');
  });
  it('counts a fund pinned to a new sector group towards that group\'s five', async () => {
    const r = await run([...some(4, 'S_SEC_MLP', 'Acme MLP Fund'), fundRow('S_SEC_PIN', 'Acme Cannabis Fund (made up)'), ...some(5, 'S_SEC_CANN', 'Acme Cannabis Fund')],
      [{ series_id: 'S_SEC_PIN', group_code: 'SECTOR_ENERGY_LP', reason: 'pinned by hand (made up)' }]);
    expect(r.of('S_SEC_MLP_0').group).toBe('SECTOR_ENERGY_LP');
    expect(r.of('S_SEC_PIN')).toMatchObject({ group: 'SECTOR_ENERGY_LP', rule: 'override' });
    expect(r.logs.some((l) => l.includes('holds no other fund'))).toBe(false);
  });
  it('names a fund pinned to a new sector group that this run merges away, and lets it follow its group', async () => {
    const r = await run([...some(2, 'S_SEC_MLP', 'Acme MLP Fund'), fundRow('S_SEC_PIN', 'Acme Cannabis Fund (made up)'), ...some(5, 'S_SEC_CANN', 'Acme Cannabis Fund')],
      [{ series_id: 'S_SEC_PIN', group_code: 'SECTOR_ENERGY_LP', reason: 'pinned by hand (made up)' }]);
    expect(r.of('S_SEC_MLP_0').group).toBe('SECTOR');
    expect(r.of('S_SEC_PIN')).toMatchObject({ group: 'SECTOR', rule: 'override', reason: 'Override: pinned by hand (made up); its group "Sector stocks, energy limited partnerships" has fewer than 5 funds with 36 months of history, so the fund follows it into "Sector and specialty stocks"' });
    expect(r.logs).toContain('1 override pins a fund to a group that has too few funds after this run\'s merging; each fund follows its group: S_SEC_PIN from "Sector stocks, energy limited partnerships" into "Sector and specialty stocks"');
  });
});
