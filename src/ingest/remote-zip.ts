// Reads individual entries out of a remote zip file with HTTP Range requests, so a 450 MB quarterly data set can give up
// its 2 MB returns table without downloading the rest. A large entry is asked for in several parts at the same time
// (the SEC holds each connection to about a megabyte a second), and every entry read is checked against the checksum
// the zip file carries for it.
import zlib from 'node:zlib';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, pipeline } from 'node:stream';
import type { SecClient } from './sec-client.js';

export interface ZipEntry {
  name: string;
  method: number; // 0 stored, 8 deflate
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  /** the CRC-32 of the entry's uncompressed bytes, as the zip's directory gives it */
  crc32: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CD = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

/** Parse a central directory buffer into entries. Exported for unit tests. */
export function parseCentralDirectory(cd: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let p = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === SIG_CD) {
    const method = cd.readUInt16LE(p + 10);
    const crc32 = cd.readUInt32LE(p + 16);
    let compressedSize: number = cd.readUInt32LE(p + 20);
    let uncompressedSize: number = cd.readUInt32LE(p + 24);
    const nlen = cd.readUInt16LE(p + 28);
    const elen = cd.readUInt16LE(p + 30);
    const clen = cd.readUInt16LE(p + 32);
    let localHeaderOffset: number = cd.readUInt32LE(p + 42);
    const name = cd.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const extra = cd.subarray(p + 46 + nlen, p + 46 + nlen + elen);
    let q = 0;
    while (q + 4 <= extra.length) {
      const id = extra.readUInt16LE(q);
      const sz = extra.readUInt16LE(q + 2);
      if (id === 0x0001) {
        let r = q + 4;
        if (uncompressedSize === 0xffffffff && r + 8 <= q + 4 + sz) { uncompressedSize = Number(extra.readBigUInt64LE(r)); r += 8; }
        if (compressedSize === 0xffffffff && r + 8 <= q + 4 + sz) { compressedSize = Number(extra.readBigUInt64LE(r)); r += 8; }
        if (localHeaderOffset === 0xffffffff && r + 8 <= q + 4 + sz) { localHeaderOffset = Number(extra.readBigUInt64LE(r)); r += 8; }
      }
      q += 4 + sz;
    }
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset, crc32 });
    p += 46 + nlen + elen + clen;
  }
  return entries;
}

/** Locate the central directory from the tail of the file. Exported for unit tests. */
export function locateCentralDirectory(tail: Buffer, fileLength: number): { offset: number; size: number } {
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('End of central directory not found; not a zip or tail too short');
  let size: number = tail.readUInt32LE(eocd + 12);
  let offset: number = tail.readUInt32LE(eocd + 16);
  const total = tail.readUInt16LE(eocd + 10);
  if (offset === 0xffffffff || size === 0xffffffff || total === 0xffff) {
    let loc = -1;
    for (let i = eocd - 20; i >= 0; i--) {
      if (tail.readUInt32LE(i) === SIG_EOCD64_LOC) { loc = i; break; }
    }
    if (loc < 0) throw new Error('zip64 locator not found in tail');
    const z64abs = Number(tail.readBigUInt64LE(loc + 8));
    const z = z64abs - (fileLength - tail.length);
    if (z < 0 || z + 56 > tail.length) throw new Error('zip64 end record outside the fetched tail');
    size = Number(tail.readBigUInt64LE(z + 40));
    offset = Number(tail.readBigUInt64LE(z + 48));
  }
  return { offset, size };
}

/** The size of one part of a large entry, and how many parts are on their way at the same time. */
export const RANGE_BYTES = 8 * 1024 * 1024;
export const PARALLEL_RANGES = 4;
const DISK_READ_BYTES = 4 * 1024 * 1024;

/** The error of an entry whose bytes do not match the checksum the zip file carries for it. */
export class ZipChecksumError extends Error {
  constructor(name: string, url: string) { super(`${name} of ${url} does not match its checksum: it was not read in full, or it changed on the way`); this.name = 'ZipChecksumError'; }
}

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
/** Pure: the CRC-32 of `chunk`, carried on from `before`. For a Node that has none built in. Exported for tests. */
export function crc32Plain(chunk: Buffer, before = 0): number {
  let c = ~before >>> 0;
  for (let i = 0; i < chunk.length; i++) c = CRC_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}
