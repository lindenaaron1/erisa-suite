import { POPULAR_INDEX_FLAG, POPULAR_INDEX_LABEL, defaultTerms, popularIndexExempt, scoreReviewOf, screenActive, screenFund, termsLabel, type ScreeningTerms } from '../src/engine/screen.js';
import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { screenIndex, screeningFor, type ScreenInput } from '../src/engine/screen.js';
import { popularIndexOf } from '../src/lists/popular-index.js';

const s = defaultSettings().screening;
const BOND = { key: 'us_aggregate_bond', label: 'U.S. aggregate bond' };
const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
  classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 60, rank5y: 60, expensePercentile: 5, indexShortfallPerYear: -0.03, indexShortfallSource: 'ncen3', trackingError3y: 0.24, score: 57, hasDistributionFee: false, isLowestCostClass: true, popularIndex: BOND, ...o,
});

describe('which funds are popular index funds', () => {
  it('is read from the fund\'s name, by the same rules as the Popular Index Funds list', () => {
    expect(popularIndexOf('Fidelity U.S. Bond Index Fund')).not.toBeNull();
    expect(popularIndexOf('Fidelity 500 Index Fund')).not.toBeNull();
    expect(popularIndexOf('VANGUARD EMERGING MARKETS STOCK INDEX FUND')).not.toBeNull();
    expect(popularIndexOf('Fidelity Short-Term Bond Index Fund')).not.toBeNull();
    expect(popularIndexOf('Some Equal Weight Sector Fund')).toBeNull();
    expect(popularIndexOf(null)).toBeNull();
  });
});

describe('the popular index exception', () => {





  it('has no effect under the trigger set without a score test', () => {
    const r = screenIndex(base(), screeningFor(s, { triggerSet: 'no_score_limit', scoreLimit: null, indexScoreTreatment: 'review', popularIndexException: true }));
    expect(r.tests.some((t) => t.key === 'score')).toBe(false);
  });
});

const on: ScreeningTerms = { triggerSet: 'score_limit', scoreLimit: 25, indexScoreTreatment: 'review', popularIndexException: true };
const off: ScreeningTerms = { ...on, popularIndexException: false };
const score = (r: { tests: Array<{ key: string }> }) => r.tests.find((t) => t.key === 'score') as unknown as { pass: boolean; informational?: boolean; exempt?: boolean; review?: boolean; value: number | null; note: string };

describe("the popular index exception", () => {
  it('is on by default', () => {
    expect(s.popularIndexException).toBe(true);
    expect(defaultTerms(s).popularIndexException).toBe(true);
    expect(defaultTerms({ ...s, popularIndexException: false }).popularIndexException).toBe(false);
    expect(termsLabel(on)).toContain('popular index funds exempt');
    expect(termsLabel(off)).toContain('no exception for popular index funds');
  });
  it('lifts the limit for a popular index fund that passes its tracking and expense tests, and shows the score for information with the label', () => {
    const r = screenIndex(base(), screeningFor(s, on));
    expect(r.passed).toBe(true);
    const t = score(r);
    expect(t).toMatchObject({ pass: true, informational: true, exempt: true, value: 57 });
    expect(t.review).toBeUndefined();
    expect(POPULAR_INDEX_LABEL).toBe('score limit does not apply: popular index fund');
    expect(t.note).toBe('Score 57; score limit does not apply: popular index fund (it tracks the U.S. aggregate bond index and passes its index tracking and expense tests)');
    expect(r.flags.filter((f) => f.startsWith(POPULAR_INDEX_FLAG))).toHaveLength(1);
    expect(scoreReviewOf(r.tests)).toBeNull();
    expect(screenIndex(base(), screeningFor(s, { ...on, indexScoreTreatment: 'fail' })).passed).toBe(true);
    expect(score(screenFund(base(), s)).exempt).toBe(true);
    expect(screenFund(base(), s).passed).toBe(true);
  });
  it('does not apply when the fund fails its return test, its tracking error or its expense test: the limit then works as without the rule', () => {
    const sr = screeningFor(s, on);
    const behind = screenIndex(base({ indexShortfallPerYear: -0.47, score: 53 }), sr);
    expect(behind.passed).toBe(false);
    expect(score(behind).exempt).toBeUndefined();
    expect(score(behind).review).toBe(true);
    expect(scoreReviewOf(behind.tests)).toEqual({ score: 53, limit: 25 });
    expect(score(screenIndex(base({ trackingError3y: 4.5 }), sr)).exempt).toBeUndefined();
    expect(score(screenIndex(base({ expensePercentile: 60 }), sr)).exempt).toBeUndefined();
    expect(score(screenIndex(base({ indexShortfallPerYear: null }), sr)).exempt).toBeUndefined();
    expect(screenFund(base({ indexShortfallPerYear: -0.47 }), s).passed).toBe(false);
    expect(screenFund(base({ indexShortfallPerYear: -0.47 }), s).tests.filter((t) => !t.pass && !t.informational).map((t) => t.key)).toEqual(['shortfall', 'score']);
  });
  it('applies where no independent fund exists, on the return test alone, and in the universe screen on the expense test alone', () => {
    const noProxy = screenIndex(base({ trackingError3y: null, ncenTrackingStddev: 13.1, ncenPeriodEnd: '2025-10-31' }), screeningFor(s, on));
    expect(score(noProxy).exempt).toBe(true);
    const universe = screenFund(base({ indexTestsNotRun: true, indexShortfallPerYear: null, trackingError3y: null }), s);
    expect(score(universe).exempt).toBe(true);
    expect(score(universe).note).toContain('index tracking is measured when the fund is added or held');
    expect(score(screenIndex(base({ indexProxyMissing: true, indexShortfallPerYear: null, trackingError3y: null, rank3y: 30, rank5y: 30 }), screeningFor(s, on))).exempt).toBeUndefined();
  });
  it('applies only to index funds on a popular index, and not at all when the plan switches it off', () => {
    expect(score(screenIndex(base({ popularIndex: null }), screeningFor(s, on))).exempt).toBeUndefined();
    expect(score(screenIndex(base({ popularIndex: null }), screeningFor(s, on))).review).toBe(true);
    expect(screenActive(base({ fundType: 'active', rank3y: 30, rank5y: 30 }), screeningFor(s, on)).passed).toBe(false);
    const r = screenIndex(base(), screeningFor(s, off));
    expect(score(r).exempt).toBeUndefined();
    expect(score(r).review).toBe(true);
    expect(screenIndex(base(), screeningFor(s, { ...off, indexScoreTreatment: 'fail' })).passed).toBe(false);
    expect(popularIndexExempt(base(), [{ key: 'expense', label: '', pass: true, value: 5, limit: 50, note: '' }, { key: 'shortfall', label: '', pass: true, value: -0.03, limit: -0.35, note: '' }, { key: 'tracking', label: '', pass: true, value: 0.2, limit: 4, note: '' }], { ...s, popularIndexException: false })).toBe(false);
  });
});
