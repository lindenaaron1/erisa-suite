import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { RawStore } from '../src/ingest/raw-store.js';
import { tsrJob } from '../src/ingest/tsr.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

const accession = (n: number) => `0000000001-26-00000${n}`;
/** A made-up annual report that names the classes given. */
const report = (classes: string[]) => `<xbrl>${classes.map((c, i) => `<context id="c${i}"><entity><segment><xbrldi:explicitMember dimension="dei:LegalEntityAxis">x:S800000001Member</xbrldi:explicitMember><xbrldi:explicitMember dimension="oef:ClassAxis">x:${c}Member</xbrldi:explicitMember></segment></entity><period><startDate>2025-01-01</startDate><endDate>2025-12-31</endDate></period></context><oef:FundName contextRef="c${i}">Made-up Fund</oef:FundName>`).join('')}</xbrl>`;

describe.skipIf(!hasDatabase())('shareholder reports', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => {
    database = await ownDatabase();
    await query(`INSERT INTO funds (series_id, cik, name) VALUES ('S800000001', '1', 'Made-up Fund'), ('S800000002', '2', 'Other Made-up Fund')`);
    await query(`INSERT INTO share_classes (class_id, series_id) VALUES ('C800000001', 'S800000001'), ('C800000002', 'S800000001'), ('C800000003', 'S800000002')`);
  });
  afterAll(async () => { await database?.drop(); });

  it('reads every fund company, newest report first, until each of its share classes is found', async () => {
    const inside: Record<string, string[]> = { [accession(3)]: ['C800000001'], [accession(2)]: ['C800000002'], [accession(1)]: ['C800000001', 'C800000002'], [accession(4)]: ['C800000003'] };
    const read: string[] = [];
    const sec = {
      getJson: async (url: string) => {
        const cik = /CIK0*(\d+)\.json/.exec(url)?.[1];
        if (!cik) return { directory: { item: [{ name: 'report_htm.xml', size: '1' }] } };
        const mine = cik === '1' ? [1, 2, 3] : [4];
        return { cik, filings: { recent: { accessionNumber: mine.map(accession), form: mine.map(() => 'N-CSR'), filingDate: mine.map((n) => `2026-0${n}-01`), primaryDocument: mine.map(() => 'x.htm') } } };
      },
      getBuffer: async (url: string) => { const a = Object.keys(inside).find((k) => url.includes(k.replace(/-/g, '')))!; read.push(a); return Buffer.from(report(inside[a]!)); },
    };
    const steps: string[] = [];
    const ctx = Object.assign(worldContext(), { sec, raw: new RawStore(), progress: (done: number, total: number | null, unit: string) => { steps.push(`${done} of ${total} ${unit}`); } });
    expect(await tsrJob.run(ctx as never, { all: 'true' })).toMatchObject({ ciks: 2, filings: 3, classes: 3 });
    // fund companies are read several at a time, so only the order within one company is fixed: newest report first
    const ofFirst = [accession(3), accession(2)];
    expect(read.filter((x) => ofFirst.includes(x))).toEqual(ofFirst);
    expect(read.filter((x) => !ofFirst.includes(x))).toEqual([accession(4)]);
    expect(steps).toEqual(['0 of 2 fund companies', '1 of 2 fund companies']);
    // what was read is not downloaded again
    read.length = 0;
    await tsrJob.run(ctx as never, { all: 'true' });
    expect(read).toEqual([]);
  });
});

describe.skipIf(!hasDatabase())('which report of a fund counts', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => {
    database = await ownDatabase();
    await query(`INSERT INTO funds (series_id, cik, name, status) VALUES ('S820000001', '21', 'Made-up Small Company Fund', 'active')`);
    await query(`INSERT INTO share_classes (class_id, series_id) VALUES ('C820000001', 'S820000001')`);
  });
  afterAll(async () => { await database?.drop(); });

  it('the one filed last, also a corrected one; a period stored wrong is read again, once', async () => {
    const about = (index: string, end: string) => `<xbrl><context id="c"><entity><segment><xbrldi:explicitMember dimension="oef:ClassAxis">x:C820000001Member</xbrldi:explicitMember></segment></entity><period><startDate>2016-01-01</startDate><endDate>${end}</endDate></period></context>
      <context id="b"><entity><segment><xbrldi:explicitMember dimension="oef:AdditionalIndexAxis">x:NarrowMember</xbrldi:explicitMember></segment></entity><period><startDate>2025-01-01</startDate><endDate>${end}</endDate></period></context>
      <oef:FundName contextRef="c">Made-up Fund</oef:FundName><oef:LineGraphAndTableMeasureName contextRef="b">${index}</oef:LineGraphAndTableMeasureName></xbrl>`;
    const files = [
      { accession: accession(1), form: 'N-CSR', filed: '2025-03-05', body: about('Made-up Small Growth Index', '2024-12-31') },
      { accession: accession(2), form: 'N-CSR', filed: '2026-03-05', body: about('Made-up Small Index', '2025-12-31') },
      { accession: accession(3), form: 'N-CSR/A', filed: '2026-04-20', body: about('Made-up Small Company Index', '2016-12-31') },
    ];
    let listed = files.slice(0, 2);
    const read: string[] = [];
    const sec = {
      getJson: async (url: string) => /CIK/.test(url) ? { cik: '21', filings: { recent: { accessionNumber: listed.map((f) => f.accession), form: listed.map((f) => f.form), filingDate: listed.map((f) => f.filed), primaryDocument: listed.map(() => 'x.htm') } } } : { directory: { item: [{ name: 'report_htm.xml', size: '1' }] } },
      getBuffer: async (url: string) => { const f = files.find((x) => url.includes(x.accession.replace(/-/g, '')))!; read.push(f.accession); return Buffer.from(f.body); },
    };
    const ctx = Object.assign(worldContext(), { sec, raw: new RawStore() });
    // stored before: the older report with its period, the newer one with a date of its chart
    await query(`INSERT INTO tsr_facts (series_id, class_id, accession, period_end, tag, value) VALUES ('S820000001', 'C820000001', $1, '2024-12-31', 'fund_name', 'Made-up Fund'), ('S820000001', 'C820000001', $2, '2016-12-31', 'fund_name', 'Made-up Fund')`, [accession(1), accession(2)]);
    await query(`INSERT INTO index_names (series_id, accession, index_kind, index_name, period_end) VALUES ('S820000001', $1, 'additional', 'Made-up Small Growth Index', '2024-12-31'), ('S820000001', $2, 'additional', 'Made-up Small Index', '2016-12-31')`, [accession(1), accession(2)]);
    const narrow = async () => (await query<{ narrow_index: string }>(`SELECT narrow_index FROM funds WHERE series_id = 'S820000001'`))[0]!.narrow_index;
    await tsrJob.run(ctx as never, { all: 'true' });
    expect(read).toEqual([accession(2)]);
    expect(await narrow()).toBe('Made-up Small Index');
    await tsrJob.run(ctx as never, { all: 'true' });
    expect(read).toHaveLength(1);
    // the corrected report, whose period stays unknown: no date is stored rather than a wrong one, and it is not read again and again
    listed = files;
    for (let run = 0; run < 2; run++) await tsrJob.run(ctx as never, { all: 'true' });
    expect(read).toEqual([accession(2), accession(3)]);
    expect(await narrow()).toBe('Made-up Small Company Index');
    expect(await query(`SELECT accession, period_end::text, filed::text FROM index_names WHERE series_id = 'S820000001' ORDER BY accession`)).toEqual([
      { accession: accession(1), period_end: '2024-12-31', filed: null },
      { accession: accession(2), period_end: '2025-12-31', filed: '2026-03-05' },
      { accession: accession(3), period_end: null, filed: '2026-04-20' },
    ]);
  });
});

