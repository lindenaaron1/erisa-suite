import { describe, expect, it } from 'vitest';
import { costly, criterionResult, scoreExempt, scoreStep, scoreWords, screenWord, testWord, trackingLimit } from '../src/lib/score';
import type { Test } from '../src/lib/types';

const t = (more: Partial<Test>): Test => ({ key: 'k', label: 'A test', pass: true, ...more }) as Test;

describe('Fund Score', () => {
  it('puts each score into its quarter, and 1 is the best', () => {
    expect([1, 25, 26, 50, 51, 75, 76, 100].map((s) => scoreStep(s)?.from)).toEqual([1, 1, 26, 26, 51, 51, 76, 76]);
    expect(scoreWords(12)).toBe('Fund Score 12, in the best quarter of its peer group');
    expect(scoreWords(99)).toContain('last quarter');
  });
  it('has words for no score', () => {
    expect(scoreStep(null)).toBeNull();
    expect(scoreStep(Number.NaN)).toBeNull();
    expect(scoreWords(undefined)).toBe('No Fund Score yet');
  });
  it('lists the points, most first', () => {
    expect(costly([{ points: 0 }, { points: 5 }, { points: 15 }]).map((c) => c.points)).toEqual([15, 5]);
    expect(costly(null)).toEqual([]);
  });
  it('names the result of a line', () => {
    expect(criterionResult({ pass: null, points: 0, borderline: false }).label).toBe('Not scored');
    expect(criterionResult({ pass: null, points: 5, borderline: false }).label).toBe('No data');
    expect(criterionResult({ pass: true, points: 0, borderline: false }).label).toBe('Good');
    expect(criterionResult({ pass: false, points: 10, borderline: false }).label).toBe('Weak spot');
    expect(criterionResult({ pass: false, points: 0, borderline: false }).label).toBe('Below the middle');
    expect(criterionResult({ pass: true, points: 0, borderline: true }).label).toBe('Close call');
  });
});

describe('a screen', () => {
  it('names each test', () => {
    expect([t({}), t({ pass: false }), t({ pass: false, dataMissing: true }), t({ informational: true }), t({ pass: false, review: true })].map(testWord)).toEqual(['pass', 'fail', 'nodata', 'info', 'look']);
  });
  it('tells missing data from a failure', () => {
    expect(screenWord(null, []).label).toBe('Not screened yet');
    expect(screenWord(true, [t({})]).label).toBe('Pass');
    expect(screenWord(true, [t({}), t({ review: true })]).label).toBe('Take a look');
    expect(screenWord(false, [t({ pass: false, dataMissing: true })]).label).toBe('Data missing');
    expect(screenWord(false, [t({ pass: false, dataMissing: true }), t({ pass: false })]).label).toBe('Fail');
    expect(screenWord(false, null).label).toBe('Fail');
  });
  it('says which tracking limit was used', () => {
    expect(trackingLimit([t({ key: 'shortfall', limit: -0.35, limitKind: 'U.S. stock and bond index funds' })])).toBe('0.35% a year (U.S. stock and bond index funds)');
    expect(trackingLimit([t({ key: 'score', limit: 50 })])).toBeNull();
    expect(scoreExempt([t({ key: 'score', exempt: true })])).toBe(true);
    expect(scoreExempt([t({ key: 'expense', exempt: true })])).toBe(false);
  });
});
