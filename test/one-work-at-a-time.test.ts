import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import type { JobResult } from '../src/jobs/runner.js';
import { JOB_TURN_LOCK, takeTurn } from '../src/jobs/turn.js';
import type { LoadStepDef } from '../src/load/steps.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { PretendRunner, testServer, type TestServer } from './helpers/server.js';

const STEPS: readonly LoadStepDef[] = [{ id: 'names', stage: 1, label: 'Fund names', job: 'tickers' }, { id: 'scores', stage: 2, label: 'Fund Scores', job: 'score' }];
const KEY = 'madeup0key0for0tests0abcdef123456';
const good = { contactName: 'Pat Example', contactEmail: 'pat@example.com', agreed: true };
const pause = (ms: number) => new Promise((r) => { setTimeout(r, ms); });

/** a job that runs until it is let go, or until it is told to stop */
function gate() {
  let open = () => undefined as void;
  const wait = new Promise<void>((r) => { open = r; });
  return { open: () => open(), job: async (signal?: AbortSignal): Promise<Partial<JobResult>> => new Promise((done) => { if (signal?.aborted) done({ status: 'stopped' }); void wait.then(() => done({ status: 'ok' })); signal?.addEventListener('abort', () => done({ status: 'stopped' })); }) };
}

describe.skipIf(!hasDatabase())('only one piece of work at a time', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer | null = null;
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('DELETE FROM first_load_steps'); await query('DELETE FROM first_load'); await query('DELETE FROM setup'); });
  afterEach(async () => { await s?.close(); s = null; });

  const ask = (method: 'GET' | 'POST', url: string, payload?: object) => s!.ask({ method, url, payload });
  const loadState = async () => (await ask('GET', '/api/load')).json().state as string;
  async function loadEnded(): Promise<string> {
    for (let i = 0; i < 3_000; i++) { const state = await loadState(); if (state !== 'running' && !s!.load.active()) return state; await pause(10); }
    throw new Error('the load did not end');
  }
  async function running(job: string): Promise<void> {
    for (let i = 0; i < 3_000; i++) { if (s!.runner.running().includes(job)) return; await pause(10); }
    throw new Error(`${job} did not start`);
  }

  it('the first load does not start beside work a page started, and starts when that is done', async () => {
    const g = gate();
    const runner = new PretendRunner(async (name, _p, o) => (name === 'alerts' ? g.job(o.signal) : undefined));
    s = await testServer({ steps: STEPS, runner });
    const t = (await ask('POST', '/api/jobs/alerts')).json() as { task_id: number };
    await running('alerts');
    for (const what of ['start', 'retry']) {
      const r = await ask('POST', `/api/load/${what}`);
      expect([r.statusCode, r.json().error]).toEqual([409, 'The program is busy with other work (Checking for alerts). Start the load when it is done.']);
    }
    expect([s.load.active(), await loadState(), runner.asked.map((a) => a.name)]).toEqual([false, 'not-started', ['alerts']]);
    g.open();
    await s.task(t.task_id);
    expect((await ask('POST', '/api/load/start')).statusCode).toBe(200);
    expect(await loadEnded()).toBe('done');
    expect(runner.asked.map((a) => a.name)).toEqual(['alerts', 'tickers', 'score']);
  });

  it('nor beside the work the program does by itself; a load that runs already answers as before', async () => {
    let own: string | null = 'Monthly work';
    const g = gate();
    const runner = new PretendRunner(async (name, _p, o) => (name === 'tickers' ? g.job(o.signal) : undefined));
    s = await testServer({ steps: STEPS, runner, scheduledWork: () => own });
    const r = await ask('POST', '/api/load/start');
    expect([r.statusCode, r.json().error, runner.asked]).toEqual([409, 'The program is busy with other work (Monthly work). Start the load when it is done.', []]);
    own = null;
    expect((await ask('POST', '/api/load/start')).statusCode).toBe(200);
    await running('tickers');
    own = 'Monthly work';
    expect((await ask('POST', '/api/load/start')).statusCode).toBe(200);
    g.open();
    expect(await loadEnded()).toBe('done');
    expect(runner.asked.map((a) => a.name)).toEqual(['tickers', 'score']);
  });

  it('the first start sent again after the load is done changes the contact and loads nothing', async () => {
    s = await testServer({ setUp: false, steps: STEPS });
    expect((await ask('POST', '/api/setup', good)).statusCode).toBe(200);
    expect(await loadEnded()).toBe('done');
    s.runner.asked.length = 0;
    const r = await ask('POST', '/api/setup', { ...good, contactName: 'Sam Example' });
    expect([r.statusCode, r.json().contactName]).toEqual([200, 'Sam Example']);
    await pause(100);
    expect([s.load.active(), await loadState(), s.runner.asked]).toEqual([false, 'done', []]);
  });

  it('the first start beside other work is refused and saves nothing', async () => {
    let own: string | null = 'Daily work';
    s = await testServer({ setUp: false, steps: STEPS, scheduledWork: () => own });
    const r = await ask('POST', '/api/setup', { ...good, tiingoKey: KEY });
    expect([r.statusCode, r.json().error]).toEqual([409, 'The program is busy with other work (Daily work). Try again when it is done.']);
    expect((await ask('GET', '/api/setup')).json()).toMatchObject({ done: false, tiingo: 'none', contactName: '' });
    expect(s.runner.asked).toEqual([]);
    own = null;
    expect((await ask('POST', '/api/setup', { ...good, tiingoKey: KEY })).json()).toMatchObject({ done: true, tiingo: 'set', contactName: 'Pat Example' });
    expect(await loadEnded()).toBe('done');
  });

  it('a backup is not put back under running work: the first load, the program\'s own work, or work a page started', async () => {
    let own: string | null = null;
    const g = gate();
    const page = gate();
    const runner = new PretendRunner(async (name, _p, o) => (name === 'tickers' ? g.job(o.signal) : name === 'alerts' ? page.job(o.signal) : undefined));
    s = await testServer({ steps: STEPS, runner, scheduledWork: () => own });
    await ask('POST', '/api/lists', { name: 'In the backup', purpose: 'For the test' });
    const file = (await ask('GET', '/api/backup')).rawPayload;
    await query('DELETE FROM fund_lists');
    await ask('POST', '/api/lists', { name: 'Made after the backup', purpose: 'For the test' });
    const restore = () => s!.ask({ method: 'POST', url: '/api/restore', payload: file, headers: { 'content-type': 'application/zip' } });
    const lists = async () => (await query<{ name: string }>('SELECT name FROM fund_lists ORDER BY name')).map((l) => l.name);

    await ask('POST', '/api/load/start');
    await running('tickers');
    let r = await restore();
    expect([r.statusCode, r.json().error]).toEqual([409, 'The first load is running. Pause it, or put the backup back when it is done.']);
    g.open();
    expect(await loadEnded()).toBe('done');

    own = 'Quarterly work';
    r = await restore();
    expect([r.statusCode, r.json().error]).toEqual([409, 'The program is busy with other work (Quarterly work). Put the backup back when it is done.']);
    own = null;

    const t = (await ask('POST', '/api/jobs/alerts')).json() as { task_id: number };
    await running('alerts');
    r = await restore();
    expect([r.statusCode, r.json().error]).toEqual([409, 'The program is busy with other work (Checking for alerts). Put the backup back when it is done.']);
    expect(await lists()).toEqual(['Made after the backup']);
    page.open();
    await s.task(t.task_id);

    r = await restore();
    expect([r.statusCode, r.json()]).toEqual([200, { ok: true }]);
    expect(await lists()).toEqual(['In the backup']);
  });
});