const crcOf: (chunk: Buffer, before: number) => number = typeof zlib.crc32 === 'function' ? (chunk, before) => zlib.crc32(chunk, before) : crc32Plain;

/** What RemoteZip needs of the SEC client. */
export type RangeClient = Pick<SecClient, 'head' | 'getRange'>;

export class RemoteZip {
  private entries: ZipEntry[] | null = null;
  private readonly kept = new Set<string>();
  private keepFolder: string | null = null;
  private readonly rangeBytes: number;
  private readonly parallel: number;
  private readonly signal: AbortSignal | undefined;
  head: { etag: string | null; lastModified: string | null; length: number } | null = null;
  /** `signal`: a read ends with the signal's reason soon after it is given (between two parts). */
  constructor(private readonly client: RangeClient, readonly url: string, opts: { rangeBytes?: number; parallel?: number; signal?: AbortSignal } = {}) {
    this.rangeBytes = Math.max(1, opts.rangeBytes ?? RANGE_BYTES);
    this.parallel = Math.max(1, opts.parallel ?? PARALLEL_RANGES);
    this.signal = opts.signal;
  }

  /**
   * The entries named are read more than once: the first read also writes the compressed bytes to a file in `folder`,
   * later reads take them from there and ask the SEC for nothing. `forget` deletes the files.
   */
  keep(folder: string, names: readonly string[]): void {
    this.keepFolder = folder;
    for (const n of names) this.kept.add(n.toLowerCase());
  }

  private keptFile(e: ZipEntry): string | null {
    if (!this.keepFolder || !this.kept.has(e.name.toLowerCase().split('/').pop()!)) return null;
    const plain = (t: string) => t.replace(/[^A-Za-z0-9._-]/g, '_');
    return path.join(this.keepFolder, `${plain(this.url.split('/').pop() ?? 'file')}-${plain(e.name)}-${e.compressedSize}-${e.crc32}`);
  }

  /** Deletes the files `keep` has written. */
  async forget(): Promise<void> {
    if (!this.keepFolder || !this.entries) return;
    for (const e of this.entries) { const f = this.keptFile(e); if (f) { await rm(f, { force: true }); await rm(`${f}.part`, { force: true }); } }
  }

  async list(): Promise<ZipEntry[]> {
    if (this.entries) return this.entries;
    const head = await this.client.head(this.url);
    if (head.status !== 200 || head.length === null) throw new Error(`HEAD ${this.url} -> ${head.status}`);
    if (!head.acceptRanges) throw new Error(`${this.url} does not accept Range requests`);
    this.head = { etag: head.etag, lastModified: head.lastModified, length: head.length };
    const tailLen = Math.min(head.length, 65_536);
    const tail = await this.client.getRange(this.url, head.length - tailLen, head.length - 1);
    const { offset, size } = locateCentralDirectory(tail, head.length);
    const cd = await this.client.getRange(this.url, offset, offset + size - 1);
    this.entries = parseCentralDirectory(cd);
    return this.entries;
  }

  /** Find an entry by name, ignoring case and any folder prefix. */
  async find(name: string): Promise<ZipEntry | null> {
    const want = name.toLowerCase();
    const all = await this.list();
    return all.find((e) => e.name.toLowerCase() === want) ?? all.find((e) => e.name.toLowerCase().split('/').pop() === want) ?? null;
  }

  async entry(name: string): Promise<ZipEntry> {
    const e = await this.find(name);
    if (!e) throw new Error(`Entry ${name} not in ${this.url}`);
    return e;
  }

  private async dataStart(e: ZipEntry): Promise<number> {
    const lh = await this.client.getRange(this.url, e.localHeaderOffset, e.localHeaderOffset + 29);
    if (lh.readUInt32LE(0) !== SIG_LOCAL) throw new Error(`Bad local header for ${e.name}`);
    return e.localHeaderOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  }

