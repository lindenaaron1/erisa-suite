import { expect, it } from 'vitest';
import { fitColumns } from '../src/lib/fit';

const sum = (w: Record<string, number>): number => Object.values(w).reduce((a, b) => a + b, 0);

it('fills the room exactly, and only columns without a width grow', () => {
  const { widths } = fitColumns([{ id: 'a', width: 80 }, { id: 'b', minWidth: 200 }, { id: 'c', minWidth: 100 }], 1001);
  expect(widths.a).toBe(80);
  expect(widths.b).toBeGreaterThan(widths.c!);
  expect(sum(widths)).toBe(1001);
});
it('lets all columns grow when each has a width', () => {
  const { widths } = fitColumns([{ id: 'a', width: 100 }, { id: 'b', width: 100 }], 300);
  expect(widths).toEqual({ a: 150, b: 150 });
});
it('leaves out the least important columns first', () => {
  const cols = [{ id: 'a', width: 200 }, { id: 'b', width: 200, drop: 1 }, { id: 'c', width: 200, drop: 2 }];
  expect(fitColumns(cols, 600).columns.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  expect(fitColumns(cols, 599).columns.map((c) => c.id)).toEqual(['a', 'b']);
  expect(fitColumns(cols, 100).columns.map((c) => c.id)).toEqual(['a']);
});
it('never makes a column narrower than it needs', () => {
  expect(fitColumns([{ id: 'a', width: 200 }, { id: 'b' }], 50).widths).toEqual({ a: 200, b: 100 });
});
