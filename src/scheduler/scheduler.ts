// Keeps the program current while it runs: once a minute it looks whether something is due and runs it, one job at a
// time. It starts after the first load.
import { query, type Queryable } from '../db/pool.js';
import { plainReason } from '../jobs/plain-reason.js';
import type { JobRunner } from '../jobs/runner.js';
import { dueBundles, planSteps, reachDays, stepParams, stepPossible, type BundleDef, type LastRun } from './bundles.js';

export interface SchedulerDeps { db: Queryable; runner: JobRunner; sources: () => Promise<{ key: boolean; business: boolean }>; ready: () => Promise<boolean>; log: (m: string) => void; now?: () => Date }
export const TICK_MS = 60_000;

export async function lastRuns(db: Queryable): Promise<LastRun[]> {
  return query<LastRun>(`SELECT bundle, started_at, finished_at, status FROM scheduled_runs WHERE started_at > now() - interval '200 days' ORDER BY started_at DESC`, [], db);
}

/**
 * Since when filings may not have been looked at: the older of the last good runs of the list of filings and of the
 * alerts, as the daily work starts them (a check a person starts looks back a week only, so it does not count). Without
 * one of them it is the first daily work ever, null before that.
 */
export async function filingsReadUntil(db: Queryable): Promise<Date | null> {
  return (await query<{ at: Date | null }>(
    `WITH good AS (SELECT job, max(started_at) AS at FROM ingest_runs WHERE status = 'ok' AND ((job = 'daily-index' AND params ? 'from') OR (job = 'alerts' AND params ? 'days')) GROUP BY job)
     SELECT CASE WHEN (SELECT count(*) FROM good) = 2 THEN (SELECT min(at) FROM good) ELSE (SELECT min(started_at) FROM scheduled_runs WHERE bundle = 'daily') END AS at`, [], db))[0]!.at;
}

/** Jobs that stopped at the Tiingo plan's limit and can go on now. */
export async function jobsToResume(db: Queryable, now: Date): Promise<Array<{ job: string; params: Record<string, string> }>> {
  return query(
    `SELECT job, COALESCE(params, '{}'::jsonb) AS params FROM (SELECT DISTINCT ON (job) job, params, status, resume_at FROM ingest_runs WHERE status <> 'running' ORDER BY job, started_at DESC, id DESC) x
     WHERE status = 'partial' AND resume_at IS NOT NULL AND resume_at <= $1`, [now], db);
}

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private work: Promise<void> | null = null;
  private readonly stop = new AbortController();
  private readonly now: () => Date;
  private current: string | null = null;
  constructor(private readonly deps: SchedulerDeps) { this.now = deps.now ?? (() => new Date()); }

  start(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }
  /** The label of the bundle running now. */
  busy(): string | null { return this.current; }

  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.stop.abort(new Error('the program is ending'));
    await this.work;
  }

  tick(): Promise<void> {
    if (this.work || this.stop.signal.aborted) return this.work ?? Promise.resolve();
    this.work = this.pass().catch((e: Error) => this.deps.log(`scheduler: ${e.message}`)).finally(() => { this.work = null; this.current = null; });
    return this.work;
  }

  private async pass(): Promise<void> {
    if (!(await this.deps.ready())) return;
    // nothing runs at this point: a run still marked so was cut off by a fault of the database, such as a full disk
    await query(`UPDATE scheduled_runs SET status = 'failed', finished_at = now(), message = 'A fault in the database cut this run off.' WHERE status = 'running'`, [], this.deps.db);
    for (const b of dueBundles(this.now(), await lastRuns(this.deps.db))) {
      if (this.stop.signal.aborted) return;
      this.current = b.label;
      await this.runBundle(b);
    }
    for (const j of await jobsToResume(this.deps.db, this.now())) {
      if (this.stop.signal.aborted) return;
      this.current = 'Prices';
      await this.deps.runner.run(j.job, j.params, { signal: this.stop.signal });
    }
  }

  private async runBundle(b: BundleDef): Promise<void> {
    const { db, runner, log } = this.deps;
    const sources = await this.deps.sources();
    const steps = b.steps.filter((s) => stepPossible(s.needs, sources));
    // counted once, before anything runs: the alerts have to look at every filing the list before them brings
    const now = this.now();
    const days = steps.some((s) => s.reach) ? reachDays(now, await filingsReadUntil(db)) : 0;
    const id = (await query<{ id: number }>(`INSERT INTO scheduled_runs (bundle) VALUES ($1) RETURNING id`, [b.bundle], db))[0]!.id;
    log(`${b.label}: started`);
    const failed = new Map<string, string>();
    for (const [i, s] of steps.entries()) {
      // the same rule the tests check: which step still runs after what failed before it
      if (planSteps(steps, (j) => failed.has(j)).steps[i]!.action === 'skip') continue;
      const r = await runner.run(s.job, stepParams(s, now, days), { signal: this.stop.signal });
      if (r.status === 'stopped') {
        await query(`UPDATE scheduled_runs SET finished_at = now(), status = 'stopped', message = 'The program was closed. It runs again.' WHERE id = $1`, [id], db);
        return;
      }
      if (r.status === 'failed') failed.set(s.job, r.message ? plainReason(r.message) : 'no reason given');
    }
    const { ok } = planSteps(steps, (j) => failed.has(j));
    const message = failed.size ? [...failed].map(([j, m]) => `${j}: ${m}`).join('; ') : null;
    await query('UPDATE scheduled_runs SET finished_at = now(), status = $2, message = $3 WHERE id = $1', [id, ok ? 'ok' : 'failed', message], db);
    log(`${b.label}: ${ok ? 'done' : `failed (${message})`}`);
  }
}

/**
 * The first load did the work of every period, so nothing is owed right after it. It counts from its start: what became
 * due while it ran (it can be paused for weeks) is still owed, because it may have read its data before.
 */
export async function markAllDone(db: Queryable): Promise<void> {
  await query(`INSERT INTO scheduled_runs (bundle, started_at, finished_at, status, message) SELECT b, COALESCE((SELECT started_at FROM first_load), now()), now(), 'ok', 'Done by the first load.' FROM unnest(ARRAY['monthly', 'quarterly']) AS b`, [], db);
}

/** At the start: what a run cut off by a crash or a power cut left as running. */
export async function closeCutOffRuns(db: Queryable): Promise<void> {
  await query(`UPDATE scheduled_runs SET status = 'stopped', finished_at = now(), message = 'The program was closed while this ran.' WHERE status = 'running'`, [], db);
  await query(`UPDATE ingest_runs SET status = 'stopped', finished_at = now(), message = 'The program was closed while this ran.' WHERE status = 'running'`, [], db);
}
