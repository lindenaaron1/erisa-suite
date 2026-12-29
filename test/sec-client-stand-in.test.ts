import { describe, expect, it } from 'vitest';
import { readEnv } from '../src/config/settings.js';
import { SecClient } from '../src/ingest/sec-client.js';

const TICKERS = 'https://www.sec.gov/files/company_tickers_mf.json';
const STAND_IN = 'http://127.0.0.1:4999';

function client(testAddress: string | null) {
  const asked: Array<{ address: string; who: string | null; host: string | null }> = [];
  const sec = new SecClient({
    contact: { name: 'Test run', email: 'test@example.com' }, log: () => undefined, testAddress,
    fetchImpl: (async (address: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      asked.push({ address, who: headers.get('User-Agent'), host: headers.get('Host') });
      return new Response('{}');
    }) as unknown as typeof fetch,
  });
  return { sec, asked };
}

describe('a stand-in for the SEC in a test', () => {
  it('gets every request on this computer, and the SEC gets none', async () => {
    const c = client(STAND_IN);
    await c.sec.request(TICKERS);
    await c.sec.getJson('https://data.sec.gov/submissions/CIK0000000001.json?x=1');
    expect(c.asked.map((a) => a.address)).toEqual([`${STAND_IN}/www.sec.gov/files/company_tickers_mf.json`, `${STAND_IN}/data.sec.gov/submissions/CIK0000000001.json?x=1`]);
    expect(c.asked.every((a) => a.host === '127.0.0.1:4999' && a.who === 'Test run test@example.com')).toBe(true);
  });
  it('takes only addresses of the SEC all the same', async () => {
    const c = client(STAND_IN);
    await expect(c.sec.request('https://example.com/files/company_tickers_mf.json')).rejects.toThrow('Not an address of the SEC');
    expect(c.asked).toEqual([]);
  });
  it('is not used without the setting: the SEC itself is asked', async () => {
    const c = client(null);
    await c.sec.request(TICKERS);
    expect(c.asked.map((a) => a.address)).toEqual([TICKERS]);
  });
  it('never follows the SEC to another address: the name and e-mail address in the request go nowhere else', async () => {
    const asked: string[] = [];
    const sec = (to: string) => new SecClient({
      contact: { name: 'Test run', email: 'test@example.com' }, log: () => undefined, sleepImpl: async () => undefined,
      fetchImpl: (async (address: string) => { asked.push(address); return address === TICKERS ? new Response(null, { status: 302, headers: { location: to } }) : new Response('{}'); }) as unknown as typeof fetch,
    });
    for (const to of ['https://example.com/x', 'https://www.sec.gov.example.com/x', 'http://www.sec.gov/x', '//example.com/x']) await expect(sec(to).request(TICKERS), to).rejects.toThrow('pointed to another address');
    expect(new Set(asked)).toEqual(new Set([TICKERS]));
    await sec('https://data.sec.gov/moved.json').request(TICKERS);
    expect(asked.at(-1)).toBe('https://data.sec.gov/moved.json');
  });
  it('asks at most 8 times a second, whatever number it is given', async () => {
    let now = 0; const sent: number[] = [];
    const sec = new SecClient({
      contact: { name: 'Test run', email: 'test@example.com' }, log: () => undefined, maxRps: 50, now: () => now, sleepImpl: async (ms) => { now += ms; },
      fetchImpl: (async () => { sent.push(now); return new Response('{}'); }) as unknown as typeof fetch,
    });
    for (let i = 0; i < 30; i++) await sec.request(TICKERS);
    expect(Math.max(...sent.map((t) => sent.filter((u) => u >= t && u < t + 1000).length))).toBe(8);
  });
  it('comes from SEC_TEST_ADDRESS, and only an address of this computer is taken', () => {
    expect(readEnv({}).secTestAddress).toBeNull();
    expect(readEnv({ SEC_TEST_ADDRESS: STAND_IN }).secTestAddress).toBe(STAND_IN);
    for (const wrong of ['https://www.sec.gov', 'http://example.com:80', 'http://127.0.0.1', `${STAND_IN}/x`, 'http://localhost:4999', 'https://127.0.0.1:4999']) {
      expect(() => readEnv({ SEC_TEST_ADDRESS: wrong }), wrong).toThrow('SEC_TEST_ADDRESS');
    }
  });
});
