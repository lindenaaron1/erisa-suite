import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { SecClient } from '../src/ingest/sec-client.js';
import { installationKey, keyHint, readTiingoKey, seal, unseal, writeTiingoKey } from '../src/setup/secrets.js';
import { TiingoProvider } from '../src/vendors/tiingo.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';

const KEY = 'madeup0key0for0tests0abcdef123456';
const OTHER_KEY = 'another0madeup0key0for0tests09876';

/** A made-up Tiingo: what it was asked, and one answer for every request. */
function tiingo(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const asked: Array<{ url: string; init: RequestInit }> = [];
  const get = (async (url: string | URL | Request, init: RequestInit = {}) => { asked.push({ url: String(url), init }); return answer(String(url), init); }) as typeof fetch;
  return { asked, get };
}
const says = (status: number) => () => new Response('{}', { status });

describe('the sealed key', () => {
  const key = Buffer.alloc(32, 7);
  it('opens with its own key file only, and not after a change', () => {
    const sealed = seal(KEY, key);
    expect(sealed).not.toContain(KEY);
    expect(unseal(sealed, key)).toBe(KEY);
    expect(unseal(sealed, Buffer.alloc(32, 8))).toBeNull();
    const parts = sealed.split(':');
    const data = Buffer.from(parts[3]!, 'base64'); data[0] = data[0]! ^ 1;
    expect(unseal([...parts.slice(0, 3), data.toString('base64')].join(':'), key)).toBeNull();
    // the same key is sealed differently every time
    expect(seal(KEY, key)).not.toBe(sealed);
  });
  it('is shown by its last four characters only', () => {
    expect(keyHint(KEY)).toBe('3456');
    expect(keyHint('short')).toBeNull();
    expect(keyHint(null)).toBeNull();
  });
});

describe('what goes to Tiingo', () => {
  it('sends the key in a header to api.tiingo.com, never in the address, and follows no redirect', async () => {
    const t = tiingo(() => new Response('[]', { status: 200 }));
    await new TiingoProvider(KEY, null, t.get).dailyPrices('CEDAA', '2026-01-01', '2026-02-01');
    expect(new URL(t.asked[0]!.url).origin).toBe('https://api.tiingo.com');
    expect(t.asked[0]!.url).not.toContain(KEY);
    expect(t.asked[0]!.init).toMatchObject({ redirect: 'error', headers: { Authorization: `Token ${KEY}` } });
  });
  it('says so when the key is refused, without the key', async () => {
    const p = new TiingoProvider(KEY, null, tiingo(says(401)).get);
    const e = await p.dailyPrices('CEDAA', '2026-01-01', '2026-02-01').catch((x: Error) => x) as Error;
    expect(e.message).toBe('Tiingo does not accept the key. Check it in Settings.');
  });
});

describe('what the SEC is told', () => {
  it('gets the contact in the User-Agent, and only the SEC does', async () => {
    const asked: Array<{ url: string; agent: string | null }> = [];
    const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => { asked.push({ url: String(url), agent: new Headers(init.headers).get('user-agent') }); return new Response('ok'); }) as typeof fetch;
    const sec = new SecClient({ contact: { name: 'Pat Example', email: 'pat@example.com' }, fetchImpl, sleepImpl: async () => undefined, log: () => undefined, maxRps: 8 });
    await sec.getBuffer('https://www.sec.gov/files/made-up.txt');
    expect(asked).toEqual([{ url: 'https://www.sec.gov/files/made-up.txt', agent: 'Pat Example pat@example.com' }]);
    await expect(sec.getBuffer('https://example.com/made-up.txt')).rejects.toThrow();
    expect(asked).toHaveLength(1);
  });
});

