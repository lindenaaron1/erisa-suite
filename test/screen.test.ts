import { describe, it, expect } from 'vitest';
import { NOT_EVALUATED_FLAG, defaultTerms, notEvaluatedTests, overall, scoreLimitOf, screenActive, screenIndex, screenCash, screenTargetDateVintage, screenTargetDateSeries, screeningFor, termsLabel, type ScreenInput } from '../src/engine/screen.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

const s = defaultSettings().screening;
const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
  classId: 'C1', fundType: 'active', yearsSinceInception: 10, rank3y: 30, rank5y: 40, expensePercentile: 20, indexShortfallPerYear: null, trackingError3y: null, score: 10, hasDistributionFee: false, isLowestCostClass: true, ...o,
});

describe('active fund tests', () => {
  it('passes at the edges: rank 50, expense percentile 50, exactly 3 years', () => {
    const r = screenActive(base({ rank3y: 50, rank5y: 50, expensePercentile: 50, yearsSinceInception: 3 }), s);
    expect(r.passed).toBe(true);
  });
  it('points out a 12b-1 fee only while the setting asks for it', () => {
    const flags = (on: boolean) => screenActive(base({ hasDistributionFee: true }), { ...s, flagDistributionFees: on }).flags;
    expect(flags(true)).toContain('Carries a 12b-1 or other distribution fee');
    expect(flags(false)).toEqual([]);
  });
  it('fails just past each edge', () => {
    expect(screenActive(base({ rank3y: 51 }), s).passed).toBe(false);
    expect(screenActive(base({ rank5y: 51 }), s).passed).toBe(false);
    expect(screenActive(base({ expensePercentile: 51 }), s).passed).toBe(false);
    expect(screenActive(base({ yearsSinceInception: 2.99 }), s).passed).toBe(false);
  });
  it('passes a fund that costs exactly the median of its group, whatever its percentile, and fails one that costs a little more', () => {
    const at = (expenseRatio: number) => screenActive(base({ expenseRatio, expensePeerMedian: 0.0069, expensePercentile: 51 }), s);
    expect(at(0.0069).passed).toBe(true);
    expect(at(0.0070).passed).toBe(false);
    expect(at(0.0070).tests.find((t) => t.key === 'expense')!.note).toContain('0.70% against a peer median of 0.69%');
  });
  it('judges a fund under 5 years on its 3-year record', () => {
    const r = screenActive(base({ yearsSinceInception: 4, rank5y: null, rank3y: 45 }), s);
    expect(r.passed).toBe(true);
    expect(r.tests.find((t) => t.key === 'rank5y')!.note).toContain('judged on the 3-year record');
    expect(screenActive(base({ yearsSinceInception: 4, rank5y: null, rank3y: 55 }), s).passed).toBe(false);
  });
  it('flags distribution fees and non-lowest-cost classes without failing', () => {
    const r = screenActive(base({ hasDistributionFee: true, isLowestCostClass: false }), s);
    expect(r.passed).toBe(true);
    expect(r.flags).toHaveLength(2);
  });
});

describe('index fund tests', () => {
  it('passes with a shortfall of exactly 0.35% and tracking error of exactly 4.0', () => {
    const r = screenIndex(base({ fundType: 'index', indexShortfallPerYear: -0.35, trackingError3y: 4.0, rank3y: 80 }), s);
    expect(r.passed).toBe(true);
    expect(r.tests.find((t) => t.key === 'rank3y')!.informational).toBe(true);
  });
  it('fails beyond the edges', () => {
    expect(screenIndex(base({ fundType: 'index', indexShortfallPerYear: -0.351, trackingError3y: 1 }), s).passed).toBe(false);
    expect(screenIndex(base({ fundType: 'index', indexShortfallPerYear: 0, trackingError3y: 4.01 }), s).passed).toBe(false);
  });
  it('treats blanks so: a missing return against the index passes, a missing tracking error fails', () => {
    const r = screenIndex(base({ fundType: 'index', indexShortfallPerYear: null, trackingError3y: null }), s);
    expect(r.tests.find((t) => t.key === 'shortfall')).toMatchObject({ pass: true });
    expect(r.tests.find((t) => t.key === 'tracking')).toMatchObject({ pass: false, dataMissing: true });
    expect(r.passed).toBe(false);
    expect(r.flags.some((f) => /benchmark mapping/.test(f))).toBe(true);
    expect(r.flags.some((f) => /^Not evaluated: 3-year tracking error of 4 percentage points or less\. The data is missing, so the test counts as failed/.test(f))).toBe(true);
    const n = screenIndex(base({ fundType: 'index', indexShortfallPerYear: null, trackingError3y: null, ncenTrackingStddev: 0.05, ncenPeriodEnd: '2025-12-31' }), s);
    expect(n.passed).toBe(true);
    expect(n.tests.find((t) => t.key === 'tracking')).toMatchObject({ pass: true, informational: true });
  });
});

