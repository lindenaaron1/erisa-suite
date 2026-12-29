import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { stockTickerForMatch, stockTickerSql } from '../src/engine/tickers.js';
import { borderlineStyle, styleAgainstGroup, type PooledDist } from '../src/engine/style-consistency.js';

const p = defaultSettings().peers;
const rule = { sizeCutoffsPct: [69.7, 25.3, 5], neutralBand: p.valueGrowthNeutralBand, styleCentres: p.styleBlendCentres, maxAgeMonths: 9, minCoveragePct: 50 };

describe('tickers read as the SEC company list writes them', () => {
  it('turns share-class slashes and dots into dashes and drops a U.S. exchange code', () => {
    expect(stockTickerForMatch('BRK/B')).toBe('BRK-B');
    expect(stockTickerForMatch('brk.a')).toBe('BRK-A');
    expect(stockTickerForMatch('NVDA US')).toBe('NVDA');
    expect(stockTickerForMatch('AMZN UW')).toBe('AMZN');
    expect(stockTickerForMatch('MSFT')).toBe('MSFT');
  });
  it('leaves foreign codes alone, so they stay unmatched', () => {
    expect(stockTickerForMatch('2330 TT')).toBe('2330 TT');
    expect(stockTickerForMatch('BA/')).toBe('BA/');
    expect(stockTickerForMatch(null)).toBeNull();
  });
  it('has the same rule in SQL', () => {
    expect(stockTickerSql('h.ticker')).toContain("'\\s+U[SNWQAR]$'");
    expect(stockTickerSql('h.ticker')).toContain("'\\1-\\2'");
  });
});

describe('borderline style, for information only', () => {
  it('marks a reading within 0.02 of a style line or 2 points of a size line', () => {
    expect(borderlineStyle(30, 0.062, 'LARGE', rule)).toContain('within 0.02 of the blend/growth line at 0.05');
    expect(borderlineStyle(94.1, -0.12, 'MID', rule)).toContain('within 2 points of the mid-size/small line at 95.0');
    expect(borderlineStyle(30, 0.2, 'LARGE', rule)).toBeNull();
  });
  it('changes no box and no points: the verdict is the same, with the mark in the note', () => {
    const v = styleAgainstGroup([{ as_of: '2026-06-30', size_percentile: 30, style_score: 0.062, cap_coverage_pct: 80 }], '2026-10-01', 'US_LARGE_GROWTH', rule, new Map() as PooledDist, null);
    expect(v.consistent).toBe(true); expect(v.borderline).toBe(true);
    expect(v.note).toContain('Borderline style, for information only');
    const w = styleAgainstGroup([{ as_of: '2026-06-30', size_percentile: 30, style_score: 0.2, cap_coverage_pct: 80 }], '2026-10-01', 'US_LARGE_GROWTH', rule, new Map() as PooledDist, null);
    expect(w.borderline).toBe(false);
  });
});

describe('the blend centres measured from the same index funds as the size lines', () => {
  it('takes each size group\'s average style, the two small-company indexes counting equally', async () => {
    const { sizeScaleFrom } = await import('../src/scoring/size-scale.js');
    const sc = sizeScaleFrom({
      large: [{ ticker: 'IVV', size: 46.8, style: -0.035 }, { ticker: 'VOO', size: 49.0, style: -0.034 }],
      mid: [{ ticker: 'IJH', size: 93.7, style: -0.125 }, { ticker: 'IVOO', size: 93.7, style: -0.132 }, { ticker: 'SPMD', size: 93.8, style: -0.114 }],
      small600: [{ ticker: 'IJR', size: 97.5, style: -0.141 }, { ticker: 'SPSM', size: 97.5, style: -0.14 }, { ticker: 'VIOO', size: 97.5, style: -0.169 }],
      small2000: [{ ticker: 'IWM', size: 97.9, style: -0.026 }, { ticker: 'VTWO', size: 97.4, style: 0.092 }],
    })!;
    expect(sc.centres).toEqual({ large: -0.034, mid: -0.124, small: -0.059 });
    expect(sc.largeMax).toBe(70.8); expect(sc.midMax).toBe(95.7);
  });
  it('is on by default', () => { expect(defaultSettings().peers.styleCentresAnchored).toBe(true); });
});
