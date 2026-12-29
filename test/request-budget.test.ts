import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { priceTargets, vendorReturnsJob } from '../src/ingest/vendor-returns.js';
import { vendorUniverseJob } from '../src/ingest/vendor-universe.js';
import { BudgetReached, inPriceOrder, limitNote, nextMonth, RequestBudget, resumesWords, TIINGO_LIMITS } from '../src/vendors/budget.js';
import { partialOf, resumeAtOf } from '../src/jobs/types.js';
import { LOAD_STEPS } from '../src/load/steps.js';
import { BUNDLE_BY_NAME } from '../src/scheduler/bundles.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

describe('a job that stopped at a limit says when the program goes on', () => {
  const now = new Date('2026-12-27T20:10:00Z');
  it('later today: the time of day by the computer\'s clock, rounded up to five minutes', () => {
    expect(resumesWords(new Date('2026-12-27T20:47:12Z'), now, 'America/Chicago')).toBe('at about 2:50 PM');
    expect(resumesWords(new Date('2026-12-27T21:00:00Z'), now, 'America/Chicago')).toBe('at about 3:00 PM');
    expect(resumesWords(new Date('2026-12-27T20:47:12Z'), now, 'UTC')).toBe('at about 8:50 PM');
  });
  it('past midnight there: tomorrow; later than that: the day', () => {
    expect(resumesWords(new Date('2026-12-28T06:30:00Z'), now, 'America/Chicago')).toBe('tomorrow at about 12:30 AM');
    expect(resumesWords(new Date('2026-12-28T05:30:00Z'), now, 'America/Chicago')).toBe('at about 11:30 PM');
    expect(resumesWords(new Date('2027-01-01T06:00:00Z'), now, 'America/Chicago')).toBe('on January 1');
  });
  it('the whole sentence', () => {
    expect(limitNote(new BudgetReached('hour', new Date('2026-12-27T20:47:12Z')), 17, now, 'America/Chicago')).toBe('The Tiingo plan\'s limit for this hour is reached. 17 funds are left; the program goes on by itself at about 2:50 PM.');
    expect(limitNote(new BudgetReached('symbols', new Date('2027-01-01T06:00:00Z')), 3, now, 'America/Chicago')).toBe('The Tiingo plan\'s number of different symbols for this month is used up. 3 funds are left; the program goes on by itself on January 1.');
  });
});

describe('the prices of every fund', () => {
  it('are asked for only with the business plan', async () => {
    expect(LOAD_STEPS.find((x) => x.id === 'vendor-universe')!.needs).toBe('business');
    expect(BUNDLE_BY_NAME.monthly!.steps.find((x) => x.job === 'vendor-universe')!.needs).toBe('business');
    const asked: string[] = [];
    const ask = async (t: string) => { asked.push(t); return []; };
    const prices = { configured: () => true, dailyPrices: ask, monthlyPrices: ask };
    await expect(vendorUniverseJob.run(Object.assign(worldContext(), { prices, tiingoPlan: 'free' as const }), {})).rejects.toThrow("Tiingo's business plan");
    expect(asked).toEqual([]);
  });
});

describe('the limits of the two Tiingo plans', () => {
  it('stay a tenth under what Tiingo allows', () => {
    expect(TIINGO_LIMITS.free).toMatchObject({ perHour: 45, perDay: 900, symbolsPerMonth: 450 });
    expect(TIINGO_LIMITS.business).toMatchObject({ perHour: 9_000, perDay: 90_000, symbolsPerMonth: null });
  });
  it('asks for plan funds first, then what they are compared with, the watch list, opened funds, saved lists and benchmarks, each fund once', () => {
    const rows = [{ ticker: 'A', reason: 'benchmark' }, { ticker: 'B', reason: 'list' }, { ticker: 'C', reason: 'opened' }, { ticker: 'D', reason: 'watchlist' }, { ticker: 'E', reason: 'plan' }, { ticker: 'B', reason: 'plan' }, { ticker: 'F', reason: 'benchmark' }, { ticker: 'F', reason: 'plan-benchmark' }] as const;
    const order = inPriceOrder([...rows]).map((r) => r.ticker);
    expect(order.slice(0, 2).sort()).toEqual(['B', 'E']); // both are plan funds
    expect(order.slice(2)).toEqual(['F', 'D', 'C', 'A']);
  });
});