describe.skipIf(!hasDatabase())('jobs take turns on one database', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  const holders = async () => (await query<{ pid: number }>(`SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`, [JOB_TURN_LOCK])).map((r) => r.pid);

  it('a second job waits until the first is done, and says that it waits', async () => {
    const said: string[] = [];
    const first = await takeTurn();
    let mine = false;
    const second = takeTurn({ askEveryMs: 20, log: (m) => { said.push(m); } }).then((t) => { mine = true; return t; });
    await pause(200);
    expect([mine, said, (await holders()).length]).toEqual([false, ['other work runs on this database; this job starts when it is done'], 1]);
    await first.free();
    const turn = await second;
    expect([mine, (await holders()).length]).toEqual([true, 1]);
    await turn.free();
    expect(await holders()).toEqual([]);
  });

  it('a job told to stop while it waits gives up and leaves no connection behind', async () => {
    const first = await takeTurn();
    const stop = new AbortController();
    const second = takeTurn({ askEveryMs: 20, signal: stop.signal });
    await pause(100);
    stop.abort(new Error('stopped by the test'));
    await expect(second).rejects.toThrow('stopped by the test');
    await first.free();
    expect(await holders()).toEqual([]);
    expect((await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND query LIKE '%pg_try_advisory_lock%'`))[0]!.n).toBe(0);
  });

  it('the turn ends with the connection, so a job that died holds nobody up', async () => {
    await takeTurn();
    const [pid] = await holders();
    expect(pid).toBeGreaterThan(0);
    await query('SELECT pg_terminate_backend($1)', [pid]);
    const next = await takeTurn({ askEveryMs: 20 });
    expect((await holders()).filter((p) => p !== pid)).toHaveLength(1);
    await next.free();
  });
});
