// The managers job through its run: prospectus filings are asked for ahead of the one being read, and everything is read
// and saved one filing after the other in the order of the list; a filing whose download failed is not recorded as read.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { FILINGS_AHEAD, managersJob } from '../src/ingest/managers.js';
import { partialOf } from '../src/jobs/types.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

const FILINGS = 7;
const adsh = (k: number) => `0000000009-26-00000${k}`;
/** Filing k covers FILINGS - k + 1 funds, so the job's order (most funds first) is 1, 2, 3 and so on. */
const fundsOf = (k: number) => Array.from({ length: FILINGS - k + 1 }, (_, i) => ({ series: `S7000${k}${i}`, name: `Alder ${'ABCDEFG'[k - 1]}${i} Fund`, manager: `Pat${'abcdefg'[k - 1]} Rowan${'hijklmn'[i]}` }));
const filler = (n: number) => Array.from({ length: n }, (_, i) => `<p>The fund invests mainly in stocks of companies, line ${i} of its summary.</p>`).join('');
/** A made-up prospectus: each fund's summary with its own manager, and the heading that ends the summary. */
const prospectus = (k: number, since = `${2010 + k}`) => `<html><body>${fundsOf(k).map((f) => `<p>${f.name}</p>${filler(24)}<p>Management</p><p>Portfolio Managers</p><p>${f.manager} has managed the Fund since ${since}.</p><p>Purchase and Sale of Fund Shares</p>${filler(3)}`).join('')}</body></html>`;

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

