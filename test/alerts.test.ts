import { describe, it, expect } from 'vitest';
import { classifyFilingText, priceChecks } from '../src/engine/alerts.js';
import { lastCompletedQuarterEnd, yearsBetween } from '../src/plans/screen-job.js';

describe('filing classification', () => {
  it('recognizes the five event types', () => {
    expect(classifyFilingText('Effective November 15, 2026, John Smith no longer serves as a portfolio manager of the Fund. Jane Doe has been appointed.', '497').event).toBe('manager change');
    expect(classifyFilingText('The Board approved a plan of reorganization under which the Fund will merge into the Acquiring Fund.', '497').event).toBe('merger');
    expect(classifyFilingText('The Board has determined to liquidate the Fund on or about December 31, 2026.', '497').event).toBe('liquidation');
    expect(classifyFilingText('The adviser has agreed to a new expense limitation that will reduce total annual fund operating expenses.', '497').event).toBe('fee change');
    expect(classifyFilingText('Effective January 1, 2027, the Fund will be renamed the Cedar Core Fund.', '497').event).toBe('name change');
    const other = classifyFilingText('The semi-annual report contains the schedule of investments.', 'N-CSR');
    expect(other.event).toBe('other');
    expect(other.confidence).toBeLessThan(0.5);
  });
});

describe('price checks', () => {
  const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  const mk = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ date: day(i), adjClose: f(i) }));
  const base = { trail1dPct: 1, trail1mPct: 2, trackingRiseThreshold: 0.5, staleDays: 3 };
  it('flags a one-day and a one-month shortfall against the benchmark', () => {
    const bench = mk(100, (i) => 100 + i * 0.1);
    const fund = mk(100, (i) => (i === 99 ? 100 + 98 * 0.1 - 4 : 100 + i * 0.1));
    const out = priceChecks({ ticker: 'X', fundPrices: fund, benchPrices: bench, asOf: day(99), ...base });
    expect(out.map((a) => a.kind)).toContain('price_trail_1d');
    expect(out.map((a) => a.kind)).toContain('price_trail_1m');
  });
  it('flags stale and missing prices', () => {
    expect(priceChecks({ ticker: 'X', fundPrices: mk(10, () => 100), benchPrices: mk(10, () => 100), asOf: day(20), ...base })[0]!.kind).toBe('price_stale');
    expect(priceChecks({ ticker: 'X', fundPrices: [], benchPrices: [], asOf: day(0), ...base })[0]!.kind).toBe('price_missing');
  });
  it('a benchmark whose newest price is a day behind never makes an alert of its own', () => {
    const fund = mk(100, (i) => (i === 99 ? 97 : 100 + i * 0.1));
    const quiet = priceChecks({ ticker: 'X', fundPrices: fund, benchPrices: fund.slice(0, 99), asOf: day(99), ...base });
    expect(quiet).toEqual([]);
    // and a real shortfall is still seen, on the newest day both have
    const bench = mk(99, (i) => 100 + i * 0.1);
    const real = priceChecks({ ticker: 'X', fundPrices: mk(100, (i) => (i >= 98 ? 105 : 100 + i * 0.1)), benchPrices: bench, asOf: day(99), ...base });
    expect(real.map((a) => a.kind).slice(0, 2)).toEqual(['price_trail_1d', 'price_trail_1m']);
    expect(real[0]!.detail).toContain(day(98));
  });
  it('a benchmark without a price for the day before: no one-day comparison over two days', () => {
    const fund = mk(100, (i) => (i === 99 ? 105 : 100 + i * 0.1));
    const bench = mk(100, (i) => 100 + i * 0.1).filter((p) => p.date !== day(98));
    expect(priceChecks({ ticker: 'X', fundPrices: fund, benchPrices: bench, asOf: day(99), ...base }).map((a) => a.kind)).not.toContain('price_trail_1d');
  });
  it('a month is measured between two days that both have: a day the fund has no price for makes no alert', () => {
    // the benchmark dips on the very day a month ago, for which the fund has no price
    const month = 99 - 30;
    const bench = mk(100, (i) => (i === month ? 90 : 100));
    const fund = mk(100, () => 100).filter((p) => p.date !== day(month));
    expect(priceChecks({ ticker: 'X', fundPrices: fund, benchPrices: bench, asOf: day(99), ...base }).map((a) => a.kind)).not.toContain('price_trail_1m');
  });
  it('a benchmark that stopped, or none: no comparison', () => {
    const fund = mk(100, (i) => (i > 60 ? 50 : 100));
    expect(priceChecks({ ticker: 'X', fundPrices: fund, benchPrices: mk(62, () => 100), asOf: day(99), ...base })).toEqual([]);
    expect(priceChecks({ ticker: 'X', fundPrices: fund, benchPrices: [], asOf: day(99), ...base })).toEqual([]);
  });
  it('counts the age of a price in business days: a long weekend is no alert', () => {
    const until = (last: string) => [{ date: '2026-12-01', adjClose: 100 }, { date: last, adjClose: 100 }];
    const stale = (last: string, asOf: string) => priceChecks({ ticker: 'X', fundPrices: until(last), benchPrices: [], asOf, ...base }).map((a) => a.title);
    expect(stale('2026-12-24', '2026-12-28')).toEqual([]);           // Thursday, Christmas, weekend, Monday
    expect(stale('2026-12-24', '2026-12-30')).toEqual([]);
    expect(stale('2026-12-24', '2026-12-31')).toEqual(['X: price is 4 business days old']);
    expect(stale('2026-12-31', '2027-01-04')).toEqual([]);
  });
  it('a tracking error that rises by more than the line is told, one below it is not', () => {
    const bench = mk(100, (i) => 100 + i * 0.1);
    const shaky = (size: number) => mk(100, (i) => (100 + i * 0.1) * (1 + (i >= 80 ? (i % 2 ? size : -size) : 0)));
    const kinds = (size: number) => priceChecks({ ticker: 'X', fundPrices: shaky(size), benchPrices: bench, asOf: day(99), ...base, trail1dPct: 50, trail1mPct: 50 }).map((a) => a.kind);
    expect(kinds(0.002)).toEqual(['tracking_error_rising']);
    expect(kinds(0.00005)).toEqual([]);
  });
  it('is quiet when the fund tracks its benchmark', () => {
    const bench = mk(100, (i) => 100 + i * 0.1);
    expect(priceChecks({ ticker: 'X', fundPrices: bench, benchPrices: bench, asOf: day(99), ...base })).toEqual([]);
  });
});

describe('quarter helpers', () => {
  it('finds the last completed quarter end and years between dates', () => {
    expect(lastCompletedQuarterEnd(new Date(Date.UTC(2026, 10, 7)))).toBe('2026-09-30');
    expect(lastCompletedQuarterEnd(new Date(Date.UTC(2026, 0, 15)))).toBe('2025-12-31');
    expect(lastCompletedQuarterEnd(new Date(Date.UTC(2026, 3, 1)))).toBe('2026-03-31');
    expect(yearsBetween('2023-09-30', '2026-09-30')).toBeCloseTo(3, 2);
    expect(yearsBetween(null, '2026-09-30')).toBeNull();
  });
});
