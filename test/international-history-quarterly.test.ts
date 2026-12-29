import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { BUNDLE_BY_NAME, planSteps } from '../src/scheduler/bundles.js';
import { partialOf, type JobContext } from '../src/jobs/types.js';
import { runIntlStyleHistory } from '../src/ingest/intl-style-history.js';
import { zipOf } from './helpers/zip.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';


it('nothing the quarterly run needs waits for it: its failure holds up no later step', () => {
  expect(BUNDLE_BY_NAME.quarterly.steps.find((s) => s.job === 'intl-style-history')).toMatchObject({ optional: true, params: { latest: '2' } });
  expect(planSteps(BUNDLE_BY_NAME.quarterly.steps, (j) => j === 'nport').steps.find((s) => s.job === 'intl-style-history')!.action).toBe('skip');
  expect(planSteps(BUNDLE_BY_NAME.quarterly.steps, (j) => j === 'intl-style-history')).toMatchObject({ ok: true, stoppedBy: null });
});

type Call = { sql: string; params: unknown[] };
const tsv = (head: string[], rows: string[][]) => Buffer.from([head.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n') + '\n');
const storedZip = (files: Record<string, Buffer>) => zipOf(files, { stored: true });
const ISIN = { A: 'GB0000000001', B: 'JP0000000002', C: 'DE0000000003' };
const ZIP = storedZip({
  'FUND_REPORTED_HOLDING.tsv': tsv(['ACCESSION_NUMBER', 'HOLDING_ID', 'ASSET_CAT', 'ISSUER_TYPE', 'INVESTMENT_COUNTRY', 'CURRENCY_VALUE'], [
    ['R1', 'h1', 'EC', 'CORP', 'GB', '600'], ['R1', 'h2', 'EC', 'CORP', 'JP', '300'], ['R1', 'h3', 'EC', 'CORP', 'DE', '100'],
    ['R3', 'h4', 'EC', 'CORP', 'GB', '200'], ['R3', 'h5', 'EC', 'CORP', 'JP', '100'], ['R4', 'h6', 'EC', 'CORP', 'GB', '100'], ['R4', 'h7', 'EC', 'CORP', 'DE', '300'],
    ['F1', 'h8', 'EC', 'CORP', 'GB', '60'], ['F1', 'h9', 'EC', 'CORP', 'JP', '50'],
  ]),
  'IDENTIFIERS.tsv': tsv(['HOLDING_ID', 'IDENTIFIER_ISIN'], [['h1', ISIN.A], ['h2', ISIN.B], ['h3', ISIN.C], ['h4', ISIN.A], ['h5', ISIN.B], ['h6', ISIN.A], ['h7', ISIN.C], ['h8', ISIN.A], ['h9', ISIN.B]]),
});
const URL3 = 'https://www.sec.gov/files/dera/data/form-n-port-data-sets/2026q3_nport.zip';
const URL2 = 'https://www.sec.gov/files/dera/data/form-n-port-data-sets/2026q2_nport.zip';
const T0 = Date.UTC(2027, 0, 6, 3, 0, 0);

interface Opts { failUrl?: string; listFails?: boolean; lateAtFilingsOf?: string; noFilings?: string[]; refTickers?: string[]; countFails?: boolean }
async function runJob(params: Record<string, string>, done: Set<string>, o: Opts = {}) {
  const calls: Call[] = []; const logs: string[] = []; const saved: string[] = [];
  let late = false;
  const clock = () => (late ? T0 + 361 * 60_000 : T0);
  const sec = {
    requestCount: 0,
    getText: async () => { if (o.listFails) throw new Error('GET https://www.sec.gov/data-research/sec-markets-data/form-n-port-data-sets -> 503'); return `<a href="${URL3}">2026 Q3</a> <a href="${URL2}">2026 Q2</a>`; },
    head: async (url: string) => ({ status: 200, length: ZIP.length, etag: `etag-${url.slice(-16)}`, lastModified: 'Wed, 07 Oct 2026 16:13:21 GMT', acceptRanges: true }),
    getRange: async (url: string, a: number, b: number) => { if (url === o.failUrl) throw new Error(`GET ${url} -> 503\n    at RemoteZip.list (remote-zip.ts:94)`); return ZIP.subarray(a, b + 1); },
  };
  const raw = {
    isCurrent: async (_s: string, url: string) => (done.has(url) ? { downloaded_at: '2026-12-01' } : null),
    save: async (_s: string, url: string) => { saved.push(url); done.add(url); },
  };
  const refTickers = o.refTickers ?? ['ACWX', 'SCZ', 'EFV', 'EFG'];
  const db = {
    query: async (sql: string, p: unknown[] = []) => {
      calls.push({ sql, params: p });
      if (/FROM nport_filings WHERE dataset = \$1/.test(sql)) {
        if (p[0] === o.lateAtFilingsOf) late = true;
        if (o.noFilings?.includes(String(p[0]))) return { rows: [], rowCount: 0 };
        return { rows: [['R1', 'S_ACWX'], ['R2', 'S_SCZ'], ['R3', 'S_EFV'], ['R4', 'S_EFG'], ['F1', 'S_F']].map(([accession, series_id]) => ({ accession, series_id, report_date: p[0] === '2026q3_nport' ? '2026-07-31' : '2026-04-30', filing_date: '2026-09-25' })), rowCount: 5 };
      }
      if (/SELECT DISTINCT ON \(sc\.ticker\) sc\.ticker, sc\.series_id/.test(sql)) return { rows: [['ACWX', 'S_ACWX'], ['SCZ', 'S_SCZ'], ['EFV', 'S_EFV'], ['EFG', 'S_EFG']].filter(([t]) => refTickers.includes(t!)).map(([ticker, series_id]) => ({ ticker, series_id })), rowCount: 4 };
      if (/^INSERT INTO fund_intl_style_history/.test(sql)) return { rows: [], rowCount: (p[0] as unknown[]).length };
      if (/FROM fund_intl_style_history/.test(sql)) { if (o.countFails) throw new Error('connection reset\n    at Stack.frame'); return { rows: [{ funds: '4', reports: '8' }], rowCount: 1 }; }
      return { rows: [], rowCount: 0 };
    },
  };
  const ctx = { db, sec, raw, settings: defaultSettings(), env: {}, log: (m: string) => logs.push(m) } as unknown as JobContext;
  const totals = await runIntlStyleHistory(ctx, params, clock);
  const written = calls.filter((c) => /^INSERT INTO fund_intl_style_history/.test(c.sql)).map((c) => (c.params[3] as string[])[0]);
  for (const c of calls) expect(c.sql).not.toMatch(/\bDELETE\b|\bTRUNCATE\b|\bDROP\b/);
  return { totals, partial: partialOf(totals), calls, logs, saved, written };
}
const CLOSING = 'A data set named here is not marked as read, so a later run that asks for it reads it again: the quarterly run asks for the two newest; for an older one, start the job by hand. A data set already read is skipped.';

describe('(2) the job through its run: what is not read ends the run partial, with a plain message, never an error', () => {
  it('everything asked for read: not partial', async () => {
    const r = await runJob({ latest: '2' }, new Set<string>());
    expect(r.partial).toBeNull();
    expect(r.written).toEqual(['2026q2_nport', '2026q3_nport']);
    expect(r.saved).toEqual([`${URL2}#INTL_STYLE_DONE`, `${URL3}#INTL_STYLE_DONE`]);
    const done = new Set<string>(r.saved);
    const again = await runJob({ latest: '2' }, done);
    expect(again.partial).toBeNull();
    expect(again.written).toEqual([]);
    expect(again.totals.skipped).toBe(2);
  });
  it('a data set that cannot be read: the other is still read and marked; the run ends partial naming it, and nothing is thrown', async () => {
    const r = await runJob({ latest: '2' }, new Set<string>(), { failUrl: URL3 });
    expect(r.written).toEqual(['2026q2_nport']);
    expect(r.saved).toEqual([`${URL2}#INTL_STYLE_DONE`]);
    expect(r.totals.failed).toBe(1);
    expect(r.partial).toBe(`Part of the international history was not read: 2026q3_nport could not be read (GET ${URL3} -> 503). ${CLOSING}`);
    expect(r.logs.join('\n')).toContain(`2026q3_nport: FAILED, GET ${URL3} -> 503; it is not marked as read (a later run that asks for it reads it again)`);
  });
  it('the closing count cannot be read: a warning in the log; the run is not partial for it (what was read is written and marked)', async () => {
    const r = await runJob({ latest: '2' }, new Set<string>(), { countFails: true });
    expect(r.written).toEqual(['2026q2_nport', '2026q3_nport']);
    expect(r.saved).toHaveLength(2);
    expect(r.partial).toBeNull();
    expect(r.logs.join('\n')).toContain("WARNING: the international history's count could not be read (connection reset)");
  });
  it('the SEC\'s list of data sets cannot be read: nothing read; partial, naming it', async () => {
    const r = await runJob({ latest: '2' }, new Set<string>(), { listFails: true });
    expect(r.written).toEqual([]);
    expect(r.saved).toEqual([]);
    expect(r.partial).toBe(`Part of the international history was not read: the SEC's list of quarterly Form N-PORT data sets could not be read (GET https://www.sec.gov/data-research/sec-markets-data/form-n-port-data-sets -> 503). ${CLOSING}`);
  });
  it('its own time limit: the data set being read is not written or marked, the ones not reached are named; partial', async () => {
    const r = await runJob({ latest: '2' }, new Set<string>(), { lateAtFilingsOf: '2026q2_nport' });
    expect(r.written).toEqual([]);
    expect(r.saved).toEqual([]);
    expect(r.totals.stopped).toBe(1);
    expect(r.partial).toBe(`Part of the international history was not read: the job stopped at its own time limit of 360 minutes while reading 2026q2_nport; not reached before that limit: 2026q3_nport. ${CLOSING}`);
  });
  it('a data set with no filings on file, or not read on the reference index funds\' scale: named; partial', async () => {
    const none = await runJob({ latest: '2' }, new Set<string>(), { noFilings: ['2026q2_nport'] });
    expect(none.written).toEqual(['2026q3_nport']);
    expect(none.partial).toBe(`Part of the international history was not read: 2026q2_nport has no filings on file (the nport job loads them). ${CLOSING}`);
    const scale = await runJob({ quarters: '2026q3' }, new Set<string>(), { refTickers: ['ACWX', 'SCZ', 'EFG'] });
    expect(scale.written).toEqual([]);
    expect(scale.partial).toBe(`Part of the international history was not read: 2026q3_nport was not read on the reference index funds' scale (its log says why). ${CLOSING}`);
  });
});

