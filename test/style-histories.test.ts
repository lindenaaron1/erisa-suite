// The job that reads both histories from one download of each quarterly data set: the same rows and the same marks as
// the two jobs one after the other, with the two large tables asked from the SEC once instead of twice.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { intlStyleHistoryJob } from '../src/ingest/intl-style-history.js';
import { KEPT_UNDER, styleHistoriesJob, TABLES_READ_TWICE } from '../src/ingest/style-histories.js';
import { styleHistoryJob } from '../src/ingest/style-history.js';
import { partialOf, type JobContext } from '../src/jobs/types.js';
import { plainSettings } from './helpers/settings.js';
import { zipOf } from './helpers/zip.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

const tsv = (head: string[], rows: string[][]) => Buffer.from([head.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n') + '\n');
const ISIN = { A: 'GB0000000001', B: 'JP0000000002', C: 'DE0000000003' };
const HOLDING = ['ACCESSION_NUMBER', 'HOLDING_ID', 'ISSUER_NAME', 'ISSUER_CUSIP', 'ASSET_CAT', 'ISSUER_TYPE', 'INVESTMENT_COUNTRY', 'CURRENCY_VALUE'];
const US = [['AAA', '111111101'], ['BBB', '222222202'], ['CCC', '333333303']] as const;

/** One quarter's data set: the four reference index funds, an international fund, a U.S. stock fund, a mixed fund. */
function dataset(q: string, k: number, more: { holdings?: string[][]; ids?: string[][] } = {}): Buffer {
  const holdings: string[][] = []; const ids: string[][] = []; const lending: string[][] = [];
  const abroad = (acc: string, parts: Array<[keyof typeof ISIN, number]>) => {
    for (const [isin, value] of parts) {
      const id = `${acc}-${isin}`;
      holdings.push([acc, id, `Company ${isin}`, 'N/A', 'EC', 'CORP', ISIN[isin].slice(0, 2), String(value)]);
      ids.push([id, ISIN[isin], '']);
    }
  };
  abroad(`${q}-R1`, [['A', 600 + k], ['B', 300], ['C', 100]]);
  abroad(`${q}-R3`, [['A', 200], ['B', 100 + k]]);
  abroad(`${q}-R4`, [['A', 100], ['C', 300 + k]]);
  abroad(`${q}-F1`, [['A', 60 + k], ['B', 50]]);
  // many rows, so the two large tables are larger than the directory of the zip file
  for (let i = 0; i < 240; i++) {
    const [ticker, cusip] = US[i % US.length]!;
    const id = `${q}-U1-${i}`;
    holdings.push([`${q}-U1`, id, `${ticker} Inc.`, cusip, i % 17 === 0 ? 'EP' : 'EC', 'CORP', 'US', String(1000 + ((i * 37 + k) % 91))]);
    ids.push([id, `US${cusip}0`, i % 5 === 0 ? '' : ticker]);
    if (i % 40 === 0) lending.push([id, 'Y', String(5 + i)]);
  }
  for (let i = 0; i < 30; i++) {
    const id = `${q}-B1-${i}`;
    holdings.push([`${q}-B1`, id, 'A borrower', '444444404', i % 3 === 0 ? 'EC' : 'DBT', i % 3 === 0 ? 'CORP' : 'UST', 'US', String(500 + i + k)]);
    ids.push([id, '', i % 3 === 0 ? 'AAA' : '']);
  }
  holdings.push(...(more.holdings ?? [])); ids.push(...(more.ids ?? []));
  return zipOf({
    'SECURITIES_LENDING.tsv': tsv(['HOLDING_ID', 'IS_CASH_COLLATERAL', 'CASH_COLLATERAL_AMOUNT'], lending),
    'FUND_REPORTED_HOLDING.tsv': tsv(HOLDING, holdings),
    'IDENTIFIERS.tsv': tsv(['HOLDING_ID', 'IDENTIFIER_ISIN', 'IDENTIFIER_TICKER'], ids),
  });
}

const URL3 = 'https://www.sec.gov/files/dera/data/form-n-port-data-sets/2099q3_nport.zip';
const URL2 = 'https://www.sec.gov/files/dera/data/form-n-port-data-sets/2099q2_nport.zip';
// the newer data set also carries a report of the earlier quarter, filed again later
const ZIPS: Record<string, Buffer> = {
  [URL3]: dataset('Q3', 3, {
    holdings: [['Q3-F0', 'Q3-F0-A', 'Company A', 'N/A', 'EC', 'CORP', 'GB', '70'], ['Q3-F0', 'Q3-F0-B', 'Company B', 'N/A', 'EC', 'CORP', 'JP', '30']],
    ids: [['Q3-F0-A', ISIN.A, ''], ['Q3-F0-B', ISIN.B, '']],
  }),
  [URL2]: dataset('Q2', 2),
};

/** Where the two large tables lie in a zip file. */
function largeTables(zip: Buffer): Array<{ from: number; to: number }> {
  return TABLES_READ_TWICE.map((name) => {
    const at = zip.indexOf(Buffer.from(name));
    const from = at + name.length;
    return { from, to: from + zip.readUInt32LE(at - 30 + 18) - 1 };
  });
}

interface World { ctx: JobContext; marks: Set<string>; saved: string[]; logs: string[]; folder: string; bytesOfLargeTables: () => number; keptAt: Map<string, number>; stop: AbortController }
/** Stand-ins for the SEC and for the list of what was downloaded; the database is the real one. */
function world(dataFolder: string, marks = new Set<string>(), o: { stopAt?: string } = {}): World {
  const saved: string[] = []; const logs: string[] = []; const keptAt = new Map<string, number>();
  const stop = new AbortController();
  const folder = path.join(dataFolder, ...KEPT_UNDER);
  let large = 0;
  const sec = {
    requestCount: 0,
    getText: async () => `<a href="${URL3}">2099 Q3</a> <a href="${URL2}">2099 Q2</a>`,
    head: async (url: string) => ({ status: 200, length: ZIPS[url]!.length, etag: `etag-${url.slice(-16)}`, lastModified: 'Wed, 07 Oct 2099 16:13:21 GMT', acceptRanges: true }),
    getRange: async (url: string, a: number, b: number) => {
      const zip = ZIPS[url]!;
      // the end of the file, where the list of its tables is, is not a read of a table
      if (b !== zip.length - 1) for (const t of largeTables(zip)) large += Math.max(0, Math.min(b, t.to) - Math.max(a, t.from) + 1);
      if (o.stopAt === url && b !== zip.length - 1 && largeTables(zip).some((t) => a <= t.to && b >= t.from)) stop.abort(new DOMException('The job was stopped', 'AbortError'));
      return zip.subarray(a, b + 1);
    },
  };
  const raw = {
    isCurrent: async (_s: string, url: string) => (marks.has(url) ? { downloaded_at: '2099-12-01' } : null),
    save: async (_s: string, url: string) => { saved.push(url); marks.add(url); keptAt.set(url, existsSync(folder) ? readdirSync(folder).length : 0); },
  };
  const settings = plainSettings();
  const ctx = {
    db: client, sec, raw, env: { dataFolder }, signal: stop.signal, log: (m: string) => logs.push(m),
    settings: { ...settings, peers: { ...settings.peers, intlReferenceFunds: { standard: ['ZZSTD'], small: ['ZZSML'], value: ['ZZVAL'], growth: ['ZZGRO'] } } },
  } as unknown as JobContext;
  return { ctx, marks, saved, logs, folder, bytesOfLargeTables: () => large, keptAt, stop };
}

const LARGE = Object.values(ZIPS).reduce((n, zip) => n + largeTables(zip).reduce((m, t) => m + t.to - t.from + 1, 0), 0);

describe.skipIf(!client)('both histories from one download of each data set (database)', () => {
  const db = () => client!;
  let dataFolder = '';
  /** Every row of both histories, without the time it was written. */
  const rows = async () => ({
    style: (await db().query(`SELECT (to_jsonb(t) - 'computed_at')::text AS row FROM fund_style_history t ORDER BY series_id, as_of`)).rows.map((r) => r.row as string),
    intl: (await db().query(`SELECT (to_jsonb(t) - 'computed_at')::text AS row FROM fund_intl_style_history t ORDER BY series_id, as_of`)).rows.map((r) => r.row as string),
  });
  /** The two jobs one after the other, as before. */
  const oneAfterTheOther = async (w: World, params: Record<string, string>) => {
    const style = await styleHistoryJob.run(w.ctx, params);
    const intl = await intlStyleHistoryJob.run(w.ctx, params);
    return { style, intl };
  };

  beforeAll(async () => {
    dataFolder = mkdtempSync(path.join(os.tmpdir(), 'style-histories-'));
    await db().query('BEGIN');
    const funds: Array<[string, string | null]> = [['S_T_STD', 'ZZSTD'], ['S_T_SML', 'ZZSML'], ['S_T_VAL', 'ZZVAL'], ['S_T_GRO', 'ZZGRO'], ['S_T_F', null], ['S_T_US', null], ['S_T_BAL', null]];
    for (const [sid, ticker] of funds) {
      await db().query(`INSERT INTO funds (series_id, name, is_etf) VALUES ($1, 'Example fund (made up)', $2)`, [sid, ticker !== null]);
      await db().query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, $2, $3)`, [`C_${sid}`, sid, ticker]);
    }
    for (const [i, [ticker]] of US.entries()) {
      await db().query(`INSERT INTO company_tickers (ticker, cik) VALUES ($1, $2)`, [ticker, `99000${i}`]);
      await db().query(`INSERT INTO company_profile (cik, name, cap_percentile, style_score) VALUES ($1, $2, $3, $4)`, [`99000${i}`, `${ticker} Inc.`, [92, 41, 8][i], [-0.6, 0.1, 0.8][i]]);
    }
    const filing = (acc: string, sid: string, report: string, filed: string, ds: string) => db().query(`INSERT INTO nport_filings (accession, series_id, report_date, filing_date, dataset) VALUES ($1, $2, $3, $4, $5)`, [acc, sid, report, filed, ds]);
    for (const [q, report, filed] of [['Q3', '2099-07-31', '2099-09-25'], ['Q2', '2099-04-30', '2099-06-25']] as const) {
      for (const [n, sid] of [['R1', 'S_T_STD'], ['R2', 'S_T_SML'], ['R3', 'S_T_VAL'], ['R4', 'S_T_GRO'], ['F1', 'S_T_F'], ['U1', 'S_T_US'], ['B1', 'S_T_BAL']]) await filing(`${q}-${n}`, sid!, report, filed, `2099${q.toLowerCase()}_nport`);
    }
    await filing('Q3-F0', 'S_T_F', '2099-04-30', '2099-08-02', '2099q3_nport');
    await db().query('SAVEPOINT made_up');
  });
  beforeEach(async () => { if (client) await db().query('ROLLBACK TO SAVEPOINT made_up'); });
  afterAll(async () => {
    if (client) { await client.query('ROLLBACK').catch(() => undefined); await client.end(); }
    if (dataFolder) rmSync(dataFolder, { recursive: true, force: true });
  });

  it('the same rows and marks as the two jobs one after the other, and the large tables asked from the SEC once', async () => {
    const before = world(dataFolder);
    const old = await oneAfterTheOther(before, { latest: '2' });
    const wanted = await rows();
    // the made-up market is not empty: size and style figures, both histories, and the report filed again
    expect(wanted.style).toHaveLength(12);
    expect(wanted.style.some((r) => /"size_percentile": [0-9]/.test(r))).toBe(true);
    expect(wanted.style.some((r) => /"mix_ex_collateral": \{/.test(r))).toBe(true);
    expect(wanted.intl).toHaveLength(8);
    expect(wanted.intl.find((r) => r.includes('"S_T_F"') && r.includes('2099-04-30'))).toContain('"accession": "Q3-F0"');
    expect(before.bytesOfLargeTables()).toBe(2 * LARGE);

    await db().query('ROLLBACK TO SAVEPOINT made_up');
    const w = world(dataFolder);
    const totals = await styleHistoriesJob.run(w.ctx, { latest: '2' });
    expect(await rows()).toEqual(wanted);
    expect(w.marks).toEqual(before.marks);
    expect(w.saved).toEqual([`${URL3}#STYLE_DONE`, `${URL3}#INTL_STYLE_DONE`, `${URL2}#STYLE_DONE`, `${URL2}#INTL_STYLE_DONE`]);
    expect(w.bytesOfLargeTables()).toBe(LARGE);
    // the counts of both jobs, the international ones under their own names
    expect(partialOf(totals)).toBeNull();
    for (const [k, v] of Object.entries(old.style)) expect([k, totals[k]]).toEqual([k, v]);
    // one row fewer was written: the newer data set is read first here, and the earlier filing of the report filed
    // twice does not replace the later one (read oldest first, it is written and then replaced)
    for (const [k, v] of Object.entries(old.intl)) expect([k, totals[`intl_${k}`]]).toEqual([k, k === 'reports' ? v - 1 : v]);
    // both tables lay on disk when the first history was done, and nothing is left at the end
    expect(w.keptAt.get(`${URL3}#STYLE_DONE`)).toBe(2);
    expect(w.keptAt.get(`${URL2}#STYLE_DONE`)).toBe(2);
    expect(existsSync(w.folder)).toBe(false);
  });

  it('a second run reads nothing again', async () => {
    const w = world(dataFolder);
    await styleHistoriesJob.run(w.ctx, { latest: '2' });
    const wanted = await rows();
    const again = world(dataFolder, w.marks);
    const totals = await styleHistoriesJob.run(again.ctx, { latest: '2' });
    expect(again.bytesOfLargeTables()).toBe(0);
    expect(again.saved).toEqual([]);
    expect(totals).toMatchObject({ quarters: 0, skipped: 2, intl_quarters: 0, intl_skipped: 2 });
    expect(await rows()).toEqual(wanted);
  });

  it('a data set one history has on file already is read for the other alone, and not kept on disk', async () => {
    const all = world(dataFolder);
    await oneAfterTheOther(all, { latest: '2' });
    const wanted = await rows();
    await db().query('ROLLBACK TO SAVEPOINT made_up');
    const first = world(dataFolder);
    await styleHistoryJob.run(first.ctx, { quarters: '2099q3' });
    const w = world(dataFolder, first.marks);
    await styleHistoriesJob.run(w.ctx, { latest: '2' });
    expect(w.saved).toEqual([`${URL3}#INTL_STYLE_DONE`, `${URL2}#STYLE_DONE`, `${URL2}#INTL_STYLE_DONE`]);
    expect(w.keptAt.get(`${URL3}#INTL_STYLE_DONE`)).toBe(0);
    expect(await rows()).toEqual(wanted);
    expect(existsSync(w.folder)).toBe(false);
  });

  it('force=true reads and writes everything again, to the same rows', async () => {
    const w = world(dataFolder);
    await styleHistoriesJob.run(w.ctx, { latest: '2' });
    const wanted = await rows();
    const again = world(dataFolder, w.marks);
    const totals = await styleHistoriesJob.run(again.ctx, { latest: '2', force: 'true' });
    expect(again.bytesOfLargeTables()).toBe(LARGE);
    expect(totals).toMatchObject({ quarters: 2, skipped: 0, intl_quarters: 2, intl_skipped: 0 });
    expect(await rows()).toEqual(wanted);
  });

  it('a stop in the middle leaves nothing on disk and marks only what was written; the next run reads the rest, nothing twice', async () => {
    const all = world(dataFolder);
    await oneAfterTheOther(all, { latest: '2' });
    const wanted = await rows();
    await db().query('ROLLBACK TO SAVEPOINT made_up');
    const w = world(dataFolder, new Set<string>(), { stopAt: URL2 });
    await expect(styleHistoriesJob.run(w.ctx, { latest: '2' })).rejects.toMatchObject({ name: 'AbortError' });
    expect(existsSync(w.folder)).toBe(false);
    expect(w.saved.slice(0, 2)).toEqual([`${URL3}#STYLE_DONE`, `${URL3}#INTL_STYLE_DONE`]);
    expect(w.saved).not.toContain(`${URL2}#INTL_STYLE_DONE`);
    const next = world(dataFolder, w.marks);
    const totals = await styleHistoriesJob.run(next.ctx, { latest: '2' });
    expect(partialOf(totals)).toBeNull();
    expect(next.marks).toEqual(all.marks);
    expect(next.saved.every((m) => m.startsWith(URL2))).toBe(true);
    expect(await rows()).toEqual(wanted);
  });

  it('a data set the international history cannot read on its scale: the run is partial and names it, as that job does, and the other history is on file', async () => {
    await db().query(`DELETE FROM nport_filings WHERE accession = 'Q2-R3'`);
    await db().query('SAVEPOINT without_reference');
    const before = world(dataFolder);
    const old = await oneAfterTheOther(before, { latest: '2' });
    const wanted = await rows();
    expect(partialOf(old.intl)).toContain("2099q2_nport was not read on the reference index funds' scale");
    await db().query('ROLLBACK TO SAVEPOINT without_reference');
    const w = world(dataFolder);
    const totals = await styleHistoriesJob.run(w.ctx, { latest: '2' });
    expect(partialOf(totals)).toBe(partialOf(old.intl));
    expect(w.marks).toEqual(before.marks);
    expect(w.marks.has(`${URL2}#STYLE_DONE`)).toBe(true);
    expect(w.marks.has(`${URL2}#INTL_STYLE_DONE`)).toBe(false);
    expect(await rows()).toEqual(wanted);
    expect(existsSync(w.folder)).toBe(false);
  });
});
