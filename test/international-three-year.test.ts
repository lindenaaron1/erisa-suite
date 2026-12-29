import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { SettingsSchema } from '../src/config/settings.js';
import { internationalGroup, intlPlacementBasis, type FundFacts } from '../src/engine/classify.js';
import { intlLongerTermPosition, intlPositionRuleOf, intlPositionsFrom, intlReadingOf, intlReferenceScale, type IntlPoint } from '../src/engine/intl-history.js';
import { readIntlDataset, type IntlFiling, type IntlRefs } from '../src/ingest/intl-style-history.js';
import { intlStyleAgainstGroup, intlStyleFor, intlStyleRuleOf, styleWithInternational, type IntlReading } from '../src/engine/intl-style.js';

const settings = defaultSettings();
const peers = settings.peers;
const onPeers = { ...peers, intlLongerTermPlacement: true };

const A = 'GB0000000001', Bi = 'JP0000000002', C = 'DE0000000003', D = 'FR0000000004', E = 'IT0000000005', F = 'ES0000000006', X = 'CH0000000099';
const SETS = { standard: ['S_STD'], small: ['S_SM1', 'S_SM2'], value: ['S_VAL'], growth: ['S_GRO'] };
const SHARES = { standardPct: 85, smallPct: 14 };
const REF = [
  { series: 'S_STD', isin: A, v: 600 }, { series: 'S_STD', isin: Bi, v: 300 }, { series: 'S_STD', isin: C, v: 100 },
  { series: 'S_STD', isin: 'N/A', v: 500 }, { series: 'S_STD', isin: null, v: 400 }, { series: 'S_STD', isin: 'GB0000000077', v: 0 },
  { series: 'S_SM1', isin: C, v: 50 }, { series: 'S_SM1', isin: D, v: 30 }, { series: 'S_SM1', isin: E, v: 10 },
  { series: 'S_SM2', isin: D, v: 20 }, { series: 'S_SM2', isin: F, v: 20 },
  { series: 'S_VAL', isin: A, v: 200 }, { series: 'S_VAL', isin: Bi, v: 100 },
  { series: 'S_GRO', isin: A, v: 100 }, { series: 'S_GRO', isin: C, v: 300 },
];

describe('the settings (off by default)', () => {
  it('the margin before a group changes: 1 point of size and 0.04 of style tilt', () => {
    expect(peers.intlChangeMarginPoints).toBe(1);
    expect(peers.intlChangeStyleMargin).toBe(0.04);
    expect(peers.peerChangeStyleMargin / peers.valueGrowthNeutralBand * peers.intlStyleNeutralBand).toBeCloseTo(peers.intlChangeStyleMargin, 10);
    expect(peers.intlChangeMarginPoints).toBe(peers.peerChangeMarginPoints);
  });
  it('the three-year rule is the U.S. one: 36 months, at least 4 reports, and the placement\'s own 40% matched; its last report no more than the style test\'s 9 months before the latest', () => {
    expect(intlPositionRuleOf(peers, settings.scoring)).toEqual({ lookbackMonths: 36, minReports: 4, minCoveragePct: 40, maxGapMonths: 9 });
    expect(intlPositionRuleOf({ ...peers, intlMinCoveragePct: 55 }, { ...settings.scoring, styleMinReports: 6, styleMaxAgeMonths: 12 })).toEqual({ lookbackMonths: 36, minReports: 6, minCoveragePct: 55, maxGapMonths: 12 });
  });
});

describe('one report read on the reference index funds, as the profile reads the latest (universe.ts internationalMeasures)', () => {
  it('the size scale and the style tilt of the reference funds\' stocks, worked by hand', () => {
    const s = intlReferenceScale(REF, SETS, SHARES)!;
    expect(s.size.get(A)).toBeCloseTo(25.5, 10);
    expect(s.size.get(Bi)).toBeCloseTo(63.75, 10);
    expect(s.size.get(C)).toBeCloseTo(80.75, 10);
    expect(s.size.get(E)).toBeCloseTo(97.25, 10);
    expect(s.size.get(F)).toBeCloseTo(88.5, 10);
    expect(s.size.get(D)).toBeCloseTo((90.25 + 95.5) / 2, 10);
    expect(s.tilt.get(A)).toBeCloseTo(-5 / 11, 10);
    expect(s.tilt.get(Bi)).toBeCloseTo(-1, 10);
    expect(s.tilt.get(C)).toBeCloseTo(1, 10);
    expect(s.tilt.has(D)).toBe(false);
    expect([...s.size.keys()].sort()).toEqual([A, Bi, C, D, E, F].sort());
  });
  it('no scale without the standard, the value or the growth fund (the profile skips its measures then)', () => {
    expect(intlReferenceScale(REF.filter((h) => h.series !== 'S_STD'), SETS, SHARES)).toBeNull();
    expect(intlReferenceScale(REF.filter((h) => h.series !== 'S_VAL'), SETS, SHARES)).toBeNull();
    expect(intlReferenceScale(REF.filter((h) => h.series !== 'S_GRO'), SETS, SHARES)).toBeNull();
    expect(intlReferenceScale(REF.filter((h) => !h.series.startsWith('S_SM')), SETS, SHARES)).not.toBeNull();
  });
  it('a fund\'s reading: the value-weighted middle place on the scale, the weighted tilt, and the shares matched', () => {
    const s = intlReferenceScale(REF, SETS, SHARES)!;
    const r = intlReadingOf([{ v: 60, isin: A }, { v: 50, isin: Bi }, { v: 80, isin: D }, { v: 20, isin: X }, { v: 10, isin: null }], s)!;
    expect(r.size_percentile).toBeCloseTo(63.75, 10);
    expect(r.size_coverage_pct).toBeCloseTo((100 * 190) / 220, 10);
    expect(r.style_tilt).toBeCloseTo(-85 / 121, 10);
    expect(r.style_coverage_pct).toBeCloseTo(50, 10);
    expect(r.foreign_equity_value).toBe(220);
  });
  it('nothing matched: no size and no tilt, 0% matched; no holdings: no reading', () => {
    const s = intlReferenceScale(REF, SETS, SHARES)!;
    expect(intlReadingOf([{ v: 20, isin: X }], s)).toEqual({ size_percentile: null, size_coverage_pct: 0, style_tilt: null, style_coverage_pct: 0, foreign_equity_value: 20 });
    expect(intlReadingOf([], s)).toBeNull();
    expect(intlReadingOf([{ v: 0, isin: A }], s)).toBeNull();
  });
});

