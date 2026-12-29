import { describe, it, expect } from 'vitest';
import { mapMonthlyReturns, mapHolding } from '../src/ingest/nport.js';
import { classifyNumRow, isFundOwnMeasure, parseInceptionValue } from '../src/ingest/riskreturn.js';
import { parseFormIndex, dailyIndexUrl } from '../src/ingest/daily-index.js';
import { parseTickerFile } from '../src/ingest/tickers.js';
import { parseTreasuryCsv } from '../src/ingest/treasury.js';
import { extractZipLinks, quarterLabel } from '../src/ingest/sec-datasets.js';
import { yn } from '../src/ingest/ncen.js';

describe('N-PORT mapping', () => {
  it('maps the three monthly returns oldest first and converts percent to fraction', () => {
    const rows = mapMonthlyReturns({ ACCESSION_NUMBER: 'x', CLASS_ID: 'C000001', MONTHLY_TOTAL_RETURN1: '-0.16', MONTHLY_TOTAL_RETURN2: '-8.2', MONTHLY_TOTAL_RETURN3: '-12.4' }, '2020-03-31');
    expect(rows).toEqual([
      { class_id: 'C000001', month: '2020-01-01', ret: -0.0016 },
      { class_id: 'C000001', month: '2020-02-01', ret: -0.082 },
      { class_id: 'C000001', month: '2020-03-01', ret: -0.124 },
    ]);
  });
  it('skips blank months and rows without a class', () => {
    expect(mapMonthlyReturns({ CLASS_ID: 'C1', MONTHLY_TOTAL_RETURN1: '', MONTHLY_TOTAL_RETURN2: '1', MONTHLY_TOTAL_RETURN3: '' }, '2026-11-30')).toEqual([{ class_id: 'C1', month: '2026-10-01', ret: 0.01 }]);
    expect(mapMonthlyReturns({ CLASS_ID: '', MONTHLY_TOTAL_RETURN1: '1' }, '2026-11-30')).toEqual([]);
  });
  it('maps a holding row', () => {
    const h = mapHolding({ ACCESSION_NUMBER: 'a', HOLDING_ID: '1', ISSUER_NAME: 'Acme', ISSUER_CUSIP: '123', BALANCE: '10', UNIT: 'NS', CURRENCY_CODE: 'USD', CURRENCY_VALUE: '1000.5', PERCENTAGE: '0.5', ASSET_CAT: 'EC', ISSUER_TYPE: 'CORP', INVESTMENT_COUNTRY: 'US', IS_RESTRICTED_SECURITY: 'N', FAIR_VALUE_LEVEL: '1', PAYOFF_PROFILE: 'Long' }, 'S1', '2026-09-30');
    expect(h.value_usd).toBe(1000.5);
    expect(h.is_restricted).toBe(false);
    expect(h.asset_cat).toBe('EC');
    expect(h.series_id).toBe('S1');
  });
});

describe('risk/return classification', () => {
  it('keeps the fund\'s own before-tax measures only', () => {
    expect(isFundOwnMeasure('')).toBe(true);
    expect(isFundOwnMeasure('Class=C1;LegalEntity=S1;')).toBe(true);
    expect(isFundOwnMeasure('Class=C1;PerformanceMeasure=ReturnBeforeTaxes;')).toBe(true);
    expect(isFundOwnMeasure('Class=C1;PerformanceMeasure=AfterTaxesOnDistributions;')).toBe(false);
    expect(isFundOwnMeasure('PerformanceMeasure=SP500Index;')).toBe(false);
  });
  it('classifies expense and annual-return rows in both taxonomies', () => {
    const base = { adsh: 'a', series: 'S1', class: 'C1', otherdims: '', iprx: '0', ddate: '20261031' };
    expect(classifyNumRow({ ...base, tag: 'NetExpensesOverAssets', value: '0.0051' })).toMatchObject({ kind: 'expense', field: 'net_expense_ratio', value: 0.0051, ddate: '2026-10-31' });
    expect(classifyNumRow({ ...base, tag: 'DistributionAndService12b1FeesOverAssets', value: '0.0025' })).toMatchObject({ kind: 'expense', field: 'fee_12b1' });
    expect(classifyNumRow({ ...base, tag: 'AnnlRtrPct', ddate: '20241231', value: '0.0547' })).toMatchObject({ kind: 'annual', year: 2024, value: 0.0547 });
    expect(classifyNumRow({ ...base, tag: 'AnnualReturn2019', ddate: '20201231', value: '0.21' })).toMatchObject({ kind: 'annual', year: 2019, value: 0.21 });
    expect(classifyNumRow({ ...base, tag: 'AnnlRtrPct', ddate: '20241231', value: '0.05', otherdims: 'PerformanceMeasure=SP500Index;' })).toBeNull();
    expect(classifyNumRow({ ...base, tag: 'ExpenseExampleYear01', value: '23' })).toBeNull();
    expect(classifyNumRow({ ...base, class: '', tag: 'NetExpensesOverAssets', value: '0.01' })).toBeNull();
  });
  it('parses inception date values', () => {
    expect(parseInceptionValue('2021-08-09')).toBe('2021-08-09');
    expect(parseInceptionValue('Aug 9, 2021')).toBe('2021-08-09');
    expect(parseInceptionValue('')).toBeNull();
  });
});

