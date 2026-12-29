// Reading one entry of a remote zip file: its parts asked for at the same time and given on in order, the checksum of
// the zip file checked, and an entry kept on disk for a second read.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { checksumOf, zipOf } from './helpers/zip.js';
import { crc32Plain, linesOf, PARALLEL_RANGES, RANGE_BYTES, RemoteZip, ZipChecksumError, type RangeClient } from '../src/ingest/remote-zip.js';

const URL = 'https://www.sec.gov/files/made-up/2026q3_nport.zip';

/** Made-up rows that do not compress to nothing, so an entry has many parts. */
function table(rows: number, seed = 1): Buffer {
  let x = seed;
  const next = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x; };
  const lines = ['ACCESSION_NUMBER\tHOLDING_ID\tCURRENCY_VALUE'];
  for (let i = 0; i < rows; i++) lines.push(`A${next() % 977}\tH${i}\t${next()}.${next() % 100}`);
  return Buffer.from(lines.join('\n') + '\n');
}

interface Asked { a: number; b: number }
/**
 * A stand-in for the SEC: answers a range out of the zip file. `order` 'last-first' lets the later of the parts asked
 * for together answer before the earlier ones.
 */
function standIn(zip: Buffer, opts: { order?: 'as-asked' | 'last-first'; failAt?: number; change?: (a: number, body: Buffer) => Buffer } = {}) {
  const asked: Asked[] = [];
  let open = 0; let mostOpen = 0;
  const client: RangeClient = {
    head: async () => ({ status: 200, length: zip.length, etag: 'made-up', lastModified: null, acceptRanges: true }),
    getRange: async (_url: string, a: number, b: number) => {
      asked.push({ a, b });
      open += 1; mostOpen = Math.max(mostOpen, open);
      try {
        // a later part waits less, so with 'last-first' it is there first
        await new Promise((r) => { setTimeout(r, opts.order === 'last-first' ? Math.max(1, 40 - Math.floor(a / 16)) : 1); });
        if (opts.failAt !== undefined && a <= opts.failAt && opts.failAt <= b) throw new Error(`Range request to ${URL} answered 503, not 206`);
        const body = Buffer.from(zip.subarray(a, b + 1));
        return opts.change ? opts.change(a, body) : body;
      } finally { open -= 1; }
    },
  };
  return { client, asked, mostOpen: () => mostOpen, dataAsks: () => asked.filter((r) => r.b - r.a + 1 > 30 && r.b < zip.length - 200) };
}

async function all(chunks: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of chunks) parts.push(c);
  return Buffer.concat(parts);
}

