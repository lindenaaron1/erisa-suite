import { describe, it, expect } from 'vitest';
import { drainOutput, makeStopHandler, STOP_COMMITTED_WAIT_MS, STOP_GRACE_MS, STOPPED_AFTER_COMMIT } from '../src/jobs/stop.js';

type Outcome = 'ok' | 'failed';

function standIns(o: { graceMs?: number; committedWaitMs?: number; recordFailed?: () => Promise<unknown> } = {}) {
  const events: string[] = [];
  let settle!: () => void; let record!: (r: Outcome) => void;
  const jobDone = new Promise<void>((r) => { settle = r; });
  const recorded = new Promise<Outcome>((r) => { record = r; });
  let ok = false; let committed = false;
  const handler = makeStopHandler('nport', {
    log: (m) => events.push(`log ${m}`),
    abort: (reason) => events.push(`abort ${reason.message}`),
    jobDone, recorded,
    completedOk: () => ok,
    committed: () => committed,
    recordFailed: o.recordFailed ?? (async (m) => { events.push(`failed ${m}`); }),
    recordStoppedAfterCommit: async (m) => { events.push(`partial ${m}`); },
    closePool: async () => { events.push('pool closed'); },
    exit: (code) => { events.push(`exit ${code}`); },
    graceMs: o.graceMs ?? 50,
    committedWaitMs: o.committedWaitMs ?? 5_000,
  });
  return { events, handler, settle: () => settle(), record: (r: Outcome) => record(r), finishOk: () => { ok = true; }, commit: () => { committed = true; }, uncommit: () => { committed = false; } };
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe('a job told to stop', () => {
  it('gives the job 10 seconds to undo its open work; one that has committed, 20 seconds to finish (all before the SIGKILL at 30)', () => {
    expect(STOP_GRACE_MS).toBe(10_000);
    expect(STOP_COMMITTED_WAIT_MS).toBe(20_000);
    expect(STOPPED_AFTER_COMMIT).toBe('stopped after its commit; closing steps unfinished');
  });

  it('before its commit: tells it to stop, waits for it to end (its rollback), records it failed, closes the pool, ends 143', async () => {
    const s = standIns({ graceMs: 5_000 });
    const done = s.handler('SIGTERM');
    await tick();
    expect(s.events).toEqual(['log job nport stopped by SIGTERM', 'abort stopped by SIGTERM']);
    s.settle();
    await done;
    expect(s.events.slice(2)).toEqual(['failed stopped by SIGTERM before it finished', 'pool closed', 'exit 143']);
  });

  it('SIGINT ends 130', async () => {
    const s = standIns();
    s.settle();
    await s.handler('SIGINT');
    expect(s.events.at(-1)).toBe('exit 130');
  });

  it('after the job finished well: never recorded failed over ok; ends 0 once the ok record is written', async () => {
    const s = standIns({ graceMs: 5_000 });
    s.commit(); s.finishOk(); s.settle();
    const done = s.handler('SIGTERM');
    await tick();
    expect(s.events.some((e) => e.startsWith('failed') || e.startsWith('abort') || e.startsWith('exit'))).toBe(false);
    s.record('ok');
    await done;
    expect(s.events.slice(-2)).toEqual(['pool closed', 'exit 0']);
  });

  it('once the load has committed, the grace never cuts it: the handler waits for the job (up to 20 seconds), and does not record failed', async () => {
    const s = standIns({ graceMs: 20, committedWaitMs: 1_000 });
    s.commit();
    const done = s.handler('SIGTERM');
    await tick(80);
    expect(s.events).toEqual(['log job nport stopped by SIGTERM']);
    s.finishOk(); s.settle(); s.record('ok');
    await done;
    expect(s.events.some((e) => e.startsWith('failed'))).toBe(false);
    expect(s.events.at(-1)).toBe('exit 0');
  });

  it('a commit that came during the grace: the handler then waits for the job past the grace', async () => {
    const s = standIns({ graceMs: 20, committedWaitMs: 1_000 });
    const done = s.handler('SIGTERM');
    await tick();
    s.commit();
    await tick(60);
    expect(s.events.some((e) => e.startsWith('failed') || e.startsWith('exit'))).toBe(false);
    s.finishOk(); s.settle(); s.record('ok');
    await done;
    expect(s.events.at(-1)).toBe('exit 0');
  });

  it('a job that failed after its commit records its own failure; the handler adds none and ends not 0', async () => {
    const s = standIns({ graceMs: 5_000 });
    s.commit();
    const done = s.handler('SIGTERM');
    s.settle(); s.record('failed');
    await done;
    expect(s.events.some((e) => e.startsWith('failed'))).toBe(false);
    expect(s.events.at(-1)).toBe('exit 1');
  });

  it('a job that finished well but whose ok record never comes: recorded stopped after its commit (not failed), ends not 0', async () => {
    const s = standIns({ graceMs: 20 });
    s.commit(); s.finishOk(); s.settle();
    await s.handler('SIGTERM');
    expect(s.events.slice(-3)).toEqual(['partial stopped after its commit; closing steps unfinished', 'pool closed', 'exit 143']);
  });

  it('a committed job still running after the wait: recorded stopped after its commit, so a SIGKILL never leaves it "running"; ends not 0', async () => {
    const s = standIns({ graceMs: 20, committedWaitMs: 40 });
    s.commit();
    await s.handler('SIGTERM');
    expect(s.events).toEqual(['log job nport stopped by SIGTERM', 'partial stopped after its commit; closing steps unfinished', 'pool closed', 'exit 143']);
  });

  it('the commit flag cleared when the next quarter\'s transaction begins: a stop then is passed on to the job', async () => {
    const s = standIns({ graceMs: 5_000 });
    s.commit(); s.uncommit();
    const done = s.handler('SIGTERM');
    await tick();
    expect(s.events).toContain('abort stopped by SIGTERM');
    s.settle();
    await done;
    expect(s.events.slice(-3)).toEqual(['failed stopped by SIGTERM before it finished', 'pool closed', 'exit 143']);
  });

  it('a job that never answers the stop: recorded failed after the grace, and the process ends anyway', async () => {
    const s = standIns({ graceMs: 30 });
    await s.handler('SIGTERM');
    expect(s.events.slice(-3)).toEqual(['failed stopped by SIGTERM before it finished', 'pool closed', 'exit 143']);
  });

  it('a failed record that never completes is bounded by the same time limit', async () => {
    const s = standIns({ graceMs: 30, recordFailed: () => new Promise(() => undefined) });
    s.settle();
    await s.handler('SIGTERM');
    expect(s.events.slice(-2)).toEqual(['pool closed', 'exit 143']);
  });

  it('a pool that never closes does not keep the process alive', async () => {
    const events: string[] = [];
    const handler = makeStopHandler('nport', {
      log: () => undefined, abort: () => undefined, jobDone: Promise.resolve(), recorded: new Promise(() => undefined), completedOk: () => false, committed: () => false,
      recordFailed: async () => undefined, recordStoppedAfterCommit: async () => undefined, closePool: () => new Promise(() => undefined), exit: (c) => { events.push(`exit ${c}`); }, graceMs: 20, poolMs: 20,
    });
    await handler('SIGTERM');
    expect(events).toEqual(['exit 143']);
  });
});

describe('draining the output before the process ends', () => {
  it('waits until both streams have written what they hold, or at most the time given', async () => {
    const quick = { write: (_c: string, cb: () => void) => { setTimeout(cb, 5); return true; } };
    const stuck = { write: () => true };
    const t0 = Date.now();
    await drainOutput(2_000, [quick, quick]);
    expect(Date.now() - t0).toBeLessThan(1_000);
    const t1 = Date.now();
    await drainOutput(40, [quick, stuck]);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(35);
  });
});
