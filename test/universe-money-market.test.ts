import { describe, it, expect } from 'vitest';
import { fullMonthOf, MONEY_MARKET_FULL_MONTH_SHARE } from '../src/scoring/money-market-month.js';

describe('the Best Funds money market pick and the Universe page read a full money market month', () => {
  const full = [{ m: '2026-09-01', n: 902 }, { m: '2026-10-01', n: 905 }];
  it('in the first days of a filing window, the early filers alone do not set the month', () => {
    expect(fullMonthOf([...full, { m: '2026-11-01', n: 9 }])).toBe('2026-10-01');
    expect(fullMonthOf([...full, { m: '2026-11-01', n: 723 }])).toBe('2026-10-01');
    expect(fullMonthOf([...full, { m: '2026-11-01', n: 724 }])).toBe('2026-11-01');
  });
  it('the order of the rows does not matter, and a group with no scores has no month', () => {
    expect(fullMonthOf([{ m: '2026-11-01', n: 900 }, { m: '2026-10-01', n: 905 }])).toBe('2026-11-01');
    expect(fullMonthOf([])).toBeNull();
    expect(MONEY_MARKET_FULL_MONTH_SHARE).toBe(0.8);
  });
});

