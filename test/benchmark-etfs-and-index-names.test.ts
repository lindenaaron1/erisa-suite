import { describe, expect, it } from 'vitest';
import { chooseAlertBenchmark } from '../src/engine/alerts.js';
import { buildNmfpRows, nmfpLabelMonths, yieldToMonthlyReturn } from '../src/ingest/nmfp.js';
import { looksLikeIndexName } from '../src/ingest/riskreturn.js';

describe('price alerts: which ETF a fund is compared with', () => {
  it('an index fund uses the ETF for its own index before any peer-group benchmark', () => {
    const c = chooseAlertBenchmark({ isIndex: true, indexTracked: 'Russell 1000 Growth Index', indexSource: 'manual', fundProxyTicker: 'IWF', groupBenchmarkEtf: 'IVW' });
    expect(c).toEqual({ ticker: 'IWF', basis: 'fund index (manual)', index: 'Russell 1000 Growth Index' });
  });
  it('falls back to the peer-group benchmark when no index proxy is known', () => {
    const c = chooseAlertBenchmark({ isIndex: true, indexTracked: 'RS004', indexSource: null, fundProxyTicker: null, groupBenchmarkEtf: 'IVW' });
    expect(c.ticker).toBe('IVW');
    expect(c.basis).toBe('peer-group benchmark');
  });
  it('an active fund uses the peer group\'s benchmark, whatever its filings name', () => {
    expect(chooseAlertBenchmark({ isIndex: false, indexTracked: null, indexSource: null, fundProxyTicker: 'IWF', groupBenchmarkEtf: 'IVW' }).ticker).toBe('IVW');
    expect(chooseAlertBenchmark({ isIndex: false, indexTracked: null, indexSource: null, fundProxyTicker: null, groupBenchmarkEtf: null }).basis).toBe('none');
  });
});

describe('index names from filings', () => {
  it('rejects bare member codes and performance measures', () => {
    expect(looksLikeIndexName('RS004')).toBe(false);
    expect(looksLikeIndexName('IXV7Q')).toBe(false);
    expect(looksLikeIndexName('Based on NAV')).toBe(false);
    expect(looksLikeIndexName('Based on Market Price')).toBe(false);
    expect(looksLikeIndexName('Russell 1000 Growth Index')).toBe(true);
    expect(looksLikeIndexName('FTSE Developed All Cap ex US Index')).toBe(true);
  });
});

describe('N-MFP money market data', () => {
  it('reads the report month from monthly and quarterly labels', () => {
    expect(nmfpLabelMonths('20260909-20261007_nmfp')).toEqual(['2026-08-01']);
    expect(nmfpLabelMonths('20260109-20260206_nmfp')).toEqual(['2025-12-01']);
    expect(nmfpLabelMonths('2022q2_nmfp')).toEqual(['2022-03-01', '2022-04-01', '2022-05-01']);
    expect(nmfpLabelMonths('2021q1_nmfp')).toEqual(['2020-12-01', '2021-01-01', '2021-02-01']);
  });
  it('turns a seven-day yield into the month\'s income return', () => {
    expect(yieldToMonthlyReturn(3.65, '2026-09-01')).toBeCloseTo(0.0365 * 30 / 365, 10);
    expect(yieldToMonthlyReturn(0, '2026-02-01')).toBe(0);
  });
  it('builds one row per class and month, later amendments winning, with the month-end and average daily yield', () => {
    const subs = [
      { ACCESSION_NUMBER: 'A1', FILING_DATE: '07-OCT-2026', SUBMISSIONTYPE: 'N-MFP3', REPORTDATE: '30-SEP-2026', SERIESID: 'S000000001' },
      { ACCESSION_NUMBER: 'A2', FILING_DATE: '15-OCT-2026', SUBMISSIONTYPE: 'N-MFP3/A', REPORTDATE: '30-SEP-2026', SERIESID: 'S000000001' },
    ];
    const classes = [
      { ACCESSION_NUMBER: 'A1', CLASSESID: 'C000000001', NETASSETSOFCLASS: '100.00', MININITIALINVESTMENT: '3000', SEVENDAYNETYIELD: '' },
      { ACCESSION_NUMBER: 'A2', CLASSESID: 'C000000001', NETASSETSOFCLASS: '101.00', MININITIALINVESTMENT: '3000', SEVENDAYNETYIELD: '' },
    ];
    const yields = [
      { ACCESSION_NUMBER: 'A2', CLASSESID: 'C000000001', SEVENDAYNETYIELDVALUE: '.0300', SEVENDAYNETYIELDDATE: '29-SEP-2026' },
      { ACCESSION_NUMBER: 'A2', CLASSESID: 'C000000001', SEVENDAYNETYIELDVALUE: '.0400', SEVENDAYNETYIELDDATE: '30-SEP-2026' },
    ];
    const rows = buildNmfpRows(subs, classes, yields, [{ ACCESSION_NUMBER: 'A2', CLASSESID: 'C000000001', DLYNETASSETVALUEPERSHARECLASS: '1.0001', DLYNETASSETVALUEPERSHAREDATEC: '30-SEP-2026' }]);
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect(r.accession).toBe('A2');
    expect(r.month).toBe('2026-09-01');
    expect(r.net_yield_7d).toBeCloseTo(0.04, 10);
    expect(r.net_yield_7d_avg).toBeCloseTo(0.035, 10);
    expect(r.yield_days).toBe(2);
    expect(r.nav).toBeCloseTo(1.0001, 6);
    expect(r.net_assets).toBe(101);
  });
  it('uses the legacy month-end yield when there are no daily values', () => {
    const rows = buildNmfpRows([{ ACCESSION_NUMBER: 'B1', FILING_DATE: '2022-04-07', SUBMISSIONTYPE: 'N-MFP2', REPORTDATE: '2022-03-31', SERIESID: 'S1' }], [{ ACCESSION_NUMBER: 'B1', CLASSESID: 'C1', NETASSETSOFCLASS: '5', SEVENDAYNETYIELD: '.0001', NETASSETPERSHAREFRIDAYWEEK4: '1.0000' }], [], []);
    expect(rows[0]!.net_yield_7d).toBeCloseTo(0.0001, 10);
    expect(rows[0]!.net_yield_7d_avg).toBeNull();
    expect(rows[0]!.nav).toBe(1);
  });
});

