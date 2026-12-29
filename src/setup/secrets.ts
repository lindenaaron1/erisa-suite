// The Tiingo key on the disk: sealed with AES-256-GCM under a key file made at the first start. Both files stay in the
// data folder; the key is never written to the database, a log or a backup.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const KEY_FILE = 'secret.key';
const TIINGO_FILE = 'tiingo.sealed';
const FORMAT = 'v1';

function writePrivate(file: string, text: string): void {
  const next = `${file}.new`;
  writeFileSync(next, text, { mode: 0o600 });
  renameSync(next, file);
}

/** The 32-byte key of this installation; made when it does not exist yet. */
export function installationKey(dataFolder: string): Buffer {
  const file = path.join(dataFolder, KEY_FILE);
  if (!existsSync(file)) {
    mkdirSync(dataFolder, { recursive: true });
    // 'wx': two processes starting together never overwrite each other's key
    try { writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
  }
  const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
  if (key.length !== 32) throw new Error(`The file ${KEY_FILE} in the data folder is damaged. Delete it, start the program again and enter the Tiingo key again.`);
  return key;
}

export function seal(text: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [FORMAT, iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

/** The text, or null when it was sealed with another key or changed since. */
export function unseal(sealed: string, key: Buffer): string | null {
  const [format, iv, tag, data] = sealed.trim().split(':');
  if (format !== FORMAT || !iv || !tag || data === undefined) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  } catch { return null; }
}

/** The stored Tiingo key, or null when there is none (or it can no longer be read). */
export function readTiingoKey(dataFolder: string): string | null {
  const file = path.join(dataFolder, TIINGO_FILE);
  if (!existsSync(file)) return null;
  return unseal(readFileSync(file, 'utf8'), installationKey(dataFolder));
}

export function writeTiingoKey(dataFolder: string, key: string | null): void {
  const file = path.join(dataFolder, TIINGO_FILE);
  if (key === null) { rmSync(file, { force: true }); return; }
  const installation = installationKey(dataFolder);
  writePrivate(file, seal(key, installation));
}

/** The end of a key, enough to tell two apart: the last four characters, and nothing of a short one. */
export function keyHint(key: string | null): string | null {
  return key && key.length >= 12 ? key.slice(-4) : null;
}
