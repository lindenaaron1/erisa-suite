import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { assignPeerGroups } from '../src/ingest/universe.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { JobContext } from '../src/jobs/types.js';

type Call = { sql: string; params: unknown[] };
type Row = Record<string, unknown>;
const bondRow = (id: string, name: string, o: Row): Row => ({
  series_id: id, current_group: 'BOND_CORE', name, is_target_date: false, is_index: false, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 0, bond_pct: 95, cash_pct: 5, other_pct: 0, fund_of_funds_pct: 0, us_pct: 100, foreign_pct: 0, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: 0, tips_pct: 0, high_yield_hint: false, avg_years_to_maturity: 8, size_percentile: null, style_score: null,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: 6, hy_proxy_pct: 0, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 300,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: 30, corp_pct: 40, plus_sector_pct: 3,
  duration_from_filing_years: null, floating_pct: null, foreign_pct_by_currency: null, ...o,
});
const five = (prefix: string, name: string, o: Row) => Array.from({ length: 5 }, (_, i) => bondRow(`${prefix}_${i}`, `${name} ${i} (made up)`, o));
const FUNDS = [
  ...five('S_BOND_DUR', 'Acme Floating Income Fund', { duration_years: 4.2, duration_from_filing_years: 2.6, floating_pct: 40, govt_pct: 30, corp_pct: 50, plus_sector_pct: 5 }),
  ...five('S_BOND_SEC', 'Acme Securitized Income Fund', { duration_years: 3.0, us_pct: 3, foreign_pct: 97, foreign_pct_by_currency: 4 }),
  ...five('S_BOND_MS', 'Acme Income Fund', { govt_pct: 10, corp_pct: 75, plus_sector_pct: 38, hy_proxy_pct: 40 }),
  ...five('S_BOND_GLB', 'Acme Global Diversified Income Fund', { govt_pct: 20, corp_pct: 30, plus_sector_pct: 35, hy_proxy_pct: 5, us_pct: 54, foreign_pct: 46 }),
  ...five('S_BOND_LNG', 'Acme Corporate Income Fund', { duration_years: 7.3, duration_from_filing_years: 7.3, corp_pct: 92, govt_pct: 2 }),
  ...five('S_BOND_CL', 'Acme Investment Grade Credit Fund', { duration_years: 8.0, duration_from_filing_years: 8.0, corp_pct: 92, govt_pct: 2 }),
];
const ANCHORS = [['AGG', 6.0], ['BND', 6.2], ['SCHZ', 6.1], ['BSV', 2.7], ['VCSH', 2.6], ['BLV', 13.5], ['TLT', 16.0]].map(([ticker, years]) => ({ ticker, years, as_of: '2026-09-30', name: `${ticker} (made up)`, index: null }));

async function run(peers: Record<string, unknown>, funds: Row[] = FUNDS) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) return { rows: funds, rowCount: funds.length };
      if (/duration_years\) AS years|duration_years AS years/.test(t)) return { rows: ANCHORS, rowCount: ANCHORS.length };
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 81 }], rowCount: 1 };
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
  const summary = JSON.parse(String(calls.find((c) => /^UPDATE peer_runs SET finished_at/.test(c.sql.trim()))!.params[1]));
  return { logs, of, calls, summary, all: ids.map((id, i) => [id, groups[i], reasons[i]]) };
}

