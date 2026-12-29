import { describe, expect, it } from 'vitest';
import { bucketOf, waitFor } from '../src/vendors/budget.js';
import { lastCompletedMonthEnd, monthlyReturnsFromBars } from '../src/ingest/vendor-universe.js';

describe('vendor request budget (pure parts)', () => {
  it('buckets times into five minutes', () => {
    expect(bucketOf(new Date('2026-11-08T15:47:12Z'))).toBe('2026-11-08T15:45:00.000Z');
    expect(bucketOf(new Date('2026-11-08T15:44:59Z'))).toBe('2026-11-08T15:40:00.000Z');
  });
  it('waits only when the trailing window is full, until the oldest bucket ages out', () => {
    const now = new Date('2026-11-08T16:00:00Z');
    const buckets = [{ bucket: '2026-11-08T15:05:00.000Z', n: 10_000 }, { bucket: '2026-11-08T15:40:00.000Z', n: 8_500 }];
    expect(waitFor(buckets, now, 3_600_000, 18_500)).toBeGreaterThan(0);
    expect(waitFor(buckets, now, 3_600_000, 20_000)).toBe(0);
    expect(waitFor([{ bucket: '2026-11-08T14:55:00.000Z', n: 50_000 }], now, 3_600_000, 18_500)).toBe(0);
  });
  it('does not count requests that were stored while the computer\'s clock was ahead', () => {
    expect(waitFor([{ bucket: '2027-11-08T15:55:00.000Z', n: 20_000 }], new Date('2026-11-08T16:00:00Z'), 3_600_000, 18_500)).toBe(0);
  });
});

describe('universe-wide vendor returns (pure parts)', () => {
  it('finds the last completed month end', () => {
    expect(lastCompletedMonthEnd('2026-11-08')).toBe('2026-10-31');
    expect(lastCompletedMonthEnd('2026-03-01')).toBe('2026-02-28');
    expect(lastCompletedMonthEnd('2026-01-15')).toBe('2025-12-31');
  });
  it('turns monthly bars into consecutive month-end returns and drops the unfinished month', () => {
    const bars = [
      { date: '2026-07-31', close: 100, adjClose: 100, volume: null },
      { date: '2026-08-31', close: 102, adjClose: 102, volume: null },
      { date: '2026-09-30', close: 101, adjClose: 101, volume: null },
      { date: '2026-10-30', close: 103, adjClose: 103.02, volume: null },
      { date: '2026-11-06', close: 104, adjClose: 104, volume: null },
    ];
    const r = monthlyReturnsFromBars(bars, '2026-10-31');
    expect(r.map((x) => x.month)).toEqual(['2026-08-01', '2026-09-01', '2026-10-01']);
    expect(r[0]!.ret).toBeCloseTo(0.02, 10);
    expect(r[2]!.ret).toBeCloseTo(103.02 / 101 - 1, 10);
  });
});

