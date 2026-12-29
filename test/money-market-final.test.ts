// The money market group's scores of a month while its filings arrive, and their end: a month scored after its filing
// window is final.
import { describe, expect, it } from 'vitest';
import { moneyMarketRescored } from '../src/scoring/money-market.js';

describe('scoring the money market group again for a month', () => {
  const base = { windowEnd: '2026-12-14', universeScored: true, scoredAfterWindow: false };
  it('inside the filing window: whenever filings arrived since the last scoring', () => {
    expect(moneyMarketRescored({ ...base, today: '2026-12-03', newFilings: 9 })).toBe(true);
    expect(moneyMarketRescored({ ...base, today: '2026-12-08', newFilings: 0 })).toBe(false);
    // the last day of the window
    expect(moneyMarketRescored({ ...base, today: '2026-12-14', newFilings: 3 })).toBe(true);
    // the rest of the universe need not be scored yet
    expect(moneyMarketRescored({ ...base, today: '2026-12-03', newFilings: 9, universeScored: false })).toBe(true);
  });
  it('after the window: once more for the filings not yet scored, and only with the rest of the universe scored', () => {
    expect(moneyMarketRescored({ ...base, today: '2026-12-15', newFilings: 4 })).toBe(true);
    expect(moneyMarketRescored({ ...base, today: '2026-12-15', newFilings: 0 })).toBe(false);
    // never a month with the money market group alone
    expect(moneyMarketRescored({ ...base, today: '2026-12-15', newFilings: 4, universeScored: false })).toBe(false);
  });
  it('a month scored after its window is final: late filings change nothing', () => {
    expect(moneyMarketRescored({ ...base, today: '2026-12-15', newFilings: 4, scoredAfterWindow: true })).toBe(false);
    expect(moneyMarketRescored({ ...base, today: '2027-01-20', newFilings: 250, scoredAfterWindow: true })).toBe(false);
    // inside the window an earlier scoring cannot have been after it
    expect(moneyMarketRescored({ ...base, today: '2026-12-10', newFilings: 4, scoredAfterWindow: false })).toBe(true);
  });
});