describe('daily index', () => {
  it('builds the URL and parses rows', () => {
    expect(dailyIndexUrl('2026-11-06')).toBe('https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261106.idx');
    const text = [
      'Description:           Daily Index of EDGAR Dissemination Feed by Form Type',
      'Last Data Received:    November 6, 2026',
      '',
      'Form Type   Company Name                                                  CIK         Date Filed  File Name',
      '---------------------------------------------------------------------------------------------------------------------------------------------',
      '485BPOS     BNY MELLON ETF TRUST                                          1493580     20261106    edgar/data/1493580/0000030146-26-000456.txt',
      '497         Some Fund  Trust, Inc.                                        914775      20261106    edgar/data/914775/0000030146-26-000462.txt',
      '',
    ].join('\n');
    const rows = parseFormIndex(text);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ form_type: '485BPOS', company_name: 'BNY MELLON ETF TRUST', cik: '1493580', filed: '2026-11-06', accession: '0000030146-26-000456' });
    expect(rows[1]!.company_name).toBe('Some Fund  Trust, Inc.');
  });
});

describe('tickers, treasury, dataset links', () => {
  it('parses the SEC ticker file', () => {
    const rows = parseTickerFile({ fields: ['cik', 'seriesId', 'classId', 'symbol'], data: [[1002427, 'S000009184', 'C000024954', 'imsxx'], [1, '', 'C1', 'X']] });
    expect(rows).toEqual([{ cik: '1002427', series_id: 'S000009184', class_id: 'C000024954', ticker: 'IMSXX' }]);
  });
  it('parses the Treasury CSV', () => {
    const csv = 'Date,"4 WEEKS BANK DISCOUNT","4 WEEKS COUPON EQUIVALENT","13 WEEKS BANK DISCOUNT","13 WEEKS COUPON EQUIVALENT"\n11/06/2026,3.88,3.95,4.01,4.11\n';
    expect(parseTreasuryCsv(csv)).toEqual([{ rate_date: '2026-11-06', bill_4w: 3.95, bill_8w: null, bill_13w: 4.11, bill_26w: null, bill_52w: null }]);
  });
  it('extracts and orders data set links', () => {
    const html = '<a href="/files/a/2025q4_rr1.zip">x</a> <a href="/files/a/2026-10_rr1.zip">y</a> <a href="/files/a/2026q3_rr1.zip">z</a> <a href="/files/a/2020_rr1.zip">w</a>';
    const links = extractZipLinks(html);
    expect(links.map((l) => l.label)).toEqual(['2026-10_rr1', '2026q3_rr1', '2025q4_rr1', '2020_rr1']);
    expect(links[0]!.url).toBe('https://www.sec.gov/files/a/2026-10_rr1.zip');
    expect(quarterLabel('2026-11-07')).toBe('2026q4');
  });
  it('reads Y/N flags', () => {
    expect(yn('Y')).toBe(true);
    expect(yn('N')).toBe(false);
    expect(yn('')).toBeNull();
  });
});
