import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { addHolding, boxName, finishStyle, newAccumulator, quarterKey, styleConsistency, withinSize, withinStyle, type GroupTrend, type StylePoint, type StyleRule } from '../src/engine/style-consistency.js';
import { fillTickers, isRealCusip, type StockHolding } from '../src/ingest/style-history.js';

const st = defaultSettings();
const rule: StyleRule = { sizeCutoffsPct: st.peers.sizeCutoffsPct, neutralBand: st.peers.valueGrowthNeutralBand, lookbackMonths: 36, maxAgeMonths: 9, minReports: 4, minCoveragePct: 50, sizeTolerancePct: 5, styleTolerance: 0.05 };
const pt = (as_of: string, size: number | null, style: number | null, cov = 90): StylePoint => ({ as_of, size_percentile: size, style_score: style, cap_coverage_pct: cov });
const quarters = ['2023-12-31', '2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30'];
const history = (sizes: number[], styles: number[]) => sizes.map((s, i) => pt(quarters[quarters.length - sizes.length + i]!, s, styles[i]!));

describe('one holdings report: the size and style figures, calculated as the fund profile calculates them', () => {
  it('takes the size of the holding at which half of the matched value is reached, counting from the largest company', () => {
    const a = newAccumulator();
    addHolding(a, 400, 10, 0.3); addHolding(a, 100, 60, -0.2); addHolding(a, 300, 85, 0.1); addHolding(a, 200, null, null);
    const f = finishStyle(a);
    expect(f.size_percentile).toBe(10);
    expect(f.cap_coverage_pct).toBeCloseTo(80, 6);
    expect(f.style_score).toBeCloseTo((400 * 0.3 - 100 * 0.2 + 300 * 0.1) / 800, 9);
    expect(f.equity_value).toBe(1000);
    const b = newAccumulator();
    addHolding(b, 100, 5, null); addHolding(b, 100, 75, null); addHolding(b, 300, 95, null);
    expect(finishStyle(b).size_percentile).toBe(95);
    expect(finishStyle(b).style_score).toBeNull();
  });
  it('ignores a holding with no value and reports nothing for a fund with no stock', () => {
    const a = newAccumulator(); addHolding(a, 0, 10, 0.1); addHolding(a, -5, 10, 0.1);
    expect(finishStyle(a)).toEqual({ size_percentile: null, style_score: null, cap_coverage_pct: null, equity_value: 0 });
  });
});

