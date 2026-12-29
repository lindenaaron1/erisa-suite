import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => { process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none'; });

vi.mock('../src/ingest/sec-datasets.js', () => ({
  SEC_PAGES: { nport: 'https://example.test/nport' },
  listDatasetZips: async () => [{ label: '2026q3', url: 'https://example.test/2026q3_nport.zip' }],
  labelMatches: (z: { label: string }, wanted: string[]) => wanted.includes(z.label),
}));
vi.mock('../src/ingest/remote-zip.js', () => ({
  tsvRowsOf: () => [],
  RemoteZip: class {
    head = { etag: 'E1', lastModified: 'L1' };
    async list() { return []; }
    async find() { return null; }
    async read(name: string) { events.push(`read ${name}`); throw new Error('stopped part way'); }
  },
}));
vi.mock('../src/db/pool.js', () => ({
  query: async (sql: string) => { events.push(`query ${sql.slice(0, 30)}`); return []; },
  bulkInsert: async () => 0,
  getPool: () => ({}),
}));
const events: string[] = [];

const { nportJob } = await import('../src/ingest/nport.js');

function ctxWith() {
  const saves: { url: string; body: string; etag: unknown }[] = [];
  const raw = {
    isCurrent: async () => ({ downloaded_at: '2026-11-20T00:00:00Z' }),
    save: async (_s: string, url: string, buf: Buffer, o: { etag?: unknown } = {}) => { events.push(`save ${url.split('#')[1]}`); saves.push({ url, body: buf.toString('utf8'), etag: o.etag ?? null }); return {}; },
  };
  const ctx = { raw, sec: {}, db: {}, log: () => undefined, settings: { data: { nportQuartersForReturns: 1, nportQuartersForHoldings: 1 } } };
  return { ctx: ctx as never, saves };
}

describe('a forced holdings reload marks the quarter not done before it reads or deletes anything', () => {
  beforeEach(() => { events.length = 0; });

  it('with force=true: the holdings mark is saved as not done (no ETag, so never current) first, and stays so when the task stops part way', async () => {
    const { ctx, saves } = ctxWith();
    await expect(nportJob.run(ctx, { quarters: '2026q3', holdings: 'true', force: 'true' })).rejects.toThrow(/stopped part way/);
    const mark = saves.filter((s) => s.url.endsWith('#HOLDINGS_DONE'));
    expect(mark).toHaveLength(1);
    expect(JSON.parse(mark[0]!.body)).toMatchObject({ done: false });
    expect(mark[0]!.etag).toBeNull();
    expect(events[0]).toBe('save HOLDINGS_DONE');
    expect(events.some((e) => /DELETE/.test(e))).toBe(false);
  });

  it('without force, a quarter already loaded is skipped and its mark is left alone', async () => {
    const { ctx, saves } = ctxWith();
    await nportJob.run(ctx, { quarters: '2026q3', holdings: 'true' });
    expect(saves.filter((s) => s.url.endsWith('#HOLDINGS_DONE'))).toHaveLength(0);
  });

  it('two forced reloads write two distinct not-done marks (a stored mark of the same bytes would keep its time)', async () => {
    const a = ctxWith(); const b = ctxWith();
    await expect(nportJob.run(a.ctx, { quarters: '2026q3', holdings: 'true', force: 'true' })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 2));
    await expect(nportJob.run(b.ctx, { quarters: '2026q3', holdings: 'true', force: 'true' })).rejects.toThrow();
    expect(a.saves[0]!.body).not.toBe(b.saves[0]!.body);
  });
});
