import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { assignPeerGroups, intlLongerTermPositions } from '../src/ingest/universe.js';
import { intlStyleHistoryJob } from '../src/ingest/intl-style-history.js';
import { zipOf } from './helpers/zip.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import type { JobContext } from '../src/jobs/types.js';

type Call = { sql: string; params: unknown[] };
type Row = Record<string, unknown>;
const settings = defaultSettings();

const row = (id: string, o: Row): Row => ({
  series_id: id, current_group: null, name: `Acme International Fund ${id} (made up)`, is_target_date: false, is_index: false, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 95, bond_pct: 0, cash_pct: 5, other_pct: 0, fund_of_funds_pct: 0, us_pct: 5, foreign_pct: 95, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: 0, tips_pct: 0, high_yield_hint: false, avg_years_to_maturity: null, size_percentile: null, style_score: null,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: 0, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 300,
  sector_top: null, sector_top_pct: null, intl_size_percentile: 40, intl_size_coverage_pct: 85, intl_style_tilt: 0, intl_style_coverage_pct: 80,
  top_country: 'JP', top_country_pct: 20, europe_pct: 55, asia_pacific_pct: 35, govt_pct: null, corp_pct: null, plus_sector_pct: null,
  duration_from_filing_years: null, floating_pct: null, foreign_pct_by_currency: null, rate_deriv_count: 0,
  us_equity_pct: null, foreign_equity_pct: null, full_mix: null, option_reading: null,
  intl_size_percentile_3y: null, intl_style_tilt_3y: null, intl_reports_3y: null, intl_style_reports_3y: null, ...o,
});
const five = (prefix: string, o: Row) => Array.from({ length: 5 }, (_, i) => row(`${prefix}_${i}`, o));
const FUNDS = [
  ...five('S_IA', { intl_size_percentile: 75, intl_size_percentile_3y: 60, intl_style_tilt_3y: 0.05, intl_reports_3y: 8, intl_style_reports_3y: 8 }),
  ...five('S_IB', { current_group: 'INTL_LARGE_BLEND', intl_size_percentile: 72, intl_size_percentile_3y: 70.5, intl_style_tilt_3y: 0, intl_reports_3y: 6, intl_style_reports_3y: 6 }),
  ...five('S_IC', { intl_size_percentile: 40 }),
];
const BARE = FUNDS.map((f) => ({ ...f, intl_size_percentile_3y: null, intl_style_tilt_3y: null, intl_reports_3y: null, intl_style_reports_3y: null }));

