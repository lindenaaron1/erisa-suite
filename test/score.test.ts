import { describe, it, expect } from 'vitest';
import { scoreGroup, ladderPoints, pointsPercentile, rollingAverage, computeMeasures, type ScoreInput } from '../src/engine/score.js';
import { annualized, sharpe, alphaBeta, trackingErrorPct, percentileRank, percentile, median } from '../src/engine/stats.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

const s = defaultSettings().scoring;

function series(n: number, r: number): number[] {
  return Array.from({ length: n }, (_, i) => r + 0.002 * Math.sin(i));
}
function input(id: string, o: Partial<ScoreInput> = {}): ScoreInput {
  return {
    classId: id, seriesId: `S_${id}`, groupCode: 'G', isRegistered: true, historyMonths: 60,
    returns: series(60, 0.008), benchmark: series(60, 0.007).map((r, i) => r + 0.001 * Math.cos(i)), riskFree: Array(60).fill(0.003),
    netExpenseRatio: 0.005, netAssets: 500e6, managerTenureYears: 10, outsideAssetClassPct: 2, styleConsistent: true, ...o,
  };
}

describe('statistics', () => {
  it('annualizes, ranks and measures', () => {
    expect(annualized(Array(12).fill(0.01))!).toBeCloseTo(1.01 ** 12 - 1, 10);
    expect(annualized(Array(36).fill(0.01))!).toBeCloseTo(1.01 ** 12 - 1, 10);
    expect(sharpe(Array(36).fill(0.01), Array(36).fill(0.001))).toBeNull();
    const f = [0.02, -0.01, 0.03, 0.0, 0.01, -0.02, 0.04, 0.01, -0.01, 0.02, 0.0, 0.03];
    const b = [0.01, -0.005, 0.015, 0.0, 0.005, -0.01, 0.02, 0.005, -0.005, 0.01, 0.0, 0.015];
    const ab = alphaBeta(f, b, Array(12).fill(0))!;
    expect(ab.beta).toBeCloseTo(2, 10);
    expect(ab.alpha).toBeCloseTo(0, 10);
    // figures by the year, not by the month: 0.1% a month more than the benchmark is 1.2% a year
    expect(alphaBeta(b.map((x) => x + 0.001), b, Array(12).fill(0))!.alpha).toBeCloseTo(0.012, 10);
    expect(sharpe(f, Array(12).fill(0))!).toBeCloseTo(1.8637822, 6); // mean 0.01, standard deviation 0.0185864, times the root of 12
    expect(trackingErrorPct(f, f)).toBe(0);
    expect(percentileRank(5, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true)).toBe(55);
    expect(percentileRank(10, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true)).toBe(5);
    expect(percentileRank(0.001, [0.001, 0.005, 0.01, 0.02], false)).toBe(13);
    expect(percentileRank(5, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true, 'min', 'rank-min')).toBe(60);
    expect(percentileRank(10, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true, 'min', 'rank-min')).toBe(10);
    expect(percentileRank(0.001, [0.001, 0.005, 0.01, 0.02], false, 'min', 'rank-min')).toBe(25);
    expect(median([3, 1, 2])).toBe(2);
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4], 25)).toBe(1.75);
  });
});

describe('unscored reasons', () => {
  it('tells short history apart from returns that have not reached the scoring month', () => {
    const r = scoreGroup([input('a'), input('b'), input('c'), input('d'), input('e'), input('late', { historyMonths: 80, returns: [] }), input('young', { historyMonths: 20, returns: series(20, 0.008) })], s);
    expect(r.find((x) => x.classId === 'late')!.unscoredReason).toBe('Returns not yet reported through the scoring month');
    expect(r.find((x) => x.classId === 'young')!.unscoredReason).toBe(`Less than ${s.minHistoryMonths} months of history`);
    expect(r.find((x) => x.classId === 'a')!.scored).toBe(true);
  });
});

