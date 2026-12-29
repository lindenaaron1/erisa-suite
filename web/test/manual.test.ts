import { describe, expect, it } from 'vitest';
import { EMPTY_MANUAL, bodyFrom, formFrom, manualProblems, parseManagers, parseMonthly, parseYears } from '../src/lib/manual';
import type { ManualFund } from '../src/lib/types';

const good = { ...EMPTY_MANUAL, name: ' Copper Lantern Trust ', peer_group_code: 'US_LARGE_BLEND' };

describe('typed lines', () => {
  it('reads months in the usual forms', () => {
    expect(parseMonthly('2026-01 1.23\n2026/2, -0.5%\n\n2026-03-31;+2').value).toEqual([{ month: '2026-01-01', ret: 0.0123 }, { month: '2026-02-01', ret: -0.005 }, { month: '2026-03-01', ret: 0.02 }]);
    expect(parseMonthly('2026-13 1\nJanuary 2').bad).toEqual(['2026-13 1', 'January 2']);
  });
  it('reads years and managers', () => {
    expect(parseYears('2025 12.3\r\n2024: -4%')).toEqual({ value: { 2024: -0.04, 2025: 0.123 }, bad: [] });
    expect(parseYears('25 12').bad).toEqual(['25 12']);
    expect(parseManagers('Pat Example, 2015\n\nRobin Sample')).toEqual([{ name: 'Pat Example', since_year: 2015 }, { name: 'Robin Sample', since_year: null }]);
  });
});

describe('the form', () => {
  it('sends fractions and dollars', () => {
    const b = bodyFrom({ ...good, net_expense_ratio: 0.07, net_assets_m: 12.5, ret3y: 4.1, cusip: ' ' });
    expect(b).toMatchObject({ name: 'Copper Lantern Trust', net_expense_ratio: 0.0007, net_assets: 12_500_000, cusip: null, trailing_returns: { ret1y: null, ret3y: 0.041 } });
  });
  it('gives back what was typed', () => {
    const form = { ...good, name: 'Copper Lantern Trust', net_expense_ratio: 0.29, net_assets_m: 832.1, ret1y: 11.7, calendar_text: '2024 2.5\n2025 3.1', monthly_text: '2026-01 1.23', managers_text: 'Pat Example, 2015', bond_pct: 95, index_name: 'Example Index' };
    const b = bodyFrom(form);
    const fund = { ...b, id: 1, class_id: 'CIT-1' } as unknown as ManualFund;
    expect(formFrom({ fund, monthly_returns: b.monthly_returns })).toEqual(form);
  });
  it('says what is missing or cannot be read', () => {
    expect(Object.keys(manualProblems(EMPTY_MANUAL))).toEqual(['name', 'peer_group_code']);
    expect(manualProblems(good)).toEqual({});
    expect(manualProblems({ ...good, monthly_text: 'x', calendar_text: 'y' })).toMatchObject({ monthly_text: expect.stringContaining('"x"'), calendar_text: expect.stringContaining('"y"') });
    expect(manualProblems({ ...good, equity_pct: 60, bond_pct: 50 }).equity_pct).toContain('110%');
    expect(manualProblems({ ...good, equity_pct: 60.4, bond_pct: 40.2 })).toEqual({});
  });
});
