import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { parseNmfpXml } from '../src/ingest/nmfp-edgar.js';
import { listVintageGroup, STANDARD_VINTAGES, isInternalClass, chooseForGroup, monthLabel, type Candidate } from '../src/lists/best-funds.js';
import { cleanTicker } from '../src/engine/tickers.js';

describe('N-MFP filings read from EDGAR', () => {
  const sample = 'data/scratch/nmfp_sample.xml';
  const xml = existsSync(sample) ? readFileSync(sample, 'utf8') : `<?xml version="1.0"?><edgarSubmission><formData><generalInfo><reportDate>2026-10-31</reportDate><cik>0000106830</cik><seriesId>S000004462</seriesId></generalInfo>
    <classLevelInfo><classFullName>Investor Shares</classFullName><classesId>C000012200</classesId><minInitialInvestment>3000</minInitialInvestment><netAssetsOfClass>374098015200.2</netAssetsOfClass>
      <dailyNetAssetValuePerShareClass><dailyNetAssetValuePerShareClass>1.0001</dailyNetAssetValuePerShareClass><dailyNetAssetValuePerShareDateClass>2026-10-30</dailyNetAssetValuePerShareDateClass></dailyNetAssetValuePerShareClass>
      <dailyNetAssetValuePerShareClass><dailyNetAssetValuePerShareClass>1.0000</dailyNetAssetValuePerShareClass><dailyNetAssetValuePerShareDateClass>2026-10-01</dailyNetAssetValuePerShareDateClass></dailyNetAssetValuePerShareClass>
      <sevenDayNetYield><sevenDayNetYieldValue>0.0380</sevenDayNetYieldValue><sevenDayNetYieldDate>2026-10-01</sevenDayNetYieldDate></sevenDayNetYield>
      <sevenDayNetYield><sevenDayNetYieldValue>0.0388</sevenDayNetYieldValue><sevenDayNetYieldDate>2026-10-30</sevenDayNetYieldDate></sevenDayNetYield>
    </classLevelInfo></formData></edgarSubmission>`;
  it('reads class, month, daily yields (last and average), month-end NAV and class assets', () => {
    const rows = parseNmfpXml(xml, '0000106830-26-000001', '2026-11-06', 'N-MFP3');
    expect(rows.length).toBeGreaterThan(0);
    const r = rows[0]!;
    expect(r.month).toMatch(/^\d{4}-\d{2}-01$/);
    expect(r.class_id).toMatch(/^C\d{9}$/);
    expect(r.series_id).toMatch(/^S\d{9}$/);
    expect(r.yield_days).toBeGreaterThan(0);
    expect(r.net_yield_7d).not.toBeNull();
    expect(r.net_yield_7d_avg).not.toBeNull();
    expect(r.nav).toBeGreaterThan(0.9);
    expect(r.net_assets).toBeGreaterThan(0);
    expect(r.accession).toBe('0000106830-26-000001');
  });
  it('returns nothing for a document without a report date', () => {
    expect(parseNmfpXml('<edgarSubmission><formData></formData></edgarSubmission>', 'x', null, null)).toEqual([]);
  });
});

describe('standard target-date vintages on the list', () => {
  it('keeps the standard vintages and retirement income', () => {
    for (const v of STANDARD_VINTAGES) expect(listVintageGroup(`TDF_${v}`)).toBe(`TDF_${v}`);
    expect(listVintageGroup('TDF_0')).toBe('TDF_0');
  });
  it('folds odd years into the nearest standard vintage, ties to the later year', () => {
    expect(listVintageGroup('TDF_2027')).toBe('TDF_2025');
    expect(listVintageGroup('TDF_2028')).toBe('TDF_2030');
    expect(listVintageGroup('TDF_2033')).toBe('TDF_2035');
    expect(listVintageGroup('TDF_2036')).toBe('TDF_2035');
    expect(listVintageGroup('TDF_2039')).toBe('TDF_2040');
    expect(listVintageGroup('TDF_2042')).toBe('TDF_2040');
    expect(listVintageGroup('TDF_2032')).toBe('TDF_2030');
    expect(listVintageGroup('TDF_2075')).toBe('TDF_2070');
  });
  it('leaves other groups alone', () => {
    expect(listVintageGroup('MONEY_MARKET')).toBe('MONEY_MARKET');
    expect(listVintageGroup('US_LARGE_BLEND')).toBe('US_LARGE_BLEND');
  });
  it('uses each fund\'s own group median when groups are folded together', () => {
    const base: Candidate = { class_id: 'C1', series_id: 'S1', ticker: 'AAAAX', name: 'Fund A 2025', class_name: 'R6', family: 'A', group_code: 'TDF_2025', score: 10, scored: true, net_expense_ratio: 0.004, net_assets: 1e9, has_distribution_fee: false, ips_passed: true, closed: false, median: 0.005 };
    const folded: Candidate = { ...base, class_id: 'C2', series_id: 'S2', ticker: 'BBBBX', name: 'Fund B 2027', group_code: 'TDF_2027', score: 5, net_expense_ratio: 0.006, median: 0.0065 };
    const pick = chooseForGroup([base, folded], 0.005);
    expect(pick.pick?.ticker).toBe('BBBBX');
    expect(pick.candidates).toBe(2);
  });
});

describe('tickers and internal cash funds', () => {
  it('keeps plain symbols and clears placeholders and internal codes', () => {
    expect(cleanTicker('VMFXX')).toBe('VMFXX');
    expect(cleanTicker('(NWAJX)')).toBe('NWAJX');
    expect(cleanTicker(' spy ')).toBe('SPY');
    expect(cleanTicker('N/A')).toBeNull();
    expect(cleanTicker('NONE')).toBeNull();
    expect(cleanTicker('FRE.TEMP')).toBeNull();
    expect(cleanTicker('DRVIFAP')).toBeNull();
    expect(cleanTicker('')).toBeNull();
    expect(cleanTicker(null)).toBeNull();
  });
  it('treats market liquidity, securities lending and cash collateral funds as internal', () => {
    expect(isInternalClass('Vanguard Market Liquidity Fund', 'Vanguard Market Liquidity Fund', 0.0001)).toBe(true);
    expect(isInternalClass('JPMorgan Securities Lending Money Market Fund', 'Agency SL Class', 0.0006)).toBe(true);
    expect(isInternalClass('MFS High Yield Pooled Portfolio', 'MFS High Yield Pooled Portfolio', 0.0002)).toBe(true);
    expect(isInternalClass('BlackRock Cash Funds: Treasury', 'SL Agency Shares', 0.0009)).toBe(true);
    expect(isInternalClass('Core Plus Bond Series', 'Class W', 0.0003)).toBe(true);
    expect(isInternalClass('Example Bond Fund', 'Class W', 0.0053)).toBe(false);
    expect(isInternalClass('Vanguard Treasury Money Market Fund', 'Investor Shares', 0.0007)).toBe(false);
    expect(isInternalClass('Vanguard Cash Reserves Federal Money Market Fund', 'Admiral Shares', 0.001)).toBe(false);
  });
});

describe('the money market label on reports', () => {
  it('spells a month', () => {
    expect(monthLabel('2026-09-01')).toBe('September 2026');
    expect(monthLabel(null)).toBe('');
  });
});