  /**
   * The compressed bytes of an entry, in order. Up to PARALLEL_RANGES parts of RANGE_BYTES are on their way at the same
   * time, and each is given on only after every part before it. An entry kept on disk is read from there.
   */
  private async *compressedChunks(e: ZipEntry, onProgress?: (bytes: number, total: number) => void): AsyncGenerator<Buffer> {
    const file = this.keptFile(e);
    if (file && (await stat(file).then((f) => f.size === e.compressedSize, () => false))) {
      let got = 0;
      for await (const chunk of createReadStream(file, { highWaterMark: DISK_READ_BYTES })) { this.signal?.throwIfAborted(); got += (chunk as Buffer).length; onProgress?.(got, e.compressedSize); yield chunk as Buffer; }
      return;
    }
    const start = await this.dataStart(e);
    const end = start + e.compressedSize;
    let next = start;
    const coming: Array<Promise<Buffer>> = [];
    const askMore = () => {
      while (coming.length < this.parallel && next < end) {
        const p = this.client.getRange(this.url, next, Math.min(end, next + this.rangeBytes) - 1);
        // a part that fails while an earlier one is still being read is reported when its turn comes
        p.catch(() => undefined);
        coming.push(p);
        next += this.rangeBytes;
      }
    };
    if (file) await mkdir(path.dirname(file), { recursive: true });
    const out = file ? await open(`${file}.part`, 'w') : null;
    let whole = false;
    let got = 0;
    try {
      askMore();
      while (coming.length) {
        const part = await coming.shift()!;
        this.signal?.throwIfAborted();
        askMore();
        if (part.length === 0) throw new Error(`Empty range response for ${e.name}`);
        got += part.length;
        if (out) await out.write(part);
        onProgress?.(got, e.compressedSize);
        yield part;
      }
      whole = got === e.compressedSize;
    } finally {
      if (out && file) {
        await out.close();
        if (whole) await rename(`${file}.part`, file); else await rm(`${file}.part`, { force: true });
      }
    }
  }

  /** Fetch and decompress one entry fully into memory (fine for tables up to a couple of hundred MB). */
  async read(name: string, onProgress?: (bytes: number, total: number) => void): Promise<Buffer> {
    const e = await this.entry(name);
    if (e.method !== 0 && e.method !== 8) throw new Error(`Unsupported zip method ${e.method} for ${name}`);
    const parts: Buffer[] = [];
    for await (const c of this.compressedChunks(e, onProgress)) parts.push(c);
    const raw = Buffer.concat(parts);
    const plain = e.method === 0 ? raw : zlib.inflateRawSync(raw);
    if (crcOf(plain, 0) !== e.crc32) throw new ZipChecksumError(e.name, this.url);
    return plain;
  }

  /**
   * Decompressed bytes of an entry as a stream of chunks; memory stays flat however large the table. The stream ends
   * with an error when the bytes do not match the entry's checksum.
   */
  async *stream(name: string, onProgress?: (bytes: number, total: number) => void): AsyncGenerator<Buffer> {
    const e = await this.entry(name);
    if (e.method !== 0 && e.method !== 8) throw new Error(`Unsupported zip method ${e.method} for ${name}`);
    const source = this.compressedChunks(e, onProgress);
    let crc = 0;
    try {
      if (e.method === 0) {
        for await (const chunk of source) { crc = crcOf(chunk, crc); yield chunk; }
      } else {
        const inflate = zlib.createInflateRaw();
        pipeline(Readable.from(source), inflate, () => undefined);
        for await (const chunk of inflate) { crc = crcOf(chunk as Buffer, crc); yield chunk as Buffer; }
      }
    } finally {
      // a reader that stops early waits here until the download has ended and its file on disk is closed
      await source.return(undefined).catch(() => undefined);
    }
    if (crc !== e.crc32) throw new ZipChecksumError(e.name, this.url);
  }
}

export async function* linesOf(chunks: AsyncIterable<Buffer>): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8');
  let rest = '';
  for await (const chunk of chunks) {
    rest += decoder.decode(chunk, { stream: true });
    let idx: number;
    while ((idx = rest.indexOf('\n')) >= 0) {
      let line = rest.slice(0, idx);
      rest = rest.slice(idx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      yield line;
    }
  }
  rest += decoder.decode();
  if (rest.length > 0) yield rest.endsWith('\r') ? rest.slice(0, -1) : rest;
}

/** Stream a TSV (header row first) as row objects. */
export async function* tsvRowsOf(chunks: AsyncIterable<Buffer>): AsyncGenerator<Record<string, string>> {
  let header: string[] | null = null;
  for await (const line of linesOf(chunks)) {
    if (!header) {
      header = line.split('\t').map((h) => h.trim());
      continue;
    }
    if (line === '') continue;
    const cells = line.split('\t');
    const row: Record<string, string> = {};
    for (let j = 0; j < header.length; j++) row[header[j]!] = cells[j] ?? '';
    yield row;
  }
}
