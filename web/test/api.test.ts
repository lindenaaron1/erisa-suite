import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, fileNameOf, get, post, runTask } from '../src/lib/api';

afterEach(() => vi.unstubAllGlobals());
const answers = (...all: Array<[number, unknown]>) => {
  const ask = vi.fn(async () => { const [status, body] = all.shift()!; return new Response(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body), { status }); });
  vi.stubGlobal('fetch', ask);
  return ask;
};

describe('a refusal', () => {
  it('keeps the words of the server', async () => {
    answers([400, { error: 'Choose a day.' }]);
    await expect(get('/api/x')).rejects.toMatchObject({ status: 400, message: 'Choose a day.' });
  });
  it('has its own words when the server gives none or does not answer', async () => {
    answers([500, '<html>']);
    await expect(get('/api/x')).rejects.toThrow('Something went wrong in the program. Try again.');
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    await expect(get('/api/x')).rejects.toMatchObject({ status: 0, message: expect.stringContaining('still running') });
  });
  it('goes to the first page when the program is not set up', async () => {
    const sent: string[] = [];
    vi.stubGlobal('window', { dispatchEvent: (e: Event) => sent.push(e.type) });
    answers([409, { error: 'Set up first.', setup: true }], [409, { error: 'Busy.' }]);
    await expect(get('/api/x')).rejects.toBeInstanceOf(ApiError);
    await expect(get('/api/x')).rejects.toThrow('Busy.');
    expect(sent).toEqual(['erisa:setup']);
  });
});

it('takes an empty answer', async () => { answers([200, undefined]); expect(await post('/api/x')).toBeNull(); });

describe('long work', () => {
  it('takes a result that comes at once', async () => { answers([200, { rows: 3 }]); expect(await runTask('/api/x', {}, 1)).toEqual({ rows: 3 }); });
  it('asks until the task is done', async () => {
    const ask = answers([202, { task_id: 7, status: 'queued' }], [200, { status: 'running', result: null, error: null }], [200, { status: 'done', result: { rows: 3 }, error: null }]);
    expect(await runTask('/api/x', {}, 1)).toEqual({ rows: 3 });
    expect(ask).toHaveBeenLastCalledWith('/api/tasks/7', expect.anything());
  });
  it('gives the reason when it fails or stops', async () => {
    answers([202, { task_id: 7, status: 'queued' }], [200, { status: 'failed', result: null, error: 'No data.' }]);
    await expect(runTask('/api/x', {}, 1)).rejects.toThrow('No data.');
    answers([202, { task_id: 7, status: 'queued' }], [200, { status: 'interrupted', result: null, error: null }]);
    await expect(runTask('/api/x', {}, 1)).rejects.toThrow('stopped before it was done');
  });
});

it('reads the name of a file', () => {
  expect(fileNameOf('attachment; filename="plan.pdf"', 'x.pdf')).toBe('plan.pdf');
  expect(fileNameOf("attachment; filename=\"plan.pdf\"; filename*=UTF-8''my%20plan.pdf", 'x.pdf')).toBe('my plan.pdf');
  expect(fileNameOf("attachment; filename=\"plan.pdf\"; filename*=UTF-8''%E0%A4%A", 'x.pdf')).toBe('plan.pdf');
  expect(fileNameOf(null, 'x.pdf')).toBe('x.pdf');
});