describe('the score limit and the two trigger sets', () => {
  const noLimit = screeningFor(s, { triggerSet: 'no_score_limit', scoreLimit: null, indexScoreTreatment: 'fail', popularIndexException: true });
  it('defaults to the triggers with the score limit, 25', () => {
    expect(defaultTerms(s)).toEqual({ triggerSet: 'score_limit', scoreLimit: 25, indexScoreTreatment: 'review', popularIndexException: true });
    expect(scoreLimitOf(s)).toBe(25);
    expect(scoreLimitOf(noLimit)).toBeNull();
    expect(scoreLimitOf(screeningFor(s, { triggerSet: 'score_limit', scoreLimit: 30, indexScoreTreatment: 'fail', popularIndexException: true }))).toBe(30);
    expect(scoreLimitOf(screeningFor(s, { triggerSet: 'score_limit', scoreLimit: null, indexScoreTreatment: 'fail', popularIndexException: true }))).toBe(25);
    expect(defaultTerms({ ...s, defaultTriggerSet: 'no_score_limit' })).toMatchObject({ triggerSet: 'no_score_limit', scoreLimit: null });
    expect(termsLabel(defaultTerms(s))).toBe('Tests with a score limit (limit 25; an index fund above it, other than a leveraged or inverse investment, is reviewed, not failed; popular index funds exempt)');
    expect(termsLabel({ triggerSet: 'no_score_limit', scoreLimit: null, indexScoreTreatment: 'fail', popularIndexException: true })).toBe('Tests without a score limit');
  });
  it('adds the score as a test for active, index and money market funds: 25 passes, 26 fails by itself, a blank passes', () => {
    for (const [fn, o] of [[screenActive, {}], [screenIndex, { fundType: 'index', indexShortfallPerYear: 0, trackingError3y: 1 }], [screenCash, { fundType: 'cash' }]] as const) {
      const at = fn(base({ ...o, score: 25 } as Partial<ScreenInput>), s); const over = fn(base({ ...o, score: 26 } as Partial<ScreenInput>), s); const blank = fn(base({ ...o, score: null } as Partial<ScreenInput>), s);
      expect(at.passed).toBe(true);
      expect(over.passed).toBe(false);
      expect(over.tests.filter((t) => !t.pass && !t.informational).map((t) => t.key)).toEqual(['score']);
      expect(over.tests.find((t) => t.key === 'score')).toMatchObject({ label: 'Fund Score 25 or better', value: 26, limit: 25, note: 'Score 26, above the limit of 25' });
      expect(blank.passed).toBe(true);
      expect(blank.tests.find((t) => t.key === 'score')!.note).toBe('Unscored; passes by rule');
      expect(fn(base({ ...o, score: 90 } as Partial<ScreenInput>), noLimit).tests.some((t) => t.key === 'score')).toBe(false);
    }
  });
  it('does not fail an index fund in the universe screen, where tracking is not measured at all', () => {
    const r = screenIndex(base({ fundType: 'index', indexShortfallPerYear: null, trackingError3y: null, indexTestsNotRun: true }), s);
    expect(r.passed).toBe(true);
    expect(r.tests.filter((t) => t.key === 'shortfall' || t.key === 'tracking').map((t) => [t.pass, !!t.informational, t.note])).toEqual([[true, true, 'Not measured in this screen; measured when the fund is in your plan or on a list'], [true, true, 'Not measured in this screen; measured when the fund is in your plan or on a list']]);
    expect(r.flags.some((f) => f.startsWith(NOT_EVALUATED_FLAG))).toBe(false);
    expect(screenIndex(base({ fundType: 'index', indexTestsNotRun: true, expensePercentile: 80 }), s).passed).toBe(false);
    expect(screenIndex(base({ fundType: 'index', indexTestsNotRun: true, score: 40 }), s).passed).toBe(false);
    expect(screenIndex(base({ fundType: 'index', indexTestsNotRun: true, yearsSinceInception: 2 }), s).passed).toBe(false);
  });
  it('judges an index fund without an independent comparison on peer ranks, with the score test as well', () => {
    const r = screenIndex(base({ fundType: 'index', indexProxyMissing: true, score: 40 }), s);
    expect(r.tests.map((t) => t.key)).toEqual(['rank3y', 'rank5y', 'expense', 'history', 'score']);
    expect(r.passed).toBe(false);
  });
  it('judges a target-date vintage on fees and the score; the 3-year rank is shown for information', () => {
    const tdf = (o: Partial<ScreenInput>) => screenTargetDateVintage(base({ fundType: 'target_date', expensePercentile: 50, ...o }), s);
    expect(tdf({ rank3y: 90, score: 25 }).passed).toBe(true);
    expect(tdf({ rank3y: 10, score: 26 }).passed).toBe(false);
    expect(tdf({ rank3y: 10, score: 0, expensePercentile: 51 }).passed).toBe(false);
    expect(tdf({ rank3y: 90, score: null }).passed).toBe(true);
    expect(tdf({ rank3y: 90, score: 25 }).tests.map((t) => [t.key, !!t.informational])).toEqual([['expense', false], ['rank3y', true], ['score', false]]);
  });
  it('counts a blank as the triggers do, and keeps "not evaluated" as a flag', () => {
    const noRank = screenActive(base({ rank3y: null, rank5y: null }), s);
    expect(noRank.passed).toBe(false);
    expect(notEvaluatedTests(noRank.tests)).toEqual(['3-year return rank in the top half', '5-year return rank in the top half']);
    expect(noRank.flags.filter((f) => f.startsWith(NOT_EVALUATED_FLAG))).toHaveLength(1);
    expect(screenActive(base({ yearsSinceInception: null }), s).passed).toBe(false);
    expect(screenCash(base({ fundType: 'cash', expensePercentile: null }), s).passed).toBe(false);
    const merits = screenActive(base({ rank3y: 80 }), s);
    expect(merits.passed).toBe(false);
    expect(merits.flags.some((f) => f.startsWith(NOT_EVALUATED_FLAG))).toBe(false);
    expect(overall([{ key: 'a', label: 'A', pass: false, value: null, limit: null, note: '', dataMissing: true }])).toBe(false);
    expect(overall([{ key: 'a', label: 'A', pass: false, value: null, limit: null, note: '', informational: true }])).toBe(true);
  });
});