describe.skipIf(!hasDatabase())('the first start', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  let answer: () => Response | Promise<Response> = says(200);
  const t = tiingo(() => answer());
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { t.asked.length = 0; await query('DELETE FROM setup'); await query('DELETE FROM first_load'); s = await testServer({ setUp: false, fetch: t.get, steps: [{ id: 'tickers', stage: 1, label: 'Fund names', job: 'tickers' }] }); });
  afterEach(async () => { await s.close(); });
  const post = (url: string, payload: object, method: 'POST' | 'PUT' = 'POST') => s.ask({ method, url, payload });
  const good = { contactName: 'Pat Example', contactEmail: 'pat@example.com', agreed: true };

  it('answers nothing but the setup until it is finished', async () => {
    const r = await s.ask({ url: '/api/plan' });
    expect([r.statusCode, r.json()]).toEqual([409, { error: 'Finish the first start before you use the program.', setup: true }]);
    expect((await s.ask({ url: '/api/setup' })).json()).toEqual({ done: false, tiingo: 'none', keyHint: null, tiingoPlan: 'free', contactName: '', contactEmail: '', agreed: false });
    expect((await s.ask({ url: '/api/health' })).statusCode).toBe(200);
  });

  it.each([
    ['a good key', () => new Response('{"ticker":"SPY"}'), { ok: true, result: 'works', message: 'The key works.' }],
    ['a bad key', says(401), { ok: false, result: 'bad-key' }],
    ['a used-up limit', says(429), { ok: false, result: 'limit' }],
    ['no connection', () => { throw new TypeError('fetch failed'); }, { ok: false, result: 'no-connection', message: 'Tiingo did not answer. Check your internet connection and try again.' }],
    ['an error at Tiingo', says(503), { ok: false, result: 'no-connection' }],
  ])('tests %s with one request', async (_what, reply, want) => {
    answer = reply;
    const r = await post('/api/setup/test-tiingo', { key: KEY });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject(want);
    expect(t.asked.map((a) => a.url)).toEqual(['https://api.tiingo.com/tiingo/daily/spy']);
    expect(r.body).not.toContain(KEY);
    // testing stores nothing
    expect(readTiingoKey(s.dataFolder)).toBeNull();
  });

  it('refuses what cannot be a key before anything is sent', async () => {
    const r = await post('/api/setup/test-tiingo', { key: 'no key' });
    expect([r.statusCode, t.asked.length]).toEqual([400, 0]);
    expect(r.json().error).toMatch(/does not look like a Tiingo key/);
  });

  it('needs the contact and the tick box', async () => {
    for (const [wrong, words] of [[{ agreed: false }, /Tick the box/], [{ contactName: '' }, /Enter your name/], [{ contactEmail: 'pat' }, /full e-mail address/], [{ contactEmail: 'pat@example.com\r\nX-Other: 1' }, /e-mail address/], [{ tiingoKey: 'x' }, /Tiingo key/]] as const) {
      const r = await post('/api/setup', { ...good, ...wrong });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(words);
    }
    expect((await s.ask({ url: '/api/setup' })).json().done).toBe(false);
    expect(s.runner.asked).toEqual([]);
  });

  it('saves everything, starts the first load, and shows only the end of the key', async () => {
    const r = await post('/api/setup', { ...good, tiingoKey: KEY });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ done: true, tiingo: 'set', keyHint: '3456', tiingoPlan: 'free', contactName: 'Pat Example', contactEmail: 'pat@example.com', agreed: true });
    expect((await s.ask({ url: '/api/load' })).json().state).toMatch(/running|done/);
    expect((await s.ask({ url: '/api/plan' })).statusCode).toBe(200);
  });

  it('works without a key', async () => {
    expect((await post('/api/setup', good)).json()).toMatchObject({ done: true, tiingo: 'none', keyHint: null });
  });

  it('changes and deletes the key, the plan and the contact later', async () => {
    await post('/api/setup', { ...good, tiingoKey: KEY });
    expect((await post('/api/setup/tiingo', { key: OTHER_KEY }, 'PUT')).json()).toMatchObject({ tiingo: 'set', keyHint: '9876' });
    // the stored key is tested when none is given
    answer = () => new Response('{"ticker":"SPY"}');
    expect((await post('/api/setup/test-tiingo', {})).json()).toMatchObject({ ok: true });
    expect(new Headers(t.asked.at(-1)!.init.headers).get('authorization')).toBe(`Token ${OTHER_KEY}`);
    expect((await post('/api/setup/tiingo-plan', { plan: 'business' }, 'PUT')).json().tiingoPlan).toBe('business');
    expect((await post('/api/setup/tiingo-plan', { plan: 'gold' }, 'PUT')).statusCode).toBe(400);
    expect((await post('/api/setup/contact', { contactName: 'Sam Example', contactEmail: 'sam@example.com' }, 'PUT')).json()).toMatchObject({ contactName: 'Sam Example', contactEmail: 'sam@example.com', done: true });
    expect((await post('/api/setup/tiingo', { key: null }, 'PUT')).json()).toMatchObject({ tiingo: 'none', keyHint: null });
    expect(existsSync(path.join(s.dataFolder, 'tiingo.sealed'))).toBe(false);
  });

  it('never writes the key to a log, an answer, the database, a backup or readable to the disk', async () => {
    await post('/api/setup', { ...good, tiingoKey: KEY });
    const said: string[] = [];
    for (const url of ['/api/setup', '/api/load', '/api/settings', '/api/home', '/api/health', '/api/work/jobs', '/api/data']) said.push((await s.ask({ url })).body);
    said.push((await post('/api/setup/test-tiingo', { key: KEY })).body, (await post('/api/setup/tiingo', { key: `${KEY}!` }, 'PUT')).body);
    const { gatherBackup } = await import('../src/backup/backup.js');
    const { getPool } = await import('../src/db/pool.js');
    said.push(JSON.stringify(await gatherBackup(getPool())), ...s.logs);
    for (const { table } of await query<{ table: string }>(`SELECT table_name AS table FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)) said.push(JSON.stringify(await query(`SELECT * FROM "${table}" LIMIT 500`)));
    said.push(readFileSync(path.join(s.dataFolder, 'tiingo.sealed'), 'utf8'), readFileSync(path.join(s.dataFolder, 'secret.key'), 'utf8'));
    expect(said.filter((x) => x.includes(KEY))).toEqual([]);
    expect(readTiingoKey(s.dataFolder)).toBe(KEY);
  });

  it('says what to do when the key file is damaged, and reads no key sealed with another', async () => {
    writeTiingoKey(s.dataFolder, KEY);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path.join(s.dataFolder, 'secret.key'), 'ab'.repeat(32));
    expect(readTiingoKey(s.dataFolder)).toBeNull();
    writeFileSync(path.join(s.dataFolder, 'secret.key'), 'broken');
    expect(() => installationKey(s.dataFolder)).toThrow(/enter the Tiingo key again/);
  });
});