const tsv = (head: string[], rows: string[][]) => Buffer.from([head.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n') + '\n');
const HOLD = ['ACCESSION_NUMBER', 'HOLDING_ID', 'ISSUER_NAME', 'ASSET_CAT', 'ISSUER_TYPE', 'INVESTMENT_COUNTRY', 'CURRENCY_VALUE'];
const HOLDINGS = tsv(HOLD, [
  ['R_STD_OLD', 'h0', 'a', 'EC', 'CORP', 'GB', '999'],
  ['R_STD', 'h1', 'a', 'EC', 'CORP', 'GB', '600'], ['R_STD', 'h2', 'b', 'EC', 'CORP', 'JP', '300'], ['R_STD', 'h3', 'c', 'EC', 'CORP', 'DE', '100'],
  ['R_SM', 'h4', 'c', 'EC', 'CORP', 'DE', '50'], ['R_SM', 'h5', 'd', 'EC', 'CORP', 'FR', '30'], ['R_SM', 'h6', 'e', 'EC', 'CORP', 'IT', '10'],
  ['R_VAL', 'h7', 'a', 'EC', 'CORP', 'GB', '200'], ['R_VAL', 'h8', 'b', 'EC', 'CORP', 'JP', '100'],
  ['R_GRO', 'h9', 'a', 'EC', 'CORP', 'GB', '100'], ['R_GRO', 'h10', 'c', 'EC', 'CORP', 'DE', '300'],
  ['F1', 'h11', 'a', 'EC', 'CORP', 'GB', '999'],
  ['F2', 'h12', 'a', 'EC', 'CORP', 'GB', '60'], ['F2', 'h13', 'b', 'EP', 'CORP', 'JP', '50'], ['F2', 'h14', 'd', 'EC', 'CORP', 'FR', '80'], ['F2', 'h15', 'x', 'EC', 'CORP', 'CH', '20'],
  ['F2', 'h16', 'k', 'EC', 'CORP', 'KR', '10'], ['F2', 'h17', 'us', 'EC', 'CORP', 'US', '100'], ['F2', 'h18', 'fund', 'EC', 'RF', 'IE', '40'], ['F2', 'h19', 'bond', 'DBT', 'CORP', 'GB', '70'],
  ['F2', 'h20', 'none', 'EC', 'CORP', '', '30'], ['F2', 'h21', 'zero', 'EC', 'CORP', 'GB', '0'],
  ['G1', 'h22', 'us only', 'EC', 'CORP', 'US', '100'],
  ['H1', 'h24', 'us', 'EC', 'CORP', 'US', '95'], ['H1', 'h25', 'a', 'EC', 'CORP', 'GB', '5'],
  ['Z9', 'h23', 'not a filing of the data set', 'EC', 'CORP', 'GB', '100'],
]);
const IDS = tsv(['HOLDING_ID', 'IDENTIFIER_ISIN', 'IDENTIFIER_TICKER'], [
  ['h0', A, ''], ['h1', A, ''], ['h2', Bi, ''], ['h3', C, ''], ['h4', C, ''], ['h5', D, ''], ['h6', E, ''], ['h7', A, ''], ['h8', Bi, ''], ['h9', A, ''], ['h10', C, ''],
  ['h11', A, ''], ['h12', '', 'TKR'], ['h12', A, ''], ['h12', X, ''], ['h13', Bi, ''], ['h14', D, ''], ['h15', X, ''], ['h16', '', 'KRX'], ['h17', A, ''], ['h18', 'IE00000000F1', ''], ['h23', A, ''],
  ['h25', A, ''],
]);
const FILINGS: IntlFiling[] = [
  { accession: 'R_STD_OLD', series_id: 'S_ACWX', report_date: '2026-04-30', filing_date: '2026-06-25' },
  { accession: 'R_STD', series_id: 'S_ACWX', report_date: '2026-07-31', filing_date: '2026-09-25' },
  { accession: 'R_SM', series_id: 'S_SCZ', report_date: '2026-07-31', filing_date: '2026-09-25' },
  { accession: 'R_VAL', series_id: 'S_EFV', report_date: '2026-07-31', filing_date: '2026-09-25' },
  { accession: 'R_GRO', series_id: 'S_EFG', report_date: '2026-07-31', filing_date: '2026-09-25' },
  { accession: 'F1', series_id: 'S_F', report_date: '2026-06-30', filing_date: '2026-08-20' },
  { accession: 'F2', series_id: 'S_F', report_date: '2026-06-30', filing_date: '2026-08-27' },
  { accession: 'G1', series_id: 'S_G', report_date: '2026-06-30', filing_date: '2026-08-20' },
  { accession: 'H1', series_id: 'S_H', report_date: '2026-06-30', filing_date: '2026-08-20' },
];
const REFS: IntlRefs = { standard: [{ ticker: 'ACWX', series_id: 'S_ACWX' }], small: [{ ticker: 'SCZ', series_id: 'S_SCZ' }, { ticker: 'VSS', series_id: 'S_VSS' }], value: [{ ticker: 'EFV', series_id: 'S_EFV' }], growth: [{ ticker: 'EFG', series_id: 'S_EFG' }] };
const zipOf = (files: Record<string, Buffer>) => ({ streamed: [] as string[], async *stream(name: string) { this.streamed.push(name); const b = files[name]; if (!b) throw new Error(`no ${name}`); for (let i = 0; i < b.length; i += 37) yield b.subarray(i, i + 37); } });

describe('one data set read by the history job (readIntlDataset), as the U.S. history job reads it', () => {
  it('each fund report\'s reading on that data set\'s own reference reports; a report filed twice: the later filing stands', async () => {
    const zip = zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS });
    const r = await readIntlDataset(zip, FILINGS, REFS, SHARES, '2026q3');
    expect(r.skipped).toBeNull();
    expect(zip.streamed).toEqual(['FUND_REPORTED_HOLDING.tsv', 'IDENTIFIERS.tsv']);
    const f = r.rows.find((x) => x.series_id === 'S_F')!;
    expect(f).toMatchObject({ series_id: 'S_F', as_of: '2026-06-30', accession: 'F2', dataset: '2026q3', foreign_equity_value: 220 });
    expect(f.size_percentile).toBeCloseTo(63.75, 10);
    expect(f.size_coverage_pct).toBeCloseTo((100 * 190) / 220, 10);
    expect(f.style_tilt).toBeCloseTo(-85 / 121, 10);
    expect(f.style_coverage_pct).toBeCloseTo(50, 10);
    expect(r.rows.find((x) => x.series_id === 'S_G')).toBeUndefined();
    expect(r.rows.map((x) => `${x.series_id} ${x.as_of}`).sort()).toEqual(['S_ACWX 2026-04-30', 'S_ACWX 2026-07-31', 'S_EFG 2026-07-31', 'S_EFV 2026-07-31', 'S_F 2026-06-30', 'S_SCZ 2026-07-31']);
    expect(r.refReports).toEqual(['ACWX 2026-07-31', 'SCZ 2026-07-31', 'EFV 2026-07-31', 'EFG 2026-07-31']);
    expect(r.counts.reports).toBe(6);
  });
  it('the older report of a reference fund in the same data set is read as a fund, not as the reference', async () => {
    const r = await readIntlDataset(zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS }), FILINGS, REFS, SHARES, '2026q3');
    const old = r.rows.find((x) => x.series_id === 'S_ACWX' && x.as_of === '2026-04-30')!;
    expect(old.size_percentile).toBeCloseTo(25.5, 10);
    expect(old.foreign_equity_value).toBe(999);
  });
  it('no reference report of the standard, value or growth fund in the data set: nothing is read, and it says why', async () => {
    const r = await readIntlDataset(zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS }), FILINGS.filter((x) => x.accession !== 'R_VAL'), REFS, SHARES, '2026q3');
    expect(r.rows).toEqual([]);
    expect(r.skipped).toMatch(/EFV/);
  });
  it('only a report the profile would read as international: stocks held, and 40% or more of its stocks and bonds foreign', async () => {
    const r = await readIntlDataset(zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS }), FILINGS, REFS, SHARES, '2026q3');
    expect(r.rows.find((x) => x.series_id === 'S_H')).toBeUndefined();
    expect(r.rows.find((x) => x.series_id === 'S_F')).toBeDefined();
  });
  it('asked, the reader names each report it read foreign stock in but left out under the 40% line (the comparison counts them); the job does not ask', async () => {
    const below = new Set<string>();
    const r = await readIntlDataset(zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS }), FILINGS, REFS, SHARES, '2026q3', { belowLine: below });
    expect([...below]).toEqual(['S_H|2026-06-30']);
    expect(r.counts.below_line).toBe(1);
    const plain = await readIntlDataset(zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS }), FILINGS, REFS, SHARES, '2026q3');
    expect(plain.counts.below_line).toBe(1);
    expect(plain.rows).toEqual(r.rows);
  });
  it('a quarter in which a small-company reference fund filed no report says so', async () => {
    const r = await readIntlDataset(zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS }), FILINGS, REFS, SHARES, '2026q3');
    expect(r.notes).toEqual(['VSS filed no report in this data set, so the small-company part of its size scale rests on SCZ alone']);
  });
  it('each row keeps the filing date of the filing it was read from', async () => {
    const r = await readIntlDataset(zipOf({ 'FUND_REPORTED_HOLDING.tsv': HOLDINGS, 'IDENTIFIERS.tsv': IDS }), FILINGS, REFS, SHARES, '2026q3');
    expect(r.rows.find((x) => x.series_id === 'S_F')?.filing_date).toBe('2026-08-27');
  });
});

