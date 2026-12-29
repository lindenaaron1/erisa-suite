// Runs the first load step by step and keeps where it is in the database, so it goes on after a restart.
import { one, query, type Queryable } from '../db/pool.js';
import type { JobProgress, JobRunner } from '../jobs/runner.js';
import { DISK_FULL, passesByItself, plainReason } from '../jobs/plain-reason.js';
import { stepPossible } from '../scheduler/bundles.js';
import { LOAD_STEPS, type LoadStepDef } from './steps.js';

export type LoadStateName = 'not-started' | 'running' | 'paused' | 'failed' | 'done';
export type StepStateName = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
export interface LoadStepView { id: string; stage: 1 | 2; label: string; state: StepStateName; done: number; total: number; unit: string; startedAt: string | null; seconds: number | null; message: string | null }
export interface LoadView { state: LoadStateName; stage: 1 | 2 | null; usable: boolean; startedAt: string | null; elapsedSeconds: number; message: string | null; /** when it goes on by itself after a stop that passes */ retryAt: string | null; steps: LoadStepView[] }

interface StepRow { id: string; state: StepStateName; done: number | null; total: number | null; unit: string | null; started_at: Date | null; seconds: number | null; message: string | null }
interface LoadRow { state: LoadStateName; usable_at: Date | null; started_at: Date | null; seconds: number; message: string | null }

/**
 * What the load needs from the rest of the program. `free`: no other work runs, so the load may go on by itself.
 * `freeBytes`: the room left on the disk, or null when it is not known. `retryAfterMs`: how long to wait before try n.
 */
export interface LoadDeps { free?: () => boolean; freeBytes?: () => number | null; retryAfterMs?: (tries: number) => number; db: Queryable; runner: JobRunner; sources: () => Promise<{ key: boolean; business: boolean }>; log: (m: string) => void; steps?: readonly LoadStepDef[]; onDone?: () => Promise<void> }

const MINUTE = 60_000;
/** 10, 20, 40 minutes, then every hour. */
const retryAfter = (tries: number): number => Math.min(60, 10 * 2 ** tries) * MINUTE;
/** After about a day without success the load waits for the person, or for the next start of the program. */
const MOST_TRIES = 26;
/** A step is not begun with less room than this: a database whose disk fills up cannot even say so. */
export const LEAST_FREE_BYTES = 2 * 1024 ** 3;
const clock = (d: Date): string => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const NO_STEP: Omit<StepRow, 'id'> = { state: 'waiting', done: null, total: null, unit: null, started_at: null, seconds: null, message: null };

/**
 * Pure: the place of the first step that was left out and can run now, or null. A step is left out when it needs a
 * Tiingo key that is not there, or when it may fail and did. A later step that did the same work makes up for it.
 */
export function leftOutFrom(steps: readonly LoadStepDef[], states: ReadonlyMap<string, StepStateName>, sources: { key: boolean; business: boolean }): number | null {
  for (const [i, s] of steps.entries()) {
    if (states.get(s.id) !== 'skipped' || !stepPossible(s.needs, sources)) continue;
    if (steps.slice(i + 1).some((later) => later.job === s.job && states.get(later.id) === 'done')) continue;
    return i;
  }
  return null;
}

export class FirstLoad {
  private work: Promise<void> | null = null;
  private stop: AbortController | null = null;
  private live: { id: string; since: number; progress: JobProgress | null; waitUntil: Date | null } | null = null;
  /** when the load goes on by itself after a stop that passes */
  private retryAt: Date | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private tries = 0;
  private ended = false;
  /** why the load stopped, when the database could not store it */
  private lost: string | null = null;
  private readonly steps: readonly LoadStepDef[];

  constructor(private readonly deps: LoadDeps) { this.steps = deps.steps ?? LOAD_STEPS; }

  private async row(): Promise<LoadRow> {
    return (await one<LoadRow>('SELECT state, usable_at, started_at, seconds::float AS seconds, message FROM first_load', [], this.deps.db)) ?? { state: 'not-started', usable_at: null, started_at: null, seconds: 0, message: null };
  }
  private async set(state: LoadStateName, message: string | null = null): Promise<void> {
    await query(
      `INSERT INTO first_load (id, state, message, started_at) VALUES (true, $1, $2, now())
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, message = EXCLUDED.message, finished_at = CASE WHEN EXCLUDED.state = 'done' THEN now() ELSE first_load.finished_at END`, [state, message], this.deps.db);
  }
  private async saveStep(id: string, s: Partial<Omit<StepRow, 'id' | 'started_at'>> & { state: StepStateName; started?: boolean }): Promise<void> {
    await query(
      `INSERT INTO first_load_steps (id, state, done, total, unit, started_at, seconds, message) VALUES ($1, $2, $3, $4, $5, CASE WHEN $8 THEN now() END, $6, $7)
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, done = COALESCE(EXCLUDED.done, first_load_steps.done), total = COALESCE(EXCLUDED.total, first_load_steps.total), unit = COALESCE(EXCLUDED.unit, first_load_steps.unit),
         started_at = COALESCE(first_load_steps.started_at, EXCLUDED.started_at), seconds = COALESCE(EXCLUDED.seconds, first_load_steps.seconds), message = EXCLUDED.message`,
      [id, s.state, s.done ?? null, s.total ?? null, s.unit ?? null, s.seconds ?? null, s.message ?? null, s.started === true], this.deps.db);
  }

