import { expect, it } from 'vitest';
import { groupRepeats, madeByProgram, notFound, runWords, splitPicks, tickerText } from '../src/lib/lists';
import type { BestPick, Decision } from '../src/lib/types';

it('tells an empty group from a group that is gone', () => {
  const picks = [{ class_id: 'a', change: 'same' }, { class_id: null, change: null }, { class_id: null, on_list: false, change: 'removed' }, { class_id: 'b', change: 'replaced' }] as unknown as BestPick[];
  const s = splitPicks(picks);
  expect([s.filled.length, s.empty.length, s.changed.length]).toEqual([2, 1, 2]);
});
it('splits the picks into filled, empty (of this rebuild\'s groups only) and changed, row by row', () => {
  const picks = [{ class_id: 'C1', change: 'kept', on_list: true }, { class_id: null, change: 'empty', on_list: true }, { class_id: null, change: 'removed', on_list: false }] as unknown as BestPick[];
  const s = splitPicks(picks);
  expect(s.filled).toEqual([picks[0]]);
  expect(s.empty).toEqual([picks[1]]);
  expect(s.changed).toEqual([picks[2]]);
  // a row that does not say whether its group is on the list counts as on it
  expect(splitPicks([{ class_id: null, change: 'empty' }] as unknown as BestPick[]).empty).toHaveLength(1);
});
it('knows the lists that are made again by themselves', () => expect(['best_funds', 'popular_index', 'committee', null].map(madeByProgram)).toEqual([true, true, false, false]));
it('names every typed ticker that was not found, also one the server skipped', () => {
  expect(notFound('zalix, QQQZZ\nNOFUND ZBUWX', { added: ['ZALIX'], already: ['ZBUWX'], unmatched: ['QQQZZ'] })).toEqual(['QQQZZ', 'NOFUND']);
  expect(notFound('Alder Creek Large 500 Index Fund (ZALIX) 0.13%', { added: ['ZALIX'], unmatched: [] })).toEqual([]);
  expect(notFound('', { unmatched: [] })).toEqual([]);
});
it('sends typed tickers in capitals, and a copied menu as it is', () => expect(['zalix zbuwx', 'Alder Creek Index Fund ZALIX'].map(tickerText)).toEqual(['ZALIX ZBUWX', 'Alder Creek Index Fund ZALIX']));
it('shows a repeated decision once', () => {
  const d = (note: string, decision = 'monitor') => ({ id: 1, created_at: '2026-01-01', decision, note, author: null, replacement_class_id: null }) as Decision;
  expect(groupRepeats([d('Keep watching it'), d('Keep watching it '), d('Keep watching it', 'retain')]).map((x) => x.times)).toEqual([2, 1]);
});
it('writes the counts of a job', () => {
  expect(runWords({ status: 'ok', row_counts: { newFilings: 1200, price_rows: 3 }, message: null })).toBe('new filings 1,200, price rows 3');
  expect(runWords({ status: 'partial', row_counts: { funds: 2 }, message: 'the limit was reached' })).toBe('Not complete: the limit was reached (funds 2)');
  expect(runWords({ status: 'failed', row_counts: null, message: 'No connection.' })).toBe('No connection.');
});
