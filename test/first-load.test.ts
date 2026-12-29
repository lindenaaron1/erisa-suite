import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeBackup } from '../src/backup/backup.js';
import { getPool, query } from '../src/db/pool.js';
import type { JobResult } from '../src/jobs/runner.js';
import { FirstLoad, leftOutFrom, type LoadView, type StepStateName } from '../src/load/first-load.js';
import { LOAD_STEPS, type LoadStepDef } from '../src/load/steps.js';
import { jobs } from '../src/jobs/registry.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { PretendRunner, testServer, type TestServer } from './helpers/server.js';

const STEPS: readonly LoadStepDef[] = [
  { id: 'names', stage: 1, label: 'Fund names', job: 'tickers' },
  { id: 'prices', stage: 1, label: 'Prices', job: 'prices', needs: 'tiingo' },
  { id: 'scores', stage: 1, label: 'Fund Scores', job: 'score', params: { months: '1' } },
  { id: 'reports', stage: 2, label: 'Reports', job: 'tsr', optional: true },
  { id: 'all-prices', stage: 2, label: 'All prices', job: 'vendor-returns', needs: 'business' },
  { id: 'history', stage: 2, label: 'Older scores', job: 'score', params: { months: '12' } },
];

describe('the steps of the first load', () => {
  it('are jobs the program has, each step once, stage 1 before stage 2', () => {
    const known = new Set(Object.keys(jobs));
    expect(LOAD_STEPS.filter((s) => !known.has(s.job))).toEqual([]);
    expect(new Set(LOAD_STEPS.map((s) => s.id)).size).toBe(LOAD_STEPS.length);
    const stages = LOAD_STEPS.map((s) => s.stage);
    expect(stages).toEqual([...stages].sort());
  });
  it('read three years of the funds\' yearly reports, which the tracking of an index needs', () => {
    expect(Number(LOAD_STEPS.find((s) => s.job === 'ncen')!.params!.latest)).toBeGreaterThanOrEqual(12);
  });
  it('first sort the funds into groups and then score them, in both stages', () => {
    for (const stage of [1, 2] as const) {
      const order = LOAD_STEPS.filter((s) => s.stage === stage).map((s) => s.job);
      expect(order.lastIndexOf('universe')).toBeGreaterThan(-1);
      expect(order.lastIndexOf('universe')).toBeLessThan(order.lastIndexOf('score'));
    }
  });
});

describe('the step a new start begins with', () => {
  const no = { key: false, business: false };
  const states = (o: Record<string, StepStateName>) => new Map(Object.entries(o));
  const allDone = { names: 'done', prices: 'skipped', scores: 'done', reports: 'done', 'all-prices': 'skipped', history: 'done' } as const;
  it('is none when nothing was left out, or only what still needs a key', () => {
    expect(leftOutFrom(STEPS, states(allDone), no)).toBeNull();
    expect(leftOutFrom(STEPS, new Map(), no)).toBeNull();
    // a key alone is not the business plan
    expect(leftOutFrom(STEPS, states({ ...allDone, prices: 'done' }), { key: true, business: false })).toBeNull();
  });
  it('is the first step that was left out and can run now', () => {
    expect(leftOutFrom(STEPS, states({ ...allDone, reports: 'skipped' }), no)).toBe(3);
    expect(leftOutFrom(STEPS, states(allDone), { key: true, business: false })).toBe(1);
    expect(leftOutFrom(STEPS, states({ ...allDone, prices: 'done' }), { key: true, business: true })).toBe(4);
  });
  it('is not a step whose work a later step of the same job has done since', () => {
    const twice: LoadStepDef[] = [{ id: 'best', stage: 1, label: 'Best funds', job: 'best-funds', optional: true }, { id: 'scores', stage: 2, label: 'Scores', job: 'score' }, { id: 'best-again', stage: 2, label: 'Best funds', job: 'best-funds', optional: true }];
    expect(leftOutFrom(twice, states({ best: 'skipped', scores: 'done', 'best-again': 'done' }), no)).toBeNull();
    expect(leftOutFrom(twice, states({ best: 'skipped', scores: 'done', 'best-again': 'skipped' }), no)).toBe(0);
  });
});

