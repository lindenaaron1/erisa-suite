import { describe, it, expect } from 'vitest';
import { SecClient, SEC_RANGE_TIMEOUT_MS, SEC_REQUEST_TIMEOUT_MS, transientError, isTimeout } from '../src/ingest/sec-client.js';

const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

function clock() {
  const limits: Array<{ ms: number; c: AbortController }> = [];
  const sleeps: number[] = [];
  return {
    limits, sleeps,
    timeoutSignal: (ms: number) => { const c = new AbortController(); limits.push({ ms, c }); return c.signal; },
    sleepImpl: async (ms: number) => { sleeps.push(ms); },
    expire: () => { const l = limits.at(-1)!; l.c.abort(timeoutError()); },
  };
}

function hangingFetch(answers: Array<'hang' | Response>) {
  let n = 0;
  const calls: Array<{ signal: AbortSignal | null | undefined }> = [];
  const impl = ((_url: string, init?: RequestInit) => {
    calls.push({ signal: init?.signal });
    const a = answers[n++] ?? 'hang';
    if (a !== 'hang') return Promise.resolve(a);
    return new Promise<Response>((_res, rej) => {
      const s = init?.signal;
      if (!s) return;
      s.addEventListener('abort', () => rej(s.reason), { once: true });
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const client = (k: ReturnType<typeof clock>, fetchImpl: typeof fetch, logs: string[] = []) =>
  new SecClient({ contact: { name: 'Pat Example', email: 'x@example.com' }, fetchImpl, sleepImpl: k.sleepImpl, timeoutSignal: k.timeoutSignal, log: (l) => logs.push(l) });

describe('the SEC client\'s time limits', () => {
  it('every try, a Range read\'s too, gets 5 minutes', async () => {
    expect(SEC_RANGE_TIMEOUT_MS).toBe(300_000);
    expect(SEC_REQUEST_TIMEOUT_MS).toBe(300_000);
    const k = clock();
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Headers(init?.headers).has('Range') ? new Response(Buffer.from('abcd'), { status: 206 }) : new Response('{"a":1}', { status: 200 });
    }) as unknown as typeof fetch;
    const c = client(k, fetchImpl);
    expect((await c.getRange('https://www.sec.gov/f.zip', 0, 3)).toString()).toBe('abcd');
    await c.getText('https://www.sec.gov/x');
    expect(await c.getJson('https://www.sec.gov/j')).toEqual({ a: 1 });
    await c.getBuffer('https://www.sec.gov/y');
    expect(await c.fetchBody('https://www.sec.gov/fr')).toMatchObject({ status: 200, ok: true });
    await c.head('https://www.sec.gov/z');
    expect(k.limits.map((l) => l.ms)).toEqual([300_000, 300_000, 300_000, 300_000, 300_000, 300_000]);
  });

  it('a Range read whose answer never comes is given up at its limit, logged, and tried again with backoff', async () => {
    const k = clock(); const logs: string[] = [];
    const f = hangingFetch(['hang', 'hang', new Response(Buffer.from('xy'), { status: 206 })]);
    const got = client(k, f.impl, logs).getRange('https://www.sec.gov/f.zip', 10, 11);
    for (let i = 0; i < 2; i++) { await until(() => f.calls.length === i + 1); k.expire(); }
    expect((await got).toString()).toBe('xy');
    expect(f.calls).toHaveLength(3);
    expect(k.sleeps.filter((ms) => ms >= 1000)).toEqual([4000, 8000]);
    expect(logs).toEqual([
      'SEC request timed out after 300 s (try 1 of 5): https://www.sec.gov/f.zip bytes=10-11; trying again in 4 s',
      'SEC request timed out after 300 s (try 2 of 5): https://www.sec.gov/f.zip bytes=10-11; trying again in 8 s',
    ]);
  });

  it('a body that stops coming mid-read (its limit reached) is read again by a fresh try', async () => {
    const k = clock();
    let tries = 0;
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      tries += 1;
      if (tries === 1) {
        const body = new ReadableStream<Uint8Array>({ start(ctl) { ctl.enqueue(new Uint8Array([1])); init!.signal!.addEventListener('abort', () => ctl.error(init!.signal!.reason)); } });
        const res = new Response(body, { status: 206 });
        queueMicrotask(() => k.expire());
        return res;
      }
      return new Response(Buffer.from([1, 2]), { status: 206 });
    }) as unknown as typeof fetch;
    expect([...(await client(k, fetchImpl).getRange('https://www.sec.gov/f.zip', 0, 1))]).toEqual([1, 2]);
    expect(tries).toBe(2);
    expect(k.sleeps).toContain(4000);
  });

  it('a read that times out on every try ends in an error after 5 tries, never 25, never a hang', async () => {
    const k = clock(); const logs: string[] = [];
    const f = hangingFetch([]);
    const got = client(k, f.impl, logs).getRange('https://www.sec.gov/f.zip', 0, 1).then(() => 'answered', (e: Error) => e.name);
    for (let seen = 0; seen < 5; seen++) { await until(() => f.calls.length > seen); k.expire(); }
    expect(await got).toBe('TimeoutError');
    expect(f.calls).toHaveLength(5);
    expect(logs).toHaveLength(5);
    expect(logs.at(-1)).toBe('SEC request timed out after 300 s (try 5 of 5): https://www.sec.gov/f.zip bytes=0-1; giving up');
  });

  it('a plain request (HEAD, the daily index) retries its own time limits too, at most 4 times, and logs them', async () => {
    const k = clock(); const logs: string[] = [];
    const f = hangingFetch(['hang', new Response(null, { status: 200, headers: { 'content-length': '9', 'accept-ranges': 'bytes' } })]);
    const got = client(k, f.impl, logs).head('https://www.sec.gov/f.zip');
    await until(() => f.calls.length === 1); k.expire();
    expect(await got).toMatchObject({ status: 200, length: 9 });
    expect(logs).toEqual(['SEC request timed out after 300 s (try 1 of 5): https://www.sec.gov/f.zip; trying again in 2 s']);
  });

  it('every other retry is logged too: what, which try, why', async () => {
    const k = clock(); const logs: string[] = [];
    let n = 0;
    const fetchImpl = (async () => (++n === 1 ? new Response('busy', { status: 503 }) : new Response('ok', { status: 200 }))) as unknown as typeof fetch;
    expect(await client(k, fetchImpl, logs).getText('https://www.sec.gov/x')).toBe('ok');
    expect(logs).toEqual(['SEC request retry (try 1 of 5 answered 503): https://www.sec.gov/x; trying again in 2 s']);
  });

  it('a whole-body read whose body drops is read again (getText, getJson, fetchBody)', async () => {
    for (const read of ['getText', 'getJson', 'fetchBody'] as const) {
      const k = clock(); const logs: string[] = [];
      let n = 0;
      const fetchImpl = (async () => {
        n += 1;
        if (n === 1) return new Response(new ReadableStream<Uint8Array>({ start(ctl) { ctl.enqueue(new TextEncoder().encode('{"a"')); ctl.error(new TypeError('terminated')); } }), { status: 200 });
        return new Response('{"a":2}', { status: 200 });
      }) as unknown as typeof fetch;
      const c = client(k, fetchImpl, logs);
      const out = read === 'getText' ? await c.getText('https://www.sec.gov/x') : read === 'getJson' ? await c.getJson('https://www.sec.gov/x') : (await c.fetchBody('https://www.sec.gov/x')).body.toString('utf8');
      expect(out).toEqual(read === 'getJson' ? { a: 2 } : '{"a":2}');
      expect(n).toBe(2);
      expect(logs[0]).toMatch(/^SEC request retry \(try 1 of 5: terminated\): https:\/\/www\.sec\.gov\/x; trying again in 4 s$/);
    }
  });

  it('fetchBody gives a 404 back with its status (the frames "not available"), without retrying', async () => {
    const k = clock();
    let n = 0;
    const fetchImpl = (async () => { n += 1; return new Response('no', { status: 404 }); }) as unknown as typeof fetch;
    expect(await client(k, fetchImpl).fetchBody('https://www.sec.gov/fr')).toMatchObject({ status: 404, ok: false });
    expect(n).toBe(1);
  });

  it('a time limit, a dropped connection or a short body is transient; a refusal is not', () => {
    expect(isTimeout(timeoutError())).toBe(true);
    expect(isTimeout(new Error('terminated'))).toBe(false);
    expect(transientError(timeoutError())).toBe(true);
    expect(transientError(new Error('This operation was aborted'))).toBe(true);
    expect(transientError(new Error('terminated: short range body (1 of 2 bytes)'))).toBe(true);
    expect(transientError(new TypeError('fetch failed'))).toBe(true);
    expect(transientError(new Error('Range request to x answered 403, not 206'))).toBe(false);
  });
});

async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !ok(); i++) await new Promise((r) => setImmediate(r));
  if (!ok()) throw new Error('the condition never came');
}
