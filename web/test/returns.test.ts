import { expect, it } from 'vitest';
import { byYear, growth, marksIn } from '../src/lib/returns';

const months = (year: number, n: number, ret: number, from = 1) => Array.from({ length: n }, (_, i) => ({ month: `${year}-${String(i + from).padStart(2, '0')}-01`, ret, source: null as string | null }));

it('gives a total only for a whole year, newest year first', () => {
  const years = byYear([...months(2024, 12, 0.01), ...months(2025, 11, 0.01)]);
  expect(years.map((y) => y.year)).toEqual(['2025', '2024']);
  expect(years[0]).toMatchObject({ total: null });
  expect(years[0]!.months[11]).toBeNull();
  expect(years[1]!.total).toBeCloseTo(1.01 ** 12 - 1, 10);
});
it('grows $10,000 over the last months without a gap', () => {
  const g = growth([...months(2024, 2, 0.5), ...months(2025, 2, 0.1, 3)].reverse());
  expect(g).toEqual({ categories: ['Mar 2025', 'Apr 2025'], values: [11000, 12100] });
  expect(growth([...months(2024, 12, 0), ...months(2025, 12, 0)], 6).categories[0]).toBe('Jul 2025');
  expect(growth(months(2024, 12, 0).concat(months(2025, 1, 0))).categories).toHaveLength(13);
  expect(growth([])).toEqual({ categories: [], values: [] });
});
it('explains only the marks that are there', () => {
  expect(marksIn([{ month: '2025-01-01', ret: 0, source: 'manual' }, { month: '2025-02-01', ret: 0, source: 'nport' }])).toEqual(['manual']);
});