  active(): boolean { return this.work !== null; }
  /** The load stopped for a reason that passes and goes on by itself soon. */
  waiting(): boolean { return this.retryAt !== null; }

  async done(): Promise<boolean> { return (await this.row()).state === 'done'; }

  async view(): Promise<LoadView> {
    let load = await this.row();
    const lost = this.work === null && load.state === 'running' ? this.lost : null;
    if (lost !== null) load = { ...load, state: 'failed', message: lost };
    const rows = new Map((await query<StepRow>('SELECT id, state, done::float AS done, total::float AS total, unit, started_at, seconds::float AS seconds, message FROM first_load_steps', [], this.deps.db)).map((r) => [r.id, r]));
    const live = this.live;
    const sofar = live ? (Date.now() - live.since) / 1000 : 0;
    const steps = this.steps.map((d): LoadStepView => {
      const r = rows.get(d.id) ?? { id: d.id, ...NO_STEP };
      const mine = live?.id === d.id ? live : null;
      return {
        id: d.id, stage: d.stage, label: d.label, state: mine ? 'running' : lost !== null && r.state === 'running' ? 'failed' : r.state, done: mine?.progress?.done ?? r.done ?? 0, total: mine?.progress?.total ?? r.total ?? 0, unit: mine?.progress?.unit ?? r.unit ?? '',
        startedAt: r.started_at?.toISOString() ?? null, seconds: mine ? Math.round((r.seconds ?? 0) + sofar) : r.seconds === null ? null : Math.round(r.seconds),
        message: mine?.waitUntil && mine.waitUntil.getTime() > Date.now() ? `The SEC asks the program to wait. It goes on at ${clock(mine.waitUntil)}.` : r.message,
      };
    });
    const at = steps.find((s) => s.state === 'running' || s.state === 'failed') ?? steps.find((s) => s.state === 'waiting');
    return {
      state: load.state, stage: load.state === 'done' || load.state === 'not-started' ? null : at?.stage ?? 2, usable: load.usable_at !== null,
      startedAt: load.started_at?.toISOString() ?? null, elapsedSeconds: Math.round(load.seconds + sofar), message: this.retryAt && load.state === 'failed' ? `${load.message ?? ''} The program tries again by itself at ${clock(this.retryAt)}.`.trim() : load.message, retryAt: load.state === 'failed' ? this.retryAt?.toISOString() ?? null : null, steps,
    };
  }

  /**
   * Starts, or goes on after a pause, a failure or a restart. Started again after it ended (done or failed), the load
   * runs a step that was left out and can run now (its key is there, or what made it fail is over) and every step after
   * it, because they build on it. A load that is done and left nothing out starts over: it reads what is new and works
   * everything out again. The program stays usable meanwhile.
   */
  async start(): Promise<void> {
    if (this.work) return;
    const before = (await this.row()).state;
    if (this.work) return;
    this.forgetRetry();
    this.lost = null;
    this.stop = new AbortController();
    const signal = this.stop.signal;
    const begun = this.prepare(before).then(() => this.set('running'));
    this.work = begun.then(() => this.go(signal)).catch(async (e: Error) => {
      this.deps.log(`the first load stopped: ${e.message}`);
      const why = plainReason(e.message) === DISK_FULL ? `The load stopped. ${DISK_FULL}` : 'The load stopped because the database did not answer. Try again.';
      await this.set('failed', why).catch(() => { this.lost = why; });
    }).finally(() => { this.work = null; this.stop = null; this.live = null; });
    // whoever asks after this sees that it runs
    await begun.catch(() => undefined);
  }

  /** A load that goes on after a pause or a restart goes on where it was; only one that had ended looks back. */
  private async prepare(before: LoadStateName): Promise<void> {
    if (before !== 'done' && before !== 'failed') return;
    const states = new Map((await query<{ id: string; state: StepStateName }>('SELECT id, state FROM first_load_steps', [], this.deps.db)).map((r) => [r.id, r.state]));
    const from = leftOutFrom(this.steps, states, await this.deps.sources());
    if (from !== null) await query('DELETE FROM first_load_steps WHERE id = ANY($1)', [this.steps.slice(from).map((s) => s.id)], this.deps.db);
    else if (before === 'done') await this.forget();
  }

  private async forget(): Promise<void> {
    await query('DELETE FROM first_load_steps', [], this.deps.db);
    await query('UPDATE first_load SET seconds = 0, started_at = now(), finished_at = NULL', [], this.deps.db);
  }

  /** After a restart: a load that was running goes on, and so does one that stopped for a reason that passes. */
  async resume(): Promise<void> {
    const { state, message } = await this.row();
    if (state === 'running' || (state === 'failed' && passesByItself(message))) await this.start();
  }

