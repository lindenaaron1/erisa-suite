import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../src/config/settings.js';
import { doubtfulReturns } from '../src/data/doubtful-returns.js';
import { scoreGroup, type ScoreInput } from '../src/engine/score.js';

const month = (i: number): string => `${2023 + Math.floor((i + 5) / 12)}-${String(((i + 5) % 12) + 1).padStart(2, '0')}-01`;
/** 36 months, June 2023 to May 2026, of 1% each unless told otherwise. */
const series = (ret: (i: number) => number = () => 0.01) => Array.from({ length: 36 }, (_, i) => ({ month: month(i), ret: ret(i), source: 'nport' }));
const YEAR = 1.01 ** 12 - 1;

describe('returns that can\'t be right', () => {
  it('a year that comes to what the fund published, or near it, and a fund without published years', () => {
    expect(doubtfulReturns(series(), new Map())).toBeNull();
    expect(doubtfulReturns(series(), new Map([[2024, [YEAR + 0.015]], [2025, [YEAR]]]))).toBeNull();
    // the years at both ends are not whole
    expect(doubtfulReturns(series(), new Map([[2023, [-0.3]], [2026, [0.5]]]))).toBeNull();
  });
  it('a year far from the published one gets a reason that names both figures', () => {
    expect(doubtfulReturns(series(), new Map([[2024, [YEAR]], [2025, [0.0459]]]))).toBe('The monthly returns this fund filed for 2025 come to 12.7%, but it published 4.6% for that year. One of the two is wrong, so it gets no score');
  });
  it('a published figure that is wrong itself says nothing: another year\'s, without its minus sign, or a hundred times too large', () => {
    const rising = series((i) => (i < 19 ? 0.01 : 0.03));
    expect(doubtfulReturns(rising, new Map([[2024, [1.03 ** 12 - 1]]]))).toContain('for 2024');
    expect(doubtfulReturns(rising, new Map([[2023, [YEAR]], [2024, [1.03 ** 12 - 1]]]))).toBeNull();
    expect(doubtfulReturns(series((i) => (i < 19 ? -0.01 : 0.01)), new Map([[2024, [1 - 0.99 ** 12]], [2025, [YEAR]]]))).toBeNull();
    expect(doubtfulReturns(series(), new Map([[2025, [100 * YEAR]]]))).toBeNull();
  });
  it('in a very good year the difference is measured against the year\'s end value', () => {
    const triple = series((i) => (i >= 19 && i < 31 ? 0.09 : 0.01));
    const year = 1.09 ** 12 - 1;
    expect(doubtfulReturns(triple, new Map([[2025, [year + 0.035]]]))).toBeNull();
    expect(doubtfulReturns(triple, new Map([[2025, [year + 0.2]]]))).toContain('One of the two is wrong');
  });
  it('a loss of more than everything', () => {
    expect(doubtfulReturns(series((i) => (i === 7 ? -13.29 : 0.01)), new Map([[2024, [0.1]]]))).toBe("The fund filed a return of -1329.0% for January 2024. A fund can't lose more than everything, so it gets no score");
  });
  it('a month above 100%, or three years above 150% a year, needs a published year that confirms it', () => {
    const jump = series((i) => (i === 20 ? 6.07 : 0.01));
    expect(doubtfulReturns(jump, new Map())).toBe('The fund filed a return of 607.0% for February 2025, and no published yearly return confirms it, so it gets no score');
    expect(doubtfulReturns(jump, new Map([[2025, [7.07 * 1.01 ** 11 - 1]]]))).toBeNull();
    expect(doubtfulReturns(series(() => 0.1), new Map())).toContain('% a year over three years');
    // three times the market's return a day can more than double in a month
    const strong = series((i) => (i === 34 ? 1.64 : 0.01));
    expect(doubtfulReturns(strong, new Map())).toContain('164.0% for April 2026');
    expect(doubtfulReturns(strong, new Map(), true)).toBeNull();
    expect(doubtfulReturns(jump, new Map(), true)).toContain('607.0%');
    expect(doubtfulReturns(series(() => 0.1), new Map([[2025, [1.1 ** 12 - 1]]]))).toBeNull();
    expect(doubtfulReturns(series(() => 0.03), new Map())).toBeNull();
  });
});

describe('a class with such returns', () => {
  it('gets no score, says why, and leaves the ranks of the others as if it were not there', () => {
    const s = defaultSettings().scoring;
    const input = (id: string, k: number, more: Partial<ScoreInput> = {}): ScoreInput => ({ classId: id, seriesId: id, groupCode: 'US_LARGE_BLEND', isRegistered: true, historyMonths: 36, returns: Array.from({ length: 36 }, (_, i) => 0.01 + (i % 5) * 0.001 + k * 0.0002), benchmark: null, riskFree: Array(36).fill(0), netExpenseRatio: 0.005, netAssets: 1e9, managerTenureYears: 10, outsideAssetClassPct: 0, styleConsistent: true, ...more });
    const good = ['A', 'B', 'C', 'D', 'E'].map((id, i) => input(id, i));
    const all = scoreGroup([...good, input('X', 500, { doubtfulReturns: 'because' })], s);
    expect(all.find((r) => r.classId === 'X')).toMatchObject({ scored: false, unscoredReason: 'because', score: null });
    expect(all.filter((r) => r.classId !== 'X').map((r) => [r.score, r.criteria.map((c) => c.rank)])).toEqual(scoreGroup(good, s).map((r) => [r.score, r.criteria.map((c) => c.rank)]));
  });
});
