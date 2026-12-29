// A corrected N-PORT report stands in a later data set than the report it corrects, and the data sets are read newest
// first: the corrected figures stay, whatever the order. All funds here are made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import type { JobContext } from '../src/jobs/types.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { plainSettings } from './helpers/settings.js';

const tsv = (head: string[], rows: string[][]) => Buffer.from([head.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n') + '\n');
interface Report { accession: string; filed: string; assets: string; rets: string[]; stock: string; cik?: string; series?: string; name?: string }
/** One quarterly data set of one fund with one class; every report is for the end of December. */
const set = (reports: Report[]): Record<string, Buffer> => ({
  'SUBMISSION.tsv': tsv(['ACCESSION_NUMBER', 'FILING_DATE', 'REPORT_DATE', 'REPORT_ENDING_PERIOD', 'SUB_TYPE'], reports.map((r) => [r.accession, r.filed, '31-DEC-2025', '31-DEC-2025', 'NPORT-P'])),
  'REGISTRANT.tsv': tsv(['ACCESSION_NUMBER', 'CIK', 'REGISTRANT_NAME', 'LEI'], reports.map((r) => [r.accession, r.cik ?? '1000001', 'Acme Funds', ''])),
  'FUND_REPORTED_INFO.tsv': tsv(['ACCESSION_NUMBER', 'SERIES_ID', 'SERIES_NAME', 'SERIES_LEI', 'NET_ASSETS', 'TOTAL_ASSETS'], reports.map((r) => [r.accession, r.series ?? 'S000000001', r.name ?? 'Acme Growth Fund', '', r.assets, r.assets])),
  'MONTHLY_TOTAL_RETURN.tsv': tsv(['ACCESSION_NUMBER', 'CLASS_ID', 'MONTHLY_TOTAL_RETURN1', 'MONTHLY_TOTAL_RETURN2', 'MONTHLY_TOTAL_RETURN3'], reports.map((r) => [r.accession, 'C000000001', ...r.rets])),
  'FUND_REPORTED_HOLDING.tsv': tsv(['ACCESSION_NUMBER', 'HOLDING_ID', 'ISSUER_NAME', 'ISSUER_CUSIP', 'ASSET_CAT', 'ISSUER_TYPE', 'INVESTMENT_COUNTRY', 'CURRENCY_VALUE'], reports.map((r) => [r.accession, `${r.accession}-1`, 'Company', '111111101', 'EC', 'CORP', 'US', r.stock])),
  'IDENTIFIERS.tsv': tsv(['HOLDING_ID', 'IDENTIFIER_ISIN', 'IDENTIFIER_TICKER'], reports.map((r) => [`${r.accession}-1`, '', 'AAA'])),
});
const FIRST: Report = { accession: '0001-26-000001', filed: '27-FEB-2026', assets: '100', rets: ['1.5', '-0.5', '0.25'], stock: '100' };
const CORRECTED: Report = { accession: '0001-26-000002', filed: '15-APR-2026', assets: '900', rets: ['2.5', '-1.5', '1.25'], stock: '900' };
const SETS: Record<string, Record<string, Buffer>> = {};

vi.mock('../src/ingest/sec-datasets.js', async (real) => ({ ...(await real<typeof import('../src/ingest/sec-datasets.js')>()), listDatasetZips: async () => ['2026q2', '2026q1'].map((label) => ({ label, url: `https://example.test/${label}_nport.zip` })) }));
vi.mock('../src/ingest/remote-zip.js', async (real) => ({
  ...(await real<typeof import('../src/ingest/remote-zip.js')>()),
  RemoteZip: class {
    head = { etag: 'E', lastModified: 'L' };
    private readonly files: Record<string, Buffer>;
    constructor(_: unknown, url: string) { this.files = SETS[url.slice(21, 27)]!; }
    async list() { return []; }
    async find(name: string) { return this.files[name] ? { name } : null; }
    async read(name: string) { return this.files[name]!; }
    async *stream(name: string) { yield this.files[name]!; }
  },
}));

const { nportJob } = await import('../src/ingest/nport.js');
const { styleHistoryJob } = await import('../src/ingest/style-history.js');

describe.skipIf(!hasDatabase())('a corrected fund report is never replaced by the one it corrects (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('TRUNCATE funds, share_classes, registrants, nport_filings, class_monthly_returns, series_net_assets, fund_style_history CASCADE'); });

  const ctx = (): JobContext => ({ raw: { isCurrent: async () => null, save: async () => ({}), record: async () => ({}) }, sec: {}, db: getPool(), log: () => undefined, settings: plainSettings() }) as unknown as JobContext;
  const onFile = async () => ({
    rets: (await query<{ ret: number }>(`SELECT ret FROM class_monthly_returns WHERE class_id = 'C000000001' ORDER BY month`)).map((r) => Number(r.ret)),
    assets: Number((await query<{ net_assets: number }>('SELECT net_assets FROM series_net_assets'))[0]!.net_assets),
    latest: Number((await query<{ a: number }>('SELECT latest_net_assets AS a FROM funds'))[0]!.a),
    stocks: Number((await query<{ v: number }>('SELECT long_value AS v FROM fund_style_history'))[0]!.v),
  });
  const read = async () => { await nportJob.run(ctx(), { quarters: '2026q2,2026q1' }); await styleHistoryJob.run(ctx(), { quarters: '2026q2,2026q1' }); return onFile(); };

  it('with the corrected report in the newer data set, read first', async () => {
    SETS['2026q2'] = set([CORRECTED]); SETS['2026q1'] = set([FIRST]);
    expect(await read()).toEqual({ rets: [0.025, -0.015, 0.0125], assets: 900, latest: 900, stocks: 900 });
  });

  it('and a report corrected later still takes the place of the one on file', async () => {
    SETS['2026q2'] = set([FIRST]); SETS['2026q1'] = set([CORRECTED]);
    expect(await read()).toEqual({ rets: [0.025, -0.015, 0.0125], assets: 900, latest: 900, stocks: 900 });
  });

  it('a report of another company under the fund\'s number is left out, and what was read from it before is removed', async () => {
    const other: Report = { accession: '0002-26-000009', filed: '20-APR-2026', assets: '77', rets: ['7', '7', '7'], stock: '77', cik: '2000002', name: 'Birch Credit Fund' };
    const none: Report = { accession: '0003-26-000009', filed: '20-APR-2026', assets: '55', rets: ['5', '5', '5'], stock: '55', cik: '3000003', series: 'S000000000', name: 'Cedar Closed-End Fund' };
    // no prospectus on file yet: nothing tells the two apart
    SETS['2026q2'] = set([other]); SETS['2026q1'] = set([FIRST]);
    await nportJob.run(ctx(), { quarters: '2026q2,2026q1' });
    expect(Number((await query<{ net_assets: number }>('SELECT net_assets FROM series_net_assets'))[0]!.net_assets)).toBe(77);
    await query(`INSERT INTO rr_submissions (adsh, cik, form, filed) VALUES ('0001-25-000001', '1000001', '485BPOS', '2025-04-28')`);
    await query(`INSERT INTO rr_series_classes (adsh, series_id, class_id) VALUES ('0001-25-000001', 'S000000001', 'C000000001')`);
    SETS['2026q2'] = set([other, none]);
    await nportJob.run(ctx(), { quarters: '2026q2,2026q1' });
    expect((await query<{ ret: string }>('SELECT ret FROM class_monthly_returns ORDER BY month')).map((r) => Number(r.ret))).toEqual([0.015, -0.005, 0.0025]);
    expect(await query('SELECT series_id, net_assets::int AS assets FROM series_net_assets')).toEqual([{ series_id: 'S000000001', assets: 100 }]);
    expect(await query('SELECT series_id, name, cik FROM funds')).toEqual([{ series_id: 'S000000001', name: 'Acme Growth Fund', cik: '1000001' }]);
    expect(await query('SELECT accession FROM nport_filings WHERE series_id IS NOT NULL')).toEqual([{ accession: FIRST.accession }]);
  });
});
