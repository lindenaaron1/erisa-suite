import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { cutoffsOf, sizeScaleFrom } from '../src/scoring/size-scale.js';
import { sizeBucketFromPercentile } from '../src/engine/classify.js';
import { styleAgainstGroup, type PooledDist } from '../src/engine/style-consistency.js';

const readings = {
  large: [{ ticker: 'IVV', size: 45.9 }, { ticker: 'VOO', size: 47.3 }],
  mid: [{ ticker: 'IJH', size: 92.8 }, { ticker: 'IVOO', size: 92.7 }, { ticker: 'SPMD', size: 92.9 }],
  small600: [{ ticker: 'IJR', size: 97.1 }, { ticker: 'VIOO', size: 97.1 }, { ticker: 'SPSM', size: 97.1 }],
  small2000: [{ ticker: 'IWM', size: 97.6 }, { ticker: 'VTWO', size: 97.1 }],
};

describe('the size lines sit halfway between the anchor index funds', () => {
  const sc = sizeScaleFrom(readings)!;
  it('sets large halfway between the S&P 500 and S&P MidCap 400 funds, mid halfway between them and the small-company funds', () => {
    expect(sc.large).toBe(46.6); expect(sc.mid).toBe(92.8); expect(sc.small).toBe(97.2);
    expect(sc.largeMax).toBe(69.7); expect(sc.midMax).toBe(95);
    expect(cutoffsOf(sc)).toEqual([69.7, 25.3, 5]);
  });
  it('reads each anchor as its own index defines it, and extended-market funds as mid-size', () => {
    const c = cutoffsOf(sc);
    expect(sizeBucketFromPercentile(46.6, c)).toBe('LARGE');
    expect(sizeBucketFromPercentile(92.8, c)).toBe('MID');
    expect(sizeBucketFromPercentile(97.1, c)).toBe('SMALL');
    expect(sizeBucketFromPercentile(94.1, c)).toBe('MID');
    expect(sizeBucketFromPercentile(86.5, c)).toBe('MID');
  });
  it('a mid-cap growth index fund is not charged for reading small', () => {
    const rule = { sizeCutoffsPct: cutoffsOf(sc), neutralBand: 0.05, styleCentres: defaultSettings().peers.styleBlendCentres, maxAgeMonths: 9, minCoveragePct: 50 };
    const v = styleAgainstGroup([{ as_of: '2026-05-31', size_percentile: 91.8, style_score: -0.025, cap_coverage_pct: 97 }], '2026-10-01', 'US_MID_GROWTH', rule, new Map() as PooledDist, null);
    expect(v.consistent).toBe(true);
  });
  it('records nothing when an anchor set is missing or out of order', () => {
    expect(sizeScaleFrom({ ...readings, mid: [] })).toBeNull();
    expect(sizeScaleFrom({ ...readings, mid: [{ ticker: 'IJH', size: 40 }] })).toBeNull();
  });
  it('is on by default, and the international scale keeps its own line', () => {
    const p = defaultSettings().peers;
    expect(p.sizeScale).toBe('anchored');
    expect(p.sizeAnchors.mid).toContain('IJH');
    expect(p.intlLargeMaxPct).toBe(70);
  });
});