describe('the three-year position (intlLongerTermPosition): the middle reading of about three years of reports', () => {
  const rule = { lookbackMonths: 36, minReports: 4, minCoveragePct: 40, maxGapMonths: 9 };
  const P = (as_of: string, size: number | null, sizeCov: number | null, tilt: number | null, styleCov: number | null): IntlPoint => ({ as_of, size_percentile: size, size_coverage_pct: sizeCov, style_tilt: tilt, style_coverage_pct: styleCov });
  const points = [
    P('2023-03-31', 90, 80, 0.5, 80),
    P('2023-09-30', 50, 80, 0.30, 80),
    P('2024-03-31', 52, 85, 0.28, 30),
    P('2024-09-30', 55, 30, 0.25, 80),
    P('2025-03-31', 60, 90, 0.10, 90),
    P('2025-09-30', 62, 90, 0.12, 85),
    P('2026-06-30', 58, 88, 0.15, 82),
  ];
  it('size and tilt are the middle readings of the reports in the 36 months to the last one, each with 40% or more matched', () => {
    expect(intlLongerTermPosition(points, rule)).toEqual({ size: 58, tilt: 0.15, reports: 5, styleReports: 5, from: '2023-09-30', to: '2026-06-30' });
  });
  it('fewer than 4 usable reports: no position', () => {
    expect(intlLongerTermPosition(points.slice(4), rule)).toBeNull();
    expect(intlLongerTermPosition([], rule)).toBeNull();
  });
  it('fewer than 4 reports read for style: the size stands, the tilt does not (the latest report\'s is then used)', () => {
    const few = points.map((p) => (p.as_of < '2025-09-30' ? { ...p, style_coverage_pct: 10 } : p));
    expect(intlLongerTermPosition(few, rule)).toEqual({ size: 58, tilt: null, reports: 5, styleReports: 2, from: '2023-09-30', to: '2026-06-30' });
  });
  it('intlPositionsFrom: the profile\'s own latest reading stands for its report; earlier reports from the history; nothing after it', () => {
    const H = (as_of: string, size: number) => ({ series_id: 'S1', ...P(as_of, size, 90, 0.1, 90) });
    const history = [H('2024-03-31', 52), H('2024-09-30', 55), H('2025-03-31', 60), H('2025-09-30', 62), H('2026-06-30', 10), H('2026-09-30', 99), { series_id: 'S2', ...P('2025-03-31', 40, 90, 0, 90) }];
    const latest = [{ series_id: 'S1', ...P('2026-06-30', 58, 88, 0.15, 82) }, { series_id: 'S3', ...P('2026-06-30', 30, 90, 0, 90) }];
    const m = intlPositionsFrom(history, latest, rule);
    expect(m.get('S1')).toEqual({ size: 58, tilt: 0.1, reports: 5, styleReports: 5, from: '2024-03-31', to: '2026-06-30' });
    expect(m.has('S2')).toBe(false);
    expect(m.has('S3')).toBe(false);
  });
  it('exactly 4 reports make a position, 3 do not; exactly 40% matched counts, 39.9 does not', () => {
    const four = [P('2025-09-30', 50, 40, 0.1, 40), P('2025-12-31', 52, 41, 0.1, 41), P('2026-03-31', 54, 90, 0.1, 90), P('2026-06-30', 56, 90, 0.1, 90)];
    expect(intlLongerTermPosition(four, rule)).toEqual({ size: 53, tilt: 0.1, reports: 4, styleReports: 4, from: '2025-09-30', to: '2026-06-30' });
    expect(intlLongerTermPosition(four.slice(1), rule)).toBeNull();
    expect(intlLongerTermPosition([{ ...four[0]!, size_coverage_pct: 39.9 }, ...four.slice(1)], rule)).toBeNull();
    expect(intlLongerTermPosition([{ ...four[0]!, style_coverage_pct: 39.9 }, ...four.slice(1)], rule)).toEqual({ size: 53, tilt: null, reports: 4, styleReports: 3, from: '2025-09-30', to: '2026-06-30' });
  });
  it('a report 35 months before the last is in the 36 months, one 36 months before is not', () => {
    const tail = [P('2025-12-31', 52, 90, 0.1, 90), P('2026-03-31', 54, 90, 0.1, 90), P('2026-06-30', 56, 90, 0.1, 90)];
    expect(intlLongerTermPosition([P('2023-07-31', 50, 90, 0.1, 90), ...tail], rule)?.reports).toBe(4);
    expect(intlLongerTermPosition([P('2023-06-30', 50, 90, 0.1, 90), ...tail], rule)).toBeNull();
  });
  it('no three-year tilt when the last report read for style is more than 9 months before the latest report; the size stands', () => {
    const H = (as_of: string, sc: number) => ({ series_id: 'S1', ...P(as_of, 50, 90, -0.3, sc) });
    const history = [H('2023-08-31', 90), H('2023-11-30', 90), H('2024-02-29', 90), H('2024-05-31', 90), H('2024-07-31', 90), H('2025-03-31', 10), H('2025-09-30', 10), H('2026-03-31', 10)];
    const pos = intlPositionsFrom(history, [{ series_id: 'S1', ...P('2026-07-31', 50, 90, 0.3, 10) }], rule).get('S1')!;
    expect(pos.size).toBe(50);
    expect(pos.tilt).toBeNull();
    expect(pos.styleReports).toBe(5);
    const recent = intlPositionsFrom([...history.slice(0, 4), H('2025-10-31', 90)], [{ series_id: 'S1', ...P('2026-07-31', 50, 90, 0.3, 10) }], rule).get('S1')!;
    expect(recent.tilt).toBe(-0.3);
  });
  it('no position when its last report with 40% matched is more than 9 months before the latest report (an unreadable latest report does not leave the fund on old reports)', () => {
    const H = (as_of: string) => ({ series_id: 'S1', ...P(as_of, 50, 90, 0.1, 90) });
    const history = [H('2024-06-30'), H('2024-09-30'), H('2024-12-31'), H('2025-03-31'), H('2025-06-30')];
    const latestAt = (as_of: string) => [{ series_id: 'S1', ...P(as_of, 60, 10, 0.2, 10) }];
    expect(intlPositionsFrom(history, latestAt('2026-03-31'), rule).get('S1')?.to).toBe('2025-06-30');
    expect(intlPositionsFrom(history, latestAt('2026-04-30'), rule).has('S1')).toBe(false);
  });
});