describe.skipIf(!hasDatabase())('counting requests', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let now = new Date();
  const slept: number[] = [];
  const budget = (limits: Partial<(typeof TIINGO_LIMITS)['free']> = {}) => new RequestBudget(getPool(), 'tiingo', { ...TIINGO_LIMITS.free, minIntervalMs: 0, ...limits }, { now: () => now, sleep: async (ms) => { slept.push(ms); now = new Date(now.getTime() + ms); } });
  const later = (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); };
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('DELETE FROM vendor_request_counts'); await query('DELETE FROM vendor_symbols'); now = new Date('2026-06-15T12:01:00Z'); slept.length = 0; });

  it('stops at the hourly limit, also after a restart, and goes on when the hour has passed', async () => {
    const b = budget();
    for (let i = 0; i < 45; i++) await b.take('CEDAA');
    const e = await budget().take('CEDAA').catch((x: unknown) => x) as BudgetReached;
    expect(e).toBeInstanceOf(BudgetReached);
    expect(e.limit).toBe('hour');
    expect(e.resumesAt.getTime() - now.getTime()).toBeGreaterThan(50 * 60_000);
    expect(await b.usage()).toEqual({ hour: 45, day: 45, symbols: 1 });
    now = e.resumesAt;
    await budget().take('CEDAA');
    expect((await b.usage()).day).toBe(46);
  });

  it('waits inside the job when a request fits again within ten minutes', async () => {
    const b = budget({ perHour: 1 });
    await b.take('CEDAA');
    later(58);
    await b.take('CEDAA');
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeLessThanOrEqual(10 * 60_000);
  });

  it('stops at the daily limit', async () => {
    const b = budget({ perDay: 3 });
    for (let i = 0; i < 3; i++) { await b.take('CEDAA'); later(90); }
    expect(await b.take('CEDAA').catch((e: BudgetReached) => e.limit)).toBe('day');
  });

  it('counts different symbols by calendar month: a known one still goes, a new one waits for the next month', async () => {
    const b = budget({ symbolsPerMonth: 2 });
    await b.take('cedaa'); await b.take('CEDAB'); await b.take('CEDAA');
    const e = await b.take('CEDAC').catch((x: unknown) => x) as BudgetReached;
    expect([e.limit, e.resumesAt.toISOString()]).toEqual(['symbols', '2026-07-01T00:00:00.000Z']);
    expect(nextMonth(new Date('2026-12-31T23:00:00Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    now = e.resumesAt;
    await b.take('CEDAC');
  });

  it('keeps the space Tiingo asks for between two requests', async () => {
    const b = budget({ minIntervalMs: 250 });
    await b.take('CEDAA'); await b.take('CEDAA');
    expect(slept).toEqual([250]);
  });

  it('loads prices in that order, never the whole universe, and stops at a limit with the time to go on', async () => {
    await query('DELETE FROM benchmarks');
    for (const [i, t] of ['PLANX', 'WATCX', 'OPENX', 'LISTX', 'OTHRX'].entries()) {
      await query(`INSERT INTO funds (series_id, name) VALUES ($1, $2)`, [`S80000001${i}`, `Made-up ${t}`]);
      await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, $2, $3)`, [`C80000001${i}`, `S80000001${i}`, t]);
    }
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type) VALUES ('C800000010', 'S800000010', 'active')`);
    await query(`INSERT INTO fund_watch (class_id, series_id, enabled) VALUES ('C800000011', 'S800000011', true)`);
    await query(`INSERT INTO opened_funds (class_id, opened_at) VALUES ('C800000012', now())`);
    const list = (await query<{ id: string }>(`INSERT INTO fund_lists (name) VALUES ('Made-up list') RETURNING id`))[0]!.id;
    await query(`INSERT INTO fund_list_items (list_id, class_id, series_id) VALUES ($1, 'C800000013', 'S800000013')`, [list]);
    expect((await priceTargets(getPool())).map((t) => t.ticker)).toEqual(['PLANX', 'WATCX', 'OPENX', 'LISTX']);

    // the ETF of the plan fund's index: a closed fund still carries its ticker, and the prices belong to the active one
    await query(`INSERT INTO funds (series_id, name, status) VALUES ('S800000020', 'Made-up closed ETF', 'inactive'), ('S800000021', 'Made-up ETF', 'active')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C800000020', 'S800000020', 'INDXX'), ('C800000021', 'S800000021', 'INDXX')`);
    await query(`UPDATE funds SET index_proxy_ticker = 'INDXX' WHERE series_id = 'S800000010'`);
    expect((await priceTargets(getPool())).filter((t) => t.ticker === 'INDXX').map((t) => t.class_id)).toEqual(['C800000021']);
    await query(`UPDATE funds SET index_proxy_ticker = NULL WHERE series_id = 'S800000010'`);

    const asked: string[] = [];
    const resumesAt = new Date(Date.now() + 3_600_000);
    let room = 2;
    const prices = { configured: () => true, dailyPrices: async (t: string) => {
      if (asked.length >= room) throw new BudgetReached('hour', resumesAt);
      asked.push(t);
      return [{ date: '2026-01-30', close: 10, adjClose: 10, volume: null }, { date: '2026-02-27', close: 11, adjClose: 11, volume: null }];
    } };
    const ctx = Object.assign(worldContext(), { prices });
    const first = await vendorReturnsJob.run(ctx, {});
    expect(asked).toEqual(['PLANX', 'WATCX']);
    expect(first).toMatchObject({ asked: 2, left_for_later: 2 });
    expect(partialOf(first!)).toMatch(/limit for this hour is reached.*2 funds are left; the program goes on by itself/);
    expect(resumeAtOf(first!)).toEqual(resumesAt);
    // and it says when: a time of day, or tomorrow's when the hour falls past midnight
    expect(partialOf(first!)).toMatch(/; the program goes on by itself (tomorrow )?at about \d{1,2}:\d\d [AP]M\.$/);
    // the next run asks only for what is left
    asked.length = 0; room = 10;
    await vendorReturnsJob.run(ctx, {});
    expect(asked).toEqual(['OPENX', 'LISTX']);
    expect(await query(`SELECT class_id, month::text, ret::float FROM class_monthly_returns WHERE source = 'tiingo' ORDER BY class_id LIMIT 1`)).toEqual([{ class_id: 'C800000010', month: '2026-02-01', ret: 0.1 }]);
  });

  it('keeps no month from before a class began: its ticker belonged to another fund then', async () => {
    await query('TRUNCATE funds, share_classes, class_monthly_returns, plan_funds, fund_watch, opened_funds, fund_list_items, vendor_loads CASCADE');
    await query(`INSERT INTO funds (series_id, name, inception_date) VALUES ('S800000020', 'Made-up new fund', '2026-02-10')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C800000020', 'S800000020', 'AGAIN')`);
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type) VALUES ('C800000020', 'S800000020', 'active')`);
    const bars = ['2025-11-28', '2025-12-31', '2026-01-30', '2026-02-27', '2026-03-31'].map((date, i) => ({ date, close: 10 + i, adjClose: 10 + i, volume: null }));
    const prices = { configured: () => true, dailyPrices: async () => bars, monthlyPrices: async () => bars };
    for (const job of [vendorReturnsJob, vendorUniverseJob]) {
      await query(`DELETE FROM class_monthly_returns`);
      await job.run(Object.assign(worldContext(), { prices, tiingoPlan: 'business' }), { force: 'true' });
      expect((await query<{ month: string }>('SELECT month::text FROM class_monthly_returns ORDER BY month')).map((r) => r.month), job.name).toEqual(['2026-02-01', '2026-03-01']);
      expect(await query(`SELECT first_return_month::text AS m FROM share_classes WHERE class_id = 'C800000020'`), job.name).toEqual([{ m: '2026-02-01' }]);
    }
  });
});
