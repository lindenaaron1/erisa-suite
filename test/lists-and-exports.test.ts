import { describe, it, expect } from 'vitest';
import { isPlainList, parseTickerList, readTickerList, tickersOnly, inferFundType, suiteNameOf } from '../src/engine/tickers.js';
import { buildWhere, parseFilters, sortRows, describeFilters, isSortKey } from '../src/engine/universe-filters.js';
import { cellValue, sheetName } from '../src/export/xlsx.js';
import { validateManualFund, suggestPeerGroup } from '../src/manual/manual-funds.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

describe('pasted ticker lists', () => {
  it('reads tickers out of a pasted menu with names, percentages and punctuation', () => {
    const text = 'American Funds Growth Fund of America R6 (RGAGX) 12%\nVFIAX, VTIAX; VBTLX\nVanguard Target Retirement 2045 Fund VTIVX\nC000012345\nS000011202\n  fxaix  \n';
    const t = parseTickerList(text);
    expect(tickersOnly(t)).toEqual(['RGAGX', 'VFIAX', 'VTIAX', 'VBTLX', 'VTIVX', 'FXAIX']);
    expect(t.find((x) => x.kind === 'class')?.token).toBe('C000012345');
    expect(t.find((x) => x.kind === 'series')?.token).toBe('S000011202');
  });
  it('ignores common words and numbers, keeps order and removes duplicates', () => {
    const t = tickersOnly(parseTickerList('Fund Ticker Net Expense\nFXAIX 0.015%\nFXAIX\nVTSAX 0.04'));
    expect(t).toEqual(['FXAIX', 'VTSAX']);
  });
  it('a plain typed list: small letters count, and what cannot be a ticker comes back as skipped', () => {
    const typed = 'zalix, QQQZZ\nNOFUND zbuwx ret2040 the X';
    expect(isPlainList(typed)).toBe(true);
    const r = readTickerList(typed);
    expect(r.tokens).toEqual([{ token: 'ZALIX', kind: 'ticker' }, { token: 'QQQZZ', kind: 'ticker' }, { token: 'ZBUWX', kind: 'ticker' }, { token: 'RET2040', kind: 'manual' }]);
    // too long, a common word, one letter: each named once, in capitals, in the order typed
    expect(r.skipped).toEqual(['NOFUND', 'THE', 'X']);
    expect(readTickerList('nofund NOFUND\nNofund').skipped).toEqual(['NOFUND']);
  });
  it('a copied menu has no skipped pieces: its other words are the funds\' names', () => {
    for (const menu of ['Alder Creek Large 500 Index Fund (ZALIX) 0.13%', 'Alder Creek Balanced ZALIX 12%\nBirch Lane Growth Shares ZBUWX', 'American Balanced Fund']) {
      expect(isPlainList(menu)).toBe(false);
      expect(readTickerList(menu).skipped).toEqual([]);
    }
    // and the words of a name in small letters are still no tickers there
    expect(tickersOnly(parseTickerList('Alder Creek Balanced ZALIX 12%'))).toEqual(['ZALIX']);
  });
  it('infers the test family from filing flags, manual entries first', () => {
    expect(inferFundType({ is_target_date: true })).toBe('target_date');
    expect(inferFundType({ is_money_market: true })).toBe('cash');
    expect(inferFundType({ is_index: true })).toBe('index');
    expect(inferFundType({ name: 'Vanguard Target Retirement 2045 Fund' })).toBe('target_date');
    expect(inferFundType({ name: 'Acme Stable Value Fund', vehicle: 'cit', manual_fund_type: 'cash' })).toBe('cash');
    expect(inferFundType({ name: 'Growth Fund' })).toBe('active');
  });
  it('derives a target-date suite name', () => {
    expect(suiteNameOf('Vanguard Target Retirement 2045 Fund')).toBe('Vanguard Target Retirement');
    expect(suiteNameOf('Vanguard Target Retirement Income Fund')).toBe('Vanguard Target Retirement');
  });
});

