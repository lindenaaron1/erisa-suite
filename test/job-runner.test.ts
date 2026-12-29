// The server's side of a job that runs in a process of its own: what it starts, what it reads from the job, and what
// it reports when the job says nothing. The "job" here is a small made-up program.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { childExecArgv, JOB_HEAP_MB, LAST_LINES_KEPT, ProcessJobRunner, reasonFrom } from '../src/jobs/runner.js';

/** A program that plays a job: `node <file> job <name> key=value`, as the server starts one. */
const MADE_UP_JOB = `
const [, , word, name, ...params] = process.argv;
const tell = (m) => new Promise((done) => process.send(m, () => done()));
const result = (status, more = {}) => tell({ type: 'result', status, message: null, counts: null, resumeAt: null, runId: 7, peakMb: 50, ...more });
if (word !== 'job') process.exit(9);
if (name === 'good') {
  console.log('a line the job printed');
  await tell({ type: 'log', text: 'started with ' + params.join(' ') });
  await tell({ type: 'progress', done: 1, total: 2, unit: 'files' });
  await result('ok', { counts: { rows: 3 } });
  await result('failed', { message: 'a second result does not count' });
  process.disconnect();
} else if (name === 'heap') {
  await result('ok', { counts: { limit: Math.round((await import('node:v8')).getHeapStatistics().heap_size_limit / 1048576) } });
  process.disconnect();
} else if (name === 'silent') {
  console.error('first line of the error');
  console.error('the last thing it wrote');
  process.exit(3);
} else if (name === 'nothing') {
  process.exit(4);
} else if (name === 'throws') {
  console.log('a line before the error');
  throw new Error('the disk is full');
} else if (name === 'says') {
  console.error('a warning of no weight');
  console.log(JSON.stringify({ time: 'now', event: 'error', where: 'start', message: 'The database does not answer.' }));
  process.exit(1);
} else if (name === 'waits') {
  await tell({ type: 'log', text: 'waiting' });
  process.on('message', async (m) => { if (m.type === 'stop') { await result('stopped'); process.exit(0); } });
  setInterval(() => undefined, 1000);
}
`;

describe('the Node options of a job\'s process', () => {
  it('are the server\'s own with the job\'s memory limit, and without a debugger port', () => {
    expect(childExecArgv(['--enable-source-maps', '--max-old-space-size=4096', '--inspect=9229', '--inspect-brk'])).toEqual(['--enable-source-maps', `--max-old-space-size=${JOB_HEAP_MB}`]);
    expect(childExecArgv([], 256)).toEqual(['--max-old-space-size=256']);
  });
});

describe('why a job ended without a result, from the last lines it wrote', () => {
  const out = (text: string) => ({ text, error: false });
  const err = (text: string) => ({ text, error: true });
  it('is the line that names the error, not the stack or the version line Node writes after it', () => {
    expect(reasonFrom([out('reading the file'), err('file:///made-up/job.mjs:12'), err('  throw new Error(\'x\');'), err('  ^'), err('Error: the disk is full'), err('    at run (file:///made-up/job.mjs:12:9)'), err('Node.js v22.11.0')])).toBe('Error: the disk is full');
    expect(reasonFrom([err('TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string'), err('    at validateString (node:internal/validators:162:11) {'), err('  code: \'ERR_INVALID_ARG_TYPE\''), err('}'), err('Node.js v22.11.0')]))
      .toBe('TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string');
    expect(reasonFrom([err('<--- Last few GCs --->'), err('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'), err('----- Native stack trace -----'), err(' 1: 00007FF6 node::SetCppgcReference')]))
      .toBe('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory');
    expect(reasonFrom([err('error: relation "made_up" does not exist'), err('    at Parser.parseErrorMessage')])).toBe('error: relation "made_up" does not exist');
  });
  it('is the program\'s own error line when it wrote one, else the last thing written as an error, else nothing', () => {
    expect(reasonFrom([err('Error: an earlier one'), out('{"time":"t","event":"error","where":"start","message":"The database does not answer."}')])).toBe('The database does not answer.');
    expect(reasonFrom([out('{"event":"job","message":"not an error line"}'), out('{ not json'), err('first'), err('the last thing it wrote'), err('Node.js v24.1.0')])).toBe('the last thing it wrote');
    expect(reasonFrom([out('only ordinary lines')])).toBeNull();
    expect(reasonFrom([])).toBeNull();
    expect(LAST_LINES_KEPT).toBeGreaterThanOrEqual(40);
  });
});