describe('money market and stable value tests', () => {
  it('applies expense, 3-year and 5-year ranks and history', () => {
    expect(screenCash(base({ fundType: 'cash', rank3y: 50, rank5y: 50, expensePercentile: 50, yearsSinceInception: 3 }), s).passed).toBe(true);
    expect(screenCash(base({ fundType: 'cash', rank3y: 51 }), s).passed).toBe(false);
    expect(screenCash(base({ fundType: 'cash', yearsSinceInception: 4, rank5y: null, rank3y: 10 }), s).passed).toBe(true);
  });
});

describe('target-date tests without the score limit', () => {
  const s1 = screeningFor(s, { triggerSet: 'no_score_limit', scoreLimit: null, indexScoreTreatment: 'fail', popularIndexException: true });
  it('requires the expense test and one of rank or score', () => {
    expect(screenTargetDateVintage(base({ fundType: 'target_date', expensePercentile: 50, rank3y: 60, score: 50 }), s1).passed).toBe(true);
    expect(screenTargetDateVintage(base({ fundType: 'target_date', expensePercentile: 50, rank3y: 50, score: 80 }), s1).passed).toBe(true);
    expect(screenTargetDateVintage(base({ fundType: 'target_date', expensePercentile: 50, rank3y: 60, score: 51 }), s1).passed).toBe(false);
    expect(screenTargetDateVintage(base({ fundType: 'target_date', expensePercentile: 51, rank3y: 10, score: 0 }), s1).passed).toBe(false);
  });
  it('a blank rank passes by rule (new vintage or not) and an unscored fund passes the score test by rule', () => {
    expect(screenTargetDateVintage(base({ fundType: 'target_date', yearsSinceInception: 1, rank3y: null, score: 90 }), s1).passed).toBe(true);
    expect(screenTargetDateVintage(base({ fundType: 'target_date', yearsSinceInception: 8, rank3y: null, score: 90 }), s1).passed).toBe(true);
    expect(screenTargetDateVintage(base({ fundType: 'target_date', rank3y: 90, score: null }), s1).passed).toBe(true);
  });
  it('reviews a series as a whole using medians across vintages', () => {
    const v = [2030, 2040, 2050, 2060].map((y, i) => base({ classId: `V${y}`, fundType: 'target_date', rank3y: [20, 30, 60, 70][i]!, score: [10, 20, 60, 70][i]!, expensePercentile: 30 }));
    const r = screenTargetDateSeries(v, s1);
    expect(r.suite.passed).toBe(true);
    expect(r.vintages.filter((x) => !x.passed)).toHaveLength(2);
    expect(r.suite.flags.some((f) => /2 of 4 vintages fail/.test(f))).toBe(true);
    const limited = screenTargetDateSeries(v, s);
    expect(limited.suite.passed).toBe(false);
    expect(limited.suite.tests.find((t) => t.key === 'score')).toMatchObject({ pass: false, value: 40, limit: 25 });
    expect(screenTargetDateSeries(v.map((x) => ({ ...x, score: 20 })), s).suite.passed).toBe(true);
  });
});
