import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => { process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none'; });

vi.mock('../src/ingest/sec-datasets.js', () => ({
  SEC_PAGES: { nport: 'https://example.test/nport' },
  listDatasetZips: async () => [{ label: '2026q3_nport', url: 'https://example.test/2026q3_nport.zip', year: 2026, month: 9 }],
  labelMatches: (z: { label: string }, wanted: string[]) => wanted.some((w) => z.label.startsWith(w)),
}));
vi.mock('../src/ingest/remote-zip.js', async () => {
  const real = await vi.importActual<typeof import('../src/ingest/remote-zip.js')>('../src/ingest/remote-zip.js');
  return {
    tsvRowsOf: real.tsvRowsOf,
    RemoteZip: class {
      head = { etag: 'E1', lastModified: 'L1' };
      async list() { return []; }
      async find(name: string) {
        if (name === 'FUND_REPORTED_HOLDING.tsv') return { name, uncompressedSize: holdingBlocks().reduce((n, b) => n + b.length, 0) + sizeOff };
        const b = files.get(name); return b ? { name, uncompressedSize: b.length } : null;
      }
      async read(name: string) { const b = files.get(name); if (!b) throw new Error(`no ${name} in the stand-in`); return b; }
      async *stream(name: string) {
        if (name !== 'FUND_REPORTED_HOLDING.tsv') { const b = files.get(name); if (!b) throw new Error(`no ${name} in the stand-in`); yield b; return; }
        const [b1, b2] = holdingBlocks();
        yield b1!;
        if (mode === 'throw') throw new Error('terminated: the connection dropped part way');
        await afterFirstBlock();
        yield b2!;
      }
    },
  };
});
vi.mock('../src/ingest/fund-names.js', () => ({ refreshFundNames: async () => 0 }));
const tsv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join('\t')).join('\n') + '\n');
const files = new Map<string, Buffer>();
let mode: 'ok' | 'throw' = 'ok';
let afterFirstBlock: () => void | Promise<void> = () => undefined;
let secondBlock = 5_000;
let rowAccession = 'ACC1';
let sizeOff = 0;

const { nportJob, inOneTransaction, HOLDINGS_HEAP_WATCH, HOLDINGS_RELOAD_LOCK_KEY, HEAP_ROW_CHECK } = await import('../src/ingest/nport.js');

type Row = Record<string, unknown>;
const ok = (rows: Row[] = [], rowCount = rows.length) => ({ rows, rowCount });

beforeEach(() => {
  files.clear(); mode = 'ok'; afterFirstBlock = () => undefined; secondBlock = 5_000; rowAccession = 'ACC1'; sizeOff = 0;
  files.set('SUBMISSION.tsv', tsv([['ACCESSION_NUMBER', 'FILING_DATE', 'REPORT_DATE', 'REPORT_ENDING_PERIOD', 'SUB_TYPE', 'IS_LAST_FILING'], ['ACC1', '30-JUL-2026', '30-JUN-2026', '30-JUN-2026', 'NPORT-P', 'N']]));
  files.set('REGISTRANT.tsv', tsv([['ACCESSION_NUMBER', 'CIK', 'REGISTRANT_NAME', 'LEI'], ['ACC1', '123', 'Acme Trust', '']]));
  files.set('FUND_REPORTED_INFO.tsv', tsv([['ACCESSION_NUMBER', 'SERIES_ID', 'SERIES_NAME', 'SERIES_LEI', 'NET_ASSETS', 'TOTAL_ASSETS'], ['ACC1', 'S1', 'Acme Fund', '', '1000000', '1000000']]));
  files.set('MONTHLY_TOTAL_RETURN.tsv', tsv([['ACCESSION_NUMBER', 'CLASS_ID', 'MONTHLY_TOTAL_RETURN1', 'MONTHLY_TOTAL_RETURN2', 'MONTHLY_TOTAL_RETURN3']]));
  files.set('IDENTIFIERS.tsv', tsv([['HOLDING_ID', 'IDENTIFIER_ISIN', 'IDENTIFIER_TICKER', 'OTHER_IDENTIFIER'], ['N1', 'US0000000001', 'ACME', ''], ['N1', '', '', 'AN-OTHER-IDENTIFIER-LONGER-THAN-13']]));
  files.set('DEBT_SECURITY.tsv', tsv([['HOLDING_ID', 'MATURITY_DATE', 'COUPON_TYPE', 'ANNUALIZED_RATE'], ['N2', '2030-01-15', 'fixed', '4.125']]));
  files.set('FUT_FWD_NONFOREIGNCUR_CONTRACT.tsv', tsv([['HOLDING_ID', 'PAYOFF_PROFILE', 'NOTIONAL_AMOUNT', 'CURRENCY_CODE'], ['H_FUT', 'Long', '1000000', 'USD']]));
});
afterEach(() => { vi.restoreAllMocks(); HOLDINGS_HEAP_WATCH.everyMs = 5_000; HEAP_ROW_CHECK.minGapMs = 5_000; });