/** `before`: how many three-year positions the run before had, as its summary says; undefined: there was no run. */
async function place(peers: Record<string, unknown>, funds: Row[] = FUNDS, before?: number) {
  const calls: Call[] = []; const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) return { rows: funds, rowCount: funds.length };
      if (/three_year_positions' AS n FROM peer_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1/.test(t)) return before === undefined ? { rows: [], rowCount: 0 } : { rows: [{ n: String(before) }], rowCount: 1 };
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 83 }], rowCount: 1 };
      if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const ctx = { db, settings: { ...settings, peers: { ...settings.peers, sizeScale: 'fixed' as const, ...peers } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  await assignPeerGroups(ctx, '2026-12-01');
  const a = calls.find((c) => /INSERT INTO peer_assignments/.test(c.sql))!;
  const ids = a.params[1] as string[]; const groups = a.params[3] as string[]; const reasons = a.params[6] as string[];
  const of = (id: string) => { const i = ids.indexOf(id); return { group: groups[i], reason: reasons[i], placedBy: [(a.params[8] as unknown[] | undefined)?.[i] ?? null, (a.params[9] as unknown[] | undefined)?.[i] ?? null] }; };
  const summary = JSON.parse(calls.find((c) => /UPDATE peer_runs SET finished_at/.test(c.sql))!.params[1] as string) as Record<string, unknown>;
  return { logs, of, summary, insert: a, all: ids.map((id, i) => [id, groups[i], reasons[i]]) };
}

describe('the placement through the universe run', () => {
  it('setting off: each fund as without the rule, with its reason, whatever the three-year readings on file say', async () => {
    const r = await place({});
    const bare = await place({}, BARE);
    expect(r.all).toEqual(bare.all);
    expect(r.logs).toEqual(bare.logs);
    expect(r.of('S_IA_0').group).toBe('INTL_SMALL_MID_BLEND');
    expect(r.of('S_IB_0').group).toBe('INTL_SMALL_MID_BLEND');
    expect(r.of('S_IC_0').group).toBe('INTL_LARGE_BLEND');
  });
  it('setting on: placed on about three years, a fund near the line kept by the margin, a fund with no position as without the rule', async () => {
    const r = await place({ intlLongerTermPlacement: true });
    const off = await place({});
    expect(r.of('S_IA_0').group).toBe('INTL_LARGE_BLEND');
    expect(r.of('S_IA_0').reason).toContain('size percentile 60 of its foreign holdings among the stocks of the reference index funds, ACWX, SCZ and VSS (0 is the largest company; large up to 70), the middle reading of its 8 holdings reports over about three years (latest report 75, 85% matched)');
    expect(r.of('S_IB_0').group).toBe('INTL_LARGE_BLEND');
    expect(r.of('S_IB_0').reason).toContain('; kept among large companies by the margin before a group changes: its three-year size reading, 70.5, is not more than 1 percentile point past the line at 70');
    expect(r.of('S_IC_0')).toEqual(off.of('S_IC_0'));
    const moved = r.all.filter(([id, g]) => off.all.find(([i]) => i === id)![1] !== g).map(([id]) => id);
    expect(moved.sort()).toEqual([...Array.from({ length: 5 }, (_, i) => `S_IA_${i}`), ...Array.from({ length: 5 }, (_, i) => `S_IB_${i}`)].sort());
  });
  it('the margin holds no fund in the group of the first load\'s first guess, which had no three-year position', async () => {
    const later = await place({ intlLongerTermPlacement: true }, FUNDS, 10);
    expect(later.of('S_IB_0').group).toBe('INTL_LARGE_BLEND');
    const second = await place({ intlLongerTermPlacement: true }, FUNDS, 0);
    expect(second.of('S_IB_0').group).toBe('INTL_SMALL_MID_BLEND');
    expect(second.of('S_IB_0').reason).not.toContain('margin before a group changes');
    expect(second.of('S_IA_0')).toEqual(later.of('S_IA_0'));
    expect(second.logs.some((l) => l.includes('no margin holds a fund in them'))).toBe(true);
    // each run says how many it had, so that the next one knows
    expect(second.summary.three_year_positions).toBe(10);
    expect((await place({ intlLongerTermPlacement: true }, BARE)).summary.three_year_positions).toBe(0);
  });
  it('the run records how it placed each fund (its reports for size and style when placed on three years); with the setting off the statement is as without the rule', async () => {
    const off = await place({});
    const bare = await place({}, BARE);
    expect(off.insert.sql).toBe(bare.insert.sql);
    expect(off.insert.sql).not.toContain('intl_');
    expect(off.insert.params).toHaveLength(8);
    const on = await place({ intlLongerTermPlacement: true });
    expect(on.insert.sql).toContain('intl_reports_3y, intl_style_reports_3y');
    expect(on.of('S_IA_0').placedBy).toEqual([8, 8]);
    expect(on.of('S_IB_0').placedBy).toEqual([6, 6]);
    expect(on.of('S_IC_0').placedBy).toEqual([null, null]);
  });
});

describe('the profile build stores each fund\'s three-year position (intlLongerTermPositions), whatever the setting', () => {
  const P = (series_id: string, as_of: string, size: number, tilt: number) => ({ series_id, as_of, size_percentile: size, size_coverage_pct: 90, style_tilt: tilt, style_coverage_pct: 90 });
  async function build(latest: Row[], history: Row[], newest: string | null = history.length ? '2026-03-31' : null) {
    const calls: Call[] = []; const logs: string[] = [];
    const db = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (/SELECT MAX\(as_of\)::text AS newest FROM fund_intl_style_history/.test(sql)) return { rows: [{ newest }], rowCount: 1 };
        if (/FROM fund_intl_style_history h/.test(sql)) return { rows: history, rowCount: history.length };
        if (/^\s*SELECT series_id, as_of::text AS as_of, intl_size_percentile/.test(sql)) return { rows: latest, rowCount: latest.length };
        if (/^\s*UPDATE fund_profile p SET intl_size_percentile_3y = x\.s/.test(sql)) return { rows: [], rowCount: (params[0] as string[]).length };
        return { rows: [], rowCount: 0 };
      },
    };
    const ctx = { db, settings, log: (m: string) => logs.push(m) } as unknown as JobContext;
    await intlLongerTermPositions(ctx);
    return { calls, logs };
  }
  it('reads the history and the latest readings, clears the four columns, and writes the positions', async () => {
    const latest = [P('S1', '2026-06-30', 58, 0.15), P('S2', '2026-06-30', 30, 0)];
    const history = [P('S1', '2024-03-31', 52, 0.1), P('S1', '2024-09-30', 55, 0.1), P('S1', '2025-03-31', 60, 0.1), P('S1', '2025-09-30', 62, 0.1)];
    const { calls, logs } = await build(latest, history);
    const sqls = calls.map((c) => c.sql.replace(/\s+/g, ' ').trim());
    expect(sqls.some((s) => s.includes('FROM fund_intl_style_history h JOIN fund_profile p ON p.series_id = h.series_id'))).toBe(true);
    const clear = sqls.findIndex((s) => s === 'UPDATE fund_profile SET intl_size_percentile_3y = NULL, intl_style_tilt_3y = NULL, intl_reports_3y = NULL, intl_style_reports_3y = NULL');
    const write = calls.findIndex((c) => /UPDATE fund_profile p SET intl_size_percentile_3y = x\.s/.test(c.sql));
    expect(clear).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(clear);
    expect(calls[write]!.params).toEqual([['S1'], [58], [0.1], [5], [5]]);
    expect(logs.join('\n')).toMatch(/international three-year positions: 1 funds/);
    for (const s of sqls) { expect(s).not.toMatch(/\bDELETE\b|\bINSERT\b|\bDROP\b/); if (/^UPDATE/.test(s)) expect(s).toMatch(/^UPDATE fund_profile (p )?SET intl_/); }
  });
  it('no history on file (the job not run yet): every position is empty, and the log says so', async () => {
    const { calls, logs } = await build([P('S1', '2026-06-30', 58, 0.15)], []);
    const write = calls.find((c) => /UPDATE fund_profile p SET intl_size_percentile_3y = x\.s/.test(c.sql));
    expect(write?.params ?? [[], [], [], [], []]).toEqual([[], [], [], [], []]);
    expect(logs.join('\n')).toContain('the international history (table fund_intl_style_history) is empty: no fund has a three-year position until the job intl-style-history has read the earlier quarters (by hand, latest=13; the quarterly run adds the newest quarters as its last step)');
  });
  it('a history that has fallen more than a quarter behind the holdings the profile reads is named in the log', async () => {
    const latest = [P('S1', '2026-06-30', 58, 0.15)];
    const history = [P('S1', '2025-09-30', 62, 0.1)];
    const behind = await build(latest, history, '2026-01-31');
    expect(behind.logs.join('\n')).toContain('WARNING: the international history\'s newest report is of 2026-01-31, 5 months before the newest report the profile reads (2026-06-30): a quarter may be missing from it (the quarterly run adds the newest data sets as its last step, after this one; see the job intl-style-history\'s last runs on the Jobs page, and run it by hand for a data set it did not read); until then the positions rest on fewer and older reports');
    const current = await build(latest, history, '2026-06-30');
    expect(current.logs.join('\n')).not.toContain('WARNING');
    expect(current.logs.join('\n')).toContain('the international history\'s newest report is of 2026-06-30');
  });
});

