import { describe, it, expect } from 'vitest';

import { keptValue, KEPT_MS, scoringMonthOf } from '../src/universe/universe.js';

describe('a kept value: served at once while a fresh one is worked out, one at a time', () => {
  it('the first ask waits; later asks get the kept copy; an aged copy is handed back and refreshed behind it', async () => {
    let clock = 0;
    let n = 0;
    let release: () => void = () => undefined;
    const k = keptValue(() => new Promise<number>((r) => { n += 1; const v = n; release = () => r(v); }), () => clock);
    const a = k.get(); const b = k.get();
    release();
    expect([await a, await b]).toEqual([1, 1]);
    expect(n).toBe(1);
    clock = KEPT_MS + 1;
    expect(await k.get()).toBe(1);
    expect(n).toBe(2);
    release(); await Promise.resolve(); await Promise.resolve();
    expect(await k.get()).toBe(2);
  });

  it('fresh: worked out again now; a failure keeps the earlier copy and the next ask tries again', async () => {
    let fail = false; let n = 0;
    const k = keptValue(async () => { n += 1; if (fail) throw new Error('db'); return n; });
    expect(await k.get()).toBe(1);
    expect(await k.get({ fresh: true })).toBe(2);
    fail = true;
    await expect(k.get({ fresh: true })).rejects.toThrow('db');
    expect(await k.get()).toBe(2);
  });
});

describe('the scoring month, counted once', () => {
  it('the newest month whose scored count is at least the coverage share of the largest month', () => {
    const rows = [{ as_of: '2026-09-01', n: 1000 }, { as_of: '2026-10-01', n: 990 }, { as_of: '2026-11-01', n: 700 }];
    expect(scoringMonthOf(rows, 0.8)).toBe('2026-10-01');
    expect(scoringMonthOf(rows, 0.7)).toBe('2026-11-01');
    expect(scoringMonthOf([], 0.8)).toBeNull();
    expect(scoringMonthOf([{ as_of: '2026-11-01', n: 0 }], 0.8)).toBe('2026-11-01');
  });
  it('exact at the boundary, as the statement\'s numeric was (0.07 * 100 is 7.000000000000001)', () => {
    expect(scoringMonthOf([{ as_of: '2026-09-01', n: 100 }, { as_of: '2026-10-01', n: 7 }], 0.07)).toBe('2026-10-01');
    expect(scoringMonthOf([{ as_of: '2026-09-01', n: 100 }, { as_of: '2026-10-01', n: 80 }], 0.8)).toBe('2026-10-01');
    expect(scoringMonthOf([{ as_of: '2026-09-01', n: 100 }, { as_of: '2026-10-01', n: 79 }], 0.8)).toBe('2026-09-01');
  });
});

