import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { scoreMonth, unbrokenEnd } from '../src/scoring/score-job.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { JobContext } from '../src/jobs/types.js';
import type { ScoreResult } from '../src/engine/score.js';

type Row = Record<string, unknown>;
const ASOF = '2026-10-01';
const months = (n: number) => Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(2026, 9 - i, 1)); return d.toISOString().slice(0, 10); }).reverse();
const M40 = months(40);
const ret = (seed: number) => M40.map((m, i) => ({ month: m, ret: Number((Math.sin(i * 0.7 + seed) * 0.04 + 0.006).toFixed(6)) }));
const IVV = ret(0); const ACWI = ret(1.3);
const funds = Array.from({ length: 5 }, (_, k) => ({ sid: `S_LEV_${k}`, cid: `C_LEV_${k}`, rets: IVV.map((p, i) => ({ month: p.month, ret: Number((2 * p.ret + 0.002 * Math.cos(i + k) + 0.0004 * k).toFixed(6)) })) }));

export interface World { benchmarks?: Row[]; groups?: Row[]; classes?: Row[]; returns?: Map<string, Array<{ month: string; ret: number }>>; managers?: Row[]; [k: string]: unknown }
export function standIn(w: World) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const rows = (r: Row[]) => ({ rows: r, rowCount: r.length });
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.replace(/\s+/g, ' ').trim();
      if (/^SELECT code, class_id, index_name, etf_ticker FROM benchmarks/.test(t)) return rows(w.benchmarks ?? []);
      if (/FROM peer_groups g WHERE g\.active/.test(t)) return rows(w.groups ?? []);
      if (/FROM class_monthly_returns r WHERE r\.class_id = ANY\(\$1\)/.test(t)) {
        const ids = params[0] as string[];
        return rows(ids.flatMap((id) => (w.returns?.get(id) ?? []).map((p) => ({ class_id: id, month: p.month, ret: p.ret, source: 'nport' }))));
      }
      if (/^SELECT sc\.class_id, sc\.series_id, f\.peer_group_code AS group_code/.test(t)) return rows(w.classes ?? []);
      if (/FROM managers m JOIN latest l/.test(t)) return rows(w.managers ?? []);
      for (const [k, v] of Object.entries(w)) if (k.startsWith('/') && new RegExp(k.slice(1, -1)).test(t)) return rows(v as Row[]);
      return rows([]);
    },
  };
  return { db, calls };
}

export function classRow(sid: string, cid: string, group: string, o: Row = {}): Row {
  return { class_id: cid, series_id: sid, group_code: group, net_expense_ratio: 0.009, history_months: 60, net_assets: 500_000_000, is_registered: true, equity_pct: 100, bond_pct: 0, cash_pct: 0, size_percentile: 50, style_score: 0, foreign_pct: 0, emerging_pct: 0, is_manual: false, us_equity_pct: 100, foreign_equity_pct: 0, foreign_bond_pct: 0, long_value: null, other_pct: 0, fund_of_funds_pct: 0, us_pct: 100, lending_collateral: null, us_index_equity_pct: null, us_index_emerging_pct: null, us_index_territory_pct: null, class_inception: '2015-01-01', has_own: true, fund_name: `Made-up Leveraged Fund ${sid}`, narrow_index: null, ...o };
}

