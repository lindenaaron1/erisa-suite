import { closeSync, createWriteStream, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import yauzl from 'yauzl'
import yazl from 'yazl'
import type { DataPlaces } from './places.js'

export const FORMAT = 1
export interface Manifest { app: string; format: number; version: string; madeAt: string; system: string }
export const thisSystem = `${process.platform}-${process.arch}`

const PARTS = ['database', 'data'] as const
/**
 * What a backup never holds and a restore never takes from a file:
 * the database's settings and sign-in rules (this program writes them itself at each start, so a file from somebody else can't change them),
 * marks of a running database, logs, and public data that can be loaded again.
 */
const LEFT_OUT = /^(database\/(postmaster\.(pid|opts)|postgresql(\.auto)?\.conf|pg_hba\.conf|pg_ident\.conf|suite\.conf|recovery\.(signal|conf|done)|standby\.signal|backup_label(\.old)?|tablespace_map(\.old)?|log(\/|$))|data\/(downloads|logs)(\/|$))/i
export const leftOut = (name: string) => LEFT_OUT.test(name)

/** What a plain copy of the database holds, folders last mentioned first. Empty folders count: the database needs them. */
export function filesOf(root: string): { name: string; folder: boolean }[] {
  const found: { name: string; folder: boolean }[] = []
  const walk = (name: string) => {
    for (const entry of readdirSync(path.join(root, name), { withFileTypes: true })) {
      const inside = `${name}/${entry.name}`
      if (leftOut(inside)) continue
      if (entry.isDirectory()) { found.push({ name: inside, folder: true }); walk(inside) } else if (entry.isFile()) found.push({ name: inside, folder: false })
    }
  }
  for (const part of PARTS) if (existsSync(path.join(root, part))) { found.push({ name: part, folder: true }); walk(part) }
  if (existsSync(path.join(root, 'database-password'))) found.push({ name: 'database-password', folder: false })
  return found
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const IN_USE = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'])
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code ?? ''

/**
 * Renames a file or folder, also over an existing file. A virus scanner or a sync tool may hold it for a moment
 * (Windows then answers "in use"), so it is tried again for some seconds.
 */
export async function rename(from: string, to: string, tries = 12): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try { renameSync(from, to); return } catch (error) {
      if (attempt >= tries || !IN_USE.has(codeOf(error))) throw error
      await pause(250 * attempt)
    }
  }
}

/** Writes what the computer still holds in memory for this file or folder to the disk. */
export function toDisk(target: string): void {
  try {
    const handle = openSync(target, 'r')
    try { fsyncSync(handle) } finally { closeSync(handle) }
  } catch { /* Windows can't do this for a folder; the files inside were written one by one */ }
}

/** A stream into a new file that is on the disk when it ends. */
const fileOnDisk = (file: string) => createWriteStream(file, { mode: 0o600, flush: true })

/**
 * Copies the person's data into one ZIP file. The database has to be stopped.
 * The file appears only when it is complete; an older backup of the same name stays until then.
 */
export async function makeBackup(places: DataPlaces, file: string, app: string, version: string, source: (file: string) => string = (f) => f): Promise<void> {
  const zip = new yazl.ZipFile()
  const manifest: Manifest = { app, format: FORMAT, version, madeAt: new Date().toISOString(), system: thisSystem }
  const part = `${file}.part`
  let written = false
  try {
    // A file that can't be read is reported on the ZIP object, not on its output.
    const unreadable = new Promise<never>((_resolve, reject) => { zip.on('error', reject) })
    unreadable.catch(() => {})
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2)), 'backup.json')
    for (const { name, folder } of filesOf(places.folder)) {
      if (folder) zip.addEmptyDirectory(name)
      else zip.addFile(source(path.join(places.folder, name)), name, { mode: 0o100600 })
    }
    zip.end()
    const output = zip.outputStream as NodeJS.ReadableStream & { destroy: (error?: Error) => void }
    const target = fileOnDisk(part)
    try {
      await Promise.race([pipeline(output, target), unreadable])
    } catch (error) {
      output.destroy()
      await new Promise<void>((resolve) => { target.destroy(); target.once('close', () => resolve()) })
      throw error
    }
    written = true
    await rename(part, file)
    toDisk(path.dirname(file))
  } catch (error) {
    // A complete file that only could not get its name stays, so that nothing is lost.
    if (!written) rmSync(part, { force: true })
    throw written ? new Error(`The backup is complete, but it could not get its name, because another program is using "${file}". It is here: ${part}`, { cause: error }) : error
  }
}

