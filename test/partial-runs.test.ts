import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { type Settings } from '../src/config/settings.js';
import { buildFundProfiles } from '../src/ingest/universe.js';
import * as U from '../src/ingest/universe.js';
import * as RawStore from '../src/ingest/raw-store.js';
import { withPartial } from '../src/jobs/types.js';
import type { JobContext } from '../src/jobs/types.js';

const fn = <T>(mod: unknown, name: string): T => (mod as Record<string, T>)[name] as T;

type Call = { sql: string; params: unknown[] };
function standIn(o: { failOn?: RegExp; settings?: Settings; kept?: Record<string, unknown>; current?: Record<string, unknown> } = {}) {
  const calls: Call[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (o.failOn?.test(sql)) throw new Error('made-up failure of a reading');
      if (/^SELECT series_id, (lending_collateral|duration_from_filing_years)/.test(sql) && o.kept) return { rows: [o.kept], rowCount: 1 };
      if (/AS sb_v FROM fund_profile WHERE series_id = ANY/.test(sql) && o.current) return { rows: [o.current], rowCount: 1 };
      if (/FROM jsonb_to_recordset\(\$1::jsonb\)/.test(sql)) { const n = (JSON.parse(params[0] as string) as unknown[]).length; return { rows: [], rowCount: n }; }
      return /^\s*SELECT COUNT\(\*\)/.test(sql) ? { rows: [{ funds: '0', matched: '0', weighted: null, half: '0', read: '0', n: '0', held: '0', kept: '0', no_amount: '0', unread: '0', none: '0' }], rowCount: 1 } : { rows: [], rowCount: 0 };
    },
  };
  const logs: string[] = [];
  const ctx = { db, settings: o.settings ?? defaultSettings(), log: (m: string) => logs.push(m) } as unknown as JobContext;
  return { calls, logs, ctx };
}
const settingsWith = (peers: Record<string, unknown>): Settings => { const s = defaultSettings(); return { ...s, peers: { ...s.peers, ...peers } } as Settings; };
const report = async (w: { ctx: JobContext }): Promise<{ partial: string | null }> => { let r: { partial: string | null } | null = null; await buildFundProfiles(w.ctx, { report: (x) => { r = x; } }); return r!; };
const KEPT_WRITE = /FROM jsonb_to_recordset\(\$1::jsonb\)/;

describe('the job runner and the routes record a job\'s result one way', () => {
  it('finishJobRun records "partial" with the message, or "ok" with none, and says which', async () => {
    const finishJobRun = fn<(run: { finish: (s: string, c?: unknown, m?: string) => Promise<void> }, counts: Record<string, number>) => Promise<string | null>>(RawStore, 'finishJobRun');
    const seen: unknown[][] = [];
    const run = { finish: async (...a: unknown[]) => { seen.push(a); } };
    expect(await finishJobRun(run as never, withPartial({ a: 1 }, 'a message'))).toBe('a message');
    expect(await finishJobRun(run as never, { a: 1 })).toBeNull();
    expect(seen).toEqual([['partial', { a: 1 }, 'a message', null], ['ok', { a: 1 }, undefined, null]]);
  });
});

