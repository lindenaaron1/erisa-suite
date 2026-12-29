import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { assignPeerGroups } from '../src/ingest/universe.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { JobContext } from '../src/jobs/types.js';

type Call = { sql: string; params: unknown[] };
const ANCHORS = [['MUB', 13.6], ['SCMB', 14.0], ['VTEB', 14.4], ['TFI', 15.0], ['FMUN', 15.4], ['BIDAX', 16.4], ['TAXT', 13.4], ['SUB', 3.3], ['SHM', 6.0], ['VTES', 4.3], ['SMB', 7.9], ['TAXS', 3.6], ['LMUB', 20.7], ['PZA', 22.5], ['MLN', 23.4], ['VTEL', 19.7]] as const;

const fundRow = (i: number) => ({
  series_id: `S_MUNI_RUN_${i}`, current_group: 'BOND_MUNI', name: `Example Municipal Bond Fund ${i} (made up)`, is_target_date: false, is_index: false, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 0, bond_pct: 97, cash_pct: 3, other_pct: 0, fund_of_funds_pct: 0, us_pct: 100, foreign_pct: 0, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: 96, tips_pct: 0, high_yield_hint: false, avg_years_to_maturity: 14, size_percentile: null, style_score: null,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: 0, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 300,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: 0, corp_pct: 0, plus_sector_pct: 0,
});

async function run(anchors: ReadonlyArray<readonly [string, number]>) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/FROM share_classes sc JOIN fund_profile p/.test(t)) return { rows: anchors.map(([ticker, years]) => ({ ticker, years, as_of: '2026-09-30', name: `Fund ${ticker} (made up)`, index: null })), rowCount: anchors.length };
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) { const rows = Array.from({ length: 10 }, (_, i) => fundRow(i)); return { rows, rowCount: rows.length }; }
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 77 }], rowCount: 1 };
      if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const settings = defaultSettings();
  const ctx = { db, settings: { ...settings, peers: { ...settings.peers, sizeScale: 'fixed' as const } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  await assignPeerGroups(ctx, '2026-11-28');
  const insertRun = calls.find((c) => /^INSERT INTO peer_runs/.test(c.sql.trim()))!;
  const assignments = calls.find((c) => /INSERT INTO peer_assignments/.test(c.sql))!;
  const summary = calls.find((c) => /UPDATE peer_runs SET finished_at = now\(\), summary/.test(c.sql))!;
  return { calls, logs, stored: JSON.parse(String(insertRun.params[1])), groups: assignments.params[3] as string[], summary: JSON.parse(String(summary.params[1])) };
}

describe('the universe run places with the anchored lines and records them', () => {
  it('places every fund with the lines it anchored, stores them with the run and in its summary, and logs them', async () => {
    const r = await run(ANCHORS);
    expect(new Set(r.groups)).toEqual(new Set(['BOND_MUNI_NATIONAL_INTERMEDIATE']));
    expect(r.stored).toMatchObject({ muniShortMaxYears: 9.8, muniLongMinYears: 18.1 });
    expect(r.summary.muni_lines).toMatchObject({ short_max: 9.8, long_min: 18.1, anchored: true, notes: [] });
    expect(r.summary.muni_lines.readings).toHaveLength(16);
    expect(r.summary.muni_lines.readings[0]).toMatchObject({ ticker: 'MUB', years: 13.6, name: 'Fund MUB (made up)', index: null });
    expect(r.logs.some((l) => l.startsWith('municipal maturity lines anchored on the municipal index funds'))).toBe(true);
  });

  it('with no anchor read and no run in effect with anchored lines, places, stores and logs the settings\' 5 and 12', async () => {
    const r = await run([]);
    expect(new Set(r.groups)).toEqual(new Set(['BOND_MUNI_NATIONAL_LONG']));
    expect(r.stored).toMatchObject({ muniShortMaxYears: 5, muniLongMinYears: 12 });
    expect(r.summary.muni_lines).toMatchObject({ short_max: 5, long_min: 12, anchored: false });
    expect(r.logs.some((l) => l.startsWith('municipal maturity lines') && l.includes("the settings' lines"))).toBe(true);
  });
});
