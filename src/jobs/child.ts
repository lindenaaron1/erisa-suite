// One job in a process of its own: `node server.mjs job <name> key=value …`, started by the server (which gets the
// progress and the result as messages) or by hand (which gets plain lines).
import { jobs } from './registry.js';
import { createContext } from './context.js';
import { closePool } from '../db/pool.js';
import { finishJobRun, startRun } from '../ingest/raw-store.js';
import { paramProblems } from './known-params.js';
import { drainOutput, makeStopHandler, STOP_POOL_MS, within } from './stop.js';
import { takeTurn, type Turn } from './turn.js';
import { resumeAtOf } from './types.js';

export interface JobResult { status: 'ok' | 'partial' | 'failed' | 'stopped'; message: string | null; counts: Record<string, number> | null; resumeAt: string | null; runId: number | null; peakMb: number | null }
export type ChildMessage = { type: 'log'; text: string } | { type: 'progress'; done: number; total: number | null; unit: string } | { type: 'wait'; until: string } | ({ type: 'result' } & JobResult);

const PROGRESS_EVERY_MS = 500;

export async function jobMain(words: string[]): Promise<void> {
  const [name, ...rest] = words;
  if (!name || name === 'list') {
    for (const j of Object.values(jobs)) console.log(`${j.name.padEnd(20)} ${j.description}`);
    return;
  }
  const tell = (m: ChildMessage) => { if (process.connected) process.send?.(m, undefined, undefined, () => undefined); };
  const parent = process.connected === true;
  const log = (text: string) => { if (parent) tell({ type: 'log', text }); else console.log(`${new Date().toISOString()} ${text}`); };
  const job = jobs[name];
  if (!job) throw new Error(`There is no job "${name}". "job list" shows them all.`);
  const problem = paramProblems(rest);
  if (problem) throw new Error(problem);
  const params = Object.fromEntries(rest.filter((a) => a.trim()).map((a) => { const i = a.indexOf('='); return [a.slice(0, i).replace(/^--?/, ''), a.slice(i + 1)]; }));

  const ctx = await createContext(log, (until) => tell({ type: 'wait', until: until.toISOString() }));
  const run = await startRun(job.name, params, ctx.db);
  const stop = new AbortController();
  ctx.signal = stop.signal;
  let lastProgress = 0;
  ctx.progress = (done, total, unit) => {
    const now = Date.now();
    if (now - lastProgress < PROGRESS_EVERY_MS && done !== total) return;
    lastProgress = now;
    tell({ type: 'progress', done, total, unit });
  };
  // a job told to stop first undoes its open work; one that has already committed is waited for
  let settled: () => void = () => undefined;
  const jobDone = new Promise<void>((r) => { settled = r; });
  let recordedAs: (how: 'ok' | 'failed') => void = () => undefined;
  const recorded = new Promise<'ok' | 'failed'>((r) => { recordedAs = r; });
  let completedOk = false;
  let committed = false;
  let stopping = false;
  ctx.markCommitted = (c = true) => { committed = c; };
  const peakMb = () => Math.round(process.resourceUsage().maxRSS / 1024);
  const onStop = makeStopHandler(job.name, {
    log, abort: (reason) => stop.abort(reason), jobDone, recorded, completedOk: () => completedOk, committed: () => committed,
    recordFailed: (m) => run.finish('stopped', undefined, m), recordStoppedAfterCommit: (m) => run.finish('partial', undefined, m), closePool,
    exit: (code) => { tell({ type: 'result', status: 'stopped', message: null, counts: null, resumeAt: null, runId: run.id, peakMb: peakMb() }); void drainOutput().finally(() => process.exit(code)); },
  });
  const askedToStop = (sig: 'SIGTERM' | 'SIGINT') => { if (stopping) return; stopping = true; void onStop(sig); };
  process.once('SIGTERM', () => askedToStop('SIGTERM'));
  process.once('SIGINT', () => askedToStop('SIGINT'));
  if (parent) {
    // Windows has no signal a program can answer, so the server asks by message; a server that is gone ends the job too
    process.on('message', (m) => { if ((m as { type?: string } | null)?.type === 'stop') askedToStop('SIGTERM'); });
    process.on('disconnect', () => askedToStop('SIGTERM'));
  }
  let turn: Turn | null = null;
  try {
    turn = await takeTurn({ signal: stop.signal, log });
    log(`${job.name} started`);
    const counts = await job.run(ctx, params);
    completedOk = true;
    settled();
    const partial = await finishJobRun(run, counts);
    log(`${job.name} finished${partial ? ` in part: ${partial}` : ''}: ${JSON.stringify(counts)} (${ctx.sec.requestCount} requests to the SEC, at most ${peakMb()} MB of memory)`);
    recordedAs('ok');
    tell({ type: 'result', status: partial ? 'partial' : 'ok', message: partial, counts, resumeAt: resumeAtOf(counts)?.toISOString() ?? null, runId: run.id, peakMb: peakMb() });
  } catch (e) {
    settled();
    if (stopping && !committed) { process.exitCode = 1; await new Promise<never>(() => undefined); }
    const message = (e as Error).message ?? String(e);
    await run.finish('failed', undefined, message);
    recordedAs('failed');
    log(`${job.name} failed: ${(e as Error).stack ?? message}`);
    process.exitCode = 1;
    tell({ type: 'result', status: 'failed', message, counts: null, resumeAt: null, runId: run.id, peakMb: peakMb() });
  } finally {
    await within(closePool(), STOP_POOL_MS);
    if (turn) await within(turn.free(), STOP_POOL_MS);
    await drainOutput();
    if (parent) process.disconnect?.();
    if (!stopping) process.exit();
  }
}