describe('with the index-fund rule on, the set of index funds not read ends the run partial', () => {
  it('no report of the named index funds (the rule on): partial, naming the set not read and the kept readings', async () => {
    const r = await report(standIn({ settings: settingsWith({ usByIndexFunds: true }) }));
    expect(r.partial).toMatch(/^The profile build did not store the U\.S\. companies by the broad U\.S\. index funds \(the set not read at this build: no holdings report within 12 months of the newest on file for IVV, VOO/);
    expect(r.partial).toContain('which a rule that is switched on reads (peers.usByIndexFunds)');
  });
  it('the index-fund rule off: not partial', async () => {
    expect((await report(standIn())).partial).toBeNull();
  });
});

describe('kept dollar amounts are scaled to the fund\'s new totals, so the share read is the earlier report\'s own', () => {
  it('the lending collateral: 150 of a long value of 1,000 before, 1,250 now: 187.5 (15%), each part with it; the counts kept', async () => {
    const kept = { series_id: 'S1', lending_collateral: { read: true, v: 150, cashV: 100, fundV: 50, tV: 40, tEqV: 20, tBdV: 10, tCashV: 10, tUsV: 25, tFgnV: 5, tEmV: 1, tUsEqV: 18, tFgnEqV: 2, tFgnBdV: 3, keptMarked: 2, noAmount: 1 }, kept_long_value: 1000 };
    const r = standIn({ failOn: /UPDATE fund_profile fp SET lending_collateral =/, settings: settingsWith({ lendingCollateralLeftOut: true }), kept, current: { series_id: 'S1', long_value: 1250, sb_v: 1000 } });
    await buildFundProfiles(r.ctx);
    const back = r.calls.find((c) => KEPT_WRITE.test(c.sql) && /lending_collateral = x\.lending_collateral/.test(c.sql))!;
    const lc = (JSON.parse(back.params[0] as string) as Array<{ lending_collateral: Record<string, unknown> }>)[0]!.lending_collateral;
    expect(lc).toMatchObject({ read: true, v: 187.5, cashV: 125, fundV: 62.5, tV: 50, tUsV: 31.25, keptMarked: 2, noAmount: 1 });
  });
  it('the foreign value by currency: 300 of stocks and bonds of 900 before, 1,125 now: 375 (a third), the shares unchanged', async () => {
    const kept = { series_id: 'S1', duration_from_filing_years: 4.2, floating_pct: 30, foreign_pct_by_currency: 33.3, rate_deriv_count: 2, fgn_v_ccy: 300, kept_long_value: 1000, kept_sb_v: 900 };
    const r = standIn({ failOn: /UPDATE fund_profile fp SET duration_from_filing_years = x\.duration_from_filing_years/, settings: settingsWith({ bondDurationFromFiling: true }), kept, current: { series_id: 'S1', long_value: 1250, sb_v: 1125 } });
    await buildFundProfiles(r.ctx);
    const back = r.calls.find((c) => KEPT_WRITE.test(c.sql) && /duration_from_filing_years = x\.duration_from_filing_years/.test(c.sql))!;
    expect((JSON.parse(back.params[0] as string) as unknown[])[0]).toMatchObject({ duration_from_filing_years: 4.2, floating_pct: 30, foreign_pct_by_currency: 33.3, rate_deriv_count: 2, fgn_v_ccy: 375 });
  });
  it('a fund no longer in the profile gets nothing back, and the message counts only the funds that do', async () => {
    const kept = { series_id: 'S_GONE', lending_collateral: { read: true, v: 150 }, kept_long_value: 1000 };
    const r = standIn({ failOn: /UPDATE fund_profile fp SET lending_collateral =/, settings: settingsWith({ lendingCollateralLeftOut: true }), kept });
    let rep: { partial: string | null } | null = null;
    await buildFundProfiles(r.ctx, { report: (x) => { rep = x; } });
    expect(rep!.partial).toContain('no fund in this build had a reading of it from the build before');
  });
});

describe('the partial message says the kept readings stay in use, and what else to make again', () => {
  it('its closing sentences', async () => {
    const r = await report(standIn({ failOn: /UPDATE fund_profile fp SET lending_collateral =/, settings: settingsWith({ lendingCollateralLeftOut: true }) }));
    expect(r.partial).toMatch(/\. The rest of the run went on\. Its log says what went wrong\. When that is solved, run the universe job again, then run the scores, the screening and the replacement searches again\.$/);
  });
  it('a reading no switched-on rule reads makes no message', async () => {
    expect((await report(standIn({ failOn: /UPDATE fund_profile fp SET lending_collateral =/ }))).partial).toBeNull();
    expect(U.PROFILE_READINGS_BUDGET_MS).toBe(40 * 60_000);
  });
});
