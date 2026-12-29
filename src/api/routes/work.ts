// What the program does by itself, what ran, and the work a page may start.
import { Refusal } from '../../config/refusal.js';
import { query } from '../../db/pool.js';
import { localDate } from '../../engine/business-days.js';
import { pricesNow } from '../../health/freshness.js';
import { plainReason } from '../../jobs/plain-reason.js';
import { paramProblems } from '../../jobs/known-params.js';
import { BUNDLES, isOverdue, nextDue, type LastRun } from '../../scheduler/bundles.js';
import { readTiingoKey } from '../../setup/secrets.js';
import { tiingoPlanOf } from '../../setup/store.js';
import { b, idOf, p, type RouteDeps } from '../deps.js';

/** The jobs a page may start; the others belong to the load and the schedule. */
export const PAGE_JOBS: Record<string, string> = { alerts: 'Checking for alerts', replacements: 'Looking for better funds', 'best-funds': 'Best funds of each group', 'popular-index': 'Popular index funds', universe: 'Peer groups', score: 'Fund Scores', screen: 'Screening', freshness: 'Checking how new the data is' };

/** Pure: a local date and time without a time zone, so 7 pm stays 7 pm on every screen. */
export function localStamp(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The last run of each job and the newest runs; a failed run's stack trace stays in the database. */
const RECENT_JOBS_SQL = `SELECT id, job, started_at, finished_at, status, row_counts, left(split_part(COALESCE(message, ''), E'\\n', 1), 500) AS message FROM ingest_runs
  WHERE id IN (SELECT id FROM ingest_runs ORDER BY id DESC LIMIT 40) OR id IN (SELECT MAX(id) FROM ingest_runs GROUP BY job) ORDER BY id DESC`;

export function registerWorkRoutes({ app, db, env, load, runner, tasks, scheduledWork }: RouteDeps): void {
  app.get('/api/scheduler', async () => {
    const now = new Date();
    const [runs, jobs, plan, freshness] = await Promise.all([
      query<LastRun & { message: string | null }>(`SELECT bundle, started_at, finished_at, status, message FROM scheduled_runs WHERE started_at > now() - interval '400 days' AND started_at < now() + interval '10 minutes' ORDER BY started_at DESC`, [], db),
      query<{ message: string }>(RECENT_JOBS_SQL, [], db),
      tiingoPlanOf(db),
      query('SELECT checked_at, overall, items FROM freshness_checks ORDER BY checked_at DESC LIMIT 1', [], db),
    ]);
    const started = await load.done();
    return {
      bundles: BUNDLES.map((d) => {
        const last = runs.find((r) => r.bundle === d.bundle);
        return {
          bundle: d.bundle, label: d.label, what: d.what, schedule: d.schedule, last_started: last?.started_at ?? null, last_finished: last?.finished_at ?? null, last_status: last?.status ?? null, last_message: last?.message ?? null,
          next_due: started ? localStamp(nextDue(d.bundle, now, runs)) : null, overdue: started && isOverdue(d.bundle, now, runs), running: last?.status === 'running',
        };
      }),
      jobs: jobs.map((j) => ({ ...j, message: plainReason(j.message) })), prices: await pricesNow(db, { key: readTiingoKey(env.dataFolder) !== null, business: plan === 'business' }, localDate()), freshness: freshness[0] ?? null,
    };
  });

  app.post('/api/jobs/:name', async (req, reply) => {
    const name = p(req).name!;
    if (!Object.hasOwn(PAGE_JOBS, name)) throw new Refusal('There is no such work to start here.', 404);
    if (load.active()) throw new Refusal('The first load is still running. Start this when it is done.', 409);
    const busy = scheduledWork();
    if (busy) throw new Refusal(`The program is busy with its own work (${busy}). Start this when it is done.`, 409);
    const params = Object.fromEntries(Object.entries(b<Record<string, unknown>>(req)).map(([k, v]) => [k, String(v)]));
    const wrong = paramProblems(Object.entries(params).map(([k, v]) => `${k}=${v}`));
    if (wrong) throw new Refusal(wrong);
    return reply.code(202).send(await tasks.start({ kind: 'job', key: `job ${name}`, label: PAGE_JOBS[name]! }, async () => {
      const r = await runner.run(name, params);
      if (r.status === 'failed') throw new Refusal(`This did not finish: ${r.message ? plainReason(r.message) : 'no reason given'}`);
      if (r.status === 'stopped') throw new Refusal('This was stopped before it was done.');
      return { run_id: r.runId, counts: r.counts, partial: r.status === 'partial' ? r.message : null };
    }));
  });

  app.get('/api/tasks/:id', async (req) => {
    const t = await tasks.byId(idOf(p(req).id));
    if (!t) throw new Refusal('This task was not found.', 404);
    return t;
  });
}
