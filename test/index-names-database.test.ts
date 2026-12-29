import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { hasAmountSql, refreshFundIndexes } from '../src/ingest/tsr.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the index names of a fund (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  const refresh = (): Promise<void> => refreshFundIndexes({ db: db(), log: () => undefined } as unknown as JobContext);
  const fund = (id: string, name: string, more: { broad?: string; narrow?: string; tracked?: string; source?: string; isIndex?: boolean } = {}) =>
    db().query(`INSERT INTO funds (series_id, name, status, broad_index, narrow_index, index_tracked, index_tracked_source, is_index) VALUES ($1, $2, 'active', $3, $4, $5, $6, $7)`,
      [id, name, more.broad ?? null, more.narrow ?? null, more.tracked ?? null, more.source ?? null, more.isIndex ?? false]);
  const index = (id: string, name: string, accession = 'A1', kind = 'broad') =>
    db().query(`INSERT INTO index_names (series_id, accession, index_kind, index_name, period_end) VALUES ($1, $2, $3, $4, '2026-06-30')`, [id, accession, kind, name]);
  const names = async (id: string): Promise<string[]> => (await db().query(`SELECT index_name FROM index_names WHERE series_id = $1 ORDER BY index_name COLLATE "C"`, [id])).rows.map((r) => r.index_name as string);
  const of = async (id: string) => (await db().query(`SELECT broad_index, narrow_index, index_tracked FROM funds WHERE series_id = $1`, [id])).rows[0];

  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  it('cleans stored names without two of them becoming the same', async () => {
    await fund('S_IX_DB_1', 'Made-up Fund One');
    for (const name of ['Made-up A&amp;B Index', 'Made-up A&B Index', 'Made-up C&amp;D Index', '<b>Made-up E Index</b>', '<i>Made-up E Index</i>']) await index('S_IX_DB_1', name);
    await refresh();
    const now = await names('S_IX_DB_1');
    expect(now).toHaveLength(5);
    expect(now).toEqual(expect.arrayContaining(['Made-up A&B Index', 'Made-up A&amp;B Index', 'Made-up C&D Index', 'Made-up E Index']));
    expect((await of('S_IX_DB_1')).broad_index).not.toMatch(/&amp;|</);
  });

  it('cuts the number of a footnote from stored names and from the names shown', async () => {
    await fund('S_IX_DB_FN', 'Made-up Footnote Fund', { broad: 'Made-up 500 Index2', tracked: 'Made-up 500 Index2', source: 'manual' });
    await index('S_IX_DB_FN', 'Made-up 500 Index2');
    await refresh();
    expect(await names('S_IX_DB_FN')).toEqual(['Made-up 500 Index']);
    expect(await of('S_IX_DB_FN')).toMatchObject({ broad_index: 'Made-up 500 Index', index_tracked: 'Made-up 500 Index2' });
  });

  it('writes coded characters out in stored names and on the funds, but not in a name set by hand', async () => {
    await fund('S_IX_DB_14', 'Made-up Fund Fourteen', { broad: 'Made-up 3000&#174; Index', narrow: 'Made-up&#160;Value&#8482; Index', tracked: 'Made-up 3000&#174; Index', isIndex: true });
    await index('S_IX_DB_14', 'Made-up 2000&#174;&#160;Growth Index', 'A1', 'prospectus');
    await fund('S_IX_DB_15', 'Made-up Fund Fifteen', { tracked: 'Made-up 3000&#174; Index', source: 'manual', isIndex: true });
    // the same name coded and written out in one report: the coded row can't be renamed, and is never copied
    for (const name of ['Made-up 1000&#174; Index', 'Made-up 1000 Index']) await index('S_IX_DB_15', name);
    await refresh();
    expect(await names('S_IX_DB_14')).toEqual(['Made-up 2000 Growth Index']);
    expect(await of('S_IX_DB_14')).toEqual({ broad_index: 'Made-up 3000 Index', narrow_index: 'Made-up Value Index', index_tracked: 'Made-up 2000 Growth Index' });
    expect(await names('S_IX_DB_15')).toEqual(['Made-up 1000 Index', 'Made-up 1000&#174; Index']);
    expect(await of('S_IX_DB_15')).toEqual({ broad_index: 'Made-up 1000 Index', narrow_index: null, index_tracked: 'Made-up 3000&#174; Index' });
  });

  it('clears the fund\'s own name and coded names, but nothing set by hand', async () => {
    await fund('S_IX_DB_2', 'Made-up Fund Two', { broad: 'MADE-UP FUND TWO', narrow: 'Made-up F&amp;G Index', tracked: 'Made-up Fund Two', isIndex: true });
    await index('S_IX_DB_2', 'Made-up Fund Two');
    await fund('S_IX_DB_3', 'Made-up Index Three', { broad: 'Made-up Market Index', tracked: 'Made-up Index Three', source: 'manual', isIndex: true });
    await refresh();
    expect(await of('S_IX_DB_2')).toEqual({ broad_index: null, narrow_index: null, index_tracked: null });
    expect(await of('S_IX_DB_3')).toEqual({ broad_index: 'Made-up Market Index', narrow_index: null, index_tracked: 'Made-up Index Three' });
  });

  it('takes no line of the fund\'s own value (NAV) for an index', async () => {
    await fund('S_IX_DB_7', 'Made-up Fund Seven', { tracked: 'Made-up Shares at NAV', isIndex: true });
    await index('S_IX_DB_7', 'Made-up Portfolio NAV Return', 'A1', 'additional');
    await fund('S_IX_DB_8', 'Made-up Fund Eight', { isIndex: true });
    await index('S_IX_DB_8', 'Made-up Navigator Index', 'A1', 'additional');
    await refresh();
    expect((await of('S_IX_DB_7')).index_tracked).toBeNull();
    expect((await of('S_IX_DB_8')).index_tracked).toBe('Made-up Navigator Index');
  });

  it('takes no share class for an index, and names the real index of the same report', async () => {
    const shareClass = (id: string, name: string) => db().query(`INSERT INTO share_classes (class_id, series_id, class_name) VALUES ($1, 'S_IX_DB_9', $2)`, [id, name]);
    await fund('S_IX_DB_9', 'Made-up Fund Nine', { narrow: 'Class K', tracked: 'Service Class 2', isIndex: true });
    await shareClass('C_IX_DB_91', 'Class K'); await shareClass('C_IX_DB_92', 'Made-up Pinecone');
    for (const name of ['Class K', 'Class K6', 'Service Class 2', 'Initial Class', 'Premier II Class', 'Class A Shares without Deferred Sales Charge', 'Made-up Pinecone', 'Made-up 500 Index']) await index('S_IX_DB_9', name, 'A1', 'additional');
    // names that only sound like it
    for (const name of ['MSCI China All Shares Index', 'Made-up Asset Class Blended Benchmark']) await index('S_IX_DB_9', name);
    await refresh();
    expect((await names('S_IX_DB_9')).sort()).toEqual(['MSCI China All Shares Index', 'Made-up 500 Index', 'Made-up Asset Class Blended Benchmark'].sort());
    expect(await of('S_IX_DB_9')).toMatchObject({ narrow_index: 'Made-up 500 Index', index_tracked: 'Made-up 500 Index' });
  });

  it('takes the narrower of two indexes of one report', async () => {
    for (const [id, names, right] of [['S_IX_DB_10', ['Russell 1000 Index', 'Russell 1000 Value Index'], 'Russell 1000 Value Index'], ['S_IX_DB_11', ['Russell 3000 Index', 'Russell 3000 Growth Index'], 'Russell 3000 Growth Index'], ['S_IX_DB_12', ['Russell 3000 Index'], 'Russell 3000 Index']] as const) {
      await fund(id, `Made-up ${id}`);
      for (const name of names) await index(id, name, 'A1', 'additional');
      await refresh();
      expect((await of(id)).narrow_index, id).toBe(right);
    }
  });

  it('takes no mark of the file for an index', async () => {
    await fund('S_IX_DB_13', 'Made-up Thirteen Index Fund', { tracked: 'cik0000000001_SP500Index311Member', narrow: 'Index34Member', isIndex: true });
    for (const name of ['cik0000000001_SP500Index311Member', 'Index34Member', 'Made-up Thirteen ETF Market', 'Made-up Thirteen ETF (at Market Price)']) await index('S_IX_DB_13', name, 'A1', 'additional');
    await index('S_IX_DB_13', 'S&P 500 Index');
    await refresh();
    expect(await of('S_IX_DB_13')).toEqual({ broad_index: 'S&P 500 Index', narrow_index: null, index_tracked: 'S&P 500 Index' });
  });

  it('cuts the amount of a report\'s chart from stored names and from the funds, and keeps a dollar sign that belongs to a name', async () => {
    await fund('S_IX_DB_4', 'Made-up Fund Four', { broad: 'Made-up Market Index $31,404', narrow: 'Made-up 2000 Index ($27,269)', tracked: 'Made-up 2000 Index ($27,269)', isIndex: true });
    await index('S_IX_DB_4', 'Made-up Market Index $31,404');
    await index('S_IX_DB_4', 'Made-up 2000 Index ($27,269)', 'A1', 'additional');
    // the same name with and without the amount in one report: the row with the amount cannot be renamed, and is never copied
    await fund('S_IX_DB_5', 'Made-up Fund Five', { broad: '$40,742 Made-up 500 Index' });
    await index('S_IX_DB_5', '$40,742 Made-up 500 Index');
    await index('S_IX_DB_5', 'Made-up 500 Index');
    await index('S_IX_DB_5', 'Made-up $ Liquid High Yield Index', 'A1', 'additional');
    // set by hand, and a fund with no names on file
    await fund('S_IX_DB_6', 'Made-up Fund Six', { broad: 'Made-up Bond Index ($10,439)', narrow: '$10,000', tracked: 'Made-up Index ($5)', source: 'manual', isIndex: true });
    await refresh();
    expect(await names('S_IX_DB_4')).toEqual(['Made-up 2000 Index', 'Made-up Market Index']);
    expect(await of('S_IX_DB_4')).toEqual({ broad_index: 'Made-up Market Index', narrow_index: 'Made-up 2000 Index', index_tracked: 'Made-up 2000 Index' });
    expect(await names('S_IX_DB_5')).toEqual(['$40,742 Made-up 500 Index', 'Made-up $ Liquid High Yield Index', 'Made-up 500 Index']);
    expect(await of('S_IX_DB_5')).toEqual({ broad_index: 'Made-up 500 Index', narrow_index: 'Made-up $ Liquid High Yield Index', index_tracked: null });
    expect(await of('S_IX_DB_6')).toEqual({ broad_index: 'Made-up Bond Index', narrow_index: null, index_tracked: 'Made-up Index ($5)' });
    expect((await db().query(`SELECT COUNT(*)::int AS n FROM funds WHERE series_id LIKE 'S_IX_DB_%' AND (${hasAmountSql('broad_index')} OR ${hasAmountSql('narrow_index')})`)).rows[0].n).toBe(0);
  });
});