interface Opts { /** what every manager's line says after "since" */ since?: string;  fail?: Record<number, string>; /** fails the first time it is asked for, and answers after that */ failFirst?: Record<number, string>; stopAtFiling?: number }
function standIn(o: Opts = {}) {
  const asked: string[] = [];
  const stop = new AbortController();
  let open = 0; let mostOpen = 0;
  const failedOnce = new Set<number>();
  const filingOf = (url: string) => Number(/0000000009260*(\d+)\//.exec(url)![1]);
  const answer = async <T>(url: string, body: () => T): Promise<T> => {
    const k = filingOf(url);
    asked.push(url.replace('https://www.sec.gov/Archives/edgar/data/9/', ''));
    open += 1; mostOpen = Math.max(mostOpen, open);
    try {
      // a later filing answers sooner
      await wait(3 * (FILINGS - k) + 2);
      if (o.stopAtFiling === k) { stop.abort(new DOMException('The job was stopped', 'AbortError')); stop.signal.throwIfAborted(); }
      if (o.fail?.[k]) throw new Error(`GET ${url} -> ${o.fail[k]}`);
      if (o.failFirst?.[k] && !failedOnce.has(k)) { failedOnce.add(k); throw new Error(`GET ${url} -> ${o.failFirst[k]}`); }
      return body();
    } finally { open -= 1; }
  };
  const sec = {
    getJson: (url: string) => answer(url, () => ({ directory: { item: [{ name: 'cover-index.htm', size: '99999' }, { name: 'small.htm', size: '100' }, { name: 'prospectus.htm', size: '50000' }] } })),
    getBuffer: (url: string) => answer(url, () => Buffer.from(prospectus(filingOf(url), o.since))),
  };
  return { sec, asked, stop, mostOpen: () => mostOpen };
}

describe.skipIf(!hasDatabase())('fund managers from prospectuses', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => {
    database = await ownDatabase();
    for (let k = 1; k <= FILINGS; k++) {
      await query(`INSERT INTO rr_submissions (adsh, cik, form, filed) VALUES ($1, '9', '485BPOS', $2)`, [adsh(k), `2026-0${k}-15`]);
      for (const f of fundsOf(k)) {
        await query(`INSERT INTO funds (series_id, cik, name) VALUES ($1, '9', $2)`, [f.series, f.name]);
        await query(`INSERT INTO rr_series_classes (adsh, series_id, series_name, class_id) VALUES ($1, $2, $3, $4)`, [adsh(k), f.series, f.name, `C${f.series.slice(1)}`]);
      }
    }
  });
  beforeEach(async () => { await query('TRUNCATE managers, manager_parses RESTART IDENTITY'); });
  afterAll(async () => { await database?.drop(); });

  const run = (s: ReturnType<typeof standIn>, params: Record<string, string> = {}) => {
    const steps: number[] = [];
    const ctx = Object.assign(worldContext(), { sec: s.sec, signal: s.stop.signal, progress: (done: number) => { steps.push(done); } });
    return { steps, result: managersJob.run(ctx as never, params) };
  };
  const all = Array.from({ length: FILINGS }, (_, i) => i + 1).flatMap((k) => fundsOf(k).map((f) => ({ ...f, k })));

  it('names on file that hold a title are corrected without reading the prospectus again; those entered by hand stay', async () => {
    for (const f of all) await query(`INSERT INTO manager_parses (series_id, accession, status) VALUES ($1, $2, 'ok')`, [f.series, adsh(f.k)]);
    const [a, b] = all as [typeof all[number], typeof all[number]];
    const add = (f: typeof a, name: string, accession: string | null = adsh(f.k)) => query(`INSERT INTO managers (series_id, name, start_year, accession, confidence) VALUES ($1, $2, 2015, $3, 0.9)`, [f.series, name, accession]);
    for (const name of ['CFA Director', 'Officer Dana Kimball', 'Robin Alder']) await add(a, name);
    for (const name of ['Officer Dana Kimball', 'Dana Kimball']) await add(b, name);
    await add(b, 'Head Trader', null);
    const s = standIn();
    await run(s).result;
    expect(s.asked).toEqual([]);
    expect(await query('SELECT series_id, name FROM managers ORDER BY series_id, name')).toEqual([
      { series_id: a.series, name: 'Dana Kimball' }, { series_id: a.series, name: 'Robin Alder' }, { series_id: b.series, name: 'Dana Kimball' }, { series_id: b.series, name: 'Head Trader' }]);
  });

  it('every fund gets the managers of its own filing, saved in the order of the list, each address asked for once', async () => {
    const s = standIn();
    const r = run(s);
    const counts = await r.result;
    expect(partialOf(counts)).toBeNull();
    expect(counts).toMatchObject({ funds: all.length, filings: FILINGS, documents: FILINGS, ok: all.length, managers: all.length, not_read: 0 });
    expect(r.steps).toEqual([0, 1, 2, 3, 4, 5, 6]);
    // saved one after the other in the order of the list, whichever filing answered first
    const saved = await query<{ series_id: string; name: string; start_year: number; accession: string }>('SELECT series_id, name, start_year, accession FROM managers ORDER BY id');
    expect(saved).toEqual(all.map((f) => ({ series_id: f.series, name: f.manager, start_year: 2010 + f.k, accession: adsh(f.k) })));
    const parses = await query<{ series_id: string; status: string; url: string }>('SELECT series_id, status, url FROM manager_parses ORDER BY parsed_at, series_id');
    expect(parses.map((p) => p.series_id)).toEqual(all.map((f) => f.series));
    expect(parses.every((p) => p.status === 'ok' && p.url.endsWith('/prospectus.htm'))).toBe(true);
    // the list of documents and the largest document of every filing, once each, and several under way at a time
    expect([...s.asked].sort()).toEqual(Array.from({ length: FILINGS }, (_, i) => i + 1).flatMap((k) => [`${adsh(k).replace(/-/g, '')}/index.json`, `${adsh(k).replace(/-/g, '')}/prospectus.htm`]).sort());
    expect(s.mostOpen()).toBeGreaterThan(1);
    expect(s.mostOpen()).toBeLessThanOrEqual(FILINGS_AHEAD);
    // a second run has nothing to read
    const again = standIn();
    expect(await run(again).result).toMatchObject({ filings: 0, already_read: all.length });
    expect(again.asked).toEqual([]);
  });

  it('"since inception" is the date on file, unless the fund\'s own returns begin long before it', async () => {
    const [known, early] = fundsOf(FILINGS - 1);
    await query(`UPDATE funds SET inception_date = '2023-12-15', first_nport_month = CASE series_id WHEN $1 THEN DATE '2023-12-01' ELSE DATE '2019-08-01' END WHERE series_id = ANY($2)`, [known!.series, [known!.series, early!.series]]);
    try {
      await run(standIn({ since: 'its inception, and makes the investment decisions of the Fund together with a team of analysts' })).result;
      expect(await query('SELECT series_id, start_year, start_month FROM managers WHERE series_id = ANY($1) ORDER BY series_id', [[known!.series, early!.series]])).toEqual([
        { series_id: known!.series, start_year: 2023, start_month: 12 }, { series_id: early!.series, start_year: null, start_month: null },
      ]);
    } finally { await query('UPDATE funds SET inception_date = NULL, first_nport_month = NULL'); }
  });

  it('a filing whose download failed is not recorded as read: the run ends in part, and the next run reads it', async () => {
    const s = standIn({ fail: { 3: '503' } });
    const counts = await run(s).result;
    expect(counts).toMatchObject({ ok: all.length - fundsOf(3).length, not_read: 1, no_document: 0 });
    expect(partialOf(counts)).toBe('1 of 7 prospectus filings could not be read from the SEC. They are not recorded as read: the next run of this job reads them again.');
    // it was asked for at its turn and once more at the end
    expect(s.asked.filter((a) => a.startsWith(adsh(3).replace(/-/g, '')))).toHaveLength(2);
    expect(await query('SELECT 1 FROM manager_parses WHERE accession = $1', [adsh(3)])).toEqual([]);
    const next = standIn();
    const second = await run(next).result;
    expect(partialOf(second)).toBeNull();
    expect(second).toMatchObject({ filings: 1, ok: fundsOf(3).length });
    expect(next.asked.every((a) => a.startsWith(adsh(3).replace(/-/g, '')))).toBe(true);
    expect(Number((await query<{ n: string }>('SELECT COUNT(*) AS n FROM managers'))[0]!.n)).toBe(all.length);
  });

  it('a filing the SEC did not give at first is asked for once more at the end of the same run, and then nothing is missing', async () => {
    const s = standIn({ failFirst: { 2: '502', 5: '502' } });
    const log: string[] = [];
    const ctx = Object.assign(worldContext(), { sec: s.sec, signal: s.stop.signal, log: (m: string) => { log.push(m); } });
    const counts = await managersJob.run(ctx as never, {});
    expect(partialOf(counts)).toBeNull();
    expect(counts).toMatchObject({ filings: FILINGS, ok: all.length, managers: all.length, not_read: 0, no_document: 0 });
    expect(log).toContain('2 of 7 prospectus filings could not be read; trying them once more');
    expect(log.filter((l) => l.includes('it is tried once more at the end'))).toHaveLength(2);
    // the two filings come last, in the order of the list; every fund has the managers of its own filing
    const order = (await query<{ accession: string }>('SELECT accession FROM manager_parses ORDER BY parsed_at, series_id')).map((r) => r.accession).filter((a, i, l) => l.indexOf(a) === i);
    expect(order).toEqual([1, 3, 4, 6, 7, 2, 5].map(adsh));
    expect(await query('SELECT series_id, name, accession FROM managers ORDER BY series_id')).toEqual([...all].sort((a, b) => a.series.localeCompare(b.series)).map((f) => ({ series_id: f.series, name: f.manager, accession: adsh(f.k) })));
    // the list of documents of each of the two was asked for twice, nothing else
    const twice = s.asked.filter((a, i, l) => l.indexOf(a) !== i);
    expect(twice.sort()).toEqual([2, 5].map((k) => `${adsh(k).replace(/-/g, '')}/index.json`));
    // a second run has nothing to read
    expect(await run(standIn()).result).toMatchObject({ filings: 0, already_read: all.length });
  });

  it('a filing the SEC no longer has is recorded as one without a document, and not asked for again', async () => {
    const s = standIn({ fail: { 2: '404' } });
    const counts = await run(s).result;
    expect(partialOf(counts)).toBeNull();
    expect(counts).toMatchObject({ not_read: 0, no_document: fundsOf(2).length });
    expect((await query<{ status: string }>('SELECT DISTINCT status FROM manager_parses WHERE accession = $1', [adsh(2)]))).toEqual([{ status: 'no_document' }]);
    const next = standIn();
    expect(await run(next).result).toMatchObject({ filings: 0 });
  });

  it('a block of the SEC is no missing filing: it is not recorded, and the next run asks again', async () => {
    const counts = await run(standIn({ fail: { 2: '403' } })).result;
    expect(counts).toMatchObject({ not_read: 1, no_document: 0 });
    expect(await query('SELECT 1 FROM manager_parses WHERE accession = $1', [adsh(2)])).toEqual([]);
    expect(await run(standIn()).result).toMatchObject({ filings: 1, ok: fundsOf(2).length });
  });

  it('a stop is not recorded as a filing that could not be read; the next run reads the rest, nothing twice', async () => {
    const s = standIn({ stopAtFiling: 4 });
    await expect(run(s).result).rejects.toMatchObject({ name: 'AbortError' });
    const recorded = (await query<{ accession: string }>('SELECT DISTINCT accession FROM manager_parses ORDER BY accession')).map((r) => r.accession);
    expect(recorded.every((a) => [adsh(1), adsh(2), adsh(3)].includes(a))).toBe(true);
    expect(await query(`SELECT 1 FROM manager_parses WHERE status = 'no_document'`)).toEqual([]);
    const next = standIn();
    const counts = await run(next).result;
    expect(counts.filings).toBe(FILINGS - recorded.length);
    expect(await query('SELECT series_id, name, accession FROM managers ORDER BY series_id')).toEqual([...all].sort((a, b) => a.series.localeCompare(b.series)).map((f) => ({ series_id: f.series, name: f.manager, accession: adsh(f.k) })));
  });
});