describe('a job in a process of its own', () => {
  let folder: string;
  let entry: string;
  const logged: Array<[string, string]> = [];
  const runner = () => new ProcessJobRunner(entry, (job, text) => { logged.push([job, text]); });
  beforeAll(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'job-runner-'));
    entry = path.join(folder, 'made-up-job.mjs');
    writeFileSync(entry, MADE_UP_JOB);
  });
  afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

  it('gets its name and parameters, and the server gets its lines, its progress and its first result', async () => {
    logged.length = 0;
    const progress: unknown[] = [];
    const r = await runner().run('good', { asOf: '2026-09-01', months: '12' }, { onProgress: (p) => progress.push(p) });
    expect(r).toEqual({ status: 'ok', message: null, counts: { rows: 3 }, resumeAt: null, runId: 7, peakMb: 50 });
    expect(progress).toEqual([{ done: 1, total: 2, unit: 'files' }]);
    expect(logged).toContainEqual(['good', 'a line the job printed']);
    expect(logged).toContainEqual(['good', 'started with asOf=2026-09-01 months=12']);
  }, 30_000);

  it('runs with the memory limit of a job', async () => {
    const r = await runner().run('heap', {});
    // V8 adds a little to the limit asked for
    expect(r.counts!.limit).toBeGreaterThanOrEqual(JOB_HEAP_MB);
    expect(r.counts!.limit).toBeLessThan(JOB_HEAP_MB + 512);
  }, 30_000);

  it('a job that ends without a result has failed, with the last thing it wrote as the reason', async () => {
    const r = await runner().run('silent', {});
    expect(r).toMatchObject({ status: 'failed', message: 'the last thing it wrote', counts: null, runId: null });
    expect(await runner().run('nothing', {})).toMatchObject({ status: 'failed', message: 'The job ended without a result (code 4).' });
  }, 30_000);

  it('a job that ends with an error nobody caught has failed with that error, and one that wrote the program\'s error line with its message', async () => {
    expect(await runner().run('throws', {})).toMatchObject({ status: 'failed', message: 'Error: the disk is full' });
    expect(await runner().run('says', {})).toMatchObject({ status: 'failed', message: 'The database does not answer.' });
  }, 30_000);

  it('a program that cannot be started has failed too', async () => {
    const r = await new ProcessJobRunner(path.join(folder, 'not-there.mjs'), () => undefined).run('good', {});
    expect(r.status).toBe('failed');
    expect(r.message).toMatch(/^Error: Cannot find module .*not-there\.mjs/);
  }, 30_000);

  it('is not started at all when the stop was asked for before', async () => {
    const stop = new AbortController();
    stop.abort();
    const jobs = runner();
    expect(await jobs.run('good', {}, { signal: stop.signal })).toEqual({ status: 'stopped', message: null, counts: null, resumeAt: null, runId: null, peakMb: null });
    expect(jobs.running()).toEqual([]);
  });

  it('is asked to stop by a message, is listed while it runs, and all jobs can be stopped at once', async () => {
    logged.length = 0;
    const jobs = runner();
    const stop = new AbortController();
    const first = jobs.run('waits', {}, { signal: stop.signal });
    const second = jobs.run('waits', {});
    expect(jobs.running()).toEqual(['waits', 'waits']);
    // both have started when both have said so
    for (let i = 0; i < 300 && logged.filter(([, text]) => text === 'waiting').length < 2; i++) await new Promise((r) => { setTimeout(r, 50); });
    stop.abort();
    expect(await first).toMatchObject({ status: 'stopped', runId: 7 });
    expect(jobs.running()).toEqual(['waits']);
    await jobs.stopAll();
    expect(await second).toMatchObject({ status: 'stopped' });
    expect(jobs.running()).toEqual([]);
  }, 60_000);
});
