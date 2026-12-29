import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { assignPeerGroups } from '../src/ingest/universe.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { JobContext } from '../src/jobs/types.js';

type Call = { sql: string; params: unknown[] };
type Row = Record<string, unknown>;
const row = (id: string, name: string, o: Row): Row => ({
  series_id: id, current_group: null, name, is_target_date: false, is_index: false, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 95, bond_pct: 0, cash_pct: 5, other_pct: 0, fund_of_funds_pct: 0, us_pct: 100, foreign_pct: 0, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: 0, tips_pct: 0, high_yield_hint: false, avg_years_to_maturity: null, size_percentile: 30, style_score: 0,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: 0, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 300,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: null, corp_pct: null, plus_sector_pct: null,
  duration_from_filing_years: null, floating_pct: null, foreign_pct_by_currency: null, rate_deriv_count: 0,
  us_equity_pct: 95, foreign_equity_pct: 0, full_mix: null, option_reading: null,
  long_value: 1000, lending_collateral: null, us_index_equity_pct: 0, us_index_emerging_pct: 0, equity_share_3y_xc: null, ...o,
});
const five = (prefix: string, name: string, o: Row) => Array.from({ length: 5 }, (_, i) => row(`${prefix}_${i}`, `${name} ${i} (made up)`, o));
const FUNDS = [
  ...five('S_LEND', 'Acme Allocation Fund', { equity_pct: 45, bond_pct: 40, cash_pct: 15, us_pct: 100, us_equity_pct: 45, lending_collateral: { read: true, v: 100, cashV: 100 } }),
  ...five('S_IX', 'Acme Diversified Stock Fund', { equity_pct: 98, cash_pct: 2, us_pct: 66, foreign_pct: 34, us_equity_pct: 64.68, foreign_equity_pct: 33.32, us_index_equity_pct: 6 }),
  ...five('S_UNREAD', 'Acme Balanced Fund', { equity_pct: 45, bond_pct: 40, cash_pct: 15, us_equity_pct: 45, lending_collateral: { read: false } }),
  ...five('S_PLAIN', 'Acme Stock Fund', {}),
];
const BARE = FUNDS.map((f) => ({ ...f, lending_collateral: null, us_index_equity_pct: null, us_index_emerging_pct: null, equity_share_3y_xc: null }));

async function run(peers: Record<string, unknown>, funds: Row[] = FUNDS) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) return { rows: funds, rowCount: funds.length };
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 82 }], rowCount: 1 };
      if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const settings = defaultSettings();
  const ctx = { db, settings: { ...settings, peers: { ...settings.peers, sizeScale: 'fixed' as const, ...peers } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  await assignPeerGroups(ctx, '2026-12-01');
  const a = calls.find((c) => /INSERT INTO peer_assignments/.test(c.sql))!;
  const ids = a.params[1] as string[]; const groups = a.params[3] as string[]; const reasons = a.params[6] as string[];
  const of = (id: string) => { const i = ids.indexOf(id); return { group: groups[i], reason: reasons[i] }; };
  const runSettings = JSON.parse(String(calls.find((c) => /INSERT INTO peer_runs/.test(c.sql))!.params[1]));
  return { logs, of, calls, runSettings, all: ids.map((id, i) => [id, groups[i], reasons[i]]) };
}

describe('through the universe run', () => {
  it('both settings off: each fund as without the rule, with its reason and the run\'s log, whatever the readings on file say', async () => {
    const r = await run({});
    const bare = await run({}, BARE);
    expect(r.all).toEqual(bare.all);
    expect(r.logs).toEqual(bare.logs);
    expect(r.of('S_LEND_0').group).toBe('ALLOC_MODERATE');
    expect(r.of('S_IX_0').group).toBe('GLOBAL');
    expect(r.logs.some((l) => /^composition rules on for this run/.test(l))).toBe(false);
    expect(r.runSettings).toMatchObject({ lendingCollateralLeftOut: false, usByIndexFunds: false });
  });
  it('each rule on alone moves its own funds and no other, says so in the reason and the log, and the run keeps the setting', async () => {
    const off = await run({});
    const moved = (r: Awaited<ReturnType<typeof run>>) => [...new Set(r.all.filter(([id, g]) => off.of(id as string).group !== g).map(([id]) => String(id).replace(/_\d+$/, '')))];
    const b = await run({ lendingCollateralLeftOut: true });
    expect(moved(b)).toEqual(['S_LEND']);
    expect(b.of('S_LEND_0').group).toBe('ALLOC_BALANCED');
    expect(b.of('S_LEND_0').reason).toMatch(/; securities-lending collateral, 10% of its latest holdings, left out as its filing marks it$/);
    expect(b.of('S_UNREAD_0').reason).toBe(off.of('S_UNREAD_0').reason);
    expect(b.logs.find((l) => /^composition rules on for this run/.test(l))).toBe('composition rules on for this run: securities-lending collateral left out as each filing marks it: 5 funds hold marked collateral; 5 funds\' latest reports were loaded before the lending marks were kept, and 10 funds have no lending reading on file (no holdings report read by the profile build): both placed as before');
    expect(b.runSettings.lendingCollateralLeftOut).toBe(true);
    const a = await run({ usByIndexFunds: true });
    expect(moved(a)).toEqual(['S_IX']);
    expect(a.of('S_IX_0').group).toMatch(/^US_/);
    expect(a.of('S_IX_0').reason).toMatch(/; companies the broad U\.S\. index funds hold that its report files under another country, 6% of its latest holdings, counted as U\.S\. stocks$/);
    expect(a.runSettings.usByIndexFunds).toBe(true);
    expect(moved(await run({ lendingCollateralLeftOut: true, usByIndexFunds: true }))).toEqual(['S_LEND', 'S_IX']);
  });
});