const fund = (o: Partial<FundFacts>): FundFacts => ({ name: 'Acme International Equity Fund (made up)', intlSizePercentile: 40, intlSizeCoveragePct: 85, intlStyleTilt: 0, intlStyleCoveragePct: 80, currentGroup: null, intlLongerTerm: null, ...o } as unknown as FundFacts);
const LT = (size: number | null, tilt: number | null, reports = 6, styleReports = 6) => ({ sizePercentile: size, styleTilt: tilt, reports, styleReports });
const TILT_WORDS = 'the value and growth index funds, EFV and EFG: each stock counts -1 if only EFV holds it, +1 if only EFG holds it, and in between if both hold it; blend within 0.20 of zero';

describe('the placement with the setting off: exactly as without the rule, whatever the three-year readings say', () => {
  it('a grid of latest readings, three-year readings, current groups and names gives the same group and reason as with none', () => {
    const lts = [null, LT(60, 0.1), LT(90, -0.9), LT(10, 0.9), LT(null, 0.5), LT(71, 0.22, 4, 2)];
    for (const size of [10, 69.9, 70, 70.1, 95, null]) for (const tilt of [-0.5, -0.2, -0.15, 0, 0.15, 0.2, 0.5, null]) for (const cur of [null, 'INTL_LARGE_VALUE', 'INTL_SMALL_MID_BLEND', 'US_LARGE_BLEND'])
      for (const name of ['Acme International Fund', 'Acme International Value Fund', 'Acme International Growth Fund']) {
        const bare = internationalGroup(fund({ name, intlSizePercentile: size, intlStyleTilt: tilt, currentGroup: cur }), peers);
        for (const lt of lts) expect(internationalGroup(fund({ name, intlSizePercentile: size, intlStyleTilt: tilt, currentGroup: cur, intlLongerTerm: lt }), peers)).toEqual(bare);
      }
  });
  it('with the setting on but no three-year position on file, also exactly as without the rule', () => {
    for (const lt of [null, LT(null, 0.3)]) for (const cur of [null, 'INTL_LARGE_BLEND'])
      expect(internationalGroup(fund({ intlSizePercentile: 75, intlStyleTilt: 0.3, currentGroup: cur, intlLongerTerm: lt }), onPeers)).toEqual(internationalGroup(fund({ intlSizePercentile: 75, intlStyleTilt: 0.3, currentGroup: cur }), peers));
  });
});