describe('inOneTransaction', () => {
  const LIMITS = "SELECT set_config('statement_timeout', '0', true), set_config('idle_in_transaction_session_timeout', '0', true), set_config('lock_timeout', '5min', true)";
  it('on a pool: BEGIN, the session limits, the advisory lock, COMMIT, one connection released; on an error ROLLBACK and the error thrown again', async () => {
    const sent: string[] = []; const released: unknown[] = [];
    const client = { query: async (q: string, p?: unknown[]) => { sent.push(p ? `${q} ${JSON.stringify(p)}` : q); return ok(); }, release: (e?: unknown) => { released.push(e); } };
    const pool = { connect: async () => client, query: async () => { throw new Error('the pool itself is never used'); } };
    expect(await inOneTransaction(pool as never, async (db) => { await db.query('X'); return 7; })).toBe(7);
    expect(sent).toEqual(['BEGIN', LIMITS, `SELECT pg_advisory_xact_lock($1::bigint) ${JSON.stringify([HOLDINGS_RELOAD_LOCK_KEY])}`, 'X', 'COMMIT']);
    sent.length = 0;
    await expect(inOneTransaction(pool as never, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(sent.at(-1)).toBe('ROLLBACK');
    expect(released).toEqual([undefined, undefined]);
  });
  it('a failed COMMIT is thrown as not confirmed (CommitNotConfirmedError), its cause kept', async () => {
    const client = { query: async (q: string) => { if (q === 'COMMIT') throw new Error('lost'); return ok(); }, release: () => undefined };
    const e = (await inOneTransaction({ connect: async () => client } as never, async () => 1).catch((x: unknown) => x)) as Error & { cause?: unknown };
    expect(e).toMatchObject({ name: 'CommitNotConfirmedError', message: 'lost' });
    expect((e.cause as Error).message).toBe('lost');
  });
  it('a connection that cannot even roll back is thrown away, not given back to the pool', async () => {
    const released: unknown[] = [];
    const client = { query: async (q: string) => { if (q === 'ROLLBACK') throw new Error('connection lost'); return ok(); }, release: (e?: unknown) => { released.push(e); } };
    await expect(inOneTransaction({ connect: async () => client } as never, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect((released[0] as Error).message).toBe('connection lost');
  });
  it('on a single connection (a test\'s, or a caller\'s own transaction): inside a savepoint, the advisory lock taken', async () => {
    const sent: string[] = [];
    const one = { query: async (q: string) => { sent.push(q); return ok(); } };
    await expect(inOneTransaction(one as never, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(sent).toEqual(['SAVEPOINT holdings_reload', 'SELECT pg_advisory_xact_lock($1::bigint)', 'ROLLBACK TO SAVEPOINT holdings_reload', 'RELEASE SAVEPOINT holdings_reload']);
  });
});

const HOLD_HEAD = ['ACCESSION_NUMBER', 'HOLDING_ID', 'ISSUER_NAME', 'CURRENCY_CODE', 'CURRENCY_VALUE', 'EXCHANGE_RATE', 'PERCENTAGE', 'PAYOFF_PROFILE', 'ASSET_CAT', 'DERIVATIVE_CAT'];
const holdingRows = (from: number, n: number) => Array.from({ length: n }, (_, i) => [rowAccession, `N${from + i}`, 'Acme stock', 'USD', '100', '', '0.01', 'Long', 'EC', '']);
const FIRST_BLOCK = 6_000;
const holdingBlocks = () => [
  tsv([HOLD_HEAD, ...holdingRows(1, FIRST_BLOCK), [rowAccession, 'H_FUT', 'Acme future', 'USD', '1000', '', '0.1', 'Long', 'DE', 'FUT']]),
  tsv(holdingRows(FIRST_BLOCK + 1, secondBlock)),
];
const { NOTIONAL_UPDATE_SQL } = await import('../src/ingest/deriv-exposure.js');
class StandInDb {
  committed: Row[] = [];
  events: string[];
  failCommit = false;
  onNotional: () => void = () => undefined;
  constructor(events: string[]) { this.events = events; }
  readonly pool = { query: async (sql: string, params: unknown[] = []) => this.exec(null, sql, params), connect: async () => this.client() };
  private client() {
    const c = { tx: null as Row[] | null, query: async (sql: string, params: unknown[] = []) => this.exec(c, sql, params), release: (err?: unknown) => { this.events.push(err ? 'release (thrown away)' : 'release'); } };
    return c;
  }
  private exec(c: { tx: Row[] | null } | null, sql: string, params: unknown[]) {
    const on = c ? 'client' : 'pool';
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      this.events.push(`${on} ${sql}`);
      if (!c) throw new Error(`${sql} sent on the pool, not on one connection`);
      if (sql === 'COMMIT' && this.failCommit) throw new Error('the connection was lost at the commit');
      if (sql === 'BEGIN') c.tx = this.committed.map((r) => ({ ...r }));
      else if (sql === 'COMMIT') { this.committed = c.tx!; c.tx = null; } else c.tx = null;
      return ok();
    }
    if (/pg_advisory_xact_lock/.test(sql)) { this.events.push(`${on} advisory lock ${String(params[0])}`); return ok(); }
    if (/lock_timeout/.test(sql)) { this.events.push(`${on} session limits`); return ok(); }
    const table = (): Row[] => (c?.tx ?? this.committed);
    const set = (rows: Row[]) => { if (c?.tx) c.tx = rows; else this.committed = rows; };
    if (/SELECT DISTINCT accession, holding_id FROM holdings WHERE accession = ANY/.test(sql)) {
      this.events.push(`${on} COUNT distinct`);
      const accs = new Set(params[0] as string[]);
      return ok([{ n: new Set(table().filter((r) => accs.has(r.accession as string)).map((r) => `${r.accession}|${r.holding_id}`)).size }]);
    }
    if (/^DELETE FROM holdings/.test(sql)) {
      this.events.push(`${on} DELETE holdings`);
      const accs = new Set(params[0] as string[]);
      const keep = table().filter((r) => !accs.has(r.accession as string));
      const n = table().length - keep.length; set(keep); return ok([], n);
    }
    if (/^INSERT INTO holdings /.test(sql)) {
      this.events.push(`${on} INSERT holdings`);
      const cols = /^INSERT INTO holdings \(([^)]+)\)/.exec(sql)![1]!.split(', ');
      const arrays = params as unknown[][];
      const rows = arrays[0]!.map((_, i) => Object.fromEntries(cols.map((k, j) => [k, arrays[j]![i]])));
      set([...table(), ...rows]); return ok([], rows.length);
    }
    if (/^ANALYZE holdings/.test(sql)) { this.events.push(`${on} ANALYZE`); return ok(); }
    if (sql === NOTIONAL_UPDATE_SQL) {
      this.events.push(`${on} UPDATE notional`);
      this.onNotional();
      const [accs, hids, ns] = params as [string[], string[], number[]];
      const by = new Map(hids.map((h, i) => [`${accs[i]}|${h}`, ns[i]]));
      set(table().map((r) => (by.has(`${r.accession}|${r.holding_id}`) ? { ...r, deriv_notional_usd: by.get(`${r.accession}|${r.holding_id}`) } : r))); return ok([], by.size);
    }
    if (/FROM nport_filings WHERE dataset/.test(sql)) return ok([{ accession: 'ACC1', series_id: 'S1', report_date: '2026-06-30' }]);
    return ok();
  }
}
const OLD: Row[] = [
  { accession: 'ACC1', series_id: 'S1', as_of: '2026-06-30', holding_id: 'H_OLD1', issuer_name: 'Old holding one' },
  { accession: 'ACC1', series_id: 'S1', as_of: '2026-06-30', holding_id: 'H_OLD2', issuer_name: 'Old holding two' },
  { accession: 'ACC9', series_id: 'S9', as_of: '2026-03-31', holding_id: 'H_OTHER', issuer_name: 'Another quarter\'s holding' },
];
function setUp(old: Row[] = OLD) {
  const events: string[] = [];
  const db = new StandInDb(events);
  db.committed = old.map((r) => ({ ...r }));
  const dataDir = mkdtempSync(path.join(tmpdir(), 'nport-atomic-'));
  const logs: string[] = [];
  const raw = {
    isCurrent: async () => null,
    record: async () => ({}),
    save: async (_s: string, url: string, buf: Buffer) => { if (url.endsWith('#HOLDINGS_DONE')) events.push(`mark ${JSON.parse(buf.toString('utf8')).done === false ? 'not done' : 'done'}`); return {}; },
  };
  const stop = new AbortController();
  const ctx = { db: db.pool, raw, sec: {}, env: { dataFolder: dataDir }, log: (m: string) => logs.push(m), signal: stop.signal, markCommitted: (c = true) => events.push(c ? 'marked committed' : 'marked not committed'), settings: { data: { nportQuartersForReturns: 1, nportQuartersForHoldings: 1 }, screening: { launchFromPublishedYear: false } } };
  /** the files are read as they arrive: nothing may stay on the disk */
  const left = () => readdirSync(dataDir);
  return { db, events, logs, stop, left, ctx: ctx as never, done: () => rmSync(dataDir, { recursive: true, force: true }) };
}
const RELOAD = { quarters: '2026q3', holdings: 'true', force: 'true' };
const MB = 1024 * 1024;
const heapAt = (usedMb: number) => vi.spyOn(v8, 'getHeapStatistics').mockReturnValue({ used_heap_size: usedMb * MB, heap_size_limit: 1000 * MB } as ReturnType<typeof v8.getHeapStatistics>);
function expectRolledBack(s: ReturnType<typeof setUp>, old: Row[] = OLD) {
  expect(s.events).toContain('client ROLLBACK');
  expect(s.events).not.toContain('client COMMIT');
  expect(s.events).not.toContain('marked committed');
  expect(s.db.committed).toEqual(old);
  expect(s.events.filter((x) => x.startsWith('mark '))).toEqual(['mark not done']);
  expect(s.logs.join('\n')).toMatch(/2026q3_nport: the transaction was rolled back: the quarter's holdings are exactly as they were/);
  expect(s.left()).toEqual([]);
}

describe("the holdings reload is one transaction", () => {
  it('a full reload replaces the quarter\'s holdings in one transaction on one connection, the other quarters untouched, the done mark after the commit', async () => {
    const s = setUp();
    try {
      const out = await nportJob.run(s.ctx, RELOAD);
      const acc1 = s.db.committed.filter((r) => r.accession === 'ACC1');
      expect(acc1).toHaveLength(FIRST_BLOCK + 1 + secondBlock);
      expect(acc1.some((r) => String(r.holding_id).startsWith('H_OLD'))).toBe(false);
      expect(s.db.committed.filter((r) => r.accession === 'ACC9')).toEqual([OLD[2]]);
      expect(acc1.find((r) => r.holding_id === 'N1')).toMatchObject({ isin: 'US0000000001', ticker: 'ACME', other_id: 'AN-OTHER-IDENTIFIER-LONGER-THAN-13' });
      expect(acc1.find((r) => r.holding_id === 'N2')).toMatchObject({ maturity_date: '2030-01-15', coupon_rate: 4.125, coupon_type: 'Fixed' });
      expect(acc1.find((r) => r.holding_id === 'H_FUT')).toMatchObject({ deriv_notional_usd: 1_000_000 });
      expect(out).toMatchObject({ holdings: FIRST_BLOCK + 1 + secondBlock, holdings_with_notional: 1, holdings_with_identifiers: 1, holdings_with_debt_terms: 1 });
      const e = s.events;
      expect(e.filter((x) => /holdings|notional/.test(x) && !x.startsWith('client'))).toEqual([]);
      expect(e.slice(e.indexOf('client BEGIN'), e.indexOf('client BEGIN') + 5)).toEqual(['client BEGIN', 'client session limits', `client advisory lock ${HOLDINGS_RELOAD_LOCK_KEY}`, 'client COUNT distinct', 'client DELETE holdings']);
      expect(e.indexOf('mark not done')).toBeLessThan(e.indexOf('client BEGIN'));
      expect(e.lastIndexOf('client UPDATE notional')).toBeLessThan(e.indexOf('client COMMIT'));
      expect(e.lastIndexOf('client INSERT holdings')).toBeLessThan(e.indexOf('client ANALYZE'));
      expect(e.indexOf('client ANALYZE')).toBeLessThan(e.indexOf('client UPDATE notional'));
      expect(e.indexOf('marked not committed')).toBeLessThan(e.indexOf('client BEGIN'));
      expect(e.indexOf('marked not committed')).toBeGreaterThanOrEqual(0);
      expect(e.indexOf('client COMMIT')).toBeLessThan(e.indexOf('marked committed'));
      expect(e.indexOf('marked committed')).toBeLessThan(e.indexOf('mark done'));
      expect(e).not.toContain('client ROLLBACK');
      expect(e.filter((x) => x.startsWith('release'))).toEqual(['release']);
      const bytes = holdingBlocks().reduce((n, b) => n + b.length, 0);
      expect(s.logs).toContain(`2026q3_nport: before the commit: deleted 2 holdings (2 distinct), inserted ${FIRST_BLOCK + 1 + secondBlock}; read ${bytes} of the holdings file's ${bytes} bytes`);
      expect(s.logs.some((l) => /\b2026q3_nport: \{.*"holdings":\d+.*/.test(l) && /"holdings_with_notional":1\b/.test(l))).toBe(true);
      expect(s.logs.join('\n')).toMatch(/2026q3_nport: the transaction committed/);
      expect(s.left()).toEqual([]);
    } finally { s.done(); }
  });
  it('a load that throws part way, after the delete and 5,000 inserts, leaves the old holdings exactly as they were, and the quarter not done', async () => {
    const s = setUp();
    mode = 'throw';
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/terminated: the connection dropped part way/);
      expect(s.events).toContain('client DELETE holdings');
      expect(s.events).toContain('client INSERT holdings');
      expectRolledBack(s);
    } finally { s.done(); }
  });
  it('a stop of the job (SIGTERM, through its stop signal) during the stream rolls the reload back', async () => {
    const s = setUp();
    afterFirstBlock = () => s.stop.abort(new Error('stopped by SIGTERM'));
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/stopped by SIGTERM/);
      expect(s.events).toContain('client INSERT holdings');
      expectRolledBack(s);
    } finally { s.done(); }
  });
  it('a stop of the job during the notional amounts\' updates rolls the reload back', async () => {
    const s = setUp();
    s.db.onNotional = () => s.stop.abort(new Error('stopped by SIGTERM'));
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/stopped by SIGTERM/);
      expect(s.events).toContain('client UPDATE notional');
      expectRolledBack(s);
    } finally { s.done(); }
  });
  it('the heap watch\'s row checks, 3 in a row past 90%, log "stopping: heap N of M MB", stop the load and roll it back', async () => {
    const s = setUp();
    secondBlock = 15_000;
    HEAP_ROW_CHECK.minGapMs = 0;
    afterFirstBlock = () => { heapAt(950); };
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/stopping: heap 950 of 1000 MB/);
      expect(s.logs.some((l) => /^2026q3_nport FUND_REPORTED_HOLDING\.tsv: stopping: heap 950 of 1000 MB/.test(l))).toBe(true);
      expectRolledBack(s);
    } finally { s.done(); }
  });
  it('the heap watch\'s timer inside the load, 3 checks in a row past 90%, stops the load and rolls it back', async () => {
    const s = setUp();
    HOLDINGS_HEAP_WATCH.everyMs = 1;
    afterFirstBlock = async () => { heapAt(950); await new Promise((r) => setTimeout(r, 60)); };
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/stopping: heap 950 of 1000 MB/);
      expect(s.logs.some((l) => /^2026q3_nport: stopping: heap 950 of 1000 MB/.test(l))).toBe(true);
      expectRolledBack(s);
    } finally { s.done(); }
  });
});

