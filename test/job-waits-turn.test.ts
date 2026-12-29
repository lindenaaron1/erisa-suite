// Two processes for real: the test holds the turn on a database, starts a job of the program in a process of its own, as
// a person at the command line would, and looks at what the job writes. The job may not start before the turn is free.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { takeTurn, TURN_ASK_MS } from '../src/jobs/turn.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const pause = (ms: number) => new Promise((r) => { setTimeout(r, ms); });

describe.skipIf(!hasDatabase())('a job in a process of its own', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let folder: string;
  let program: string;
  const children: ChildProcess[] = [];

  beforeAll(async () => {
    database = await ownDatabase();
    folder = mkdtempSync(path.join(tmpdir(), 'erisa-job-turn-'));
    program = path.join(folder, 'server.mjs');
    // the program as it is built, from the source as it is now
    await build({
      absWorkingDir: ROOT, entryPoints: ['src/main.ts'], outfile: program, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent',
      external: ['pg-native'], alias: { unzipper: path.join(ROOT, 'scripts', 'left-out.mjs') },
      banner: { js: "import { createRequire as createRequireOfNode } from 'node:module'; const require = createRequireOfNode(import.meta.url);" },
    });
  }, 120_000);
  afterAll(async () => {
    for (const c of children) if (c.exitCode === null) c.kill();
    await database?.drop();
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  /** Starts `node server.mjs job freshness` (a job that reads only the database) and keeps every line it writes, with the time. */
  function startJob() {
    const child = spawn(process.execPath, [program, 'job', 'freshness'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DATABASE_URL: database.url, DATA_FOLDER: folder }, windowsHide: true });
    children.push(child);
    const lines: Array<{ at: number; text: string }> = [];
    for (const out of [child.stdout!, child.stderr!]) {
      out.setEncoding('utf8');
      out.on('data', (d: string) => { for (const text of d.split('\n')) if (text.trim()) lines.push({ at: Date.now(), text: text.trim() }); });
    }
    const ended = new Promise<number | null>((r) => { child.on('exit', (code) => r(code)); });
    const line = (end: string) => lines.find((l) => l.text.endsWith(end));
    /** waits for a line with this end; undefined when the job ends, or the time runs out, without it */
    const wrote = async (end: string, ms = 30_000) => {
      for (const until = Date.now() + ms; Date.now() < until && !line(end) && child.exitCode === null;) await pause(25);
      return line(end);
    };
    return { child, lines, ended, line, wrote };
  }
  const WAITS = 'other work runs on this database; this job starts when it is done';
  const runs = () => query<{ status: string }>(`SELECT status FROM ingest_runs WHERE job = 'freshness' ORDER BY id`);

  it('does not start while other work has the turn, and starts when the turn is free', async () => {
    const turn = await takeTurn({ databaseUrl: database.url });
    let free = 0;
    const job = startJob();
    try {
      expect(await job.wrote(WAITS), job.lines.map((l) => l.text).join('\n')).toBeDefined();
      // it asks again every second: after three more times it has still not started
      await pause(TURN_ASK_MS * 3);
      expect(job.line('freshness started')).toBeUndefined();
      expect(job.child.exitCode).toBeNull();
      expect(await runs()).toEqual([{ status: 'running' }]);
    } finally {
      free = Date.now();
      await turn.free();
    }
    expect(await job.ended).toBe(0);
    const started = job.line('freshness started');
    expect(started).toBeDefined();
    expect(started!.at).toBeGreaterThanOrEqual(free);
    expect(job.lines.some((l) => l.text.includes('freshness finished'))).toBe(true);
    expect(await runs()).toEqual([{ status: 'ok' }]);
  });

  it('starts at once when no other work runs', async () => {
    const job = startJob();
    expect(await job.ended).toBe(0);
    expect(job.line('freshness started')).toBeDefined();
    expect(job.line(WAITS)).toBeUndefined();
  });
});