describe('universe filters', () => {
  it('parses filters from a query string with defaults and ignores unknown keys', () => {
    const f = parseFilters({ text: 'Vanguard', kind: 'etf', scoreMax: '25', expenseMax: '0.002', fee12b1: 'no', bogus: 'x', ipsResult: 'pass' });
    expect(f.text).toBe('Vanguard');
    expect(f.kind).toBe('etf');
    expect(f.scoreMax).toBe(25);
    expect(f.expenseMax).toBe(0.002);
    expect(f.fee12b1).toBe('no');
    expect(f.ipsResult).toBe('pass');
    expect(f.status).toBe('active');
    expect((f as Record<string, unknown>).bogus).toBeUndefined();
  });
  it('builds parameterized SQL and never inlines user text', () => {
    const f = parseFilters({ text: "x'; DROP TABLE funds; --", groups: 'US_LARGE_BLEND,US_MID_BLEND', scoreMax: '30', minYears: '3', fee12b1: 'yes', shareClass: 'lowest_cost' });
    const w = buildWhere(f, 3, '$2');
    expect(w.sql).not.toContain('DROP');
    expect(w.params[0]).toEqual(["%x';%", '%DROP%', '%TABLE%', '%funds;%', '%--%']); // every word is looked for by itself
    expect(w.sql).toContain('f.peer_group_code = ANY($4)');
    expect(w.params[1]).toEqual(['US_LARGE_BLEND', 'US_MID_BLEND']);
    expect(w.sql).toContain('fs.score <= $5');
    expect(w.sql).toContain("($6 || ' years')::interval");
    expect(w.sql).toContain('sc.is_lowest_cost IS TRUE');
    expect(w.sql).toContain('COALESCE(sc.fee_12b1, 0) > 0');
    expect(w.sql).toContain("f.status = 'active'");
  });
  it('sorts with nulls last in either direction and describes filters in words', () => {
    const rows = [{ name: 'b', score: 10 }, { name: 'a', score: null }, { name: 'c', score: 5 }];
    expect(sortRows(rows, 'score', 'asc').map((r) => r.name)).toEqual(['c', 'b', 'a']);
    expect(sortRows(rows, 'score', 'desc').map((r) => r.name)).toEqual(['b', 'c', 'a']);
    expect(isSortKey('score')).toBe(true);
    expect(isSortKey('drop table')).toBe(false);
    expect(describeFilters(parseFilters({ kind: 'etf', expenseMax: '0.002' }))).toBe('ETFs; expense at most 0.20%');
    expect(describeFilters(parseFilters({}))).toBe('every active fund');
  });
});

describe('fact-sheet figures', () => {
  it('validates a manual fund entry and suggests a peer group from the holdings mix', () => {
    expect(validateManualFund({ name: 'X', peer_group_code: 'CASH', fund_type: 'cash' })).toMatch(/name/);
    expect(validateManualFund({ name: 'Acme Stable Value', peer_group_code: '', fund_type: 'cash' })).toMatch(/peer group/);
    expect(validateManualFund({ name: 'Acme Stable Value', peer_group_code: 'CASH', fund_type: 'cash', net_expense_ratio: 0.45 })).toMatch(/expense ratio/);
    expect(validateManualFund({ name: 'Acme Stable Value', peer_group_code: 'CASH', fund_type: 'cash', net_expense_ratio: 0.0045 })).toBeNull();
    const peers = defaultSettings().peers;
    expect(suggestPeerGroup({ name: 'Acme Large Cap Equity Trust', fund_type: 'active', holdings_mix: { equity_pct: 97, bond_pct: 0, cash_pct: 3, us_pct: 98, foreign_pct: 2 } }, peers).code).toBe('US_LARGE_BLEND');
    expect(suggestPeerGroup({ name: 'Acme Core Bond Trust', fund_type: 'active', holdings_mix: { equity_pct: 0, bond_pct: 96, cash_pct: 4 } }, peers).code).toBe('BOND_CORE');
    expect(suggestPeerGroup({ name: 'Acme S&P 500 Index Trust', fund_type: 'index', index_name: 'S&P 500 Index', holdings_mix: null }, peers).code).toBe('US_LARGE_BLEND');
  });
});

describe('Excel export', () => {
  it('formats cells by column type and keeps sheet names legal', () => {
    expect(cellValue(true, 'bool')).toBe('Yes');
    expect(cellValue('2026-09-30', 'date')).toBeInstanceOf(Date);
    expect(cellValue('abc', 'num')).toBeNull();
    expect(cellValue(['a', 'b'], undefined)).toBe('a; b');
    expect(sheetName('Lineup: Acme / 401(k) [2026]')).toBe('Lineup Acme 401(k) 2026');
    expect(sheetName('x'.repeat(50))).toHaveLength(31);
  });
});