describe("the reload refuses to commit what does not add up", () => {
  it('nothing inserted while the quarter has filings: refused, rolled back', async () => {
    const s = setUp();
    rowAccession = 'ACC-NOT-OURS';
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/refused before the commit: no holding was inserted for the 1 filings/);
      expect(s.logs).toContain(`2026q3_nport: before the commit: deleted 2 holdings (2 distinct), inserted 0; read ${holdingBlocks().reduce((n, b) => n + b.length, 0)} of the holdings file's ${holdingBlocks().reduce((n, b) => n + b.length, 0)} bytes`);
      expectRolledBack(s);
    } finally { s.done(); }
  });
  it('fewer bytes read than the zip says the holdings file holds (a stream cut short): refused, rolled back', async () => {
    const s = setUp();
    sizeOff = 100;
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/refused before the commit: read \d+ of the holdings file's \d+ bytes/);
      expectRolledBack(s);
    } finally { s.done(); }
  });
  it('under 90% of the deleted holdings inserted again: refused, rolled back', async () => {
    const many = [...Array.from({ length: 13_000 }, (_, i) => ({ accession: 'ACC1', series_id: 'S1', as_of: '2026-06-30', holding_id: `OLD${i}`, issuer_name: 'Old' })), OLD[2]!];
    const s = setUp(many);
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/refused before the commit: inserted 11001 holdings, under 90% of the 13000 distinct holdings deleted/);
      expectRolledBack(s, many);
    } finally { s.done(); }
  });
  it('old duplicate rows do not refuse a good reload: the 90% is of the distinct (filing, holding id) pairs deleted', async () => {
    const dup = Array.from({ length: 13_000 }, (_, i) => ({ accession: 'ACC1', series_id: 'S1', as_of: '2026-06-30', holding_id: `N${i < 11_001 ? i + 1 : i - 11_000}`, issuer_name: 'Old' }));
    const s = setUp([...dup, OLD[2]!]);
    try {
      await nportJob.run(s.ctx, RELOAD);
      expect(s.events).toContain('client COMMIT');
      expect(s.events.indexOf('client COUNT distinct')).toBeLessThan(s.events.indexOf('client DELETE holdings'));
      expect(s.logs.some((l) => /before the commit: deleted 13000 holdings \(11001 distinct\), inserted 11001;/.test(l))).toBe(true);
      expect(s.db.committed.filter((r) => r.accession === 'ACC1')).toHaveLength(11_001);
    } finally { s.done(); }
  });
  it('a commit that fails: its outcome is not confirmed, the quarter stays not done, and the log never says "rolled back"', async () => {
    const s = setUp();
    s.db.failCommit = true;
    try {
      await expect(nportJob.run(s.ctx, RELOAD)).rejects.toThrow(/the connection was lost at the commit/);
      const log = s.logs.join('\n');
      expect(log).toMatch(/2026q3_nport: the commit's outcome is not confirmed \(the connection was lost at the commit\); the quarter stays marked not done, so the next run reloads it/);
      expect(log).not.toMatch(/rolled back/);
      expect(s.events).not.toContain('marked committed');
      expect(s.events.filter((x) => x.startsWith('mark '))).toEqual(['mark not done']);
    } finally { s.done(); }
  });
});