describe.skipIf(!hasDatabase())('the first load', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer | null = null;
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('DELETE FROM first_load_steps'); await query('DELETE FROM first_load'); });
  afterEach(async () => { await s?.close(); s = null; });

  const view = async () => (await s!.ask({ url: '/api/load' })).json() as LoadView;
  const post = async (what: string) => (await s!.ask({ method: 'POST', url: `/api/load/${what}` })).json() as LoadView;
  async function until(ok: (v: LoadView) => boolean): Promise<LoadView> {
    for (let i = 0; i < 3_000; i++) { const v = await view(); if (ok(v)) return v; await new Promise((r) => { setTimeout(r, 10); }); }
    throw new Error(`the load did not get there: ${JSON.stringify(await view())}`);
  }
  const ended = () => until((v) => v.state !== 'running' && !s!.load.active());
  const states = (v: LoadView) => Object.fromEntries(v.steps.map((x) => [x.id, x.state]));
  /** a job that runs until it is let go, or until it is told to stop */
  function gate() {
    let open = () => undefined as void;
    const wait = new Promise<void>((r) => { open = r; });
    return { open: () => open(), job: async (signal?: AbortSignal): Promise<Partial<JobResult>> => new Promise((done) => { if (signal?.aborted) done({ status: 'stopped' }); void wait.then(() => done({ status: 'ok' })); signal?.addEventListener('abort', () => done({ status: 'stopped' })); }) };
  }

  it('runs the steps in order, leaves out what needs a key, and is usable after stage 1', async () => {
    let usableInStage2: boolean | null = null;
    const runner = new PretendRunner(async (name) => { if (name === 'tsr') usableInStage2 = (await view()).usable; });
    s = await testServer({ steps: STEPS, runner });
    expect(await view()).toMatchObject({ state: 'not-started', stage: null, usable: false, startedAt: null, elapsedSeconds: 0 });
    expect((await post('start')).state).toMatch(/running|not-started|done/);
    const v = await until((x) => x.state === 'done');
    expect(runner.asked).toEqual([{ name: 'tickers', params: {} }, { name: 'score', params: { months: '1' } }, { name: 'tsr', params: {} }, { name: 'score', params: { months: '12' } }]);
    expect(states(v)).toEqual({ names: 'done', prices: 'skipped', scores: 'done', reports: 'done', 'all-prices': 'skipped', history: 'done' });
    expect(v.steps[1]!.message).toBe('Needs a Tiingo key.');
    expect(v.steps[4]!.message).toBe('Needs Tiingo\'s business plan.');
    expect([v.usable, usableInStage2, v.stage]).toEqual([true, true, null]);
  });

  it('gives the next step the statistics of what a step stored', async () => {
    let rows: number | null = null;
    const runner = new PretendRunner(async (name) => {
      if (name === 'tickers') await query("INSERT INTO share_classes (class_id, series_id) SELECT 'C_LOAD_' || i, 'S_LOAD_' || i FROM generate_series(1, 300) AS i");
      else if (name === 'score') rows ??= (await query<{ n: number }>("SELECT reltuples::int AS n FROM pg_class WHERE oid = 'share_classes'::regclass"))[0]!.n;
    });
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    await until((v) => v.state === 'done');
    await query("DELETE FROM share_classes WHERE class_id LIKE 'C\_LOAD\_%'");
    expect(rows).toBeGreaterThanOrEqual(300);
  });

  it('runs the price steps with a key and the business plan', async () => {
    s = await testServer({ steps: STEPS, key: true, business: true });
    await post('start');
    await until((x) => x.state === 'done');
    expect(s.runner.asked.map((a) => a.name)).toEqual(['tickers', 'prices', 'score', 'tsr', 'vendor-returns', 'score']);
  });

  it('shows how far the running step is', async () => {
    const g = gate();
    const runner = new PretendRunner(async (name, _p, o) => { if (name !== 'tickers') return; o.onProgress?.({ done: 3, total: 12, unit: 'files' }); return g.job(o.signal); });
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    const v = await until((x) => x.steps[0]!.done === 3);
    expect(v.steps[0]).toMatchObject({ state: 'running', done: 3, total: 12, unit: 'files' });
    expect([v.state, v.stage, v.usable]).toEqual(['running', 1, false]);
    g.open();
    expect((await until((x) => x.state === 'done')).steps[0]).toMatchObject({ state: 'done', done: 12, total: 12 });
  });

  it('pauses in the middle of a step and goes on with that step, not from the start', async () => {
    const g = gate();
    const runner = new PretendRunner(async (name, _p, o) => (name === 'score' ? g.job(o.signal) : undefined));
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    await until((x) => x.steps[2]!.state === 'running');
    const paused = await post('pause');
    expect(paused).toMatchObject({ state: 'paused', stage: 1, usable: false });
    expect(states(paused)).toMatchObject({ names: 'done', scores: 'waiting', reports: 'waiting' });
    expect(runner.running()).toEqual([]);
    runner.work = async () => undefined;
    runner.asked.length = 0;
    await post('start');
    await until((x) => x.state === 'done');
    expect(runner.asked.map((a) => a.name)).toEqual(['score', 'tsr', 'score']);
  });

  it('stays paused when the pause comes right after the start', async () => {
    const g = gate();
    s = await testServer({ steps: STEPS, runner: new PretendRunner(async (_n, _p, o) => g.job(o.signal)) });
    await s.load.start();
    await s.load.pause();
    expect([(await view()).state, s.load.active()]).toEqual(['paused', false]);
  });

  it('stops at a needed step that fails, says why, and tries it again', async () => {
    let broken = true;
    const runner = new PretendRunner(async (name) => (name === 'score' && broken ? { status: 'failed', message: 'The SEC did not answer.' } : undefined));
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    const v = await ended();
    expect(v).toMatchObject({ state: 'failed', stage: 1, usable: false, message: '"Fund Scores" did not finish: The SEC did not answer.' });
    expect(v.steps[2]).toMatchObject({ state: 'failed', message: 'The SEC did not answer.' });
    broken = false;
    runner.asked.length = 0;
    await post('retry');
    expect(states(await until((x) => x.state === 'done'))).toMatchObject({ scores: 'done', history: 'done' });
    expect(runner.asked.map((a) => a.name)).toEqual(['score', 'tsr', 'score']);
  });

  it('says in its own words what a step that ended in part leaves open, else in the words of the job', async () => {
    s = await testServer({ steps: [{ ...STEPS[0]!, partNote: 'The rest follows later.' }, STEPS[2]!], runner: new PretendRunner(async () => ({ status: 'partial', message: 'Words of the job.' })) });
    await post('start');
    const v = await until((x) => x.state === 'done');
    expect(v.steps.map((x) => [x.state, x.message])).toEqual([['done', 'The rest follows later.'], ['done', 'Words of the job.']]);
  });

  it('goes on after a step that may fail', async () => {
    s = await testServer({ steps: STEPS, runner: new PretendRunner(async (name) => (name === 'tsr' ? { status: 'failed', message: 'One file was damaged.' } : undefined)) });
    await post('start');
    const v = await until((x) => x.state === 'done');
    expect(v.steps[3]).toMatchObject({ state: 'skipped', message: 'One file was damaged.' });
    expect(states(v).history).toBe('done');
  });

  it('goes on by itself after the program ended in the middle, and stays paused when it was paused', async () => {
    const runner = new PretendRunner(async (name, _p, o) => (name === 'score' ? gate().job(o.signal) : undefined));
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    await until((x) => x.steps[2]!.state === 'running');
    await s.load.shutdown();
    expect((await view()).state).toBe('running');

    const after = new PretendRunner();
    const next = new FirstLoad({ db: getPool(), runner: after, sources: async () => ({ key: false, business: false }), log: () => undefined, steps: STEPS });
    await next.resume();
    await until((x) => x.state === 'done');
    expect(after.asked.map((a) => a.name)).toEqual(['score', 'tsr', 'score']);

    await query(`UPDATE first_load SET state = 'paused'`);
    after.asked.length = 0;
    await next.resume();
    expect([after.asked, next.active()]).toEqual([[], false]);
  });

  it('started again after it was done, runs a step that failed before and every step after it, not the steps before it', async () => {
    let broken = true;
    const runner = new PretendRunner(async (name) => (name === 'tsr' && broken ? { status: 'failed', message: 'No connection.' } : undefined));
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    expect(states(await until((x) => x.state === 'done' && !s!.load.active())).reports).toBe('skipped');
    broken = false;
    runner.asked.length = 0;
    await post('start');
    const v = await until((x) => x.state === 'done' && !s!.load.active());
    expect(runner.asked).toEqual([{ name: 'tsr', params: {} }, { name: 'score', params: { months: '12' } }]);
    expect(states(v)).toEqual({ names: 'done', prices: 'skipped', scores: 'done', reports: 'done', 'all-prices': 'skipped', history: 'done' });
    expect([v.usable, v.steps[3]!.message]).toEqual([true, null]);
  });

  it('started again after a key was entered, runs the price step that was left out and every step after it', async () => {
    const o = { steps: STEPS, key: false };
    s = await testServer(o);
    await post('start');
    await until((x) => x.state === 'done' && !s!.load.active());
    o.key = true;
    s.runner.asked.length = 0;
    await post('start');
    const v = await until((x) => x.state === 'done' && !s!.load.active());
    expect(s.runner.asked.map((a) => a.name)).toEqual(['prices', 'score', 'tsr', 'score']);
    expect(states(v)).toMatchObject({ names: 'done', prices: 'done', 'all-prices': 'skipped' });
  });

  it('tried again after a failure, first runs a step that was left out before the failed one', async () => {
    let broken = true;
    const runner = new PretendRunner(async (name, params) => (broken && (name === 'tsr' || params.months === '12') ? { status: 'failed', message: 'No connection.' } : undefined));
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    expect(states(await ended())).toMatchObject({ reports: 'skipped', history: 'failed' });
    broken = false;
    runner.asked.length = 0;
    await post('retry');
    expect(states(await until((x) => x.state === 'done' && !s!.load.active()))).toMatchObject({ reports: 'done', history: 'done' });
    expect(runner.asked.map((a) => a.name)).toEqual(['tsr', 'score']);
  });

  it('going on after a pause does not look back at a step that was left out', async () => {
    const g = gate();
    let broken = true;
    const runner = new PretendRunner(async (name, params, o) => (name === 'tsr' && broken ? { status: 'failed', message: 'No connection.' } : params.months === '12' ? g.job(o.signal) : undefined));
    s = await testServer({ steps: STEPS, runner });
    await post('start');
    await until((x) => x.steps[5]!.state === 'running');
    await post('pause');
    broken = false;
    runner.asked.length = 0;
    g.open();
    await post('start');
    expect(states(await until((x) => x.state === 'done' && !s!.load.active()))).toMatchObject({ reports: 'skipped', history: 'done' });
    expect(runner.asked.map((a) => a.name)).toEqual(['score']);
  });

  /** a load of its own on the same tables, with what the server gives it */
  const loadWith = (runner: PretendRunner, more: Partial<ConstructorParameters<typeof FirstLoad>[0]>) => new FirstLoad({ db: getPool(), runner, sources: async () => ({ key: false, business: false }), log: () => undefined, steps: STEPS, ...more });
  const settled = async (l: FirstLoad, ok: (v: LoadView) => boolean): Promise<LoadView> => {
    for (let i = 0; i < 3_000; i++) { const v = await l.view(); if (ok(v)) return v; await new Promise((r) => { setTimeout(r, 10); }); }
    throw new Error(`the load did not get there: ${JSON.stringify(await l.view())}`);
  };

  /** how it stands once its work has stopped */
  const stopped = async (l: FirstLoad): Promise<LoadView> => { await settled(l, () => !l.active()); return l.view(); };

  it('begins no step when the disk is nearly full, and says so', async () => {
    let room = 1024 ** 3;
    const runner = new PretendRunner();
    const l = loadWith(runner, { freeBytes: () => room });
    await l.start();
    const v = await stopped(l);
    expect([v.state, v.message, runner.asked]).toEqual(['failed', 'The load stopped before "Fund names", because the disk is nearly full. Make room on it, then try again.', []]);
    room = 50 * 1024 ** 3;
    await l.start();
    expect((await stopped(l)).state).toBe('done');
  });

  it('goes on by itself after a reason that passes, and says when', async () => {
    let broken = true;
    const runner = new PretendRunner(async (name) => (name === 'score' && broken ? { status: 'failed', message: 'fetch failed' } : undefined));
    const l = loadWith(runner, { retryAfterMs: () => 3_000 });
    await l.start();
    const v = await stopped(l);
    expect([v.state, l.waiting()]).toEqual(['failed', true]);
    expect(v.message).toMatch(/^"Fund Scores" did not finish: There was no connection to the internet, or it broke off\. The program tries again by itself at \d+:\d\d [AP]M\.$/);
    broken = false;
    expect((await settled(l, (x) => x.state === 'done')).usable).toBe(true);
    expect(l.waiting()).toBe(false);
    await l.shutdown();
  });

  it('can be paused while it waits to go on by itself, and then waits for the person', async () => {
    let broken = true;
    s = await testServer({ runner: new PretendRunner(async () => (broken ? { status: 'failed', message: 'GET https://www.sec.gov/files/x.zip -> 403' } : undefined)) });
    const file = await makeBackup(getPool());
    const restore = async () => (await s!.ask({ method: 'POST', url: '/api/restore', payload: file, headers: { 'content-type': 'application/zip' } })).statusCode;
    await post('start');
    expect((await ended()).retryAt).toMatch(/^\d{4}-/);
    expect(await restore()).toBe(409);
    const v = await post('pause');
    expect([v.state, v.retryAt, v.message, s.load.waiting()]).toEqual(['paused', null, null, false]);
    expect(Object.values(states(v))).not.toContain('failed');
    expect(await restore()).toBe(200);
    broken = false;
    await post('start');
    await until((x) => x.state === 'done' && !s!.load.active());
  });

  it('does not end the program when the database is away at the next try', async () => {
    let away = false; const logs: string[] = [];
    const db = new Proxy(getPool(), { get: (t, k) => (k === 'query' && away ? async () => { throw new Error('the database is away'); } : Reflect.get(t, k, t)) });
    const l = loadWith(new PretendRunner(async () => ({ status: 'failed', message: 'fetch failed' })), { db, log: (m) => { logs.push(m); }, retryAfterMs: () => 200 });
    await l.start();
    await stopped(l);
    away = true;
    await vi.waitFor(() => expect(logs.join()).toContain('could not go on: the database is away'), 10_000);
    away = false;
    expect(l.waiting()).toBe(true);
    await l.shutdown();
  });

  it('stops trying after about a day', async () => {
    let asked = 0;
    const l = loadWith(new PretendRunner(async () => { asked += 1; return { status: 'failed', message: 'fetch failed' }; }), { retryAfterMs: () => 1 });
    await l.start();
    await vi.waitFor(() => expect([l.active(), l.waiting(), asked]).toEqual([false, false, 27]), 60_000);
    expect((await l.view()).message).toBe('"Fund names" did not finish: There was no connection to the internet, or it broke off.');
    await l.shutdown();
  }, 90_000);

  it('waits with going on while other work runs, and does not go on by itself after another reason', async () => {
    let broken = true; let free = false;
    const runner = new PretendRunner(async (name) => (name === 'score' && broken ? { status: 'failed', message: 'fetch failed' } : undefined));
    const l = loadWith(runner, { retryAfterMs: () => 10, free: () => free });
    await l.start();
    await stopped(l);
    runner.asked.length = 0;
    await new Promise((r) => { setTimeout(r, 100); });
    expect([runner.asked, l.waiting()]).toEqual([[], true]);
    free = true; broken = false;
    await l.start();
    await settled(l, (x) => x.state === 'done' && !l.active());
    await query('DELETE FROM first_load_steps'); await query('DELETE FROM first_load');
    const other = loadWith(new PretendRunner(async () => ({ status: 'failed', message: 'One file was damaged.' })), { retryAfterMs: () => 10 });
    await other.start();
    expect([(await stopped(other)).message, other.waiting()]).toEqual(['"Fund names" did not finish: One file was damaged.', false]);
  });

  it('goes on at the next start of the program after a reason that passes, not after another one', async () => {
    let message = 'fetch failed';
    const first = loadWith(new PretendRunner(async (name) => (name === 'score' ? { status: 'failed', message } : undefined)), {});
    await first.start();
    await stopped(first);
    await first.shutdown();
    const next = loadWith(new PretendRunner(async () => ({ status: 'failed', message: 'One file was damaged.' })), {});
    await next.resume();
    expect((await stopped(next)).message).toContain('One file was damaged.');
    message = '';
    const last = new PretendRunner();
    const third = loadWith(last, {});
    await third.resume();
    expect([last.asked, third.active()]).toEqual([[], false]);
  });

  it('says that the SEC makes it wait, and until when', async () => {
    const g = gate();
    const runner = new PretendRunner(async (name, _p, o) => { if (name !== 'tickers') return undefined; o.onWait?.(new Date(Date.now() + 600_000)); return g.job(o.signal); });
    const l = loadWith(runner, {});
    await l.start();
    expect((await settled(l, (x) => x.steps[0]!.message !== null)).steps[0]!.message).toMatch(/^The SEC asks the program to wait\. It goes on at \d+:\d\d [AP]M\.$/);
    g.open();
    expect((await settled(l, (x) => x.state === 'done')).steps[0]!.message).toBeNull();
  });

  it('says why it stopped also when the database cannot store it', async () => {
    let full = false;
    const db = { query: async (...a: unknown[]) => { if (full && /^\s*(INSERT|UPDATE)/i.test(String(a[0]))) throw new Error('could not extend file "base/1/2": No space left on device'); return (getPool().query as (...x: unknown[]) => Promise<unknown>)(...a); } } as unknown as ReturnType<typeof getPool>;
    const l = loadWith(new PretendRunner(async () => { full = true; }), { db });
    await l.start();
    const v = await stopped(l);
    expect([v.state, v.message, v.steps[0]!.state]).toEqual(['failed', 'The load stopped. The disk is full. Make room on it, then try again.', 'failed']);
    full = false;
    await l.start();
    await stopped(l);
  });

  it('loads everything again when it is started after it was done, and stays usable', async () => {
    s = await testServer({ steps: STEPS });
    await post('start');
    await until((x) => x.state === 'done');
    s.runner.asked.length = 0;
    await post('start');
    expect((await view()).usable).toBe(true);
    await until((x) => x.state === 'done' && !s!.load.active());
    expect(s.runner.asked).toHaveLength(4);
  });
});

describe('the steps of the first load, as written', () => {
  it('the first placement says how many funds get their final group later, as measured on the full data', async () => {
    const { LOAD_STEPS } = await import('../src/load/steps.js');
    const first = LOAD_STEPS.find((x) => x.id === 'universe')!;
    expect(first.stage).toBe(1);
    expect(first.partNote).toBe('About one fund in eight gets its final peer group in the second part, which reads the indexes the funds name in their shareholder reports and their earlier holdings.');
  });
});