describe('a fund against its own earlier reports', () => {
  it('is consistent when the latest report is in the box of the medians of the earlier ones', () => {
    const v = styleConsistency(history([95, 96, 94, 95, 96, 95], [0.4, 0.38, 0.41, 0.39, 0.4, 0.42]), '2026-10-01', rule);
    expect(v.consistent).toBe(true);
    expect(v.reports).toBe(6);
    expect(v.reference).toMatchObject({ size: 'SMALL', style: 'GROWTH', size_percentile: 95, from: '2025-03-31', to: '2026-03-31' });
    expect(v.latest).toMatchObject({ as_of: '2026-06-30', size: 'SMALL', style: 'GROWTH' });
    expect(v.note).toBe("Holdings for June 2026 are small-cap growth, in line with the fund's small-cap growth position over 5 earlier reports, March 2025 to March 2026");
  });
  it('marks a fund whose latest report has moved to another size box, and says by how much', () => {
    const v = styleConsistency(history([95, 96, 94, 95, 96, 80], [0.4, 0.38, 0.41, 0.39, 0.4, 0.4]), '2026-10-01', rule);
    expect(v.consistent).toBe(false);
    expect(v.note).toBe('Holdings for June 2026 are mid-cap growth; the fund was small-cap growth over 5 earlier reports, March 2025 to March 2026. Moved on size (percentile 80 against a median of 95)');
  });
  it('marks a move in style, and a move in both', () => {
    const style = styleConsistency(history([40, 42, 41, 40, 43], [0.3, 0.32, 0.32, 0.3, -0.03]), '2026-10-01', rule);
    expect(style.consistent).toBe(false);
    expect(style.note).toMatch(/are large-cap blend; the fund was large-cap growth over 4 earlier reports[\s\S]*Moved on style \(score -0\.03 against a median of 0\.31\)$/);
    const both = styleConsistency(history([40, 42, 41, 40, 82], [0.3, 0.32, 0.32, 0.3, -0.3]), '2026-10-01', rule);
    expect(both.note).toMatch(/Moved on size \(percentile 82 against a median of 41\) and style \(score -0\.30 against a median of 0\.31\)$/);
  });
  it('does not mark a fund for crossing a line by a hair: 5 percentile points and 0.05 of style score are allowed', () => {
    expect(rule.neutralBand).toBe(0.05);
    expect(styleConsistency(history([69, 68, 69, 70, 74], [0.03, 0.03, 0.03, 0.03, 0.09]), '2026-10-01', rule).consistent).toBe(true);
    expect(styleConsistency(history([69, 68, 69, 70, 76], [0.03, 0.03, 0.03, 0.03, 0.03]), '2026-10-01', rule).consistent).toBe(false);
    expect(styleConsistency(history([69, 68, 69, 70, 69], [0.03, 0.03, 0.03, 0.03, 0.11]), '2026-10-01', rule).consistent).toBe(false);
    expect(withinSize(74.9, 'LARGE', [70, 20, 10], 5)).toBe(true);
    expect(withinSize(65.1, 'MID', [70, 20, 10], 5)).toBe(true);
    expect(withinSize(65, 'MID', [70, 20, 10], 5)).toBe(false);
    expect(withinSize(85.1, 'SMALL', [70, 20, 10], 5)).toBe(true);
    expect(withinStyle(-0.11, 'VALUE', 0.15, 0.05)).toBe(true);
    expect(withinStyle(-0.09, 'VALUE', 0.15, 0.05)).toBe(false);
    expect(withinStyle(0.19, 'BLEND', 0.15, 0.05)).toBe(true);
    expect(withinStyle(null, 'GROWTH', 0.15, 0.05)).toBe(true);
  });
  it('uses the median of the earlier reports, so one odd report does not move the reference', () => {
    const v = styleConsistency(history([95, 30, 96, 94, 95, 96], [0.4, 0.4, 0.4, 0.4, 0.4, 0.4]), '2026-10-01', rule);
    expect(v.reference!.size).toBe('SMALL');
    expect(v.consistent).toBe(true);
  });
  it('measures nothing with too few reports, a stale latest report, or too little of the stock value matched', () => {
    expect(styleConsistency([], '2026-10-01', rule)).toMatchObject({ consistent: null, reports: 0 });
    expect(styleConsistency(history([95, 96, 80], [0.4, 0.4, 0.4]), '2026-10-01', rule)).toMatchObject({ consistent: null, note: 'Not measured: 3 holdings reports on file in the last 3 years; 4 are needed' });
    expect(styleConsistency(history([95, 96, 94, 95, 80], [0.4, 0.4, 0.4, 0.4, 0.4]), '2027-06-01', rule).note).toBe('Not measured: the latest holdings report on file is for June 2026');
    const thin = history([95, 96, 94, 95, 80], [0.4, 0.4, 0.4, 0.4, 0.4]).map((p, i) => (i < 3 ? { ...p, cap_coverage_pct: 30 } : p));
    expect(styleConsistency(thin, '2026-10-01', rule).consistent).toBeNull();
  });
  it('reads only the reports of the three years up to the scoring month, so an earlier month can be rescored as it stood', () => {
    const h = history([95, 96, 94, 95, 96, 95, 95, 80, 80, 80, 80], Array(11).fill(0.4));
    expect(styleConsistency(h, '2025-06-01', rule)).toMatchObject({ consistent: true, reports: 7 });
    expect(styleConsistency(h, '2025-10-01', rule).consistent).toBe(false);
    expect(styleConsistency(h, '2026-10-01', rule).latest!.as_of).toBe('2026-06-30');
    const old = [pt('2020-03-31', 30, 0.4), pt('2020-06-30', 30, 0.4), pt('2020-09-30', 30, 0.4), ...history([95, 96, 94, 95], [0.4, 0.4, 0.4, 0.4])];
    expect(styleConsistency(old, '2026-10-01', rule).reference!.size).toBe('SMALL');
    expect(boxName('MID', 'VALUE')).toBe('mid-cap value');
  });
});

