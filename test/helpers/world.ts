// A small made-up market: two peer groups, funds with six years of returns, a benchmark fund for each group, managers and
// Treasury rates, scored by the program's own scoring run.
import { query } from '../../src/db/pool.js';
import { buildSettings } from '../../src/config/settings.js';
import { addMonths } from '../../src/ingest/tsv.js';
import { lastCompletedQuarterEnd } from '../../src/plans/screen-job.js';
import { ensurePlan } from '../../src/plans/plan.js';
import { scoreMonth } from '../../src/scoring/score-job.js';
import { getPool } from '../../src/db/pool.js';
import type { JobContext } from '../../src/jobs/types.js';

const MONTHS = 72;
/** The month of the newest screening, the newest month with scores. */
export const quarterEnd = lastCompletedQuarterEnd();
export const quarterMonth = `${quarterEnd.slice(0, 7)}-01`;

export interface MadeUpFund { series: string; class: string; ticker: string; name: string; group: string; index?: string; edge: number; expense: number; managerSince: number }

/** Best first. `edge`: what a fund earns more than its benchmark in a month, before the noise of its own. */
export const STOCK_FUNDS: MadeUpFund[] = Array.from({ length: 8 }, (_, i) => ({
  series: `S90000000${i + 1}`, class: `C90000000${i + 1}`, ticker: `CEDA${'ABCDEFGH'[i]}`, name: `Cedar Large Company Fund ${'ABCDEFGH'[i]}`, group: 'US_LARGE_BLEND', edge: 0.004 - i * 0.0012, expense: 0.003 + i * 0.0012, managerSince: i < 6 ? 2012 : new Date().getFullYear(),
}));
export const INDEX_FUND: MadeUpFund = { series: 'S900000011', class: 'C900000011', ticker: 'BIRCH', name: 'Birch 500 Index Fund', group: 'US_LARGE_BLEND', index: 'S&P 500 Index', edge: -0.00001, expense: 0.0002, managerSince: 2010 };
export const BOND_FUNDS: MadeUpFund[] = Array.from({ length: 6 }, (_, i) => ({
  series: `S90000002${i + 1}`, class: `C90000002${i + 1}`, ticker: `MAPL${'ABCDEF'[i]}`, name: `Maple Core Bond Fund ${'ABCDEF'[i]}`, group: 'BOND_CORE', edge: 0.001 - i * 0.0004, expense: 0.002 + i * 0.001, managerSince: 2011,
}));
export const FUNDS = [...STOCK_FUNDS, INDEX_FUND, ...BOND_FUNDS];
const BENCHMARKS = [{ series: 'S900000031', class: 'C900000031', code: 'US_LARGE_BLEND', bond: false }, { series: 'S900000032', class: 'C900000032', code: 'US_AGG_BOND', bond: true }];

const wave = (i: number, seed: number, size: number) => Math.sin(i * 0.9 + seed) * size + Math.cos(i * 0.37 + seed * 2) * size * 0.5;
const stocks = (i: number) => 0.008 + wave(i, 1, 0.03);
const bonds = (i: number) => 0.003 + wave(i, 4, 0.008);

export function worldContext(own: Record<string, unknown> = {}): JobContext {
  return { db: getPool(), settings: buildSettings(own), log: () => undefined, env: {} } as unknown as JobContext;
}

/** Saves the market and scores its newest month. */
export async function madeUpWorld(): Promise<void> {
  await ensurePlan(getPool());
  await query(`INSERT INTO peer_groups (code, name, asset_class, benchmark_code) VALUES ('US_LARGE_BLEND', 'U.S. large company, blend', 'equity', 'US_LARGE_BLEND'), ('BOND_CORE', 'Core bonds', 'fixed_income', 'US_AGG_BOND')
    ON CONFLICT (code) DO UPDATE SET active = true, benchmark_code = EXCLUDED.benchmark_code`);
  const months = Array.from({ length: MONTHS }, (_, i) => addMonths(quarterMonth, i - MONTHS + 1));
  for (const m of months) await query('INSERT INTO tbill_rates (rate_date, bill_4w, bill_13w) VALUES (($1::date + interval \'20 days\')::date, 3, 3) ON CONFLICT DO NOTHING', [m]);
  const save = async (series: string, cls: string, ticker: string, name: string, returns: number[], o: { group: string | null; index: string | null; expense: number; bond: boolean }) => {
    await query(`INSERT INTO funds (series_id, name, adviser_name, is_etf, is_index, is_money_market, is_target_date, index_tracked, peer_group_code, peer_reason, history_months, latest_net_assets, inception_date, first_nport_month)
      VALUES ($1, $2, $3, false, $4, false, false, $5, $6, 'made up', $7, 2000000000, '2010-01-04', $8)`, [series, name, `${name.split(' ')[0]} Advisers`, o.index !== null, o.index, o.group, MONTHS, months[0]]);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker, class_name, inception_date, first_return_month, net_expense_ratio, gross_expense_ratio, is_lowest_cost) VALUES ($1, $2, $3, 'Class I', '2010-01-04', $4, $5, $5, true)`, [cls, series, ticker, months[0], o.expense]);
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) SELECT $1, x.m, 'nport', x.r FROM unnest($2::date[], $3::numeric[]) AS x(m, r)`, [cls, months, returns.map((r) => r.toFixed(6))]);
    await query(`INSERT INTO fund_profile (series_id, as_of, holdings_count, long_value, equity_pct, bond_pct, cash_pct, other_pct, fund_of_funds_pct, us_pct, foreign_pct, emerging_pct, us_equity_pct, foreign_equity_pct, foreign_bond_pct, size_percentile, style_score, cap_coverage_pct)
      VALUES ($1, $2, 300, 2000000000, $3, $4, 1, 0, 0, 98, 2, 0, $3, 0, 0, 20, 0, 95)`, [series, quarterEnd, o.bond ? 0 : 99, o.bond ? 99 : 0]);
  };
  for (const b of BENCHMARKS) {
    await save(b.series, b.class, b.bond ? 'BMKB' : 'BMKS', `Benchmark ${b.bond ? 'Bond' : 'Stock'} ETF`, months.map((_, i) => (b.bond ? bonds(i) : stocks(i))), { group: null, index: b.bond ? 'U.S. aggregate bond index' : 'S&P 500 Index', expense: 0.0003, bond: b.bond });
    await query('UPDATE benchmarks SET class_id = $2 WHERE code = $1', [b.code, b.class]);
  }
  for (const [k, f] of FUNDS.entries()) {
    const bond = f.group === 'BOND_CORE';
    await save(f.series, f.class, f.ticker, f.name, months.map((_, i) => (bond ? bonds(i) : stocks(i)) + f.edge + (f.index ? 0 : wave(i, k + 10, bond ? 0.0008 : 0.004))), { group: f.group, index: f.index ?? null, expense: f.expense, bond });
    await query(`INSERT INTO manager_parses (series_id, accession, filed, status, managers, dated) VALUES ($1, 'made-up', '2026-05-01', 'ok', 1, 1)`, [f.series]);
    await query(`INSERT INTO managers (series_id, name, start_year, start_month, accession, filed, confidence) VALUES ($1, 'Pat Example', $2, 1, 'made-up', '2026-05-01', 0.9)`, [f.series, f.managerSince]);
  }
  await query('UPDATE funds SET index_proxy_ticker = \'BMKS\' WHERE series_id = $1', [INDEX_FUND.series]);
  await scoreMonth(worldContext(), quarterMonth, null, true);
}