const tsv = (head: string[], rows: string[][]) => Buffer.from([head.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n') + '\n');
const storedZip = (files: Record<string, Buffer>) => zipOf(files, { stored: true });
const ISIN = { A: 'GB0000000001', B: 'JP0000000002', C: 'DE0000000003' };
const Q3 = storedZip({
  'FUND_REPORTED_HOLDING.tsv': tsv(['ACCESSION_NUMBER', 'HOLDING_ID', 'ASSET_CAT', 'ISSUER_TYPE', 'INVESTMENT_COUNTRY', 'CURRENCY_VALUE'], [
    ['R1', 'h1', 'EC', 'CORP', 'GB', '600'], ['R1', 'h2', 'EC', 'CORP', 'JP', '300'], ['R1', 'h3', 'EC', 'CORP', 'DE', '100'],
    ['R3', 'h4', 'EC', 'CORP', 'GB', '200'], ['R3', 'h5', 'EC', 'CORP', 'JP', '100'], ['R4', 'h6', 'EC', 'CORP', 'GB', '100'], ['R4', 'h7', 'EC', 'CORP', 'DE', '300'],
    ['F1', 'h8', 'EC', 'CORP', 'GB', '60'], ['F1', 'h9', 'EC', 'CORP', 'JP', '50'],
  ]),
  'IDENTIFIERS.tsv': tsv(['HOLDING_ID', 'IDENTIFIER_ISIN'], [['h1', ISIN.A], ['h2', ISIN.B], ['h3', ISIN.C], ['h4', ISIN.A], ['h5', ISIN.B], ['h6', ISIN.A], ['h7', ISIN.C], ['h8', ISIN.A], ['h9', ISIN.B]]),
});
const Q2 = storedZip({ 'FUND_REPORTED_HOLDING.tsv': tsv(['ACCESSION_NUMBER'], []), 'IDENTIFIERS.tsv': tsv(['HOLDING_ID'], []) });
const URL3 = 'https://www.sec.gov/files/dera/data/form-n-port-data-sets/2026q3_nport.zip';
const URL2 = 'https://www.sec.gov/files/dera/data/form-n-port-data-sets/2026q2_nport.zip';

async function runJob(params: Record<string, string>, done: Set<string>, q2Like3 = false, refTickers = ['ACWX', 'SCZ', 'EFV', 'EFG']) {
  const calls: Call[] = []; const logs: string[] = []; const saved: string[] = []; const requested: string[] = [];
  const body = (url: string) => (url === URL3 || q2Like3 ? Q3 : Q2);
  const sec = {
    requestCount: 0,
    getText: async (url: string) => { requested.push(`GET ${url}`); return `<a href="${URL3}">2026 Q3</a> <a href="${URL2}">2026 Q2</a>`; },
    head: async (url: string) => { requested.push(`HEAD ${url}`); return { status: 200, length: body(url).length, etag: `etag-${url.slice(-16)}`, lastModified: 'Wed, 07 Oct 2026 16:13:21 GMT', acceptRanges: true }; },
    getRange: async (url: string, a: number, b: number) => body(url).subarray(a, b + 1),
  };
  const raw = {
    isCurrent: async (_s: string, url: string) => (done.has(url) ? { downloaded_at: '2026-12-01' } : null),
    save: async (_s: string, url: string) => { saved.push(url); done.add(url); },
  };
  const db = {
    query: async (sql: string, p: unknown[] = []) => {
      calls.push({ sql, params: p });
      if (/FROM nport_filings WHERE dataset = \$1/.test(sql)) return p[0] === '2026q3_nport' || q2Like3
        ? { rows: [['R1', 'S_ACWX'], ['R2', 'S_SCZ'], ['R3', 'S_EFV'], ['R4', 'S_EFG'], ['F1', 'S_F']].map(([accession, series_id]) => ({ accession, series_id, report_date: '2026-07-31', filing_date: '2026-09-25' })), rowCount: 5 }
        : { rows: [], rowCount: 0 };
      if (/SELECT DISTINCT ON \(sc\.ticker\) sc\.ticker, sc\.series_id/.test(sql)) return { rows: [['ACWX', 'S_ACWX'], ['SCZ', 'S_SCZ'], ['EFV', 'S_EFV'], ['EFG', 'S_EFG']].filter(([t]) => refTickers.includes(t!)).map(([ticker, series_id]) => ({ ticker, series_id })), rowCount: 4 };
      if (/^INSERT INTO fund_intl_style_history/.test(sql)) return { rows: [], rowCount: (p[0] as unknown[]).length };
      if (/FROM fund_intl_style_history/.test(sql)) return { rows: [{ funds: '5', reports: '5' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const ctx = { db, sec, raw, settings, env: {}, log: (m: string) => logs.push(m) } as unknown as JobContext;
  const totals = await intlStyleHistoryJob.run(ctx, params);
  return { totals, calls, logs, saved, requested };
}

describe('the data job intl-style-history through its run (stand-ins for the SEC, the raw store and the database)', () => {
  it('reads the newest data sets asked for, writes each report\'s reading into its own table, marks each data set read, deletes nothing', async () => {
    const done = new Set<string>();
    const r = await runJob({ latest: '2' }, done);
    const ins = r.calls.filter((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql));
    expect(ins).toHaveLength(1);
    expect(ins[0]!.sql).toContain('ON CONFLICT (series_id, as_of) DO UPDATE SET');
    expect((ins[0]!.params[0] as string[]).sort()).toEqual(['S_ACWX', 'S_EFG', 'S_EFV', 'S_F']);
    expect(r.saved).toEqual([`${URL3}#INTL_STYLE_DONE`]);
    expect(r.logs.join('\n')).toMatch(/2026q2_nport: no filings on file for this data set/);
    for (const c of r.calls) expect(c.sql).not.toMatch(/\bDELETE\b|\bTRUNCATE\b|\bDROP\b|fund_style_history|fund_profile/);
    expect(r.totals.quarters).toBe(2);
    expect(r.totals.reports).toBe(4);
  });
  it('the data sets are read oldest first, so a report filed again in a later quarter\'s data set is written last and stands', async () => {
    const r = await runJob({ latest: '2' }, new Set<string>(), true);
    const ins = r.calls.filter((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql));
    expect(ins.map((c) => (c.params[3] as string[])[0])).toEqual(['2026q2_nport', '2026q3_nport']);
  });
  it('a row is replaced only by a filing as late or later, whatever order the data sets are read in', async () => {
    const r = await runJob({ latest: '1' }, new Set<string>());
    const ins = r.calls.find((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql))!;
    expect(ins.sql).toMatch(/^INSERT INTO fund_intl_style_history \(series_id, as_of, accession, dataset, filing_date, /);
    expect(ins.sql).toContain('ON CONFLICT (series_id, as_of) DO UPDATE SET');
    expect(ins.sql).toMatch(/ WHERE COALESCE\(EXCLUDED\.filing_date, '-infinity'::date\) >= COALESCE\(fund_intl_style_history\.filing_date, '-infinity'::date\)$/);
  });
  it('a data set read but not read on the reference scale (a reference fund missing) is not marked, so the next run reads it again', async () => {
    const done = new Set<string>();
    const r = await runJob({ quarters: '2026q3' }, done, false, ['ACWX', 'SCZ', 'EFG']);
    expect(r.calls.some((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql))).toBe(false);
    expect(r.saved).toEqual([]);
    expect(r.logs.join('\n')).toMatch(/2026q3_nport: no report of the reference index fund .*EFV.*; nothing written, and the data set is not marked as read/);
    const again = await runJob({ quarters: '2026q3' }, done);
    expect(again.calls.some((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql))).toBe(true);
  });
  it('a data set already read is skipped unless force=true', async () => {
    const done = new Set<string>([`${URL3}#INTL_STYLE_DONE`]);
    const again = await runJob({ quarters: '2026q3' }, done);
    expect(again.calls.some((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql))).toBe(false);
    expect(again.logs.join('\n')).toMatch(/2026q3_nport: international size and style already recorded/);
    const forced = await runJob({ quarters: '2026q3', force: 'true' }, done);
    expect(forced.calls.some((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql))).toBe(true);
  });
});
