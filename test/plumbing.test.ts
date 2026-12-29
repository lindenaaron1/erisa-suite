import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { SecClient, SecRateLimiter } from '../src/ingest/sec-client.js';
import { parseCentralDirectory, locateCentralDirectory } from '../src/ingest/remote-zip.js';
import { parseTsv, forEachTsvRow, num, isoDate, addMonths, monthEnd, monthStart, parseCsv } from '../src/ingest/tsv.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { buildSettings, listSettingPaths } from '../src/config/settings.js';

describe('SEC rate limiter', () => {
  /** The most requests that left within any one second. */
  const mostInASecond = (sent: number[]) => Math.max(...sent.map((t) => sent.filter((u) => u >= t && u < t + 1000).length));

  it('never allows more than rps requests in any one second: not at the start, not after a pause, however fast the answers come', async () => {
    for (const answerMs of [0, 60, 200]) {
      let now = 0;
      const limiter = new SecRateLimiter(8, () => now, async (ms) => { now += ms; });
      const sent: number[] = [];
      const send = async (n: number) => { for (let i = 0; i < n; i++) { await limiter.take(); sent.push(now); now += answerMs; } };
      await send(40);
      // a long pause saves nothing up
      now += 60_000;
      await send(40);
      expect(mostInASecond(sent), `answers after ${answerMs} ms`).toBeLessThanOrEqual(8);
      // and the requests are evenly spaced: never two closer than an eighth of a second
      for (let i = 1; i < sent.length; i++) expect(sent[i]! - sent[i - 1]!).toBeGreaterThanOrEqual(125);
    }
  });

  it('several requests under way at the same time share the one limit', async () => {
    let now = 0;
    const waiting: Array<{ at: number; go: () => void }> = [];
    const limiter = new SecRateLimiter(8, () => now, (ms) => new Promise<void>((go) => { waiting.push({ at: now + ms, go }); }));
    const sent: number[] = [];
    const takers = Array.from({ length: 30 }, () => limiter.take().then(() => { sent.push(now); }));
    // the made-up clock moves to the next sleeper's time until every request has left
    for (let guard = 0; sent.length < 30 && guard < 10_000; guard++) {
      await new Promise((r) => { setImmediate(r); });
      waiting.sort((a, b) => a.at - b.at);
      const next = waiting.shift();
      if (next) { now = Math.max(now, next.at); next.go(); }
    }
    await Promise.all(takers);
    expect(sent).toHaveLength(30);
    expect(mostInASecond(sent)).toBeLessThanOrEqual(8);
  });

  it('sets the User-Agent with name and e-mail', async () => {
    const seen: Array<{ url: string; ua: string | null }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), ua: new Headers(init?.headers).get('User-Agent') });
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;
    const client = new SecClient({ contact: { name: 'Pat Example', email: 'x@example.com' }, maxRps: 50, fetchImpl, sleepImpl: async () => undefined });
    await client.getText('https://www.sec.gov/test');
    expect(seen[0]!.ua).toBe('Pat Example x@example.com');
  });

  it('backs off for ten minutes after a 429', async () => {
    let now = 1_000_000;
    const sleeps: number[] = [];
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response('slow down', { status: calls === 1 ? 429 : 200 });
    }) as unknown as typeof fetch;
    const client = new SecClient({ contact: { name: 'Pat Example', email: 'x@example.com' }, fetchImpl, now: () => now, sleepImpl: async (ms) => { sleeps.push(ms); now += ms; } });
    const res = await client.request('https://www.sec.gov/x');
    expect(res.status).toBe(200);
    expect(Math.max(...sleeps)).toBeGreaterThanOrEqual(10 * 60 * 1000 - 5000);
  });
});

