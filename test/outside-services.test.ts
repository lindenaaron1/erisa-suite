// What the program does with the answers of Tiingo and of the Treasury's rate file. No request leaves this computer:
// every answer comes from this file.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { query } from '../src/db/pool.js';
import { downloadYear, treasuryFailure, treasuryJob, treasuryUrl, yearJustBegun } from '../src/ingest/treasury.js';
import { BudgetReached } from '../src/vendors/budget.js';
import { keyProblem, testTiingoKey, TiingoProvider } from '../src/vendors/tiingo.js';
import { NotConfiguredError } from '../src/vendors/types.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

const KEY = 'madeup0key0for0tests0abcdef123456';

function madeUp(answer: (url: string) => Response | Promise<Response>) {
  const asked: string[] = [];
  const get = (async (url: string | URL | Request) => { asked.push(String(url)); return answer(String(url)); }) as typeof fetch;
  return { asked, get };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('prices from Tiingo', () => {
  it('without a key nothing is asked', async () => {
    const t = madeUp(() => json([]));
    const p = new TiingoProvider(null, null, t.get);
    expect(p.configured()).toBe(false);
    await expect(p.dailyPrices('CEDAA', '2026-01-01', '2026-02-01')).rejects.toBeInstanceOf(NotConfiguredError);
    await expect(p.monthlyPrices('CEDAA', '2026-01-01', '2026-02-01')).rejects.toThrow('Tiingo is not configured (no key)');
    expect(t.asked).toEqual([]);
    expect(new TiingoProvider(KEY).configured()).toBe(true);
  });

  it('asks for one bar a month or one a day, for the ticker in small letters, and keeps the bars that have a price', async () => {
    const t = madeUp(() => json([
      { date: '2026-01-30T00:00:00.000Z', close: 10.5, adjClose: 10.1, volume: 1200 },
      { date: '2026-02-27T00:00:00.000Z', close: 10.9, adjClose: 10.4 },
      { date: '2026-03-31T00:00:00.000Z', close: 11, adjClose: 0 },
      { date: '2026-04-30T00:00:00.000Z', close: 11 },
      null,
    ]));
    const p = new TiingoProvider(KEY, null, t.get);
    expect(await p.monthlyPrices('BRK/B', '2026-01-01', '2026-04-30')).toEqual([
      { date: '2026-01-30', close: 10.5, adjClose: 10.1, volume: 1200 },
      { date: '2026-02-27', close: 10.9, adjClose: 10.4, volume: null },
    ]);
    expect(t.asked[0]).toBe('https://api.tiingo.com/tiingo/daily/brk%2Fb/prices?startDate=2026-01-01&endDate=2026-04-30&format=json&resampleFreq=monthly');
    await p.dailyPrices('CEDAA', '2026-01-01', '2026-01-31');
    expect(t.asked[1]).toBe('https://api.tiingo.com/tiingo/daily/cedaa/prices?startDate=2026-01-01&endDate=2026-01-31&format=json&resampleFreq=daily');
  });

  it('a ticker Tiingo does not know has no prices; a full limit and an error are told apart', async () => {
    expect(await new TiingoProvider(KEY, null, madeUp(() => json({ detail: 'Not found.' }, 404)).get).monthlyPrices('NOPEX', '2026-01-01', '2026-02-01')).toEqual([]);
    const full = await new TiingoProvider(KEY, null, madeUp(() => json({}, 429)).get).monthlyPrices('CEDAA', '2026-01-01', '2026-02-01').catch((e: unknown) => e);
    expect(full).toBeInstanceOf(BudgetReached);
    expect((full as BudgetReached).limit).toBe('hour');
    expect((full as BudgetReached).resumesAt.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
    await expect(new TiingoProvider(KEY, null, madeUp(() => json({}, 500)).get).monthlyPrices('CEDAA', '2026-01-01', '2026-02-01')).rejects.toThrow('Tiingo CEDAA: HTTP 500');
    await expect(new TiingoProvider(KEY, null, madeUp(() => json({}, 403)).get).monthlyPrices('CEDAA', '2026-01-01', '2026-02-01')).rejects.toThrow('Tiingo does not accept the key. Check it in Settings.');
  });

  it('every request is counted against the plan\'s limits first, and none is sent when a limit is reached', async () => {
    const counted: string[] = [];
    const t = madeUp(() => json([]));
    await new TiingoProvider(KEY, { take: async (symbol) => { counted.push(symbol); } }, t.get).monthlyPrices('CEDAA', '2026-01-01', '2026-02-01');
    expect(counted).toEqual(['CEDAA']);
    expect(t.asked).toHaveLength(1);
    const reached = new TiingoProvider(KEY, { take: async () => { throw new BudgetReached('day', new Date('2026-12-28T00:00:00Z')); } }, t.get);
    await expect(reached.monthlyPrices('CEDAB', '2026-01-01', '2026-02-01')).rejects.toThrow('The Tiingo plan\'s limit for today is reached.');
    expect(t.asked).toHaveLength(1);
  });

  it('a key is tried with one small request, and what was typed is looked at before', async () => {
    const t = madeUp(() => json({ ticker: 'SPY', name: 'A well-known fund' }));
    expect(await testTiingoKey(KEY, t.get)).toEqual({ ok: true, result: 'works', message: 'The key works.' });
    expect(t.asked).toEqual(['https://api.tiingo.com/tiingo/daily/spy']);
    expect(await testTiingoKey(KEY, madeUp(() => json({}, 401)).get)).toMatchObject({ ok: false, result: 'bad-key' });
    // As Tiingo really answers to a key it does not know: its test address says 200, everything else 403.
    const real = madeUp((url) => (url.endsWith('/api/test') ? json({ message: 'Auth Token was not correct' }) : json({ detail: 'Invalid token.' }, 403)));
    expect(await testTiingoKey(KEY, real.get)).toMatchObject({ ok: false, result: 'bad-key' });
    // An answer that is no fund is no proof of a key.
    expect(await testTiingoKey(KEY, madeUp(() => json({ message: 'Auth Token was not correct' })).get)).toMatchObject({ ok: false, result: 'no-connection' });
    expect(await testTiingoKey(KEY, madeUp(() => new Response('<html></html>')).get)).toMatchObject({ ok: false, result: 'no-connection' });
    expect(await testTiingoKey(KEY, madeUp(() => json({}, 429)).get)).toMatchObject({ ok: false, result: 'limit' });
    expect(await testTiingoKey(KEY, madeUp(() => json({}, 503)).get)).toMatchObject({ ok: false, result: 'no-connection', message: 'Tiingo answered with an error (503). Try again later.' });
    expect(await testTiingoKey(KEY, madeUp(() => { throw new Error('no network'); }).get)).toMatchObject({ ok: false, result: 'no-connection' });
    expect(keyProblem(KEY)).toBeNull();
    expect(keyProblem(` ${KEY} `)).toBeNull();
    for (const bad of ['', 'short', 'a key with spaces in it 1234567890', `${KEY}?x=1`, 12345678901234567890, null]) expect(keyProblem(bad)).toMatch(/^This does not look like a Tiingo key/);
  });
});

describe('the Treasury\'s bill rates', () => {
  it('are asked for one year at a time, from the Treasury\'s own site', () => {
    const u = new URL(treasuryUrl(2026));
    expect(u.origin).toBe('https://home.treasury.gov');
    expect(u.pathname).toBe('/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all');
    expect(u.searchParams.get('type')).toBe('daily_treasury_bill_rates');
    expect(u.searchParams.get('field_tdr_date_value')).toBe('2026');
  });

  it('a year that did not download is named, with what to do', () => {
    expect(treasuryFailure([])).toBeNull();
    expect(treasuryFailure([{ year: 2024, status: 503 }, { year: 2026, status: 404 }]))
      .toBe('Treasury bill rates did not download for 2024 (HTTP 503), 2026 (HTTP 404). The years that did download were stored. Run the treasury job again before scoring.');
  });
  it('a connection that breaks off is tried again, longer apart each time, and five times at most', async () => {
    const waits: number[] = []; let asked = 0;
    const sleep = async (ms: number) => { waits.push(ms); };
    vi.stubGlobal('fetch', async () => { asked += 1; if (asked < 3) throw new TypeError('fetch failed'); return new Response('ok'); });
    expect((await downloadYear('https://example.com/rates', sleep)).body.toString()).toBe('ok');
    expect(waits).toEqual([2_000, 4_000]);
    asked = -100;
    await expect(downloadYear('https://example.com/rates', sleep)).rejects.toThrow('fetch failed');
    expect(asked).toBe(-95);
    vi.unstubAllGlobals();
  });

  it('a year has just begun in its first ten days only', () => {
    expect([yearJustBegun(2027, new Date('2027-01-01T03:00:00Z')), yearJustBegun(2027, new Date('2027-01-10T23:00:00Z')), yearJustBegun(2027, new Date('2027-01-11T00:00:00Z')), yearJustBegun(2026, new Date('2027-01-02T00:00:00Z'))]).toEqual([true, true, false, false]);
  });
});

describe.skipIf(!hasDatabase())('the Treasury job (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  const csv = (year: number, rate: number) => `Date,"4 WEEKS BANK DISCOUNT","4 WEEKS COUPON EQUIVALENT","13 WEEKS BANK DISCOUNT","13 WEEKS COUPON EQUIVALENT"\n01/03/${year},4.10,4.17,4.20,${rate}\n01/02/${year},4.11,4.18,4.21,${rate + 0.01}\n`;
  const context = (saved: string[], log: string[]) => ({ ...worldContext(), raw: { save: async (_source: string, url: string) => { saved.push(url); } }, log: (m: string) => { log.push(m); } }) as unknown as ReturnType<typeof worldContext>;

  it('stores every year that downloads, says which did not, and ends as failed so that it runs again', async () => {
    const asked: Array<{ url: string; agent: string | null }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      asked.push({ url, agent: new Headers(init.headers).get('user-agent') });
      const year = Number(new URL(url).searchParams.get('field_tdr_date_value'));
      return year === 2025 ? new Response('busy', { status: 503 }) : new Response(csv(year, 4.3), { status: 200 });
    });
    const saved: string[] = []; const log: string[] = [];
    await expect(treasuryJob.run(context(saved, log), { from: '2024', to: '2026' })).rejects.toThrow('Treasury bill rates did not download for 2025 (HTTP 503).');
    expect(asked.map((a) => a.url)).toEqual([treasuryUrl(2024), treasuryUrl(2025), treasuryUrl(2026)]);
    // the Treasury is told the program's name and version, and nothing about the person
    for (const a of asked) expect(a.agent).toMatch(/^[a-z-]+\/\d+\.\d+\.\d+/);
    expect(saved).toEqual([treasuryUrl(2024), treasuryUrl(2026)]);
    expect(log).toEqual(['treasury 2024: 2 days', 'treasury 2025: HTTP 503', 'treasury 2026: 2 days']);
    expect(await query(`SELECT rate_date::text AS d, bill_13w::float AS r FROM tbill_rates ORDER BY rate_date`)).toEqual([
      { d: '2024-01-02', r: 4.31 }, { d: '2024-01-03', r: 4.3 }, { d: '2026-01-02', r: 4.31 }, { d: '2026-01-03', r: 4.3 },
    ]);
  });

  it('in the first days of January the new year may have no page yet; later that is a failure', async () => {
    vi.stubGlobal('fetch', async (url: string) => { const year = Number(new URL(url).searchParams.get('field_tdr_date_value')); return year === 2027 ? new Response('none', { status: 404 }) : new Response(csv(year, 4.3), { status: 200 }); });
    const log: string[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T01:00:00Z') });
    expect(await treasuryJob.run(context([], log), { from: '2026', to: '2027' })).toEqual({ tbill_rates: 2 });
    expect(log).toContain('treasury 2027: no rates yet');
    vi.setSystemTime(new Date('2027-01-12T01:00:00Z'));
    await expect(treasuryJob.run(context([], []), { from: '2026', to: '2027' })).rejects.toThrow('2027 (HTTP 404)');
    await query('DELETE FROM tbill_rates WHERE rate_date >= \'2026-01-01\'');
    vi.useRealTimers();
  });

  it('an answer without any rate counts as not downloaded', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>Maintenance</html>', { status: 200 }));
    await expect(treasuryJob.run(context([], []), { from: '2024', to: '2024' })).rejects.toThrow('Treasury bill rates did not download for 2024 (no rates in the answer).');
  });

  it('a second run fills the year that was missing and takes a changed rate, with no day twice', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response(csv(Number(new URL(url).searchParams.get('field_tdr_date_value')), 4.5), { status: 200 }));
    expect(await treasuryJob.run(context([], []), { from: '2024', to: '2026' })).toEqual({ tbill_rates: 6 });
    expect(await query(`SELECT rate_date::text AS d, bill_13w::float AS r, bill_4w::float AS four, bill_26w AS half FROM tbill_rates ORDER BY rate_date`)).toEqual([
      { d: '2024-01-02', r: 4.51, four: 4.18, half: null }, { d: '2024-01-03', r: 4.5, four: 4.17, half: null },
      { d: '2025-01-02', r: 4.51, four: 4.18, half: null }, { d: '2025-01-03', r: 4.5, four: 4.17, half: null },
      { d: '2026-01-02', r: 4.51, four: 4.18, half: null }, { d: '2026-01-03', r: 4.5, four: 4.17, half: null },
    ]);
  });
});