describe('score criteria at their edges', () => {
  it('assets: $49.99M scores 10, $50M scores 5, $75M scores 0', () => {
    const r = scoreGroup([input('a', { netAssets: 49_990_000 }), input('b', { netAssets: 50_000_000 }), input('c', { netAssets: 75_000_000 }), input('d', { netAssets: 74_999_999 })], s);
    const pts = (id: string) => r.find((x) => x.classId === id)!.criteria.find((c) => c.key === 'assets')!.points;
    expect(pts('a')).toBe(10);
    expect(pts('b')).toBe(5);
    expect(pts('c')).toBe(0);
    expect(pts('d')).toBe(5);
  });
  it('manager tenure: under 1 year 10, exactly 1 year 5, exactly 2 years 0, unknown 0 but flagged', () => {
    const r = scoreGroup([input('a', { managerTenureYears: 0.99 }), input('b', { managerTenureYears: 1 }), input('c', { managerTenureYears: 2 }), input('d', { managerTenureYears: null }), input('e', { managerTenureYears: 6 })], s);
    const c = (id: string) => r.find((x) => x.classId === id)!.criteria.find((c) => c.key === 'tenure')!;
    expect(c('a').points).toBe(10);
    expect(c('b').points).toBe(5);
    expect(c('c').points).toBe(0);
    expect(c('d').points).toBe(0);
    expect(c('d').pass).toBeNull();
  });
  it('manager tenure costs no one points in a group where the data covers too few funds', () => {
    const r = scoreGroup([input('held1', { managerTenureYears: 0.5 }), input('held2', { managerTenureYears: 1.5 }), ...['p1', 'p2', 'p3', 'p4'].map((id) => input(id, { managerTenureYears: null }))], s);
    const c = (id: string) => r.find((x) => x.classId === id)!.criteria.find((c) => c.key === 'tenure')!;
    expect(c('held1')).toMatchObject({ points: 0, pass: null, value: 0.5 });
    expect(c('held1').note).toMatch(/Longest-serving manager 0\.5 years \(under 2\)\. Shown for information, not scored: manager data on file for 2 of 6 funds in the group \(33%\)/);
    expect(c('held2').points).toBe(0);
    expect(c('p1')).toMatchObject({ points: 0, pass: null, value: null });
    const scored = scoreGroup([input('held1', { managerTenureYears: 0.5 }), input('held2', { managerTenureYears: 1.5 }), ...['p1', 'p2', 'p3', 'p4'].map((id) => input(id, { managerTenureYears: null }))], { ...s, tenureMinCoveragePct: 30 });
    expect(scored.find((x) => x.classId === 'held1')!.criteria.find((x) => x.key === 'tenure')!.points).toBe(10);
  });
  it('style consistency counts again: 10 points for a fund that moved out of its box, none when it stayed or could not be measured', () => {
    expect(s.styleScored).toBe(true);
    const r = scoreGroup([input('a', { styleConsistent: false, styleNote: 'Holdings for June 2026 are mid-cap growth; the fund was small-cap growth over 8 earlier reports' }), input('b', { styleConsistent: true }), input('c', { styleConsistent: null, styleNote: 'Not measured: 2 holdings reports on file in the last 3 years; 4 are needed' })], s);
    const style = (i: number) => r[i]!.criteria.find((c) => c.key === 'style')!;
    expect(style(0)).toMatchObject({ points: 10, pass: false, note: 'Holdings for June 2026 are mid-cap growth; the fund was small-cap growth over 8 earlier reports' });
    expect(style(1)).toMatchObject({ points: 0, pass: true });
    expect(style(2)).toMatchObject({ points: 0, pass: null, note: 'Not measured: 2 holdings reports on file in the last 3 years; 4 are needed' });
    const off = scoreGroup([input('a', { styleConsistent: false }), input('b', { styleConsistent: true })], { ...s, styleScored: false });
    for (const x of off) expect(x.criteria.find((c) => c.key === 'style')).toMatchObject({ points: 0, pass: null, note: 'Not measured: switched off in the settings' });
  });
  it('percentile ranks follow the definition: five funds read 10/30/50/70/90 and the middle fund passes the median tests', () => {
    const ers = [0.001, 0.002, 0.003, 0.004, 0.005];
    const r = scoreGroup(ers.map((er, i) => input(`f${i}`, { netExpenseRatio: er })), s);
    const exp = r.map((x) => x.criteria.find((c) => c.key === 'expense')!);
    expect(exp.map((c) => c.rank)).toEqual([10, 30, 50, 70, 90]);
    expect(exp.every((c) => c.peerMedian === 0.003)).toBe(true);
    expect(scoreGroup([input('only')], s)[0]!.criteria.find((c) => c.key === 'expense')!.rank).toBe(50);
    expect(scoreGroup(ers.map((er, i) => input(`f${i}`, { netExpenseRatio: er })), { ...s, criterionPercentileMethod: 'rank-min' }).map((x) => x.criteria.find((c) => c.key === 'expense')!.rank)).toEqual([20, 40, 60, 80, 100]);
  });
  it('composition: more than 20% outside fails, exactly 20% passes', () => {
    const r = scoreGroup([input('a', { outsideAssetClassPct: 20.01 }), input('b', { outsideAssetClassPct: 20 })], s);
    expect(r[0]!.criteria.find((c) => c.key === 'composition')!.points).toBe(10);
    expect(r[1]!.criteria.find((c) => c.key === 'composition')!.points).toBe(0);
  });
  it('expense ratio: the most expensive quartile gets 10 points', () => {
    const inputs = [0.002, 0.004, 0.006, 0.008, 0.01, 0.012, 0.014, 0.016].map((er, i) => input(`c${i}`, { netExpenseRatio: er }));
    const r = scoreGroup(inputs, s);
    const pts = r.map((x) => x.criteria.find((c) => c.key === 'expense')!.points);
    expect(pts).toEqual([0, 0, 0, 0, 0, 0, 10, 10]);
  });
  it('returns: the ladders give 2.5/5/7.5, 5/7.5/10 and 7.5/10/12.5', () => {
    expect(ladderPoints(50, [5, 7.5, 10], 0).points).toBe(0);
    expect(ladderPoints(51, [5, 7.5, 10], 0).points).toBe(5);
    expect(ladderPoints(75, [5, 7.5, 10], 0).points).toBe(5);
    expect(ladderPoints(76, [5, 7.5, 10], 0).points).toBe(7.5);
    expect(ladderPoints(90, [5, 7.5, 10], 0).points).toBe(7.5);
    expect(ladderPoints(91, [5, 7.5, 10], 0).points).toBe(10);
    expect(ladderPoints(null, [2.5, 5, 7.5], 7.5).points).toBe(7.5);
  });
  it('a fund with under 5 years is scored on its 3-year result using the 5-year ladder', () => {
    const peers = Array.from({ length: 9 }, (_, i) => input(`p${i}`, { returns: series(60, 0.01 - i * 0.001) }));
    const young = input('y', { historyMonths: 40, returns: series(40, 0.0005) });
    const r = scoreGroup([...peers, young], s).find((x) => x.classId === 'y')!;
    const c5 = r.criteria.find((c) => c.key === 'ret5y')!;
    expect(c5.points).toBe(12.5);
    expect(c5.note).toContain('3-year result used');
  });
  it('gating: unregistered or under 36 months is not scored', () => {
    const r = scoreGroup([input('a', { isRegistered: false }), input('b', { historyMonths: 35, returns: series(35, 0.01) }), input('c')], s);
    expect(r[0]!.scored).toBe(false);
    expect(r[1]!.scored).toBe(false);
    expect(r[1]!.unscoredReason).toContain('36 months');
    expect(r[2]!.scored).toBe(true);
  });
  it('a fund with zero points scores 0; others get a percentile within the group', () => {
    const good = Array.from({ length: 4 }, (_, i) => input(`g${i}`, { returns: series(60, 0.01) }));
    const bad = input('bad', { returns: series(60, 0.001), netExpenseRatio: 0.02, netAssets: 10e6 });
    const r = scoreGroup([...good, bad], s);
    for (const g of r.filter((x) => x.classId.startsWith('g'))) expect(g.score).toBe(0);
    const b = r.find((x) => x.classId === 'bad')!;
    expect(b.points).toBeGreaterThan(0);
    expect(b.score).toBe(90);
  });
  it('leaves alpha out for money market funds, and still scores the Sharpe ratio', () => {
    expect(s.alphaNotEvaluatedGroups).toEqual(['MONEY_MARKET']);
    const mm = (id: string, o: Partial<ScoreInput> = {}) => input(id, { groupCode: 'MONEY_MARKET', ...o });
    const r = scoreGroup([mm('a', { benchmark: null }), mm('b', { benchmark: null }), mm('c', { benchmark: null })], s);
    for (const x of r) {
      expect(x.criteria.find((c) => c.key === 'alpha')).toMatchObject({ points: 0, pass: null, note: 'Not evaluated for money market funds' });
      expect(x.criteria.some((c) => c.key === 'sharpe')).toBe(true);
    }
    const other = scoreGroup([input('a', { benchmark: null }), input('b', { benchmark: null })], s);
    expect(other[0]!.criteria.find((c) => c.key === 'alpha')!.points).toBe(7.5);
  });
  it('alpha and Sharpe not calculated cost 7.5 points each', () => {
    const r = scoreGroup([input('a', { benchmark: null, riskFree: [] })], s);
    expect(r[0]!.criteria.find((c) => c.key === 'alpha')!.points).toBe(7.5);
    expect(r[0]!.criteria.find((c) => c.key === 'sharpe')!.points).toBe(7.5);
  });
  it('computes measures over the look-back', () => {
    const m = computeMeasures(input('a', { returns: Array(60).fill(0.008) }), s);
    expect(m.ret1y).toBeCloseTo(1.008 ** 12 - 1, 10);
    expect(m.ret5y).not.toBeNull();
  });
  it('percentile method and rolling averages behave', () => {
    expect(pointsPercentile(10, [0, 0, 10, 20], { ...s, percentileMethod: 'rank-min' })).toBe(75);
    expect(pointsPercentile(10, [0, 0, 10, 20], s)).toBe(63);
    expect(rollingAverage([10, 20, null, 30], 4)).toBe(20);
    expect(rollingAverage([10, null, null, 30], 4)).toBeNull();
    expect(rollingAverage([10, 20], 4)).toBeNull();
  });
});
