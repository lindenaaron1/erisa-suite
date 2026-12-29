import { SCORE_REVIEW_FLAG, defaultIndexScoreTreatment, defaultTerms, screenActive, screenCash, screenTargetDateSeries, termsLabel, type ScreeningTerms } from '../src/engine/screen.js';
import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { scoreReviewOf, screenFund, screenIndex, screeningFor, type ScreenInput } from '../src/engine/screen.js';
import { SUPERSEDED_NOTE, failureReason, supersedeAction } from '../src/plans/screen-job.js';

const s = defaultSettings().screening;
const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
  classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 60, rank5y: 60, expensePercentile: 5, indexShortfallPerYear: -0.03, trackingError3y: 0.1, score: 73, hasDistributionFee: false, isLowestCostClass: true, ...o,
});

describe('the treatment of an index fund above the score limit', () => {
  it('is for funds of the plan: a fund screened under the plain settings (a list, a search for better funds) fails above the limit whatever the setting says', () => {
    for (const plain of [s, { ...s, indexScoreAboveLimit: 'review' as const }, { ...s, indexScoreAboveLimit: 'fail' as const }]) {
      const r = screenFund(base(), plain);
      expect(r.passed).toBe(false);
      expect(scoreReviewOf(r.tests)).toBeNull();
      expect(r.flags.some((f) => f.startsWith(SCORE_REVIEW_FLAG))).toBe(false);
    }
    // the plan's own terms are what turn the failure into a review
    const inPlan = screenFund(base(), screeningFor(s, defaultTerms({ ...s, indexScoreAboveLimit: 'review' })));
    expect([inPlan.passed, scoreReviewOf(inPlan.tests) !== null]).toEqual([true, true]);
  });

  it('has no effect under the trigger set without a score test', () => {
    const r = screenIndex(base(), screeningFor(s, { triggerSet: 'no_score_limit', scoreLimit: null, indexScoreTreatment: 'review', popularIndexException: true }));
    expect(r.tests.some((t) => t.key === 'score')).toBe(false);
    expect(scoreReviewOf(r.tests)).toBeNull();
  });


});

describe('how the review is recorded and decided', () => {



  it('on such a rerun withdraws an entry when the fund passes, replaces it when the reasons changed, and otherwise leaves it', () => {
    const score = [{ label: 'Fund Score 25 or better', pass: false }, { label: 'Net expense ratio at or below the peer median', pass: true }];
    const tracking = [{ label: '3-year return no more than 0.35% a year behind its index', pass: false }, { label: 'Fund Score 25 or better', pass: false, informational: true }];
    const was = failureReason('2026-09-30', score);
    expect(was).toBe('Failed the screen of the quarter ending September 30, 2026: Fund Score 25 or better');
    expect(supersedeAction(was, true, failureReason('2026-09-30', []))).toBe('withdraw: passes');
    const blank = { label: '3-year tracking error of 4 percentage points or less', pass: false, dataMissing: true };
    expect(failureReason('2026-09-30', [blank])).toBe('Take a look, quarter ending September 30, 2026: 3-year tracking error of 4 percentage points or less (not known)');
    expect(failureReason('2026-09-30', [...score, blank])).toBe('Failed the screen of the quarter ending September 30, 2026: Fund Score 25 or better; 3-year tracking error of 4 percentage points or less (not known)');
    expect(supersedeAction(was, false, failureReason('2026-09-30', tracking))).toBe('withdraw: reasons changed');
    expect(supersedeAction(was, false, was)).toBe('keep');
    expect(supersedeAction(was, null, was)).toBe('keep');
    expect(SUPERSEDED_NOTE('2026-09-30', 44)).toContain('the fund passes');
    expect(SUPERSEDED_NOTE('2026-09-30', 44, true)).toContain('a new entry was opened in its place');
  });

});