  private forgetRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAt = null;
  }
  private retryIn(ms: number): void {
    this.forgetRetry();
    if (this.ended) return;
    this.retryAt = new Date(Date.now() + ms);
    this.retryTimer = setTimeout(() => {
      // beside other work the load does not start
      if (this.deps.free?.() === false) this.retryIn(MINUTE);
      else this.start().catch((e: Error) => { this.deps.log(`the first load could not go on: ${e.message}`); this.retryIn(10 * MINUTE); });
    }, ms);
    this.retryTimer.unref();
  }

  async pause(): Promise<void> {
    const w = this.work;
    if (!w) {
      if (!this.waiting()) return;
      // stopped and about to go on by itself: from now on it waits for the person, who goes on where it stopped
      this.forgetRetry();
      await query(`UPDATE first_load_steps SET state = 'waiting', message = NULL WHERE state = 'failed'`, [], this.deps.db);
      await this.set('paused');
      return;
    }
    // the state is saved first, so a page asking right away sees it; the running job then has time to stop well
    await this.set('paused');
    this.stop?.abort(new Error('paused'));
    await w;
    // a load that had only just started may have written "running" after the pause was saved
    await query(`UPDATE first_load SET state = 'paused' WHERE state = 'running'`, [], this.deps.db);
  }

  /** The server is ending: the job stops and the load stays marked as running, so it goes on at the next start. */
  async shutdown(): Promise<void> {
    this.ended = true;
    this.forgetRetry();
    const w = this.work;
    this.stop?.abort(new Error('the program is ending'));
    await w;
  }

  private async go(signal: AbortSignal): Promise<void> {
    const states = new Map((await query<{ id: string; state: StepStateName; seconds: number | null }>('SELECT id, state, seconds::float AS seconds FROM first_load_steps', [], this.deps.db)).map((r) => [r.id, r]));
    for (const [i, step] of this.steps.entries()) {
      const before = states.get(step.id);
      if (before?.state !== 'done' && before?.state !== 'skipped') {
        if (signal.aborted) return;
        const room = this.deps.freeBytes?.() ?? null;
        if (room !== null && room < LEAST_FREE_BYTES) { await this.set('failed', `The load stopped before "${step.label}", because the disk is nearly full. Make room on it, then try again.`); return; }
        if (!stepPossible(step.needs, await this.deps.sources())) {
          await this.saveStep(step.id, { state: 'skipped', message: step.needs === 'business' ? 'Needs Tiingo\'s business plan.' : 'Needs a Tiingo key.' });
        } else if (!(await this.runStep(step, before?.seconds ?? 0, signal))) return;
      }
      if (step.stage === 1 && this.steps[i + 1]?.stage !== 1) await query('UPDATE first_load SET usable_at = COALESCE(usable_at, now())', [], this.deps.db);
    }
    await this.set('done');
    this.deps.log('the first load is done');
    await this.deps.onDone?.();
  }

  private async runStep(step: LoadStepDef, secondsBefore: number, signal: AbortSignal): Promise<boolean> {
    const live: NonNullable<FirstLoad['live']> = { id: step.id, since: Date.now(), progress: null, waitUntil: null };
    this.live = live;
    await this.saveStep(step.id, { state: 'running', started: true });
    const r = await this.deps.runner.run(step.job, step.params ?? {}, { signal, onProgress: (p) => { live.progress = p; }, onWait: (until) => { live.waitUntil = until; } });
    const reason = r.message === null ? null : plainReason(r.message);
    const spent = (Date.now() - live.since) / 1000;
    this.live = null;
    await query('UPDATE first_load SET seconds = seconds + $1', [spent], this.deps.db);
    const common = { seconds: secondsBefore + spent, unit: live.progress?.unit ?? null, total: live.progress?.total ?? null };
    if (r.status === 'stopped') {
      await this.saveStep(step.id, { state: 'waiting', ...common, done: live.progress?.done ?? null });
      return false;
    }
    // The step may have filled empty tables: the next one needs their statistics to read them by their indexes.
    await query('ANALYZE', [], this.deps.db);
    const failed = r.status === 'failed';
    this.deps.log(`first load, ${step.id}: ${r.status} after ${Math.round(spent)} seconds${r.peakMb ? `, at most ${r.peakMb} MB of memory` : ''}`);
    if (failed && !step.optional) {
      await this.saveStep(step.id, { state: 'failed', ...common, done: live.progress?.done ?? null, message: reason });
      await this.set('failed', `"${step.label}" did not finish: ${reason ?? 'no reason given'}`);
      if (passesByItself(r.message) && this.tries < MOST_TRIES) this.retryIn((this.deps.retryAfterMs ?? retryAfter)(this.tries++));
      return false;
    }
    await this.saveStep(step.id, { state: failed ? 'skipped' : 'done', ...common, done: failed ? live.progress?.done ?? null : common.total, message: r.status === 'partial' ? step.partNote ?? reason : reason });
    if (!failed) this.tries = 0;
    return true;
  }
}