describe('the placement with the setting on: the three-year readings, with a margin', () => {
  it('size and tilt from about three years of reports, not the latest one', () => {
    const g = internationalGroup(fund({ intlSizePercentile: 75, intlStyleTilt: 0.3, intlLongerTerm: LT(60, 0.1, 12, 11) }), onPeers);
    expect(g.code).toBe('INTL_LARGE_BLEND');
    expect(g.how).toBe(`size percentile 60 of its foreign holdings among the stocks of the reference index funds, ACWX, SCZ and VSS (0 is the largest company; large up to 70), the middle reading of its 12 holdings reports over about three years (latest report 75, 85% matched); style tilt 0.10 (${TILT_WORDS}), the middle reading of 11 holdings reports over about three years (latest report 0.30)`);
    expect(internationalGroup(fund({ intlSizePercentile: 75, intlStyleTilt: 0.3 }), onPeers).code).toBe('INTL_SMALL_MID_BLEND');
  });
  it('the margin keeps a fund in its group until its three-year reading is more than 1 point of size past the line', () => {
    const at = (size: number, cur: string | null) => internationalGroup(fund({ intlLongerTerm: LT(size, 0), currentGroup: cur }), onPeers);
    expect(at(70.8, 'INTL_LARGE_BLEND').code).toBe('INTL_LARGE_BLEND');
    expect(at(70.8, 'INTL_LARGE_BLEND').how).toMatch(/; kept among large companies by the margin before a group changes: its three-year size reading, 70\.8, is not more than 1 percentile point past the line at 70$/);
    expect(at(70.8, 'INTL_LARGE_BLEND').how).not.toMatch(/U\.S\. funds/);
    expect(at(71.2, 'INTL_LARGE_BLEND').code).toBe('INTL_SMALL_MID_BLEND');
    expect(at(69.2, 'INTL_SMALL_MID_BLEND').code).toBe('INTL_SMALL_MID_BLEND');
    expect(at(68.8, 'INTL_SMALL_MID_BLEND').code).toBe('INTL_LARGE_BLEND');
    expect(at(70.8, null).code).toBe('INTL_SMALL_MID_BLEND');
    expect(at(70.8, 'INTL_REGION').code).toBe('INTL_SMALL_MID_BLEND');
    expect(at(70.8, 'US_LARGE_BLEND').code).toBe('INTL_SMALL_MID_BLEND');
    expect(at(70.8, null).how).not.toContain('kept');
  });
  it('and until it is more than 0.04 of style tilt past a style line', () => {
    const at = (tilt: number, cur: string | null) => internationalGroup(fund({ intlLongerTerm: LT(40, tilt), currentGroup: cur }), onPeers).code;
    expect(at(-0.18, 'INTL_LARGE_VALUE')).toBe('INTL_LARGE_VALUE');
    expect(at(-0.15, 'INTL_LARGE_VALUE')).toBe('INTL_LARGE_BLEND');
    expect(at(0.22, 'INTL_LARGE_BLEND')).toBe('INTL_LARGE_BLEND');
    expect(at(0.25, 'INTL_LARGE_BLEND')).toBe('INTL_LARGE_GROWTH');
    expect(at(-0.23, 'INTL_LARGE_BLEND')).toBe('INTL_LARGE_BLEND');
    expect(at(-0.25, 'INTL_LARGE_BLEND')).toBe('INTL_LARGE_VALUE');
    expect(at(0.17, 'INTL_LARGE_GROWTH')).toBe('INTL_LARGE_GROWTH');
    expect(at(0.15, 'INTL_LARGE_GROWTH')).toBe('INTL_LARGE_BLEND');
    expect(at(-0.18, 'INTL_SMALL_MID_VALUE')).toBe('INTL_LARGE_BLEND');
    expect(at(-0.18, null)).toBe('INTL_LARGE_BLEND');
  });
  it('the margin\'s words are true for each case: a style kept on three years, on the latest report alone, a size kept while the style moves, both kept', () => {
    const g = (o: Partial<FundFacts>) => internationalGroup(fund(o), onPeers);
    const blend = g({ intlLongerTerm: LT(40, 0.22), currentGroup: 'INTL_LARGE_BLEND' });
    expect(blend.code).toBe('INTL_LARGE_BLEND');
    expect(blend.how).toMatch(/; kept as blend by the margin before a group changes: its three-year style tilt, 0\.22, is not more than 0\.04 past the line at 0\.20$/);
    const latest = g({ intlStyleTilt: -0.18, intlStyleCoveragePct: 80, currentGroup: 'INTL_LARGE_VALUE', intlLongerTerm: LT(40, null, 6, 2) });
    expect(latest.code).toBe('INTL_LARGE_VALUE');
    expect(latest.how).toMatch(/; kept as value by the margin before a group changes: its latest report's style tilt, -0\.18, is not more than 0\.04 past the line at -0\.20$/);
    expect(latest.how).not.toContain('three-year style tilt');
    const moved = g({ intlLongerTerm: LT(70.5, -0.3, 8, 8), currentGroup: 'INTL_LARGE_BLEND' });
    expect(moved.code).toBe('INTL_LARGE_VALUE');
    expect(moved.how).toMatch(/; kept among large companies by the margin before a group changes: its three-year size reading, 70\.5, is not more than 1 percentile point past the line at 70$/);
    expect(moved.how).not.toMatch(/kept as|kept in/);
    const both = g({ intlLongerTerm: LT(70.5, -0.18, 8, 8), currentGroup: 'INTL_LARGE_VALUE' });
    expect(both.code).toBe('INTL_LARGE_VALUE');
    expect(both.how).toMatch(/; kept among large companies by the margin before a group changes: its three-year size reading, 70\.5, is not more than 1 percentile point past the line at 70; kept as value by the margin before a group changes: its three-year style tilt, -0\.18, is not more than 0\.04 past the line at -0\.20$/);
    const smallKept = g({ intlLongerTerm: LT(69.5, 0), currentGroup: 'INTL_SMALL_MID_BLEND' });
    expect(smallKept.code).toBe('INTL_SMALL_MID_BLEND');
    expect(smallKept.how).toMatch(/; kept among small and mid-size companies by the margin before a group changes: its three-year size reading, 69\.5, is not more than 1 percentile point past the line at 70$/);
  });
  it('with both margins set to 0, the lines as they are', () => {
    const z = { ...onPeers, intlChangeMarginPoints: 0, intlChangeStyleMargin: 0 };
    expect(internationalGroup(fund({ intlLongerTerm: LT(70.8, 0), currentGroup: 'INTL_LARGE_BLEND' }), z).code).toBe('INTL_SMALL_MID_BLEND');
    expect(internationalGroup(fund({ intlLongerTerm: LT(40, -0.18), currentGroup: 'INTL_LARGE_VALUE' }), z).code).toBe('INTL_LARGE_BLEND');
  });
  it('an index fund whose index names small or mid-size companies stays small and mid-size, as without the rule', () => {
    expect(internationalGroup(fund({ intlLongerTerm: LT(30, 0) }), onPeers, 'MSCI EAFE Small Cap Index').code).toBe('INTL_SMALL_MID_BLEND');
  });
  it('the name rule reads the three-year tilt: a value name counts unless the tilt is more than 0.10 on the growth side', () => {
    const v = (tilt: number) => internationalGroup(fund({ name: 'Acme International Value Fund', intlStyleTilt: -0.5, intlLongerTerm: LT(40, tilt) }), onPeers);
    expect(v(0.05).code).toBe('INTL_LARGE_VALUE');
    expect(v(0.05).how).toContain(`value by its own name or index, style tilt 0.05 (${TILT_WORDS}), the middle reading of 6 holdings reports over about three years (latest report -0.50)`);
    expect(v(0.15).code).toBe('INTL_LARGE_BLEND');
  });
  it('fewer than 4 reports read for style: the tilt of the latest report, and the reason says so', () => {
    const g = internationalGroup(fund({ intlStyleTilt: 0.3, intlLongerTerm: LT(40, null, 6, 2) }), onPeers);
    expect(g.code).toBe('INTL_LARGE_GROWTH');
    expect(g.how).toContain(`style tilt 0.30 (${TILT_WORDS}; 80% matched; the latest report only: 2 of its holdings reports over about three years were read for style, too few for a three-year reading)`);
    const old = internationalGroup(fund({ intlStyleTilt: 0.3, intlLongerTerm: LT(40, null, 6, 5) }), onPeers);
    expect(old.code).toBe('INTL_LARGE_GROWTH');
    expect(old.how).toContain(`style tilt 0.30 (${TILT_WORDS}; 80% matched; the latest report only: 5 of its holdings reports over about three years were read for style, too few, or the last of them too long before the latest report, for a three-year reading)`);
  });
  it('a fund placed on a three-year size but the latest report\'s tilt is recorded as placed on no three-year style reading', () => {
    expect(intlPlacementBasis(fund({ intlLongerTerm: LT(40, null, 6, 5) }), onPeers)).toEqual({ reports: 6, styleReports: 0 });
    expect(intlPlacementBasis(fund({ intlLongerTerm: LT(40, 0.1, 6, 5) }), onPeers)).toEqual({ reports: 6, styleReports: 5 });
    expect(intlPlacementBasis(fund({ intlLongerTerm: LT(40, 0.1, 6, 5) }), peers)).toBeNull();
  });
  it('a three-year size with no latest reading on file: the latest is said to be unmeasured', () => {
    const g = internationalGroup(fund({ intlSizePercentile: null, intlSizeCoveragePct: 10, intlStyleTilt: null, intlLongerTerm: LT(40, -0.3) }), onPeers);
    expect(g.code).toBe('INTL_LARGE_VALUE');
    expect(g.how).toContain('the middle reading of its 6 holdings reports over about three years (latest report: too few holdings matched to measure)');
  });
});

describe('the style test', () => {
  const on = { ...settings.scoring, internationalStyleScored: true };
  const reading = (o: Partial<IntlReading> = {}): IntlReading => ({ as_of: '2026-06-30', size_percentile: 30, size_coverage_pct: 85, style_tilt: 0.3, style_coverage_pct: 80, ...o });
  it('with the placement setting off, the test\'s rule is the plain style test\'s', () => {
    expect(intlStyleRuleOf(peers, on)).toEqual({ largeMaxPct: 70, neutralBand: 0.2, nameTolerance: 0.1, minCoveragePct: 40, maxAgeMonths: 9, refs: { standard: ['ACWX'], small: ['SCZ', 'VSS'], value: ['EFV'], growth: ['EFG'] }, borderline: { sizePoints: 2, tilt: 0.04 } });
    expect('longerTerm' in intlStyleRuleOf(peers, on)).toBe(false);
  });
  const placed = (o: Partial<IntlReading> = {}): IntlReading => reading({ run_placement_on: true, placed_by_hand: false, placed_reports_3y: 8, placed_style_reports_3y: 8, size_3y: 40, tilt_3y: 0.15, reports_3y: 8, style_reports_3y: 8, ...o });
  const NO_RUN = 'Not measured: no peer run that placed international funds on about three years of their holdings has run yet, so the fund\'s peer group was set from its latest holdings report alone';
  const BY_HAND = 'Not measured: the fund was placed in its peer group by hand, not on about three years of its holdings';
  const FEW = 'Not measured: when its peer group was set, too few of the fund\'s holdings reports over about three years could be read on the reference index funds (ACWX, SCZ, VSS, EFV and EFG) for size and for style (4 or more are needed, the last no more than 9 months before its latest report), so the group was set, in whole or in part, from its latest report alone';
  const onV = { ...on, intlStyleOnThreeYearReading: true };
  it('scoring.intlStyleOnThreeYearReading is off by default and reads true only when set', () => {
    expect(settings.scoring.intlStyleOnThreeYearReading).toBe(false);
    expect(SettingsSchema.parse({ scoring: { intlStyleOnThreeYearReading: true } }).scoring.intlStyleOnThreeYearReading).toBe(true);
  });
  it('with it on, the rule carries the placement\'s own figures: 4 reports, the margin, the reference funds\' names, and which test', () => {
    const lt = { minReports: 4, sizeMargin: 1, styleMargin: 0.04, standardFunds: ['ACWX'], smallFunds: ['SCZ', 'VSS'], valueFunds: ['EFV'], growthFunds: ['EFG'] };
    expect(intlStyleRuleOf(onPeers, on).longerTerm).toEqual({ ...lt, onThreeYearReading: false });
    expect(intlStyleRuleOf(onPeers, onV).longerTerm).toEqual({ ...lt, onThreeYearReading: true });
    expect('longerTerm' in intlStyleRuleOf(peers, on)).toBe(false);
  });
  it('a fund the peer run in effect did not place on three years is not judged, whatever the counts now say, and the note says why', () => {
    for (const rule of [intlStyleRuleOf(onPeers, on), intlStyleRuleOf(onPeers, onV)]) {
      const cases: Array<[IntlReading, string]> = [
        [reading(), NO_RUN], [reading({ reports_3y: 8, style_reports_3y: 8, size_3y: 40, tilt_3y: 0.15 }), NO_RUN], [placed({ run_placement_on: false }), NO_RUN], [placed({ run_placement_on: null }), NO_RUN],
        [placed({ placed_by_hand: true }), BY_HAND],
        [placed({ placed_reports_3y: null }), FEW], [placed({ placed_reports_3y: 3 }), FEW], [placed({ placed_style_reports_3y: 3 }), FEW], [placed({ placed_style_reports_3y: undefined }), FEW],
      ];
      for (const [r, note] of cases) {
        const v = intlStyleAgainstGroup(r, '2026-10-01', 'INTL_LARGE_VALUE', rule);
        expect(v.consistent).toBeNull();
        expect(v.note).toBe(note);
      }
    }
  });
  it('with the placement on, a fund the run placed on three years is judged so: its latest report against its group, no margin', () => {
    const ruleOn = intlStyleRuleOf(onPeers, on); const ruleOff = intlStyleRuleOf(peers, on);
    const strip = (r: IntlReading) => { const { run_placement_on: _a, placed_by_hand: _b, placed_reports_3y: _c, placed_style_reports_3y: _d, size_3y: _e, tilt_3y: _f, reports_3y: _g, style_reports_3y: _h, ...rest } = r; return rest as IntlReading; };
    for (const size of [30, 69.9, 70.5, 90]) for (const tilt of [-0.3, -0.18, -0.15, 0, 0.15, 0.25]) for (const group of ['INTL_LARGE_VALUE', 'INTL_LARGE_BLEND', 'INTL_LARGE_GROWTH']) for (const named of [null, 'VALUE', 'GROWTH'] as const) {
      const r = placed({ size_percentile: size, style_tilt: tilt, tilt_3y: -tilt });
      expect(intlStyleAgainstGroup(r, '2026-10-01', group, ruleOn, named)).toEqual(intlStyleAgainstGroup(strip(r), '2026-10-01', group, ruleOff, named));
    }
    const v = intlStyleAgainstGroup(placed({ style_tilt: 0.25, tilt_3y: 0.15 }), '2026-10-01', 'INTL_LARGE_BLEND', ruleOn);
    expect(v.consistent).toBe(false);
    expect(v.note).toMatch(/^Holdings for June 2026 read international large-company growth; the fund's peer group is international large-company blend: size 30\.0 /);
    expect(intlStyleAgainstGroup(placed({ style_tilt: -0.18 }), '2026-10-01', 'INTL_LARGE_VALUE', ruleOn).consistent).toBe(false);
  });
  it('the three-year-reading variant (scoring.intlStyleOnThreeYearReading, off): placed on three years but no three-year position now for size and style: not judged', () => {
    const rule = intlStyleRuleOf(onPeers, onV);
    for (const o of [{ reports_3y: 3 }, { style_reports_3y: 3 }, { size_3y: null }, { tilt_3y: null }])
      expect(intlStyleAgainstGroup(placed(o), '2026-10-01', 'INTL_LARGE_BLEND', rule).note).toBe('Not measured: too few of the fund\'s holdings reports over about three years can be read on the reference index funds (ACWX, SCZ, VSS, EFV and EFG) for size and for style (4 or more are needed, the last no more than 9 months before its latest report)');
  });
  it('the variant judges on the same three-year reading and margin the placement uses', () => {
    const rule = intlStyleRuleOf(onPeers, onV);
    const v = intlStyleAgainstGroup(placed({ style_tilt: 0.25, tilt_3y: 0.15 }), '2026-10-01', 'INTL_LARGE_BLEND', rule);
    expect(v.consistent).toBe(true);
    expect(v.note).toBe('Holdings over about three years (8 reports to June 2026) read international large-company blend: the middle readings are size 40.0 on the scale of the stocks of the reference index funds ACWX, SCZ and VSS (0 the largest company; large up to 70) and style tilt 0.15 (each stock counts -1 if only the value index fund EFV holds it, +1 if only the growth index fund EFG holds it, and in between if both hold it; blend within 0.20 of zero), the box of the fund\'s peer group');
    const held = intlStyleAgainstGroup(placed({ tilt_3y: -0.18 }), '2026-10-01', 'INTL_LARGE_VALUE', rule);
    expect(held.consistent).toBe(true);
    expect(held.note).toMatch(/, the box of the fund's peer group, within the margin before a group changes \(1 percentile point of size, 0\.04 of style tilt\)$/);
    const out = intlStyleAgainstGroup(placed({ tilt_3y: -0.10 }), '2026-10-01', 'INTL_LARGE_VALUE', rule);
    expect(out.consistent).toBe(false);
    expect(out.note).toMatch(/^Holdings over about three years \(8 reports to June 2026\) read international large-company blend: .+; the fund's peer group is international large-company value$/);
    expect(intlStyleAgainstGroup(placed({ size_3y: 70.8, tilt_3y: 0 }), '2026-10-01', 'INTL_LARGE_BLEND', rule).consistent).toBe(true);
    expect(intlStyleAgainstGroup(placed({ size_3y: 71.2, tilt_3y: 0 }), '2026-10-01', 'INTL_LARGE_BLEND', rule).consistent).toBe(false);
    expect(intlStyleAgainstGroup(placed({ tilt_3y: 0.05 }), '2026-10-01', 'INTL_LARGE_VALUE', rule, 'VALUE').consistent).toBe(true);
    expect(intlStyleAgainstGroup(placed({ tilt_3y: 0.15 }), '2026-10-01', 'INTL_LARGE_VALUE', rule, 'VALUE').consistent).toBe(false);
    expect(intlStyleAgainstGroup(placed({ as_of: '2026-11-30' }), '2026-10-01', 'INTL_LARGE_BLEND', rule).consistent).toBeNull();
    expect(intlStyleAgainstGroup(placed({ as_of: '2025-12-31' }), '2026-10-01', 'INTL_LARGE_BLEND', rule).consistent).toBeNull();
  });
  it('exactly 4 reports, when placed and now, are enough; 3 are not (the test reads the counts when placed; the variant also those now)', () => {
    const four = { placed_reports_3y: 4, placed_style_reports_3y: 4, reports_3y: 4, style_reports_3y: 4 };
    for (const [rule, keys] of [[intlStyleRuleOf(onPeers, on), ['placed_reports_3y', 'placed_style_reports_3y']], [intlStyleRuleOf(onPeers, onV), Object.keys(four)]] as const) {
      expect(intlStyleAgainstGroup(placed({ ...four, tilt_3y: 0, style_tilt: 0 }), '2026-10-01', 'INTL_LARGE_BLEND', rule).consistent).toBe(true);
      for (const k of keys) expect(intlStyleAgainstGroup(placed({ ...four, [k]: 3, tilt_3y: 0, style_tilt: 0 }), '2026-10-01', 'INTL_LARGE_BLEND', rule).consistent).toBeNull();
    }
  });
  it('through the score run\'s one step: off as without the rule; on with the placement on, refused when not placed on three years; the decided test and the variant', () => {
    const readings = new Map([['S_I', reading()], ['S_P', placed({ style_tilt: 0.3, tilt_3y: -0.30 })]]);
    const cur = { styleConsistent: null, styleNote: null, styleBorderline: false };
    expect(styleWithInternational(cur, settings.scoring, 'INTL_LARGE_VALUE', 'S_I', readings, '2026-10-01', intlStyleRuleOf(onPeers, settings.scoring), null)).toEqual(cur);
    const refused = styleWithInternational(cur, on, 'INTL_LARGE_VALUE', 'S_I', readings, '2026-10-01', intlStyleRuleOf(onPeers, on), null);
    expect(refused.styleConsistent).toBeNull();
    expect(refused.styleNote).toBe(NO_RUN);
    expect(styleWithInternational(cur, on, 'INTL_LARGE_VALUE', 'S_P', readings, '2026-10-01', intlStyleRuleOf(onPeers, on), null).styleConsistent).toBe(false);
    expect(styleWithInternational(cur, onV, 'INTL_LARGE_VALUE', 'S_P', readings, '2026-10-01', intlStyleRuleOf(onPeers, onV), null).styleConsistent).toBe(true);
    expect(intlStyleFor(onV, 'INTL_LARGE_BLEND', placed({ tilt_3y: -0.30 }), '2026-10-01', intlStyleRuleOf(onPeers, onV), null)?.consistent).toBe(false);
  });
});