/** '1.10.0' is newer than '1.9.3'. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(/[.-]/).slice(0, 3).map((n) => Number(n) || 0)) as [number[], number[]]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

/** Windows keeps the database's files in another form than a Mac. The two kinds of Mac keep them in the same form. */
export const family = (system: string) => (system.startsWith('darwin-') ? 'mac' : system)
/** On which computers a copy of the whole database made here can be restored, as words for the person. */
export const whereRestorable = (system = thisSystem) =>
  family(system) === 'mac' ? 'on a Mac (with Apple silicon or with Intel), not on a Windows computer' : system.startsWith('win32') ? 'on a Windows computer, not on a Mac' : 'on a computer of the same kind'

/** Why this backup can't be restored here, in plain words, or null. */
export function refusal(manifest: Partial<Manifest> | null, app: string, title: string, version: string): string | null {
  if (!manifest || typeof manifest.app !== 'string' || typeof manifest.version !== 'string') return `This file is not a backup of ${title}.`
  if (manifest.app !== app) return `This is a backup of another program, not of ${title}.`
  if (!(Number(manifest.format) <= FORMAT) || isNewer(manifest.version, version)) return `This backup was made with a newer version (${manifest.version}). Install the newest version of ${title} first.`
  if (typeof manifest.system !== 'string' || family(manifest.system) !== family(thisSystem)) {
    const from = typeof manifest.system !== 'string' ? 'another kind of computer' : manifest.system.startsWith('win32') ? 'a Windows computer' : family(manifest.system) === 'mac' ? 'a Mac' : 'another kind of computer'
    return `This backup was made on ${from}. A backup of ${title} can be restored only on the same kind of computer: one from Windows on Windows, one from a Mac on a Mac.`
  }
  return null
}

type Visit = (zip: yauzl.ZipFile, entry: yauzl.Entry) => Promise<boolean>
function eachEntry(file: string, visit: Visit): Promise<void> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error)
      zip.once('error', reject)
      zip.once('end', resolve)
      zip.on('entry', (entry: yauzl.Entry) => {
        visit(zip, entry).then((goOn) => { if (goOn) zip.readEntry(); else { zip.close(); resolve() } }, (why: unknown) => { zip.close(); reject(why instanceof Error ? why : new Error(String(why))) })
      })
      zip.readEntry()
    })
  })
}
const open = (zip: yauzl.ZipFile, entry: yauzl.Entry) =>
  new Promise<NodeJS.ReadableStream>((resolve, reject) => { zip.openReadStream(entry, (error, stream) => (error ? reject(error) : resolve(stream))) })

export async function readManifest(file: string): Promise<Partial<Manifest> | null> {
  let manifest: Partial<Manifest> | null = null
  try {
    await eachEntry(file, async (zip, entry) => {
      if (entry.fileName !== 'backup.json') return true
      if (entry.uncompressedSize > 100_000) return false
      const parts: Buffer[] = []
      for await (const part of await open(zip, entry)) parts.push(part as Buffer)
      manifest = JSON.parse(Buffer.concat(parts).toString('utf8')) as Partial<Manifest>
      return false
    })
  } catch {
    return null
  }
  return manifest
}