describe('relative to the peer group\'s own movement', () => {
  const drift = (i: number) => -0.33 + 0.07 * i;
  const six = quarters.slice(-6);
  const trend: GroupTrend = new Map(six.map((q, i) => [quarterKey(q), { size: 60 - i, style: drift(i) }]));
  const follow = (gapSize: number, gapStyle: number, lastSize = gapSize, lastStyle = gapStyle) => six.map((q, i) => pt(q, 60 - i + (i === 5 ? lastSize : gapSize), drift(i) + (i === 5 ? lastStyle : gapStyle)));
  it('names the calendar quarter a report belongs to', () => {
    expect(quarterKey('2026-06-30')).toBe('2026Q2'); expect(quarterKey('2026-07-31')).toBe('2026Q3'); expect(quarterKey('2025-12-31')).toBe('2025Q4'); expect(quarterKey('2026-01-31')).toBe('2026Q1');
  });
  it('does not mark a fund that moved exactly as its group did, though its figures crossed a line', () => {
    const index = follow(0, 0);
    expect(styleConsistency(index, '2026-10-01', rule).consistent).toBe(false);
    const v = styleConsistency(index, '2026-10-01', rule, trend);
    expect(v.consistent).toBe(true);
    expect(v.reference!.style_score).toBeCloseTo(0.02, 6);
    expect(v.note).toBe("Holdings for June 2026 are large-cap blend, where the fund's place among its peers over 5 earlier reports, March 2025 to March 2026 puts it");
  });
  it('marks a fund that left its place among its peers', () => {
    const v = styleConsistency(follow(0, 0, 0, 0.3), '2026-10-01', rule, trend);
    expect(v.consistent).toBe(false);
    expect(v.note).toBe("Holdings for June 2026 are large-cap growth; the fund's place among its peers over 5 earlier reports, March 2025 to March 2026 would put it in large-cap blend. Moved on style (score 0.32 against expected 0.02)");
    const size = styleConsistency(follow(-20, 0, 25, 0), '2026-10-01', rule, trend);
    expect(size.consistent).toBe(false);
    expect(size.note).toMatch(/are mid-cap blend; the fund's place among its peers[\s\S]*would put it in large-cap blend\. Moved on size \(percentile 80 against expected 35\)$/);
  });
  it('keeps a fund\'s usual distance from its peers: a growth fund in a blend group stays growth', () => {
    const v = styleConsistency(follow(0, 0.4), '2026-10-01', rule, trend);
    expect(v.consistent).toBe(true);
    expect(v.reference).toMatchObject({ style: 'GROWTH' });
    expect(v.reference!.style_score).toBeCloseTo(0.42, 6);
  });
  it('measures nothing where the group has no middle for the quarters', () => {
    const thin: GroupTrend = new Map([...trend].slice(0, 2));
    expect(styleConsistency(follow(0, 0), '2026-10-01', rule, thin).consistent).toBeNull();
    expect(styleConsistency(follow(0, 0), '2026-10-01', rule, new Map()).note).toBe('Not measured: no holdings report with enough stock value matched to companies');
  });
});

describe('matching holdings to companies, as the fund profile does', () => {
  const h = (o: Partial<StockHolding>): StockHolding => ({ filing: 0, value: 100, cusip: null, ticker: null, issuer: null, ...o });
  it('fills a missing ticker from the ticker most often reported with the same real CUSIP', () => {
    const list = [h({ cusip: '037833100', ticker: 'AAPL' }), h({ cusip: '037833100', ticker: 'AAPL' }), h({ cusip: '037833100', ticker: 'APPL' }), h({ cusip: '037833100' }), h({ cusip: '594918104' }), h({ cusip: '000000000', issuer: 'Foreign Co' })];
    expect(fillTickers(list)).toEqual({ cleared: 0, filled: 1 });
    expect(list[3]!.ticker).toBe('AAPL');
    expect(list[4]!.ticker).toBeNull();
    expect(list[5]!.ticker).toBeNull();
    expect(isRealCusip('037833100')).toBe(true);
    for (const bad of ['000000000', 'N/A', 'ABCDEFGHI', '12345', null]) expect(isRealCusip(bad), String(bad)).toBe(false);
  });
  it('clears a filler ticker spread over many issuers on placeholder CUSIPs, unless the issuer name carries it', () => {
    const many = Array.from({ length: 51 }, (_, i) => h({ cusip: '000000000', ticker: 'NA', issuer: `Issuer ${i}` }));
    const real = h({ cusip: '000000000', ticker: 'NA', issuer: 'NA Holdings plc' });
    const list = [...many, real, h({ cusip: '037833100', ticker: 'AAPL' })];
    expect(fillTickers(list).cleared).toBe(51);
    expect(many.every((x) => x.ticker === null)).toBe(true);
    expect(real.ticker).toBe('NA');
    expect(list[list.length - 1]!.ticker).toBe('AAPL');
  });
});

