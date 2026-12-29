// A real zip file in memory, with the checksum a zip carries, for the tests that read one through the program.
import zlib from 'node:zlib';

/** The zip format's checksum, worked out bit by bit: slow, and written apart from the program's own. */
export function checksumOf(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Every entry deflated, or stored as it is. */
export function zipOf(files: Record<string, Buffer>, opts: { stored?: boolean } = {}): Buffer {
  const parts: Buffer[] = []; const cds: Buffer[] = []; let off = 0;
  for (const [name, plain] of Object.entries(files)) {
    const data = opts.stored ? plain : zlib.deflateRawSync(plain);
    const n = Buffer.from(name);
    const crc = checksumOf(plain);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(opts.stored ? 0 : 8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(plain.length, 22); lh.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(opts.stored ? 0 : 8, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(plain.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(off, 42);
    parts.push(lh, n, data); cds.push(cd, n); off += 30 + n.length + data.length;
  }
  const cdb = Buffer.concat(cds);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(cds.length / 2, 8); end.writeUInt16LE(cds.length / 2, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdb, end]);
}
