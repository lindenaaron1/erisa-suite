// The program's own server around a test database, without a port: requests go straight in.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../../src/api/app.js';
import { BackgroundTasks } from '../../src/api/tasks.js';
import { readEnv } from '../../src/config/settings.js';
import { getPool } from '../../src/db/pool.js';
import { createContext } from '../../src/jobs/context.js';
import type { JobResult, JobRunner, RunOptions } from '../../src/jobs/runner.js';
import { FirstLoad } from '../../src/load/first-load.js';
import type { LoadStepDef } from '../../src/load/steps.js';
import type { PdfPrinter } from '../../src/pdf/print.js';
import { ensurePlan } from '../../src/plans/plan.js';
import { saveContact } from '../../src/setup/store.js';

export const DONE: JobResult = { status: 'ok', message: null, counts: null, resumeAt: null, runId: null, peakMb: null };

/** A job runner whose jobs are functions; it keeps what was asked of it. */
export class PretendRunner implements JobRunner {
  readonly asked: Array<{ name: string; params: Record<string, string> }> = [];
  private readonly now = new Set<string>();
  constructor(public work: (name: string, params: Record<string, string>, opts: RunOptions) => Promise<Partial<JobResult> | void> = async () => undefined) {}
  async run(name: string, params: Record<string, string>, opts: RunOptions = {}): Promise<JobResult> {
    this.asked.push({ name, params });
    this.now.add(name);
    try { return { ...DONE, ...(await this.work(name, params, opts)) }; } finally { this.now.delete(name); }
  }
  running(): string[] { return [...this.now]; }
  async stopAll(): Promise<void> { /* nothing runs outside this process */ }
}

export interface TestServer {
  app: FastifyInstance; load: FirstLoad; runner: PretendRunner; tasks: BackgroundTasks; dataFolder: string; stops: number;
  /** every line the program logged */
  logs: string[];
  /** a request as the program's own page sends it */
  ask: (o: InjectOptions) => Promise<LightMyRequestResponse>;
  /** waits until the longer work with this number has ended */
  task: (id: number) => Promise<{ status: string; result: unknown; error: string | null }>;
  close: () => Promise<void>;
}

export async function testServer(o: { setUp?: boolean; key?: boolean; business?: boolean; fetch?: typeof fetch; steps?: readonly LoadStepDef[]; runner?: PretendRunner; printPdf?: PdfPrinter; desktopToken?: string; /** the program's own work running now, in words */ scheduledWork?: () => string | null } = {}): Promise<TestServer> {
  const dataFolder = mkdtempSync(path.join(tmpdir(), 'erisa-suite-test-'));
  process.env.DATA_FOLDER = dataFolder;
  const db = getPool();
  await ensurePlan(db);
  if (o.setUp !== false) await saveContact(db, { name: 'Pat Example', email: 'pat@example.com' }, true);
  const logs: string[] = [];
  const runner = o.runner ?? new PretendRunner();
  const load = new FirstLoad({ db, runner, sources: async () => ({ key: o.key === true, business: o.business === true }), log: (m) => { logs.push(m); }, steps: o.steps });
  const tasks = new BackgroundTasks(db, (e, where) => { logs.push(`${where}: ${String((e as Error).stack)}`); });
  const s: TestServer = {
    load, runner, tasks, dataFolder, logs, stops: 0,
    app: await buildApp({
      db, env: { ...readEnv(), desktopToken: o.desktopToken ?? null }, load, runner, tasks, webFolder: path.join(dataFolder, 'no-pages'), licencesFile: path.join(dataFolder, 'none.txt'),
      log: (event, facts) => { logs.push(JSON.stringify({ event, ...facts })); }, printPdf: o.printPdf ?? (async (html) => Buffer.from(`%PDF-made-up ${html}`)), fetch: o.fetch ?? (async () => { throw new Error('this test uses no internet'); }),
      ctxOf: () => createContext((m) => { logs.push(m); }), scheduledWork: () => o.scheduledWork?.() ?? null, ready: async () => true, busyText: async () => null, stop: () => { s.stops += 1; },
    }),
    ask: (r) => s.app.inject({ ...r, headers: { host: '127.0.0.1:4610', ...r.headers } }),
    task: async (id) => {
      for (let i = 0; i < 600; i++) {
        const t = (await s.ask({ url: `/api/tasks/${id}` })).json() as { status: string; result: unknown; error: string | null };
        if (t.status !== 'queued' && t.status !== 'running') return t;
        await new Promise((r) => { setTimeout(r, 50); });
      }
      throw new Error(`task ${id} did not end`);
    },
    close: async () => { await load.shutdown(); await tasks.shutdown(); await s.app.close(); rmSync(dataFolder, { recursive: true, force: true }); },
  };
  return s;
}