const review: ScreeningTerms = { triggerSet: 'score_limit', scoreLimit: 25, indexScoreTreatment: 'review', popularIndexException: true };
const fail: ScreeningTerms = { ...review, indexScoreTreatment: 'fail' };

describe("the treatment of an index fund above the score limit", () => {
  it('defaults to review', () => {
    expect(s.indexScoreAboveLimit).toBe('review');
    expect(defaultIndexScoreTreatment(s)).toBe('review');
    expect(defaultIndexScoreTreatment({ ...s, indexScoreAboveLimit: 'fail' })).toBe('fail');
    expect(defaultTerms(s).indexScoreTreatment).toBe('review');
    expect(termsLabel(review)).toContain('an index fund above it, other than a leveraged or inverse investment, is reviewed, not failed');
    expect(termsLabel(fail)).toContain('an index fund above it fails');
  });
  it('under review, an index fund above the limit passes, and its score is flagged for a written decision', () => {
    const r = screenIndex(base(), screeningFor(s, review));
    expect(r.passed).toBe(true);
    const t = r.tests.find((x) => x.key === 'score')!;
    expect(t).toMatchObject({ pass: false, informational: true, review: true, value: 73, limit: 25 });
    expect(t.note).toContain('you decide, and write down why');
    expect(r.flags.filter((f) => f.startsWith(SCORE_REVIEW_FLAG))).toHaveLength(1);
    expect(scoreReviewOf(r.tests)).toEqual({ score: 73, limit: 25 });
  });
  it('under fail, the same fund fails on the score alone, with no review', () => {
    const r = screenIndex(base(), screeningFor(s, fail));
    expect(r.passed).toBe(false);
    expect(r.tests.filter((t) => !t.pass && !t.informational).map((t) => t.key)).toEqual(['score']);
    expect(scoreReviewOf(r.tests)).toBeNull();
    expect(r.flags.some((f) => f.startsWith(SCORE_REVIEW_FLAG))).toBe(false);
  });
  it('review never rescues a failure on another test, and opens no review at or under the limit or without a score', () => {
    const sr = screeningFor(s, review);
    const behind = screenIndex(base({ indexShortfallPerYear: -2 }), sr);
    expect(behind.passed).toBe(false);
    expect(scoreReviewOf(behind.tests)).toEqual({ score: 73, limit: 25 });
    expect(scoreReviewOf(screenIndex(base({ score: 25 }), sr).tests)).toBeNull();
    expect(screenIndex(base({ score: 25 }), sr).passed).toBe(true);
    expect(scoreReviewOf(screenIndex(base({ score: null }), sr).tests)).toBeNull();
    expect(screenIndex(base({ score: 26 }), sr).passed).toBe(true);
    expect(scoreReviewOf(screenIndex(base({ score: 26 }), sr).tests)).toEqual({ score: 26, limit: 25 });
    expect(screenIndex(base({ indexProxyMissing: true, indexShortfallPerYear: null, trackingError3y: null, rank3y: 40, rank5y: 40 }), sr).passed).toBe(true);
    expect(scoreReviewOf(screenIndex(base({ indexProxyMissing: true, indexShortfallPerYear: null, trackingError3y: null, rank3y: 40, rank5y: 40 }), sr).tests)).not.toBeNull();
  });
  it('applies to index funds only: an active fund, a money market fund and a target-date series above the limit still fail', () => {
    const sr = screeningFor(s, review);
    expect(screenActive(base({ fundType: 'active', rank3y: 30, rank5y: 30 }), sr).passed).toBe(false);
    expect(screenCash(base({ fundType: 'cash', rank3y: 30, rank5y: 30 }), sr).passed).toBe(false);
    expect(screenTargetDateSeries([base({ fundType: 'target_date', rank3y: 30 })], sr).suite.passed).toBe(false);
    expect(scoreReviewOf(screenActive(base({ fundType: 'active', rank3y: 30, rank5y: 30 }), sr).tests)).toBeNull();
  });
});