describe('remote zip parsing', () => {
  it('parses a central directory built by zlib-compatible layout', () => {
    const content = Buffer.from('h1\th2\n1\t2\n');
    const deflated = zlib.deflateRawSync(content);
    const name = Buffer.from('a.tsv');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 10); local.writeUInt32LE(0, 14); local.writeUInt32LE(deflated.length, 18); local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0); cdh.writeUInt16LE(20, 4); cdh.writeUInt16LE(20, 6); cdh.writeUInt16LE(0, 8); cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(0, 12); cdh.writeUInt32LE(0, 16); cdh.writeUInt32LE(deflated.length, 20); cdh.writeUInt32LE(content.length, 24);
    cdh.writeUInt16LE(name.length, 28); cdh.writeUInt16LE(0, 30); cdh.writeUInt16LE(0, 32); cdh.writeUInt16LE(0, 34); cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38); cdh.writeUInt32LE(0, 42);
    const cdOffset = local.length + name.length + deflated.length;
    const cd = Buffer.concat([cdh, name]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(cdOffset, 16); eocd.writeUInt16LE(0, 20);
    const zip = Buffer.concat([local, name, deflated, cd, eocd]);

    const loc = locateCentralDirectory(zip.subarray(zip.length - 100 > 0 ? zip.length - 100 : 0), zip.length);
    expect(loc.offset).toBe(cdOffset);
    expect(loc.size).toBe(cd.length);
    const entries = parseCentralDirectory(zip.subarray(loc.offset, loc.offset + loc.size));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.name).toBe('a.tsv');
    expect(entries[0]!.compressedSize).toBe(deflated.length);
    expect(entries[0]!.uncompressedSize).toBe(content.length);
    expect(entries[0]!.localHeaderOffset).toBe(0);
  });
});

describe('tsv and date helpers', () => {
  it('parses TSV with header and keeps empty strings', () => {
    const rows = parseTsv('A\tB\tC\n1\t\t3\n4\t5\t6\n');
    expect(rows).toEqual([{ A: '1', B: '', C: '3' }, { A: '4', B: '5', C: '6' }]);
    const seen: string[] = [];
    const n = forEachTsvRow('A\tB\r\nx\ty\r\n\r\n', (r) => seen.push(r.B!));
    expect(n).toBe(1);
    expect(seen).toEqual(['y']);
  });
  it('parses CSV with quotes', () => {
    const rows = parseCsv('A,B\n"x, y",2\n');
    expect(rows[0]).toEqual({ A: 'x, y', B: '2' });
  });
  it('converts numbers and dates', () => {
    expect(num('1,234.5')).toBe(1234.5);
    expect(num('')).toBeNull();
    expect(num('N/A')).toBeNull();
    expect(isoDate('31-MAR-2020')).toBe('2020-03-31');
    expect(isoDate('20261031')).toBe('2026-10-31');
    expect(isoDate('11/06/2026')).toBe('2026-11-06');
    expect(isoDate('2026-10-28')).toBe('2026-10-28');
    expect(isoDate('')).toBeNull();
    expect(monthStart('2020-03-31')).toBe('2020-03-01');
    expect(addMonths('2020-03-01', -2)).toBe('2020-01-01');
    expect(addMonths('2020-11-01', 3)).toBe('2021-02-01');
    expect(monthEnd('2024-02-10')).toBe('2024-02-29');
  });
});

describe('settings', () => {
  it('has the defaults', () => {
    const s = defaultSettings();
    expect(s.screening.activeRank3yMax).toBe(50);
    expect(s.screening.indexTrailingMaxPctPerYear).toBe(0.35);
    expect(s.screening.indexTrackingErrorMax).toBe(4.0);
    expect(s.scoring.assetsThreshold50m).toBe(50_000_000);
    expect(s.scoring.return5yPoints).toEqual([7.5, 10, 12.5]);
    expect(s.peers.minFunds).toBe(5);
  });
  it('merges overrides deeply and validates', () => {
    const s = buildSettings({ screening: { activeRank3yMax: 40 } });
    expect(s.screening.activeRank3yMax).toBe(40);
    expect(s.screening.activeRank5yMax).toBe(50);
    expect(() => buildSettings({ screening: { activeRank3yMax: 'high' } })).toThrow();
  });
  it('lists every setting path', () => {
    const paths = listSettingPaths().map((p) => p.path);
    expect(paths).toContain('screening.indexTrackingErrorMax');
    expect(paths).toContain('scoring.minCoverage');
  });
});
