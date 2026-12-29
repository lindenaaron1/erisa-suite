import { describe, expect, it } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { median, percentileRank, rankToPercentile } from '../src/engine/stats.js';
import { scoreGroup, type ScoreInput } from '../src/engine/score.js';

const s = defaultSettings().scoring;
const lcg = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

describe('criterion ranks: rounded up, so 50 means at or above the median', () => {
  it('is the setting for the criteria; the score keeps its own rounding', () => {
    expect(s.criterionPercentileMethod).toBe('rank-fraction-up');
    expect(s.percentileMethod).toBe('rank-fraction');
  });
  it('reads the same as without the rule where the fraction is a whole number: five funds 10/30/50/70/90, a lone fund 50', () => {
    expect([1, 2, 3, 4, 5].map((r) => rankToPercentile(r, 5, 'rank-fraction-up'))).toEqual([10, 30, 50, 70, 90]);
    expect(rankToPercentile(1, 1, 'rank-fraction-up')).toBe(50);
    expect(rankToPercentile(1, 2000, 'rank-fraction-up')).toBe(1);
    expect(rankToPercentile(2000, 2000, 'rank-fraction-up')).toBe(100);
  });
  it('70th of 138, just under the median, reads 51', () => {
    expect(rankToPercentile(70, 138, 'rank-fraction')).toBe(50);
    expect(rankToPercentile(70, 138, 'rank-fraction-up')).toBe(51);
  });
  it('162nd of 315, below the median either way', () => {
    expect(rankToPercentile(162, 315, 'rank-fraction')).toBe(51);
    expect(rankToPercentile(162, 315, 'rank-fraction-up')).toBe(52);
    expect(rankToPercentile(158, 315, 'rank-fraction-up')).toBe(50);
  });
  it('a fraction that is exactly 75 in exact arithmetic is not pushed to 76 by floating point', () => {
    expect(rankToPercentile(75.5, 100, 'rank-fraction-up')).toBe(75);
    expect(rankToPercentile(30.5, 40, 'rank-fraction-up')).toBe(75);
    expect(rankToPercentile(9, 17.0 / 1, 'rank-fraction-up')).toBe(50);
  });
  it('for any group: rank 50 or better exactly when the value is at or above the median (higher is better)', () => {
    const rnd = lcg(7);
    for (let t = 0; t < 400; t++) {
      const n = 1 + Math.floor(rnd() * 60);
      const vals = Array.from({ length: n }, () => Math.round(rnd() * 40) / 4);
      const m = median(vals)!;
      for (const v of vals) expect(percentileRank(v, vals, true) <= 50, `n=${n} v=${v} median=${m}`).toBe(v >= m);
    }
  });
  it('and for expenses, where lower is better: 50 or better exactly when at or below the median', () => {
    const rnd = lcg(11);
    for (let t = 0; t < 400; t++) {
      const n = 1 + Math.floor(rnd() * 60);
      const vals = Array.from({ length: n }, () => Math.round(rnd() * 20) / 1000);
      const m = median(vals)!;
      for (const v of vals) expect(percentileRank(v, vals, false) <= 50).toBe(v <= m);
    }
  });
  it('the 75 and 90 lines: in the best three quarters, outside the bottom tenth', () => {
    const rnd = lcg(3);
    for (let t = 0; t < 300; t++) {
      const n = 4 + Math.floor(rnd() * 200);
      const vals = Array.from({ length: n }, () => rnd());
      for (const v of vals) {
        const better = vals.filter((x) => x > v).length;
        const p = percentileRank(v, vals, true);
        expect(p <= 75).toBe(better + 0.5 <= 0.75 * n + 1e-9);
        expect(p <= 90).toBe(better + 0.5 <= 0.9 * n + 1e-9);
      }
    }
  });
  it('tied funds share the best rank of the tie: classes at the median value all pass', () => {
    expect(percentileRank(5, [9, 8, 5, 5, 5, 2, 1], true)).toBe(36);
    expect(percentileRank(2, [9, 8, 5, 5, 5, 2, 1], true)).toBe(79);
  });
});

const base = (id: string, o: Partial<ScoreInput> = {}): ScoreInput => ({
  classId: id, seriesId: id, groupCode: 'MONEY_MARKET', isRegistered: true, historyMonths: 60,
  returns: Array.from({ length: 60 }, (_, i) => 0.003 + (Number(id.replace(/\D/g, '')) % 5) * 0.0001 + (i % 3) * 0.00001),
  benchmark: null, riskFree: Array.from({ length: 60 }, () => 0.002), netExpenseRatio: 0.002, netAssets: 5e9,
  managerTenureYears: null, outsideAssetClassPct: null, styleConsistent: null, ...o,
});

describe('manager tenure is scored for money market funds', () => {
  const group = (code: string) => [base('m1', { groupCode: code, managerTenureYears: 1.1 }), ...Array.from({ length: 9 }, (_, i) => base(`m${i + 2}`, { groupCode: code }))];
  it('a money market fund whose manager has served 1.1 years takes 5 points, though only 1 of 10 funds names a dated manager', () => {
    expect(s.tenureAlwaysScoredGroups).toEqual(['MONEY_MARKET']);
    const t = scoreGroup(group('MONEY_MARKET'), s)[0]!.criteria.find((c) => c.key === 'tenure')!;
    expect(t).toMatchObject({ points: 5, pass: false, value: 1.1 });
  });
  it('a fund with no dated manager is not penalized, as in every other group', () => {
    const t = scoreGroup(group('MONEY_MARKET'), s)[1]!.criteria.find((c) => c.key === 'tenure')!;
    expect(t).toMatchObject({ points: 0, pass: null });
  });
  it('in any other group the 40% coverage rule still applies', () => {
    const t = scoreGroup(group('BOND_CORE'), s)[0]!.criteria.find((c) => c.key === 'tenure')!;
    expect(t.points).toBe(0);
    expect(t.note).toContain('Shown for information, not scored');
  });
});

describe('expense ranks count every live share class with an expense ratio', () => {
  const g = (extra: Partial<ScoreInput>) => [
    base('e1', { groupCode: 'BOND_CORE', netExpenseRatio: 0.001 }),
    base('e2', { groupCode: 'BOND_CORE', netExpenseRatio: 0.002 }),
    base('e3', { groupCode: 'BOND_CORE', netExpenseRatio: 0.003 }),
    base('late', { groupCode: 'BOND_CORE', netExpenseRatio: 0.0005, returns: [], ...extra }),
  ];
  const expRank = (r: ReturnType<typeof scoreGroup>, id: string) => r.find((x) => x.classId === id)!.criteria.find((c) => c.key === 'expense')!;
  it('a live class whose return for the month has not arrived is not scored but its expense ratio counts', () => {
    const r = scoreGroup(g({ expensePeer: true }), s);
    expect(r.find((x) => x.classId === 'late')!.scored).toBe(false);
    expect(expRank(r, 'e1').rank).toBe(38);
    expect(expRank(r, 'e1').peerMedian).toBe(0.0015);
  });
  it('a class whose returns stopped long ago, an unregistered vehicle or a class under three years does not count', () => {
    for (const extra of [{ expensePeer: false }, { expensePeer: true, isRegistered: false }, { expensePeer: true, historyMonths: 20 }]) {
      const r = scoreGroup(g(extra), s);
      expect(expRank(r, 'e1').rank).toBe(17);
      expect(expRank(r, 'e1').peerMedian).toBe(0.002);
    }
  });
});
