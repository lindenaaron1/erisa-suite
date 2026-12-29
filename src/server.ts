// Starts the program: the tables, the first load where it left off, the schedule, and the pages. And ends it cleanly.
import { mkdirSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { buildApp, type LogEvent } from './api/app.js';
import { BackgroundTasks } from './api/tasks.js';
import { Warmer } from './api/warm.js';
import { readEnv } from './config/settings.js';
import { migrate } from './db/migrate.js';
import { closePool, getPool, query } from './db/pool.js';
import { ProcessJobRunner, type JobRunner } from './jobs/runner.js';
import { createContext } from './jobs/context.js';
import { FirstLoad } from './load/first-load.js';
import { ensurePlan } from './plans/plan.js';
import { pdfPrinter } from './pdf/print.js';
import { closeCutOffRuns, markAllDone, Scheduler } from './scheduler/scheduler.js';
import { installationKey, readTiingoKey } from './setup/secrets.js';
import { setupDone, tiingoPlanOf } from './setup/store.js';
import { dataChanged } from './universe/universe.js';

/** One JSON line for each thing that happens. Never a key, a password or a person's own data. */
export const logLine: LogEvent = (event, facts = {}) => { console.log(JSON.stringify({ time: new Date().toISOString(), event, ...facts })); };

const DATABASE_WAIT_MS = 60_000;

/** The room left on the disk of a folder, or null when the system does not say. */
function roomOn(folder: string): number | null {
  try { const { bavail, bsize } = statfsSync(folder); return bavail * bsize; } catch { return null; }
}

/** The database may still be starting when the program does. */
async function waitForDatabase(log: LogEvent): Promise<void> {
  const until = Date.now() + DATABASE_WAIT_MS;
  for (let first = true; ; first = false) {
    try { await query('SELECT 1'); return; } catch (e) {
      if (Date.now() > until) throw new Error(`The database does not answer: ${(e as Error).message}`);
      if (first) log('waiting for the database');
      await new Promise((r) => { setTimeout(r, 1000); });
    }
  }
}

/** Tells the pages when a job has changed the data. */
function watched(runner: JobRunner): JobRunner {
  return {
    run: async (...args) => { try { return await runner.run(...args); } finally { dataChanged(); } },
    running: () => runner.running(),
    stopAll: () => runner.stopAll(),
  };
}

export interface RunningServer { port: number; stop: () => Promise<void>; stopped: Promise<void> }

/** `entry`: this program's own file, started again for each job. */
export async function startServer(entry: string, log: LogEvent = logLine): Promise<RunningServer> {
  const env = readEnv();
  mkdirSync(env.dataFolder, { recursive: true });
  installationKey(env.dataFolder);
  await waitForDatabase(log);
  const applied = await migrate(path.join(path.dirname(entry), 'migrations'));
  if (applied.length) log('database prepared', { files: applied });
  const db = getPool();
  await ensurePlan(db);
  await closeCutOffRuns(db);

  const runner = watched(new ProcessJobRunner(entry, (job, text) => log('job', { job, text })));
  const note = (text: string) => log('note', { text });
  const failed = (e: unknown, where: string) => log('error', { where, message: (e as Error)?.stack ?? String(e) });
  const tasks = new BackgroundTasks(db, failed);
  await tasks.recover();
  const sources = async () => ({ key: readTiingoKey(env.dataFolder) !== null, business: (await tiingoPlanOf(db)) === 'business' });
  const load = new FirstLoad({ db, runner, sources, log: note, onDone: () => markAllDone(db), free: () => tasks.busy() === null && scheduler.busy() === null, freeBytes: () => roomOn(env.dataFolder) });
  const scheduler = new Scheduler({ db, runner, sources, log: note, ready: async () => !load.active() && tasks.busy() === null && (await setupDone(db)) && (await load.done()) });
  const warmer = new Warmer(db, note);

  let ending: Promise<void> | null = null;
  let tellStopped: () => void = () => undefined;
  const stopped = new Promise<void>((r) => { tellStopped = r; });
  const stop = (): Promise<void> => {
    ending ??= (async () => {
      log('stopping');
      await app.close();
      await Promise.all([load.shutdown(), scheduler.shutdown(), runner.stopAll(), warmer.shutdown(), tasks.shutdown()]);
      await closePool();
      log('stopped');
      tellStopped();
    })();
    return ending;
  };

  const app = await buildApp({
    db, env, load, runner, tasks, log, printPdf: pdfPrinter(env), fetch,
    webFolder: env.webFolder ?? path.join(path.dirname(entry), '..', 'web'),
    licencesFile: path.join(path.dirname(entry), 'licences.txt'),
    ctxOf: () => createContext(note),
    scheduledWork: () => scheduler.busy(),
    ready: async () => { try { await query('SELECT 1 FROM plan', [], db); return ending === null; } catch { return false; } },
    busyText: async () => {
      if (load.active()) { const v = await load.view(); return `Loading: ${v.steps.find((s) => s.state === 'running')?.label ?? 'starting'}`; }
      const text = scheduler.busy() ?? tasks.busy();
      if (text !== null) return `Working: ${text}`;
      return load.waiting() ? 'Loading: waiting to go on' : null;
    },
    stop: () => void stop(),
  });
  await app.listen({ host: env.host, port: env.port });
  log('started', { address: `http://127.0.0.1:${env.port}`, data: path.resolve(env.dataFolder) });

  if (await setupDone(db)) await load.resume();
  scheduler.start();
  warmer.soon();
  return { port: env.port, stop, stopped };
}
