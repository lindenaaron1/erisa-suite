import { describe, expect, it } from 'vitest';
import { NO_FILTERS, activeCount, compareLink, filterPairs, filterWords, filtersFrom, fromServer, hiddenCount, rangeWords, sortFrom, tickersIn, toServer } from '../src/lib/universe';

describe('filters', () => {
  it('sends percent as a fraction and millions as dollars, without rounding dust', () => {
    expect(toServer('expenseMax', '0.07')).toBe('0.0007');
    expect(toServer('expenseMax', '0.29')).toBe('0.0029');
    expect(toServer('assetsMin', '250')).toBe('250000000');
    expect(toServer('rank3yMax', '50')).toBe('50');
    expect(toServer('expenseMax', 'x')).toBe('x');
  });
  it('comes back as it was typed', () => {
    for (const [k, v] of [['expenseMax', '0.29'], ['assetsMax', '1.5'], ['expenseMin', '1.13'], ['scoreMax', '30']] as const) expect(fromServer(k, toServer(k, v))).toBe(v);
  });
  it('sends only what differs from no filter', () => {
    expect(filterPairs(NO_FILTERS)).toEqual([]);
    expect(filterPairs({ ...NO_FILTERS, text: '  bond ', expenseMax: '0.5' })).toEqual([['text', 'bond'], ['expenseMax', '0.005']]);
    expect(activeCount({ ...NO_FILTERS, text: 'bond', scoreMax: '30' }, ['text'])).toBe(1);
  });
  it('counts the filters that are out of sight', () => {
    expect(hiddenCount({ ...NO_FILTERS, text: 'bond', kind: 'etf' })).toBe(0);
    expect(hiddenCount({ ...NO_FILTERS, text: 'bond', scoreMax: '30', inPlan: 'true' })).toBe(2);
  });
  it('asks the server for the funds of the plan', () => {
    expect(filterPairs(filtersFrom([['inPlan', true]]))).toEqual([['inPlan', 'true']]);
    expect(filterPairs(filtersFrom([['inPlan', false], ['includeUnscored', true], ['kind', 'any']]))).toEqual([]);
  });
  it('says in words what is asked for, without codes', () => {
    const names = { group: (c: string) => ({ US_LARGE_BLEND: 'Large U.S. companies' })[c] ?? c, list: () => 'Funds to look at' };
    expect(filterWords(NO_FILTERS, names)).toEqual([]);
    expect(filterWords({ ...NO_FILTERS, inPlan: 'true', groups: 'US_LARGE_BLEND', listId: '3', expenseMax: '0.5', fee12b1: 'no' }, names)).toEqual(['in your plan', 'on the list "Funds to look at"', 'peer group Large U.S. companies', 'expense ratio to 0.5%', 'without a 12b-1 fee']);
  });
  it('ignores what it does not know', () => {
    const f = filtersFrom([['text', 'bond'], ['nonsense', '1'], ['scoreMax', null], ['expenseMax', 0.005]]);
    expect(f).toEqual({ ...NO_FILTERS, text: 'bond', expenseMax: '0.5' });
  });
});

it('sorts by the score unless the address names a known column', () => {
  expect(sortFrom('name', 'desc')).toEqual({ column: 'name', direction: 'desc' });
  expect(sortFrom('password', 'desc')).toEqual({ column: 'score', direction: 'asc' });
  expect(sortFrom(null, null)).toEqual({ column: 'score', direction: 'asc' });
});
it('says which rows are shown', () => {
  expect(rangeWords(0, 50, 0)).toBe('No funds');
  expect(rangeWords(50, 50, 1640)).toBe('51 to 100 of 1,640');
  expect(rangeWords(1600, 50, 1640)).toBe('1,601 to 1,640 of 1,640');
});
it('reads pasted tickers once each', () => {
  expect(tickersIn(' zalix, ZARUX;zalix\n\tzbeex ')).toEqual(['ZALIX', 'ZARUX', 'ZBEEX']);
  expect(tickersIn('  ')).toEqual([]);
});
it('compares at most five funds', () => {
  expect(compareLink(['a', 'b/c', 'd', 'e', 'f', 'g'])).toBe('/compare?classes=a,b%2Fc,d,e,f');
});
