import { describe, it, expect } from 'vitest';
import { chooseSource } from '../src/data/returns.js';
import { FUND_SHEET_MONTHS, fundSheetReturns } from '../src/funds/fund-sheet.js';
import { dedupeClassMonths } from '../src/ingest/nmfp-edgar.js';
import { monthsWithoutRate, riskFreeGapWarning } from '../src/scoring/score-job.js';

const month = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}-01`;

describe('the fund sheet counts each month once', () => {
  const both = Array.from({ length: 12 }, (_, i) => [{ month: month(2025, i + 1), ret: 0.01, source: 'nport' }, { month: month(2025, i + 1), ret: 0.02, source: 'tiingo' }]).flat();

  it('keeps one return per month, from the source the scores use', () => {
    const sec = fundSheetReturns(both, { preferVendor: true });
    expect(sec).toHaveLength(12);
    expect(new Set(sec.map((r) => r.month)).size).toBe(12);
    expect(sec.every((r) => r.source === 'nport' && r.vendorRet === 0.02)).toBe(true);
    expect(fundSheetReturns(both, { preferVendor: false }).every((r) => r.source === 'nport')).toBe(true);
    const confirmed = fundSheetReturns(both, { preferVendor: true }, undefined, FUND_SHEET_MONTHS, new Set([month(2025, 3)]));
    expect(confirmed.find((r) => r.month === month(2025, 3))!.source).toBe('tiingo');
    expect(confirmed.filter((r) => r.source === 'nport')).toHaveLength(11);
    expect(sec).toEqual(chooseSource(both, { preferVendor: true }));
  });


});

describe('the money market loader survives two filings for one month and a filing it cannot read', () => {
  const row = (class_id: string, m: string, filing_date: string | null, form: string, accession: string, y: number) => ({ class_id, month: m, filing_date, form, accession, net_yield_7d: y });
  it('keeps one row per class and month, from the latest filing', () => {
    const rows = [
      row('C1', '2026-09-01', '2026-10-20', 'N-MFP3/A', '0001-26-000200', 4.31),
      row('C1', '2026-09-01', '2026-10-07', 'N-MFP3', '0001-26-000100', 4.30),
      row('C2', '2026-09-01', '2026-10-07', 'N-MFP3', '0001-26-000100', 4.10),
      row('C1', '2026-10-01', '2026-11-06', 'N-MFP3', '0001-26-000300', 4.25),
    ];
    const out = dedupeClassMonths(rows);
    expect(out).toHaveLength(3);
    expect(new Set(out.map((r) => `${r.class_id}|${r.month}`)).size).toBe(3);
    expect(out.find((r) => r.class_id === 'C1' && r.month === '2026-09-01')!.net_yield_7d).toBe(4.31);
    expect(dedupeClassMonths([...rows].reverse()).find((r) => r.class_id === 'C1' && r.month === '2026-09-01')!.net_yield_7d).toBe(4.31);
  });
  it('on the same filing date takes the amendment, then the higher accession number', () => {
    const sameDay = [row('C1', '2026-09-01', '2026-10-07', 'N-MFP3', '0001-26-000100', 1), row('C1', '2026-09-01', '2026-10-07', 'N-MFP3/A', '0001-26-000050', 2)];
    expect(dedupeClassMonths(sameDay)[0]!.net_yield_7d).toBe(2);
    const sameForm = [row('C1', '2026-09-01', null, 'N-MFP3', '0001-26-000100', 1), row('C1', '2026-09-01', null, 'N-MFP3', '0001-26-000101', 2)];
    expect(dedupeClassMonths(sameForm)[0]!.net_yield_7d).toBe(2);
    expect(dedupeClassMonths([])).toEqual([]);
  });
});

describe('a missing risk-free month is named, and a failed Treasury download fails the job', () => {
  const months = Array.from({ length: 60 }, (_, i) => month(2021 + Math.floor((i + 10) / 12), ((i + 10) % 12) + 1));
  it('finds the months of the Sharpe and alpha window that have no rate', () => {
    const rf = new Map(months.map((m) => [m, 0.004]));
    expect(monthsWithoutRate(months, rf, 36)).toEqual([]);
    rf.delete(months[59]!); rf.delete(months[30]!); rf.delete(months[5]!);
    expect(monthsWithoutRate(months, rf, 36)).toEqual([months[30], months[59]]);
    expect(monthsWithoutRate(months.slice(-20), rf, 36)).toEqual([months[59]]);
    expect(monthsWithoutRate([], rf, 36)).toEqual([]);
  });
  it('logs one warning naming the months, and nothing when none is missing', () => {
    expect(riskFreeGapWarning('2026-10-01', [])).toBeNull();
    const w = riskFreeGapWarning('2026-10-01', ['2026-10-01', '2026-09-01', '2026-10-01'])!;
    expect(w).toContain('WARNING 2026-10-01');
    expect(w).toContain('2 months');
    expect(w).toContain('(2026-09, 2026-10)');
    expect(w).toContain('taken as 0');
  });
});

