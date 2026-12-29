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
  muni_pct: 0, tips_pct: 0, high_yield_hint: false, avg_years_to_maturity: null, size_percentile: null, style_score: null,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: 0, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 300,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: null, corp_pct: null, plus_sector_pct: null,
  duration_from_filing_years: null, floating_pct: null, foreign_pct_by_currency: null, rate_deriv_count: 0,
  us_equity_pct: null, foreign_equity_pct: null, full_mix: null, option_reading: null, ...o,
});
const five = (prefix: string, name: string, o: Row, same = false) => Array.from({ length: 5 }, (_, i) => row(`${prefix}_${i}`, same ? name : `${name} ${i} (made up)`, o));
const FULL = { equityPct: 58, bondPct: 38, cashPct: 4, otherPct: 0, usPct: 80, foreignPct: 20, emergingPct: 2, foreignPctByCurrency: 20, usEquityPct: 46, foreignEquityPct: 12, lookThroughPct: 98, altFundsPct: 0, leiPct: 30, mmfPct: 0 };
const FUNDS = [
  ...five('S_LT', 'Acme Moderate Portfolio', { equity_pct: 30, bond_pct: 0, cash_pct: 2, fund_of_funds_pct: 98, full_mix: FULL }),
  ...five('S_MA', 'Acme Aggressive Allocation Fund', { equity_pct: 91, bond_pct: 5, cash_pct: 4 }),
  row('S_TD_30', 'Acme Lifetime 2030 Fund', { is_target_date: true, equity_pct: 50, bond_pct: 45, cash_pct: 5 }),
  row('S_TD_40', 'Acme Lifetime 2040 Fund', { is_target_date: true, equity_pct: 70, bond_pct: 25, cash_pct: 5 }),
  row('S_TD_50', 'Acme Lifetime 2050 Fund', { is_target_date: true, equity_pct: 85, bond_pct: 10, cash_pct: 5 }),
  ...five('S_TD70', 'Acme Lifetime 2070 Fund', { is_target_date: null, equity_pct: 92, bond_pct: 3, cash_pct: 5, us_pct: 58, foreign_pct: 42 }, true),
  ...five('S_OPT', 'Acme Equity Income Fund', { option_reading: { writtenCalls: 40, purchasedPuts: 0, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 96, unplainOptions: 0 } }),
  ...five('S_NTB', 'Acme Absolute Return Bond Fund', { equity_pct: 0, bond_pct: 96, cash_pct: 4 }),
  ...five('S_LEV', 'ULTRABULL PROFUND', { equity_pct: 80, cash_pct: 20 }),
  ...five('S_RG', 'Acme Diversified Stock Fund', { us_pct: 72, foreign_pct: 28, us_equity_pct: 68, foreign_equity_pct: 27 }),
  ...five('S_TC', 'Acme Opportunity Fund', { sector_top: 'Technology', sector_top_pct: 67, size_percentile: 20, style_score: 0.5 }),
  ...five('S_TIPS', 'Acme Real Return Fund', { equity_pct: 0, bond_pct: 92, cash_pct: 8, tips_pct: 80, commodity_deriv_count: 12 }),
];
const BARE = FUNDS.map((f) => ({ ...f, us_equity_pct: null, foreign_equity_pct: null, full_mix: null, option_reading: null }));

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
  return { logs, of, calls, all: ids.map((id, i) => [id, groups[i], reasons[i]]) };
}

describe('through the universe run', () => {
  it('every new setting off: each fund as without the rule, with its reason, whatever the new readings on file say', async () => {
    const r = await run({});
    const bare = await run({}, BARE);
    expect(r.all).toEqual(bare.all);
    expect(r.logs).toEqual(bare.logs);
    expect(r.of('S_LT_0').group).toBe('OTHER');
    expect(r.of('S_MA_0').group).toBe('US_LARGE_BLEND');
    expect(r.of('S_TD70_0').group).toBe('GLOBAL');
    expect(r.of('S_OPT_0').group).toBe('US_LARGE_BLEND');
    expect(r.of('S_NTB_0').group).toBe('ALTERNATIVES');
    expect(r.of('S_LEV_0').group).toBe('US_LARGE_BLEND');
    expect(r.of('S_RG_0').group).toBe('US_LARGE_BLEND');
    expect(r.of('S_TC_0').group).toBe('US_LARGE_GROWTH');
    expect(r.of('S_TIPS_0').group).toBe('COMMODITIES');
  });
  it('each part on alone moves its own funds and no other', async () => {
    const off = await run({});
    const moved = (r: Awaited<ReturnType<typeof run>>) => [...new Set(r.all.filter(([id, g]) => off.of(id as string).group !== g).map(([id]) => String(id).replace(/_\d+$/, '')))];
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [{ lookThroughComplete: true }, 'S_LT', 'ALLOC_BALANCED'],
      [{ allocationMultiAssetBand: true }, 'S_MA', 'ALLOC_AGGRESSIVE'],
      [{ targetDateSeriesByName: true }, 'S_TD70', 'TDF_2070'],
      [{ alternativesBoundary: true }, 'S_NTB', 'BOND_MULTISECTOR'],
      [{ leveragedToAlternatives: true }, 'S_LEV', 'ALTERNATIVES'],
      [{ tipsBeforeCommodityFutures: true }, 'S_TIPS', 'BOND_TIPS'],
      [{ publishedRegionLines: true }, 'S_RG', 'GLOBAL'],
    ];
    for (const [peers, kind, group] of cases) {
      const r = await run(peers);
      expect({ peers, moved: moved(r) }).toEqual({ peers, moved: [kind] });
      expect(r.of(`${kind}_0`).group).toBe(group);
    }
    expect(moved(await run({ technologySectorLine: true, technologySectorMinPct: 65 }))).toEqual([]);
  });
  it('the option rule only with the alternatives split on as well', async () => {
    const off = await run({ alternativesSplit: true });
    const r = await run({ alternativesSplit: true, optionFundsByHoldings: true });
    expect(off.of('S_OPT_0').group).toBe('US_LARGE_BLEND');
    expect(r.of('S_OPT_0').group).toBe('ALT_DERIVATIVE_INCOME');
    expect((await run({ optionFundsByHoldings: true })).of('S_OPT_0').group).toBe('US_LARGE_BLEND');
  });
});
