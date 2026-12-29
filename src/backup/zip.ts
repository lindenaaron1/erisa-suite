// The ZIP of a backup: one file inside. Writing needs nothing but Node; reading is left to yauzl, which checks sizes;
// the checksum is compared here.
import { crc32, deflateRawSync } from 'node:zlib';
import yauzl from 'yauzl';
import { Refusal } from '../config/refusal.js';

/** Pure: a ZIP with one file. */
export function zipOne(name: string, body: Buffer, at: Date): Buffer {
  const packed = deflateRawSync(body, { level: 9 });
  const file = Buffer.from(name, 'utf8');
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  const day = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  // the fields both headers share: version, flags (UTF-8 names), method, time, day, checksum, sizes, name length, extra
  const shared = Buffer.alloc(26);
  shared.writeUInt16LE(20, 0); shared.writeUInt16LE(0x0800, 2); shared.writeUInt16LE(8, 4); shared.writeUInt16LE(time, 6); shared.writeUInt16LE(day, 8);
  shared.writeUInt32LE(crc32(body), 10); shared.writeUInt32LE(packed.length, 14); shared.writeUInt32LE(body.length, 18); shared.writeUInt16LE(file.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, file, packed]);
  const directory = Buffer.concat([Buffer.from('PK\x01\x02', 'latin1'), Buffer.from([20, 0]), shared, Buffer.alloc(14), file]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

const NOT_A_BACKUP = 'This file is not a backup of ERISA Suite.';

/** One file out of a ZIP, at most `max` bytes. */
export function readFromZip(zip: Buffer, name: string, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const refuse = () => reject(new Refusal(NOT_A_BACKUP));
    yauzl.fromBuffer(zip, { lazyEntries: true }, (err, z) => {
      if (err || !z) return refuse();
      z.on('error', refuse);
      z.on('end', refuse);
      z.on('entry', (e: yauzl.Entry) => {
        if (e.fileName !== name) return z.readEntry();
        if (e.uncompressedSize > max) return reject(new Refusal('This backup is too large.', 413));
        z.openReadStream(e, (err2, stream) => {
          if (err2 || !stream) return refuse();
          const parts: Buffer[] = [];
          stream.on('data', (d: Buffer) => parts.push(d));
          stream.on('error', refuse);
          stream.on('end', () => {
            const body = Buffer.concat(parts);
            if (crc32(body) !== e.crc32) return reject(new Refusal('This backup is damaged: what it holds does not match its checksum. Nothing was changed.'));
            resolve(body);
          });
        });
      });
      z.readEntry();
    });
  });
}