describe.skipIf(!hasDatabase())('shareholder reports of several fund companies at the same time', () => {
  const COMPANIES = 9;
  const TOGETHER = accession(0);
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => {
    database = await ownDatabase();
    for (let k = 1; k <= COMPANIES; k++) {
      await query(`INSERT INTO funds (series_id, cik, name) VALUES ($1, $2, 'Made-up Fund')`, [`S81000000${k}`, String(10 + k)]);
      await query(`INSERT INTO share_classes (class_id, series_id) VALUES ($1, $2)`, [`C81000000${k}`, `S81000000${k}`]);
    }
  });
  afterAll(async () => { await database?.drop(); });

  it('each report is downloaded once, also one that two companies filed together, and every class is found', async () => {
    // the companies 11 and 12 filed one report together; every other company has its own
    const classesIn = (a: string) => (a === TOGETHER ? ['C810000001', 'C810000002'] : [`C81000000${Number(a.slice(-1))}`]);
    const read: string[] = [];
    let open = 0; let mostOpen = 0;
    const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
    const sec = {
      getJson: async (url: string) => {
        const cik = /CIK0*(\d+)\.json/.exec(url)?.[1];
        if (!cik) return { directory: { item: [{ name: 'report_htm.xml', size: '1' }] } };
        const k = Number(cik) - 10;
        await wait(k === 2 ? 1 : 6);
        const mine = k <= 2 ? [TOGETHER] : [accession(k)];
        return { cik, filings: { recent: { accessionNumber: mine, form: mine.map(() => 'N-CSR'), filingDate: mine.map(() => '2026-03-01'), primaryDocument: mine.map(() => 'x.htm') } } };
      },
      getBuffer: async (url: string) => {
        const a = [TOGETHER, ...Array.from({ length: COMPANIES }, (_, i) => accession(i + 1))].find((x) => url.includes(x.replace(/-/g, '')))!;
        read.push(a);
        open += 1; mostOpen = Math.max(mostOpen, open);
        await wait(15);
        open -= 1;
        return Buffer.from(report(classesIn(a)));
      },
    };
    const steps: string[] = [];
    const ctx = Object.assign(worldContext(), { sec, raw: new RawStore(), progress: (done: number, total: number | null, unit: string) => { steps.push(`${done} of ${total} ${unit}`); } });
    const { COMPANIES_TOGETHER } = await import('../src/ingest/tsr.js');
    // company 12 reads the report first here; company 11 waits for it and finds both of its classes on file
    expect(await tsrJob.run(ctx as never, { all: 'true' })).toMatchObject({ ciks: COMPANIES, filings: COMPANIES, classes: COMPANIES });
    expect([...read].sort()).toEqual([...Array.from({ length: COMPANIES - 2 }, (_, i) => accession(i + 3)), TOGETHER].sort());
    expect(steps).toEqual(Array.from({ length: COMPANIES }, (_, i) => `${i} of ${COMPANIES} fund companies`));
    expect(mostOpen).toBeGreaterThan(1);
    expect(mostOpen).toBeLessThanOrEqual(COMPANIES_TOGETHER);
    const found = await query<{ class_id: string; accession: string }>(`SELECT DISTINCT class_id, accession FROM tsr_facts WHERE class_id LIKE 'C81%' ORDER BY class_id`);
    expect(found).toEqual(Array.from({ length: COMPANIES }, (_, i) => ({ class_id: `C81000000${i + 1}`, accession: i < 2 ? TOGETHER : accession(i + 1) })));
    // no fact twice
    expect(await query(`SELECT 1 FROM tsr_facts GROUP BY accession, series_id, class_id, tag HAVING COUNT(*) > 1`)).toEqual([]);
  });
});
