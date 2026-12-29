import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hostRefusal, securityHeadersFor } from '../src/api/guard.js';
import { PROGRAM_VERSION } from '../src/config/names.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';

describe('who may ask', () => {
  it.each([
    [{ host: '127.0.0.1:4610' }, true], [{ host: 'localhost:4610' }, true], [{ host: 'LOCALHOST:4610' }, true],
    [{ host: '127.0.0.1:4610', origin: 'http://127.0.0.1:4610' }, true], [{ host: '127.0.0.1:4610', origin: 'http://localhost:4610' }, true],
    [{}, false], [{ host: '127.0.0.1' }, false], [{ host: '127.0.0.1:80' }, false], [{ host: 'example.com:4610' }, false], [{ host: '127.0.0.1.example.com:4610' }, false], [{ host: '192.168.1.20:4610' }, false],
    [{ host: '127.0.0.1:4610', origin: 'https://example.com' }, false], [{ host: '127.0.0.1:4610', origin: 'null' }, false], [{ host: '127.0.0.1:4610', origin: '' }, false],
    [{ host: '127.0.0.1:4610', origin: 'https://127.0.0.1:4610' }, false], [{ host: '127.0.0.1:4610', origin: 'http://127.0.0.1:9999' }, false], [{ host: '127.0.0.1:4610', origin: 'http://127.0.0.1:4610.example.com' }, false],
  ])('%j: %s', (headers, may) => { expect(hostRefusal(headers, 4610) === null).toBe(may); });

  it('answers another website neither with data nor with an action, also when the request names no Origin; a link to a page works', () => {
    const from = (site: string) => ({ host: '127.0.0.1:4610', 'sec-fetch-site': site });
    for (const site of ['cross-site', 'same-site', 'Cross-Site']) expect([site, hostRefusal(from(site), 4610, true)]).toEqual([site, 'This request comes from another website and is refused.']);
    for (const site of ['same-origin', 'none']) expect(hostRefusal(from(site), 4610, true)).toBeNull();
    expect(hostRefusal(from('cross-site'), 4610)).toBeNull();
  });

  it('lets no page be framed, sniffed or fed from elsewhere', () => {
    const page = securityHeadersFor('text/html; charset=utf-8');
    expect(page).toMatchObject({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
    expect(page['Content-Security-Policy']).toMatch(/default-src 'self'.*frame-ancestors 'none'/);
    expect(page['Content-Security-Policy']).not.toMatch(/unsafe|https?:|\*/);
    expect(securityHeadersFor('application/json')).toMatchObject({ 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
  });
});

describe.skipIf(!hasDatabase())('the server', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => { database = await ownDatabase(); s = await testServer({ desktopToken: 'made-up-token' }); });
  afterAll(async () => { await s?.close(); await database?.drop(); });

  it('refuses another website also when it writes the address in another way', async () => {
    for (const url of ['/api/plan', '/%61pi/plan', '/ap%69/health']) {
      expect((await s.ask({ url, headers: { host: '127.0.0.1:4610', 'sec-fetch-site': 'cross-site' } })).statusCode, url).toBe(403);
    }
    expect((await s.ask({ url: '/%61pi/health', headers: { host: '127.0.0.1:4610' } })).headers['cache-control']).toBe('no-store');
  });

  it('refuses another website and another name on every address, and does nothing for them', async () => {
    for (const url of ['/', '/api/health', '/api/setup', '/api/plan', '/api/backup', '/nothing']) {
      expect((await s.ask({ url, headers: { host: 'example.com:4610' } })).statusCode, url).toBe(403);
      expect((await s.ask({ url, headers: { origin: 'https://example.com' } })).statusCode, url).toBe(403);
    }
    const r = await s.ask({ method: 'PUT', url: '/api/plan', payload: { name: 'Not mine' }, headers: { origin: 'https://example.com' } });
    expect([r.statusCode, r.json()]).toEqual([403, { error: 'This request comes from another website and is refused.' }]);
    expect((await s.ask({ url: '/api/plan' })).json().name).toBe('My plan');
  });

  it('says that it runs, and which version', async () => {
    const r = await s.ask({ url: '/api/health' });
    expect(r.json()).toEqual({ ok: true, app: 'erisa-suite', version: PROGRAM_VERSION, busy: false, busyText: null, waiting: false, problem: null });
    expect(r.headers).toMatchObject({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    expect(r.headers).not.toHaveProperty('access-control-allow-origin');
  });

  it('ends only for the window of the program', async () => {
    for (const headers of [{}, { 'x-desktop-token': 'wrong' }, { 'x-desktop-token': 'made-up-tokem' }]) expect((await s.ask({ method: 'POST', url: '/api/shutdown', headers })).statusCode).toBe(403);
    expect(s.stops).toBe(0);
    expect((await s.ask({ method: 'POST', url: '/api/shutdown', headers: { 'x-desktop-token': 'made-up-token' } })).statusCode).toBe(202);
    expect(s.stops).toBe(1);
    const open = await testServer();
    try { expect((await open.ask({ method: 'POST', url: '/api/shutdown', headers: { 'x-desktop-token': '' } })).statusCode).toBe(403); } finally { await open.close(); }
  });

  it('answers a mistake in plain words, without its insides', async () => {
    const broken = await s.ask({ method: 'PUT', url: '/api/plan', payload: '{"name":', headers: { 'content-type': 'application/json' } });
    expect([broken.statusCode, broken.json().error]).toEqual([400, 'The request is not valid JSON.']);
    const nothing = await s.ask({ url: '/api/nothing' });
    expect([nothing.statusCode, nothing.json()]).toEqual([404, { error: 'There is nothing at this address.' }]);
  });
});
