// What the loads do when the SEC gives nothing, not all, or something new. Every answer here is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { dailyIndexJob } from '../src/ingest/daily-index.js';
import { nmfpJob } from '../src/ingest/nmfp.js';
import { nmfpEdgarJob } from '../src/ingest/nmfp-edgar.js';
import { listDatasetZips } from '../src/ingest/sec-datasets.js';
import type { SecClient } from '../src/ingest/sec-client.js';
import { tickersJob } from '../src/ingest/tickers.js';
import type { JobContext } from '../src/jobs/types.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

const context = (sec: Record<string, unknown>) => ({ ...worldContext(), sec, raw: { save: async () => undefined, isCurrent: async () => null } }) as unknown as JobContext;

it('a page of the SEC without its files is a fault, not "nothing to load"', async () => {
  const page = (html: string) => ({ getText: async () => html }) as unknown as SecClient;
  await expect(listDatasetZips(page('<html>Maintenance</html>'), 'https://www.sec.gov/x', /nport/)).rejects.toThrow('The SEC\'s page lists no files at the moment.');
});

describe.skipIf(!hasDatabase())('loads in trouble (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('TRUNCATE funds, share_classes, sec_tickers, filings_daily, nmfp_class_months RESTART IDENTITY CASCADE'); });

  it('money market files: a page without files and files that do not download end the run as failed', async () => {
    await expect(nmfpJob.run(context({ getText: async () => '<html>Maintenance</html>' }), {})).rejects.toThrow('The SEC\'s page lists no files at the moment.');
    const month = new Date(Date.now() - 45 * 86_400_000).toISOString().slice(0, 7).replace('-', '');
    const no = async (url: string) => { throw new Error(`GET ${url} -> 503`); };
    const ctx = context({ getText: async () => `<a href="/files/dera/data/form-n-mfp-data-sets/${month}01-${month}28_nmfp.zip">x</a>`, request: async () => new Response('', { status: 503 }), head: no, getRange: no, getBuffer: no });
    await expect(nmfpJob.run(ctx, { derive: 'false' })).rejects.toThrow(/^1 of 1 files with money market yields did not load\./);
  });

  it('money market companies: a block ends the run at the first answer, and three in a row without an answer do too', async () => {
    for (let i = 1; i <= 6; i++) await query(`INSERT INTO funds (series_id, name, cik, is_money_market) VALUES ($1, 'Acme Money Fund', $2, true)`, [`S00000000${i}`, `10000${i}`]);
    const asked = async (message: string) => {
      let n = 0;
      const ctx = context({ getJson: async (url: string) => { n += 1; throw new Error(message.replace('URL', url)); } });
      await expect(nmfpEdgarJob.run(ctx, { derive: 'false' })).rejects.toThrow();
      return n;
    };
    expect(await asked('GET URL -> 403')).toBe(1);
    expect(await asked('fetch failed')).toBe(3);
  });

  it('the list of new filings: a block ends the run at the first answer', async () => {
    let n = 0;
    await expect(dailyIndexJob.run(context({ request: async () => { n += 1; return new Response('', { status: 403 }); } }), {})).rejects.toThrow('403');
    expect(n).toBe(1);
  });

  it('a share class whose ticker the SEC changed takes the new one; one the SEC never listed with its ticker keeps it', async () => {
    const list = (rows: Array<[number, string, string, string]>) => context({ getBuffer: async () => Buffer.from(JSON.stringify({ fields: ['cik', 'seriesId', 'classId', 'symbol'], data: rows })) });
    const tickers = async () => Object.fromEntries((await query<{ c: string; t: string | null }>('SELECT class_id AS c, ticker AS t FROM share_classes ORDER BY class_id')).map((r) => [r.c, r.t]));
    await tickersJob.run(list([[1, 'S000000001', 'C000000001', 'OLDXX'], [1, 'S000000001', 'C000000002', 'SAMEX'], [1, 'S000000001', 'C000000003', 'LISTX']]), {});
    await query(`UPDATE share_classes SET ticker = 'OWNXX' WHERE class_id = 'C000000003'`);
    await query(`UPDATE sec_tickers SET loaded_at = now() - interval '30 days'`);
    await tickersJob.run(list([[1, 'S000000001', 'C000000001', 'NEWXX'], [1, 'S000000001', 'C000000002', 'SAMEX'], [1, 'S000000001', 'C000000003', 'LISTX']]), {});
    expect(await tickers()).toEqual({ C000000001: 'NEWXX', C000000002: 'SAMEX', C000000003: 'OWNXX' });
    // gone from the list without another one: it stays as it is
    await query(`UPDATE sec_tickers SET loaded_at = now() - interval '30 days'`);
    await tickersJob.run(list([[1, 'S000000001', 'C000000002', 'SAMEX']]), {});
    expect((await tickers()).C000000001).toBe('NEWXX');
  });
});
