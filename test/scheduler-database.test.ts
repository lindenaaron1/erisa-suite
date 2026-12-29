import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { closeCutOffRuns, filingsReadUntil, jobsToResume, lastRuns, markAllDone, Scheduler } from '../src/scheduler/scheduler.js';
import { reachDays, stepParams } from '../src/scheduler/bundles.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { PretendRunner } from './helpers/server.js';

describe.skipIf(!hasDatabase())('the work the program does by itself', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('DELETE FROM scheduled_runs'); await query('DELETE FROM ingest_runs'); });

  const said: string[] = [];
  /** The time the tests run at, for the program and its database alike. */
  const NOW = new Date();
  const dayInNewYork = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const scheduler = (runner: PretendRunner, o: { ready?: boolean; key?: boolean; business?: boolean; now?: Date } = {}) =>
    new Scheduler({ db: getPool(), runner, sources: async () => ({ key: o.key === true, business: o.business === true }), ready: async () => o.ready !== false, log: (m) => { said.push(m); }, now: () => o.now ?? NOW });
  /** every bundle but these has run well in its period */
  const onlyDue = async (...due: string[]) => {
    await query(`INSERT INTO scheduled_runs (bundle, started_at, finished_at, status) SELECT b, now(), now(), 'ok' FROM unnest($1::text[]) AS b`, [['daily', 'monthly', 'quarterly'].filter((b) => !due.includes(b))]);
  };
  const runs = async (bundle: string) => query<{ status: string; message: string | null; finished: boolean }>('SELECT status, message, finished_at IS NOT NULL AS finished FROM scheduled_runs WHERE bundle = $1 ORDER BY id', [bundle]);
  const names = (r: PretendRunner) => r.asked.map((a) => a.name);

  it('does nothing before the program is ready (the first start and the first load come first)', async () => {
    const runner = new PretendRunner();
    await scheduler(runner, { ready: false }).tick();
    expect([runner.asked, await lastRuns(getPool())]).toEqual([[], []]);
  });

  it('owes nothing right after the first load', async () => {
    await markAllDone(getPool());
    await query(`INSERT INTO scheduled_runs (bundle, started_at, finished_at, status) VALUES ('daily', now(), now(), 'ok')`);
    const runner = new PretendRunner();
    await scheduler(runner).tick();
    expect(runner.asked).toEqual([]);
    expect((await runs('monthly'))[0]).toMatchObject({ status: 'ok', message: 'Done by the first load.' });
  });

  it('runs the steps of the work that is due, in order and with their words, leaves out what needs a key, and records the run', async () => {
    await onlyDue('daily');
    const runner = new PretendRunner();
    const s = scheduler(runner);
    await s.tick();
    expect(runner.asked).toEqual([{ name: 'daily-index', params: { from: dayInNewYork(7) } }, { name: 'nmfp-edgar', params: {} }, { name: 'alerts', params: { days: '7' } }, { name: 'freshness', params: {} }]);
    expect(await runs('daily')).toEqual([{ status: 'ok', message: null, finished: true }]);
    expect(s.busy()).toBeNull();
    // done for today: the next look runs nothing
    runner.asked.length = 0;
    await s.tick();
    expect(runner.asked).toEqual([]);
  });

  describe('the days of filings the daily work looks back over', () => {
    /** a run of one job the daily work started `daysAgo` days ago, as its process writes it down */
    const ran = (job: string, daysAgo: number, o: { status?: string; params?: Record<string, string> } = {}) =>
      query(`INSERT INTO ingest_runs (job, params, started_at, finished_at, status) VALUES ($1, $2, now() - make_interval(days => $3), now() - make_interval(days => $3), $4)`,
        [job, JSON.stringify(o.params ?? (job === 'alerts' ? { days: '7' } : { from: '2026-01-02' })), daysAgo, o.status ?? 'ok']);
    const dailyRan = (daysAgo: number) => query(`INSERT INTO scheduled_runs (bundle, started_at, finished_at, status) VALUES ('daily', now() - make_interval(days => $1), now() - make_interval(days => $1), 'ok')`, [daysAgo]);
    /** what the two steps are asked for when the program is opened now */
    const asked = async (): Promise<{ from?: string; days?: string }> => {
      await onlyDue('daily');
      const runner = new PretendRunner();
      await scheduler(runner).tick();
      return { from: runner.asked.find((a) => a.name === 'daily-index')?.params.from, days: runner.asked.find((a) => a.name === 'alerts')?.params.days };
    };

    // a week more than the time closed: the list of a day may have come after the last run
    it.each([[1, 8], [3, 10], [10, 17], [83, 90], [200, 90]])('closed for %i days: both look back %i days', async (closed, back) => {
      await dailyRan(closed); await ran('daily-index', closed); await ran('alerts', closed);
      const a = await asked();
      expect(Number(a.days)).toBeGreaterThanOrEqual(back);
      expect(Number(a.days)).toBeLessThanOrEqual(Math.min(90, back + 1));
      expect(a.from).toBe(dayInNewYork(Number(a.days)));
    });

    it('at the very first start it is a week, so that no flood of old filings comes', async () => {
      expect(await filingsReadUntil(getPool())).toBeNull();
      expect(await asked()).toEqual({ from: dayInNewYork(7), days: '7' });
    });

    it('a day whose list failed is asked for again, and its filings reach the alerts, though the alerts themselves ran well', async () => {
      await dailyRan(20); await ran('daily-index', 20); await ran('alerts', 20);
      for (const d of [19, 5, 1]) { await dailyRan(d); await ran('daily-index', d, { status: 'failed' }); await ran('alerts', d); }
      expect(Number((await asked()).days)).toBeGreaterThanOrEqual(27);
    });

    it('it is the same the other way round, and also when one of the two has never run well', async () => {
      await dailyRan(30); await ran('daily-index', 1); await ran('alerts', 12); await ran('alerts', 1, { status: 'stopped' });
      expect(Number((await asked()).days)).toBeGreaterThanOrEqual(19);
      await query('DELETE FROM scheduled_runs'); await query('DELETE FROM ingest_runs');
      await dailyRan(30); await ran('alerts', 1);
      expect(Number((await asked()).days)).toBeGreaterThanOrEqual(37);
    });

    it('a check a person started on the page looks back a week only, so it does not count as having read everything', async () => {
      await dailyRan(40); await ran('daily-index', 40); await ran('alerts', 40);
      await ran('alerts', 0, { params: {} });
      expect(Number((await asked()).days)).toBeGreaterThanOrEqual(47);
    });

    it('the first day is the day in New York, and the reach has its bounds', () => {
      const late = new Date('2026-07-10T02:00:00Z'); // still July 9 in New York
      expect(stepParams({ job: 'daily-index', reach: 'from' }, late, 7)).toEqual({ from: '2026-07-02' });
      expect(stepParams({ job: 'nmfp', params: { latest: '2' } }, late, 0)).toEqual({ latest: '2' });
      expect([reachDays(late, null), reachDays(late, late), reachDays(late, new Date('2027-01-01T00:00:00Z'))]).toEqual([7, 7, 7]);
    });
  });

  it('runs the price step with a key', async () => {
    await onlyDue('daily');
    const runner = new PretendRunner();
    await scheduler(runner, { key: true }).tick();
    expect(names(runner)).toEqual(['daily-index', 'nmfp-edgar', 'vendor-returns', 'alerts', 'freshness']);
  });

  it('says what it is busy with while it runs', async () => {
    await onlyDue('monthly');
    let s: Scheduler | null = null;
    const seen = new Set<string | null>();
    const runner = new PretendRunner(async () => { seen.add(s!.busy()); });
    s = scheduler(runner);
    await s.tick();
    expect([[...seen], s.busy()]).toEqual([['Monthly'], null]);
  });

  it('a needed step that fails holds up the steps after it, but not the check of how new the data is; the run is failed, with the reason', async () => {
    await onlyDue('monthly');
    const runner = new PretendRunner(async (name) => (name === 'nport' ? { status: 'failed', message: 'The SEC did not answer.' } : undefined));
    const s = scheduler(runner);
    await s.tick();
    expect(names(runner)).toEqual(['tickers', 'treasury', 'nport', 'freshness']);
    expect(await runs('monthly')).toEqual([{ status: 'failed', message: 'nport: The SEC did not answer.', finished: true }]);
    // not tried again at once: the program waits some hours first
    runner.asked.length = 0;
    await s.tick();
    expect(runner.asked).toEqual([]);
  });

  it('a step that may fail holds up nothing: the run is good and keeps the reason', async () => {
    await onlyDue('monthly');
    const runner = new PretendRunner(async (name) => (name === 'tickers' ? { status: 'failed', message: 'No connection.' } : undefined));
    await scheduler(runner).tick();
    expect(names(runner)).toEqual(['tickers', 'treasury', 'nport', 'nmfp', 'benchmarks', 'universe', 'score', 'screen', 'freshness']);
    expect(await runs('monthly')).toEqual([{ status: 'ok', message: 'tickers: No connection.', finished: true }]);
  });

  it('runs the monthly work before the quarterly when both are due', async () => {
    await onlyDue('monthly', 'quarterly');
    const runner = new PretendRunner();
    await scheduler(runner).tick();
    const order = names(runner);
    expect(order.indexOf('ncen')).toBeGreaterThan(order.lastIndexOf('benchmarks'));
    expect(order.filter((n) => n === 'score')).toHaveLength(2);
    expect([(await runs('monthly'))[0]!.status, (await runs('quarterly'))[0]!.status]).toEqual(['ok', 'ok']);
  });

  it('a run cut short because the program closes is recorded as stopped, starts nothing more, and is due again', async () => {
    await onlyDue('daily');
    const runner = new PretendRunner(async (name) => (name === 'nmfp-edgar' ? { status: 'stopped' } : undefined));
    const s = scheduler(runner);
    await s.tick();
    expect(names(runner)).toEqual(['daily-index', 'nmfp-edgar']);
    expect(await runs('daily')).toEqual([{ status: 'stopped', message: 'The program was closed. It runs again.', finished: true }]);
    runner.work = async () => undefined;
    runner.asked.length = 0;
    await s.tick();
    expect(names(runner)).toEqual(['daily-index', 'nmfp-edgar', 'alerts', 'freshness']);
  });

  it('starts nothing after it was told to end', async () => {
    await onlyDue('daily');
    const runner = new PretendRunner();
    const s = scheduler(runner);
    await s.shutdown();
    await s.tick();
    expect(runner.asked).toEqual([]);
  });

  it('goes on with a price job that stopped at its plan\'s limit once the time has come, with the same words', async () => {
    await onlyDue();
    await query(`INSERT INTO ingest_runs (job, params, started_at, finished_at, status, resume_at) VALUES
      ('vendor-universe', '{"limit": "500"}', now() - interval '3 hours', now() - interval '2 hours', 'partial', now() - interval '1 minute'),
      ('vendor-returns', NULL, now() - interval '3 hours', now() - interval '2 hours', 'partial', now() + interval '1 hour'),
      ('nmfp', NULL, now() - interval '3 hours', now() - interval '2 hours', 'partial', NULL)`);
    expect(await jobsToResume(getPool(), new Date())).toEqual([{ job: 'vendor-universe', params: { limit: '500' } }]);
    const runner = new PretendRunner();
    await scheduler(runner).tick();
    expect(runner.asked).toEqual([{ name: 'vendor-universe', params: { limit: '500' } }]);
    // a later run of the same job that ended well, or one still running, means there is nothing to go on with
    await query(`INSERT INTO ingest_runs (job, started_at, finished_at, status) VALUES ('vendor-universe', now(), now(), 'ok')`);
    expect(await jobsToResume(getPool(), new Date())).toEqual([]);
  });

  it('counts the first load from its start: what became due while it ran is still owed', async () => {
    await query(`INSERT INTO first_load (id, state, started_at) VALUES (true, 'done', now() - interval '100 days') ON CONFLICT (id) DO UPDATE SET state = 'done', started_at = EXCLUDED.started_at`);
    await markAllDone(getPool());
    const kept = await lastRuns(getPool());
    await query('DELETE FROM first_load');
    expect(kept.map((r) => Math.round((Date.now() - r.started_at.getTime()) / 86_400_000))).toEqual([100, 100]);
    await query(`INSERT INTO scheduled_runs (bundle, started_at, finished_at, status) VALUES ('daily', now(), now(), 'ok')`);
    const runner = new PretendRunner();
    await scheduler(runner).tick();
    expect(names(runner)).toEqual(expect.arrayContaining(['nport', 'ncen']));
  });

  it('a run a fault of the database cut off, still marked as running, does not hold up the work for good', async () => {
    await onlyDue('daily');
    await query(`INSERT INTO scheduled_runs (bundle, status, started_at) VALUES ('daily', 'running', now() - interval '5 hours')`);
    const runner = new PretendRunner();
    await scheduler(runner).tick();
    expect((await runs('daily'))[0]).toEqual({ status: 'failed', message: 'A fault in the database cut this run off.', finished: true });
  });

  it('gives the reason of a failed step in plain words', async () => {
    await onlyDue('monthly');
    await scheduler(new PretendRunner(async (name) => (name === 'nport' ? { status: 'failed', message: 'GET https://www.sec.gov/files/x.zip -> 503 Service Unavailable' } : undefined))).tick();
    expect((await runs('monthly'))[0]!.message).toBe('nport: The SEC had a fault (answer 503).');
  });

  it('at the start, closes what a crash or a power cut left as running', async () => {
    await query(`INSERT INTO scheduled_runs (bundle, status) VALUES ('daily', 'running')`);
    await query(`INSERT INTO ingest_runs (job, status) VALUES ('nport', 'running'), ('score', 'ok')`);
    await closeCutOffRuns(getPool());
    expect(await runs('daily')).toEqual([{ status: 'stopped', message: 'The program was closed while this ran.', finished: true }]);
    expect(await query('SELECT job, status, message FROM ingest_runs ORDER BY job')).toEqual([{ job: 'nport', status: 'stopped', message: 'The program was closed while this ran.' }, { job: 'score', status: 'ok', message: null }]);
  });
});
