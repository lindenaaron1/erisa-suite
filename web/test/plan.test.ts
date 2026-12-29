import { describe, expect, it } from 'vitest';
import { byNeed, countResults, datesProblem, earlierWords, inPlanOn, placeWords, planChanges, planDay, planWhen, removeWords, whyWords } from '../src/lib/plan';
import type { ScreenRow } from '../src/lib/types';

const row = (name: string, result: ScreenRow['result'], score: number | null): ScreenRow => ({ name, result, score }) as ScreenRow;

it('counts the first day, and not the day the fund left', () => {
  const f = { from: '2024-01-01', to: '2026-06-30' };
  expect(['2023-12-31', '2024-01-01', '2026-06-29', '2026-06-30'].map((d) => inPlanOn(f, d))).toEqual([false, true, true, false]);
  expect(['2023-12-31', '2026-06-29', '2026-06-30'].map((d) => planWhen(f, d))).toEqual(['later', 'now', 'past']);
  expect(planWhen({ from: null, to: null }, '2026-01-01')).toBe('now');
});
it('takes today from the server, which decides who is in the screen', () => {
  // evening in Denver, already the next day on a server that counts in UTC: a fund that leaves "tomorrow" has left
  const browser = () => '2026-06-29';
  const f = { from: '2024-01-01', to: '2026-06-30' };
  expect(planWhen(f, planDay({ today: '2026-06-30' }, browser))).toBe('past');
  expect(planWhen(f, planDay(null, browser))).toBe('now');
  expect(planDay({}, browser)).toBe('2026-06-29');
});
it('refuses to leave before the first day', () => {
  expect(datesProblem('2026-01-02', '2026-01-01')).toContain('before');
  expect(datesProblem('2026-01-01', '2026-01-01')).toBeNull();
  expect(datesProblem(null, '2026-01-01')).toBeNull();
});
it('says what removing a fund erases, and lets one with written decisions only leave', () => {
  expect(removeWords({ decisions: 0, to: null }, '2026-01-01')).toMatchObject({ erase: true, label: 'Remove', text: expect.stringContaining('its entries on the watch list') });
  expect(removeWords({ decisions: 2, to: null }, '2026-01-01')).toMatchObject({ erase: false, label: 'Set the day it left', text: expect.stringContaining('You wrote 2 decisions and notes') });
  expect(removeWords({ decisions: 1, to: '2025-12-31' }, '2026-01-01')).toMatchObject({ erase: false, label: 'Change its dates', text: expect.stringContaining('no longer in your plan') });
});
it('writes the times a fund was in the plan before', () => {
  expect(earlierWords({ earlier: [] })).toBe('');
  expect(earlierWords({ earlier: [{ from: null, to: '2014-03-31' }, { from: '2015-01-02', to: '2020-03-31' }] })).toBe('until Mar 31, 2014; Jan 2, 2015 to Mar 31, 2020');
});
describe('results', () => {
  const rows = [row('C', 'pass', 10), row('A', 'none', null), row('B', 'fail', 70), row('D', 'fail', 90), row('E', 'look', 60)];
  it('counts them', () => expect(countResults(rows)).toEqual({ pass: 1, look: 1, fail: 2, none: 1 }));
  it('puts first what needs attention, and leaves the given order alone', () => {
    expect(byNeed(rows).map((r) => r.name)).toEqual(['D', 'B', 'E', 'A', 'C']);
    expect(rows[0]!.name).toBe('C');
  });
  it('says passed only of a fund that passes', () => {
    expect(whyWords({ result: 'pass', reasons: [], note: null })).toBe('Passed every test.');
    expect(whyWords({ result: 'pass', reasons: [], note: 'The limit does not count.' })).toBe('Passed. The limit does not count.');
    expect(whyWords({ result: 'look', reasons: [] })).toBe('');
    expect(whyWords({ result: 'fail', reasons: ['Too expensive.', 'Too young.'] })).toBe('Too expensive. Too young.');
  });
  it('sorts a fund without a name', () => expect(byNeed([{ ...row('B', 'pass', 1), name: null, ticker: 'QQ' } as ScreenRow, row('A', 'pass', 1)]).map((r) => r.name)).toEqual(['A', null]));
  it('writes the place', () => expect([placeWords({ rank: 12, peers: 1240 }), placeWords({ rank: null, peers: 5 }), placeWords({ rank: 1, peers: 1973, sharing: 438 }), placeWords({ rank: 2, peers: 9, sharing: 1 })]).toEqual(['12 of 1,240', '—', '1 of 1,973 (shared by 438)', '2 of 9']));
});
it('sends only what was changed, so that an older window puts nothing back', () => {
  const plan = { name: 'Our plan', notes: 'Old notes' };
  expect(planChanges(plan, 'Our plan ', 'Old notes')).toEqual({});
  expect(planChanges(plan, 'New name', 'Old notes')).toEqual({ name: 'New name' });
  expect(planChanges(plan, 'Our plan', ' ')).toEqual({ notes: null });
  expect(planChanges({ name: 'Our plan', notes: null }, 'Our plan', 'First note')).toEqual({ notes: 'First note' });
});