export async function scoreWith(w: World, scoring: Record<string, unknown> = {}): Promise<{ results: ScoreResult[]; logs: string[]; calls: Array<{ sql: string; params: unknown[] }> }> {
  const { db, calls } = standIn(w);
  const s = defaultSettings();
  const logs: string[] = [];
  const ctx = { db, settings: { ...s, scoring: { ...s.scoring, ...scoring } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  const r = await scoreMonth(ctx, ASOF, null, false);
  return { results: r.results ?? [], logs, calls };
}

const ALPHA_WORLD: World = {
  benchmarks: [
    { code: 'US_LARGE_BLEND', class_id: 'C_IVV', index_name: 'S&P 500', etf_ticker: 'IVV' },
    { code: 'GLOBAL', class_id: 'C_ACWI', index_name: 'MSCI ACWI', etf_ticker: 'ACWI' },
  ],
  groups: [{ code: 'ALT_LEVERAGED_EQUITY', asset_class: 'equity' }],
  classes: funds.map((f) => classRow(f.sid, f.cid, 'ALT_LEVERAGED_EQUITY')),
  returns: new Map([['C_IVV', IVV], ['C_ACWI', ACWI], ...funds.map((f) => [f.cid, f.rets] as [string, Array<{ month: string; ret: number }>])]),
};


describe('alpha through the score run', () => {
  it('off: alpha against the S&P 500 stand-in, as without the rule; on: against MSCI ACWI, the note naming it; nothing else changes', async () => {
    const off = await scoreWith(ALPHA_WORLD);
    const on = await scoreWith(ALPHA_WORLD, { alphaPublishedBenchmarks: true });
    expect(off.results.length).toBe(5);
    const a = (r: ScoreResult) => r.criteria.find((c) => c.key === 'alpha')!;
    for (const r of off.results) { expect(a(r).note).toMatch(/measured against S&P 500, through IVV$/); expect(a(r).benchmark).toBe('S&P 500, through IVV'); }
    for (const r of on.results) { expect(a(r).note).toMatch(/measured against MSCI ACWI, through ACWI$/); expect(a(r).benchmark).toBe('MSCI ACWI, through ACWI'); }
    for (const r of on.results) expect(a(r).basis).toBe('alternative');
    for (const r of off.results) expect('basis' in a(r)).toBe(false);
    expect(off.results.map((r) => r.measures.alpha3y)).not.toEqual(on.results.map((r) => r.measures.alpha3y));
    const others = (rs: ScoreResult[]) => JSON.stringify(rs.map((r) => r.criteria.filter((c) => !['alpha', 'risk_adjusted'].includes(c.key))));
    expect(others(on.results)).toBe(others(off.results));
    const benchAsked = (calls: Array<{ sql: string; params: unknown[] }>) => calls.filter((c) => /FROM class_monthly_returns r\s+WHERE r\.class_id = ANY\(\$1\)/.test(c.sql)).map((c) => (c.params[0] as string[]).join(','));
    expect(benchAsked(off.calls)[0]).toBe('C_IVV');
    expect(benchAsked(on.calls)[0]).toBe('C_ACWI');
  });

  it('a benchmark whose record begins a month after the class\'s still gives the alpha: only its last three years are read', async () => {
    const a = (r: ScoreResult) => r.criteria.find((c) => c.key === 'alpha')!;
    const whole = await scoreWith(ALPHA_WORLD);
    const begins = async (from: number) => scoreWith({ ...ALPHA_WORLD, returns: new Map([...ALPHA_WORLD.returns!, ['C_IVV', IVV.slice(from)]]) });
    // 40 months of the class; the benchmark's record begins 1 and 4 months later, so 39 and 36 months of it are left
    for (const from of [1, 4]) expect(JSON.stringify((await begins(from)).results), String(from)).toBe(JSON.stringify(whole.results));
    // one month short of the three years: no alpha
    for (const r of (await begins(5)).results) expect(a(r)).toMatchObject({ value: null, pass: null });
    // a gap inside the three years: none either
    const gap = await scoreWith({ ...ALPHA_WORLD, returns: new Map([...ALPHA_WORLD.returns!, ['C_IVV', IVV.filter((_, i) => i !== 20)]]) });
    for (const r of gap.results) expect(a(r).value).toBeNull();
  });
  it('the benchmark\'s months are those up to the first gap going back', () => {
    expect(unbrokenEnd([undefined, 0.01, 0.02])).toEqual([0.01, 0.02]);
    expect(unbrokenEnd([0.03, undefined, 0.01, 0.02])).toEqual([0.01, 0.02]);
    expect(unbrokenEnd([0.01, 0, 0.02])).toEqual([0.01, 0, 0.02]);
    expect(unbrokenEnd([0.01, 0.02, undefined])).toBeNull();
    expect(unbrokenEnd([])).toBeNull();
  });

  it('on, a group the published table leaves as it is (U.S. large blend): exactly as off', async () => {
    const w: World = { ...ALPHA_WORLD, groups: [{ code: 'US_LARGE_BLEND', asset_class: 'equity' }], classes: funds.map((f) => classRow(f.sid, f.cid, 'US_LARGE_BLEND')) };
    const off = await scoreWith(w);
    const on = await scoreWith(w, { alphaPublishedBenchmarks: true });
    expect(JSON.stringify(on.results)).toBe(JSON.stringify(off.results));
  });
});