/** Unpacks a backup into an empty folder and checks each file, so that a damaged one is found before anything is replaced. */
export async function unpack(file: string, into: string): Promise<void> {
  rmSync(into, { recursive: true, force: true })
  mkdirSync(into, { recursive: true })
  const root = path.resolve(into) + path.sep
  await eachEntry(file, async (zip, entry) => {
    const name = entry.fileName.replace(/\/+$/, '')
    const target = path.resolve(into, entry.fileName)
    if (!(target + path.sep).startsWith(root)) throw new Error('The backup holds a file with a wrong name.')
    // Only the two data folders, the password and the note about the backup are taken, and never a settings file.
    if (!/^(database|data)(\/|$)|^(database-password|backup\.json)$/.test(name) || leftOut(name)) return true
    if (entry.fileName.endsWith('/')) { mkdirSync(target, { recursive: true, mode: 0o700 }); return true }
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    let sum = 0
    const check = new Transform({ transform(part: Buffer, _encoding, done) { sum = crc32(part, sum); done(null, part) } })
    await pipeline(await open(zip, entry), check, fileOnDisk(target))
    if (sum !== entry.crc32) throw new Error('The backup file is damaged.')
    return true
  })
  if (!existsSync(path.join(into, 'database', 'PG_VERSION')) || !existsSync(path.join(into, 'database-password'))) throw new Error('The backup is not complete.')
}

const NAMES = [...PARTS, 'database-password']
const oldFolder = (places: DataPlaces) => path.join(places.folder, 'before-restore')
/** Old data on its way out. Whatever lies here is no longer needed and is deleted at the next chance. */
const goingFolder = (places: DataPlaces) => path.join(places.folder, 'before-restore-delete')
const unpackFolder = (places: DataPlaces) => path.join(places.folder, 'restoring')
const isFolder = (folder: string) => { try { return statSync(folder).isDirectory() } catch { return false } }

/** Puts the unpacked data in the place of the present data, which is kept beside it until `keepNew` or `backToOld`. */
export async function putInPlace(places: DataPlaces, unpacked: string): Promise<void> {
  const old = oldFolder(places)
  rmSync(old, { recursive: true, force: true })
  mkdirSync(old, { recursive: true })
  for (const name of NAMES) if (existsSync(path.join(places.folder, name))) await rename(path.join(places.folder, name), path.join(old, name))
  for (const name of NAMES) if (existsSync(path.join(unpacked, name))) await rename(path.join(unpacked, name), path.join(places.folder, name))
  rmSync(unpacked, { recursive: true, force: true })
  toDisk(places.folder)
}

/**
 * The restored data works: the old data goes. It first gets another name in one step, and only then it is deleted
 * file by file. A power cut in the middle of deleting therefore never leaves a half-deleted folder that the next
 * start could take for old data to bring back. What can't be deleted now (another program may hold a file) goes at the next start.
 */
export async function keepNew(places: DataPlaces, remove: (folder: string) => void = (folder) => rmSync(folder, { recursive: true, force: true })): Promise<void> {
  const old = oldFolder(places), going = goingFolder(places)
  if (isFolder(old)) {
    // Into a folder of its own, so that something left from an earlier time is never in the way.
    mkdirSync(going, { recursive: true })
    await rename(old, path.join(going, String(Date.now())))
    toDisk(places.folder)
  }
  try { remove(going) } catch { /* the next start deletes it */ }
}

/** Brings the old data back, also at the next start after a power cut in the middle of a restore. */
export async function backToOld(places: DataPlaces): Promise<boolean> {
  const old = oldFolder(places)
  if (!isFolder(old)) return false
  for (const name of NAMES) {
    if (!existsSync(path.join(old, name))) continue
    rmSync(path.join(places.folder, name), { recursive: true, force: true })
    await rename(path.join(old, name), path.join(places.folder, name))
  }
  rmSync(old, { recursive: true, force: true })
  toDisk(places.folder)
  return true
}

/**
 * At each start: a restore that was cut off in the middle gives the old data back,
 * and what a finished or a cut-off restore left lying around is deleted. Gives true when old data came back.
 */
export async function tidyAfterRestore(places: DataPlaces): Promise<boolean> {
  const back = await backToOld(places)
  // Neither is needed any more, so a file in them that another program holds must not keep this program from starting.
  for (const left of [goingFolder(places), unpackFolder(places)]) try { rmSync(left, { recursive: true, force: true }) } catch { /* the next start deletes it */ }
  return back
}
