import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/db/pool.js', () => ({
  query: vi.fn(async (sql: string) => {
    sqls.push(sql);
    if (/FROM fund_scores GROUP BY as_of/.test(sql)) return [{ as_of: '2026-10-01', n: 10 }];
    if (/WITH rk AS/.test(sql)) return funds.map((f) => ({ ...f }));
    return [];
  }),
  // the first page's row (the Tiingo plan): none saved
  one: vi.fn(async () => null),
}));
vi.mock('../src/scoring/score-job.js', async (orig) => ({
  ...(await orig<typeof import('../src/scoring/score-job.js')>()),
  defaultAsOfMonth: vi.fn(async () => '2026-10-01'),
}));
const sqls: string[] = [];
let funds: object[] = [];

import { runUniverse, forgetUniverseCache, keptListCount, WARM_LISTS } from '../src/universe/universe.js';
import { parseFilters } from '../src/engine/universe-filters.js';

const deps = { db: {} } as never;
const lists = () => sqls.filter((s) => /WITH rk AS/.test(s)).length;
const ask = (f: Record<string, string>, warm = false) => runUniverse(deps, parseFilters(f), 'score', 'asc', 50, 60_000, null, 0, true, warm);

describe('the kept Universe lists', () => {
  beforeEach(() => { forgetUniverseCache(); sqls.length = 0; funds = []; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-18T12:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  it('a warmed list is handed out whatever its age; the warmer itself always works it out again', async () => {
    await ask({ text: 'warm' }, true);
    expect(lists()).toBe(1);
    vi.setSystemTime(new Date('2026-12-18T14:00:00Z'));
    await ask({ text: 'warm' });
    expect(lists()).toBe(1);
    await ask({ text: 'warm' }, true);
    expect(lists()).toBe(2);
  });

  it('only the newest WARM_LISTS warmed lists are kept (a month gone by does not stay in memory)', async () => {
    await ask({ text: 'warm' }, true);
    await ask({}, true);
    await ask({ text: 'a' }, true);
    expect(keptListCount().warm).toBe(WARM_LISTS);
    const before = lists();
    await ask({ text: 'warm' });
    expect(lists()).toBe(before + 1);
  });

  it('other lists: ten minutes, at most three, and never pushed out by the warmed ones', async () => {
    await ask({ text: 'warm' }, true);
    await ask({}, true);
    for (const text of ['a', 'b', 'c', 'd']) await ask({ text });
    expect(keptListCount()).toEqual({ lists: 3, warm: 2 });
    const n = lists();
    await ask({ text: 'd' });
    expect(lists()).toBe(n);
    vi.setSystemTime(new Date('2026-12-18T12:11:00Z'));
    await ask({ text: 'd' });
    expect(lists()).toBe(n + 1);
  });

  it('another sort puts the kept list in order, without working it out again', async () => {
    const fund = (class_id: string, score: number | null, net_expense_ratio: number): object => ({ class_id, name: `Made-up ${class_id}`, score, net_expense_ratio, scored: score !== null });
    funds = [fund('A', 20, 0.3), fund('B', null, 0.1), fund('C', 10, 0.2)];
    const order = async (sort: 'score' | 'net_expense_ratio', dir: 'asc' | 'desc', offset = 0) => {
      const r = await runUniverse(deps, parseFilters({}), sort, dir, 2, 60_000, null, offset, true);
      return [r.rows.map((x) => x.class_id).join(''), r.sort.key, r.sort.dir, r.total];
    };
    expect(await order('score', 'asc')).toEqual(['CA', 'score', 'asc', 3]);
    expect(await order('net_expense_ratio', 'asc')).toEqual(['BC', 'net_expense_ratio', 'asc', 3]);
    expect(await order('net_expense_ratio', 'asc', 2)).toEqual(['A', 'net_expense_ratio', 'asc', 3]);
    expect(await order('net_expense_ratio', 'desc')).toEqual(['AC', 'net_expense_ratio', 'desc', 3]);
    expect(await order('score', 'asc', 2)).toEqual(['B', 'score', 'asc', 3]);
    expect(lists()).toBe(1);
  });

  it('a save drops every kept list, the warmed ones too', async () => {
    await ask({ text: 'warm' }, true);
    await ask({ text: 'a' });
    forgetUniverseCache();
    expect(keptListCount()).toEqual({ lists: 0, warm: 0 });
  });
});