describe('the bond placement rules through the universe run', () => {
  it('every new setting off: each fund as without the rule, with its reason, whatever the new readings say; no anchor read, no new log line, no taxable lines recorded', async () => {
    const r = await run({});
    const bare = await run({}, FUNDS.map((f) => ({ ...f, duration_from_filing_years: null, floating_pct: null, foreign_pct_by_currency: null })));
    expect(r.all).toEqual(bare.all);
    expect(r.of('S_BOND_DUR_0')).toEqual({ group: 'BOND_CORE', reason: '95% bonds: a mix of government, corporate and securitized bonds, 5% in the "plus" sectors; estimated duration 4.2 years' });
    expect(r.of('S_BOND_SEC_0')).toEqual({ group: 'BOND_INTL', reason: '97% foreign issuers' });
    expect(r.of('S_BOND_MS_0')).toEqual({ group: 'BOND_CORPORATE', reason: '95% bonds: 75% of bonds are corporate bonds; estimated duration 6.0 years' });
    expect(r.of('S_BOND_GLB_0').group).toBe('BOND_MULTISECTOR');
    expect(r.of('S_BOND_LNG_0')).toEqual({ group: 'BOND_LONG', reason: '95% bonds: estimated duration 7.3 years' });
    expect(r.calls.some((c) => /AS years/.test(c.sql) && /duration/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /bond_lines/.test(c.sql))).toBe(false);
    expect(r.logs.some((l) => /taxable bond duration lines/.test(l))).toBe(false);
    expect('bond_lines' in r.summary).toBe(false);
  });
  it('each part on alone moves its own funds and no other', async () => {
    const off = await run({});
    const moved = (r: Awaited<ReturnType<typeof run>>) => r.all.filter(([id, g]) => off.of(id as string).group !== g).map(([id]) => String(id).replace(/_\d+$/, ''));
    const uniq = (xs: string[]) => [...new Set(xs)];
    const dur = await run({ bondDurationFromFiling: true });
    expect(uniq(moved(dur))).toEqual(['S_BOND_DUR']); expect(dur.of('S_BOND_DUR_0').group).toBe('BOND_SHORT');
    const sec = await run({ securitizedByCurrency: true });
    expect(uniq(moved(sec))).toEqual(['S_BOND_SEC']); expect(sec.of('S_BOND_SEC_0').group).toBe('BOND_SHORT');
    const ms = await run({ bondMultisectorFirst: true });
    expect(uniq(moved(ms))).toEqual(['S_BOND_MS']); expect(ms.of('S_BOND_MS_0').group).toBe('BOND_MULTISECTOR');
    const glb = await run({ globalBondLine: true });
    expect(uniq(moved(glb))).toEqual(['S_BOND_GLB']); expect(glb.of('S_BOND_GLB_0').group).toBe('BOND_INTL');
  });
  it('the lines anchored: read from the anchor funds, used, logged and recorded with the run', async () => {
    const r = await run({ bondDurationLines: 'anchored' });
    expect(r.of('S_BOND_DUR_0').group).toBe('BOND_SHORT');
    expect(r.of('S_BOND_LNG_0').group).toBe('BOND_CORPORATE');
    expect((await run({})).of('S_BOND_CL_0')).toEqual({ group: 'BOND_LONG', reason: '95% bonds: estimated duration 8.0 years' });
    expect(r.of('S_BOND_CL_0')).toEqual({ group: 'BOND_CORPORATE', reason: '95% bonds: 92% of bonds are corporate bonds; estimated duration 8.0 years, under the corporate bond funds\' own long-term line of 9.1 years' });
    expect(r.logs.some((l) => l.startsWith('taxable bond duration lines anchored on index funds of the Bloomberg U.S. Aggregate, read from each fund\'s latest report: their estimated duration averages 6.1 years; short-term at or under 4.6 and long-term at or over 7.6 years'))).toBe(true);
    expect(r.summary.bond_lines).toMatchObject({ short_max: 4.6, long_min: 7.6, corporate_long_min: 9.1, anchored: true, reading: 'plain' });
    const s = JSON.parse(String(r.calls.find((c) => /^INSERT INTO peer_runs/.test(c.sql.trim()))!.params[1]));
    expect(s).toMatchObject({ bondDurationShortMax: 4.6, bondDurationLongMin: 7.6, bondCorporateDurationLongMin: 9.1, bondDurationLines: 'anchored' });
  });
  it('the global line switched on while securitized bonds are counted by their vehicle\'s country: the run says so', async () => {
    const WARN = 'the global bond line is on (peers.globalBondLine) while securitized bonds are counted by the country of the vehicle that issued them (peers.securitizedByCurrency is off): a dollar mortgage pool or loan obligation of an offshore vehicle counts as foreign; switch the two on together';
    expect((await run({ globalBondLine: true })).logs).toContain(WARN);
    expect((await run({ globalBondLine: true, securitizedByCurrency: true })).logs).not.toContain(WARN);
    expect((await run({})).logs).not.toContain(WARN);
  });
});