describe('a large entry is asked for in parts at the same time', () => {
  const HOLDINGS = table(6000);
  const ZIP = zipOf({ 'SUBMISSION.tsv': table(20, 7), 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': table(900, 3) });

  it('the program asks for 8 MB parts, four at a time', () => {
    expect(RANGE_BYTES).toBe(8 * 1024 * 1024);
    expect(PARALLEL_RANGES).toBe(4);
  });

  it('gives the bytes on in their order, whichever part answers first', async () => {
    const sec = standIn(ZIP, { order: 'last-first' });
    const zip = new RemoteZip(sec.client, URL, { rangeBytes: 1000, parallel: 4 });
    const seen: number[] = [];
    const got = await all(zip.stream('FUND_REPORTED_HOLDING.tsv', (bytes) => { seen.push(bytes); }));
    expect(got.equals(HOLDINGS)).toBe(true);
    // the progress only ever grows, and ends at the entry's size
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
    const entry = await zip.entry('FUND_REPORTED_HOLDING.tsv');
    expect(seen.at(-1)).toBe(entry.compressedSize);
    expect(entry.compressedSize).toBeGreaterThan(20_000);
    // every part asked for once, none twice, never more than four on their way
    const parts = sec.asked.filter((r) => r.b - r.a + 1 === 1000);
    expect(parts.length).toBe(Math.floor(entry.compressedSize / 1000));
    expect(new Set(parts.map((r) => r.a)).size).toBe(parts.length);
    expect(sec.mostOpen()).toBe(4);
  });

  it('reads the same bytes one part at a time and four at a time, whole or as a stream', async () => {
    const one = new RemoteZip(standIn(ZIP).client, URL, { rangeBytes: 700, parallel: 1 });
    const four = new RemoteZip(standIn(ZIP, { order: 'last-first' }).client, URL, { rangeBytes: 700, parallel: 4 });
    for (const name of ['SUBMISSION.tsv', 'FUND_REPORTED_HOLDING.tsv', 'IDENTIFIERS.tsv']) {
      const a = await one.read(name); const b = await four.read(name); const c = await all(four.stream(name));
      expect(a.equals(b)).toBe(true);
      expect(a.equals(c)).toBe(true);
    }
    const lines: string[] = [];
    for await (const l of linesOf(four.stream('IDENTIFIERS.tsv'))) lines.push(l);
    expect(lines.length).toBe(901);
  });

  it('an entry that fits in one part is one request, and an empty entry none', async () => {
    const zipBytes = zipOf({ 'A.tsv': Buffer.from('X\n1\n'), 'EMPTY.tsv': Buffer.alloc(0) }, { stored: true });
    const sec = standIn(zipBytes);
    const zip = new RemoteZip(sec.client, URL);
    expect((await zip.read('A.tsv')).toString()).toBe('X\n1\n');
    expect((await zip.read('EMPTY.tsv')).length).toBe(0);
    expect((await all(zip.stream('EMPTY.tsv'))).length).toBe(0);
    // the end of the file and its directory, then for each entry its header; the bytes of A.tsv once
    expect(sec.asked.filter((r) => r.b - r.a + 1 === 4).length).toBe(1);
  });

  it('a part that fails ends the read with its error, also when it is not the first on its way', async () => {
    const entryAt = ZIP.indexOf(Buffer.from('FUND_REPORTED_HOLDING.tsv')) + 'FUND_REPORTED_HOLDING.tsv'.length;
    const sec = standIn(ZIP, { failAt: entryAt + 2500 });
    const zip = new RemoteZip(sec.client, URL, { rangeBytes: 1000, parallel: 4 });
    let given = 0;
    await expect((async () => { for await (const c of zip.stream('FUND_REPORTED_HOLDING.tsv')) given += c.length; })()).rejects.toThrow(/answered 503/);
    await expect(zip.read('FUND_REPORTED_HOLDING.tsv')).rejects.toThrow(/answered 503/);
    expect(given).toBeLessThan(HOLDINGS.length);
  });
});

describe('every entry read is checked against the checksum the zip file carries', () => {
  const PLAIN = table(3000, 11);

  it('a changed byte in a stored entry is found, read whole or as a stream', async () => {
    const zipBytes = zipOf({ 'FUND_REPORTED_HOLDING.tsv': PLAIN }, { stored: true });
    const at = 30 + 'FUND_REPORTED_HOLDING.tsv'.length + 50;
    const change = (a: number, body: Buffer) => { if (a <= at && at < a + body.length) body[at - a] = body[at - a]! ^ 0x01; return body; };
    const good = new RemoteZip(standIn(zipBytes).client, URL, { rangeBytes: 900 });
    expect((await good.read('FUND_REPORTED_HOLDING.tsv')).equals(PLAIN)).toBe(true);
    const bad = new RemoteZip(standIn(zipBytes, { change }).client, URL, { rangeBytes: 900 });
    await expect(bad.read('FUND_REPORTED_HOLDING.tsv')).rejects.toBeInstanceOf(ZipChecksumError);
    await expect(all(bad.stream('FUND_REPORTED_HOLDING.tsv'))).rejects.toThrow(/does not match its checksum/);
  });

  it('a changed byte in a deflated entry is never given on as the whole table', async () => {
    const zipBytes = zipOf({ 'FUND_REPORTED_HOLDING.tsv': PLAIN });
    const from = 30 + 'FUND_REPORTED_HOLDING.tsv'.length;
    const length = zlib.deflateRawSync(PLAIN).length;
    // wherever the byte is changed, the read fails: the data no longer unpacks, or it unpacks to something else
    for (const at of [from + 40, from + Math.floor(length / 2), from + length - 3]) {
      const change = (a: number, body: Buffer) => { if (a <= at && at < a + body.length) body[at - a] = body[at - a]! ^ 0x10; return body; };
      const bad = new RemoteZip(standIn(zipBytes, { change }).client, URL, { rangeBytes: 900 });
      await expect(bad.read('FUND_REPORTED_HOLDING.tsv')).rejects.toThrow();
      await expect(all(bad.stream('FUND_REPORTED_HOLDING.tsv'))).rejects.toThrow();
    }
  });

  it('a deflated entry whose directory names another checksum is refused', async () => {
    const zipBytes = zipOf({ 'IDENTIFIERS.tsv': PLAIN });
    // the directory's copy of the checksum, as if the file had been put together from two versions
    const cd = zipBytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zipBytes.writeUInt32LE((zipBytes.readUInt32LE(cd + 16) ^ 0x5a5a5a5a) >>> 0, cd + 16);
    const zip = new RemoteZip(standIn(zipBytes).client, URL, { rangeBytes: 900 });
    await expect(zip.read('IDENTIFIERS.tsv')).rejects.toBeInstanceOf(ZipChecksumError);
    let rows = 0;
    await expect((async () => { for await (const _l of linesOf(zip.stream('IDENTIFIERS.tsv'))) rows += 1; })()).rejects.toBeInstanceOf(ZipChecksumError);
    // the reader has seen every line by then: whoever reads must not keep its work when the stream ends in an error
    expect(rows).toBe(3001);
  });

  it('the checksum worked out here is the zip format\'s, and the one Node works out where Node has one', () => {
    const a = table(500, 5); const b = table(300, 9);
    expect(crc32Plain(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32Plain(a)).toBe(checksumOf(a));
    expect(crc32Plain(b, crc32Plain(a))).toBe(checksumOf(Buffer.concat([a, b])));
    expect(crc32Plain(Buffer.alloc(0))).toBe(0);
    const ofNode = (zlib as { crc32?: (data: Buffer, value?: number) => number }).crc32;
    if (ofNode) {
      expect(crc32Plain(a)).toBe(ofNode(a));
      expect(crc32Plain(b, crc32Plain(a))).toBe(ofNode(Buffer.concat([a, b])));
    }
  });
});

describe('an entry read twice is downloaded once', () => {
  const HOLDINGS = table(5000, 21); const IDS = table(2000, 22); const LENDING = table(100, 23);
  const ZIP = zipOf({ 'SECURITIES_LENDING.tsv': LENDING, 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS });
  let folder = '';
  beforeEach(() => { folder = mkdtempSync(path.join(os.tmpdir(), 'erisa-zip-')); });
  afterEach(() => { rmSync(folder, { recursive: true, force: true }); });

  it('the second read comes from the disk, byte for byte, and asks the SEC for nothing', async () => {
    const sec = standIn(ZIP, { order: 'last-first' });
    const zip = new RemoteZip(sec.client, URL, { rangeBytes: 800 });
    zip.keep(path.join(folder, 'kept'), ['FUND_REPORTED_HOLDING.tsv', 'IDENTIFIERS.tsv']);
    const first = await all(zip.stream('FUND_REPORTED_HOLDING.tsv'));
    const ids1 = await all(zip.stream('IDENTIFIERS.tsv'));
    const lending1 = await all(zip.stream('SECURITIES_LENDING.tsv'));
    const asksAfterFirst = sec.asked.length;
    expect(readdirSync(path.join(folder, 'kept')).length).toBe(2);
    const progress: number[] = [];
    const second = await all(zip.stream('FUND_REPORTED_HOLDING.tsv', (b) => { progress.push(b); }));
    const ids2 = await zip.read('IDENTIFIERS.tsv');
    expect(sec.asked.length).toBe(asksAfterFirst);
    expect(first.equals(HOLDINGS)).toBe(true);
    expect(second.equals(HOLDINGS)).toBe(true);
    expect(ids1.equals(IDS)).toBe(true);
    expect(ids2.equals(IDS)).toBe(true);
    expect(lending1.equals(LENDING)).toBe(true);
    expect(progress.at(-1)).toBe((await zip.entry('FUND_REPORTED_HOLDING.tsv')).compressedSize);
    // an entry not named is asked for again
    await all(zip.stream('SECURITIES_LENDING.tsv'));
    expect(sec.asked.length).toBeGreaterThan(asksAfterFirst);
    await zip.forget();
    expect(readdirSync(path.join(folder, 'kept'))).toEqual([]);
  });

  it('a read that was given up leaves no file, and the next read downloads again', async () => {
    const sec = standIn(ZIP);
    const zip = new RemoteZip(sec.client, URL, { rangeBytes: 800 });
    zip.keep(folder, ['FUND_REPORTED_HOLDING.tsv']);
    let lines = 0;
    for await (const _l of linesOf(zip.stream('FUND_REPORTED_HOLDING.tsv'))) { lines += 1; if (lines === 10) break; }
    expect(readdirSync(folder)).toEqual([]);
    const before = sec.asked.length;
    expect((await zip.read('FUND_REPORTED_HOLDING.tsv')).equals(HOLDINGS)).toBe(true);
    expect(sec.asked.length).toBeGreaterThan(before);
    expect(readdirSync(folder).length).toBe(1);
  });

  it('a read that failed leaves no file', async () => {
    const entryAt = ZIP.indexOf(Buffer.from('FUND_REPORTED_HOLDING.tsv')) + 'FUND_REPORTED_HOLDING.tsv'.length;
    const zip = new RemoteZip(standIn(ZIP, { failAt: entryAt + 3000 }).client, URL, { rangeBytes: 800 });
    zip.keep(folder, ['FUND_REPORTED_HOLDING.tsv']);
    await expect(zip.read('FUND_REPORTED_HOLDING.tsv')).rejects.toThrow(/answered 503/);
    expect(readdirSync(folder)).toEqual([]);
  });

  it('a file on disk that is not the whole entry is not used', async () => {
    const sec = standIn(ZIP);
    const zip = new RemoteZip(sec.client, URL, { rangeBytes: 800 });
    zip.keep(folder, ['IDENTIFIERS.tsv']);
    await zip.read('IDENTIFIERS.tsv');
    const [file] = readdirSync(folder);
    writeFileSync(path.join(folder, file!), Buffer.from('cut short'));
    const before = sec.asked.length;
    expect((await zip.read('IDENTIFIERS.tsv')).equals(IDS)).toBe(true);
    expect(sec.asked.length).toBeGreaterThan(before);
  });

  it('a file on disk with changed bytes is found by the checksum', async () => {
    const zipBytes = zipOf({ 'IDENTIFIERS.tsv': IDS }, { stored: true });
    const zip = new RemoteZip(standIn(zipBytes).client, URL, { rangeBytes: 800 });
    zip.keep(folder, ['IDENTIFIERS.tsv']);
    await zip.read('IDENTIFIERS.tsv');
    const [file] = readdirSync(folder);
    const changed = Buffer.from(IDS); changed[100] = changed[100]! ^ 0x01;
    writeFileSync(path.join(folder, file!), changed);
    await expect(zip.read('IDENTIFIERS.tsv')).rejects.toBeInstanceOf(ZipChecksumError);
  });
});
