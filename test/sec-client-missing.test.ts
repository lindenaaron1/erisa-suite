import { describe, expect, it } from 'vitest';
import { SecClient } from '../src/ingest/sec-client.js';

const URL_OF_DAY = 'https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261225.idx';

function client(answers: Array<() => Response>) {
  const slept: number[] = [];
  let now = 0;
  let asked = 0;
  const sec = new SecClient({
    contact: { name: 'Pat Example', email: 'pat@example.com' }, log: () => undefined, now: () => now, sleepImpl: async (ms) => { slept.push(ms); now += ms; },
    fetchImpl: (async () => answers[Math.min(asked++, answers.length - 1)]!()) as unknown as typeof fetch,
  });
  return { sec, slept, asked: () => asked };
}

describe('an answer 403 of the SEC', () => {
  it('is a missing file when its file store says so: no second try and no pause', async () => {
    const c = client([() => new Response('<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>', { status: 403, headers: { 'content-type': 'application/xml' } }), () => new Response('index')]);
    expect((await c.sec.request(URL_OF_DAY)).status).toBe(404);
    expect(c.asked()).toBe(1);
    expect((await c.sec.request(URL_OF_DAY)).status).toBe(200);
    expect(Math.max(0, ...c.slept)).toBeLessThan(1_000);
  });
  it('is a block in every other case: nothing more is asked for ten minutes', async () => {
    const c = client([() => new Response('<html>Request Rate Threshold Exceeded</html>', { status: 403, headers: { 'content-type': 'text/html' } }), () => new Response('index')]);
    expect((await c.sec.request(URL_OF_DAY)).status).toBe(200);
    expect(c.slept.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(10 * 60_000);
  });
});

describe('without a name and an e-mail address', () => {
  it('nothing is asked of the SEC', async () => {
    let asked = 0;
    const sec = new SecClient({ contact: null, log: () => undefined, fetchImpl: (async () => { asked += 1; return new Response('index'); }) as unknown as typeof fetch });
    await expect(sec.getText(URL_OF_DAY)).rejects.toThrow('Enter your name and e-mail address first');
    expect(asked).toBe(0);
  });
});

describe('an answer that points to another address', () => {
  const to = (address: string) => () => new Response(null, { status: 302, headers: { location: address } });
  it('is followed to an address of the SEC, with the name and e-mail address the SEC asks for', async () => {
    const asked: Array<[string, string | null, string | undefined]> = [];
    let now = 0;
    const sec = new SecClient({ contact: { name: 'Pat Example', email: 'pat@example.com' }, log: () => undefined, now: () => now, sleepImpl: async (ms) => { now += ms; },
      fetchImpl: (async (url: string, init: RequestInit) => { asked.push([url, new Headers(init.headers).get('User-Agent'), init.redirect]); return asked.length === 1 ? to('/files/other.idx')() : new Response('index'); }) as unknown as typeof fetch });
    expect(await sec.getText(URL_OF_DAY)).toBe('index');
    expect(asked).toEqual([[URL_OF_DAY, 'Pat Example pat@example.com', 'manual'], ['https://www.sec.gov/files/other.idx', 'Pat Example pat@example.com', 'manual']]);
  });
  it.each(['https://example.com/x', 'http://www.sec.gov/x', 'https://www.sec.gov.example.com/x', 'https://notsec.gov/x'])('is not followed to %s', async (address) => {
    const c = client([to(address), () => new Response('index')]);
    await expect(c.sec.request(URL_OF_DAY)).rejects.toThrow('pointed to another address');
    expect(c.asked()).toBe(1);
  });
  it('is given up when it goes on and on', async () => {
    const c = client([to(URL_OF_DAY)]);
    await expect(c.sec.request(URL_OF_DAY)).rejects.toThrow('on and on');
    expect(c.asked()).toBe(5);
  });
});
