import { describe, it, expect } from 'vitest';
import { classIsEtf, classIsEtfSql, classVehicle, classVehicleSql, ETF_CLASS_NAME } from '../src/engine/vehicle.js';
import { BASE_SQL } from '../src/universe/universe.js';
import { buildWhere, parseFilters } from '../src/engine/universe-filters.js';

describe('the share class decides whether it is the ETF', () => {
  const vanguard = ['Investor Shares', 'Admiral Shares', 'Institutional Shares', 'ETF Shares'];
  const others = (own: string) => vanguard.filter((n) => n !== own);

  it('a series with an ETF class: only that class is the ETF; Admiral, Investor and Institutional are mutual fund classes', () => {
    expect(classIsEtf(true, 'ETF Shares', others('ETF Shares'))).toBe(true);
    for (const own of ['Admiral Shares', 'Investor Shares', 'Institutional Shares']) expect(classIsEtf(true, own, others(own))).toBe(false);
  });

  it('a one-class ETF, or an ETF series whose classes never name it, stays an ETF; a series not marked is never one', () => {
    expect(classIsEtf(true, null, [])).toBe(true);
    expect(classIsEtf(true, 'Class A', ['Class B'])).toBe(true);
    expect(classIsEtf(false, 'ETF Shares', [])).toBe(false);
    expect(classIsEtf(null, 'ETF Shares', [])).toBeNull();
  });

  it('the word ETF on its own, in any case; not inside another word', () => {
    for (const n of ['ETF Shares', 'ETF', 'etf class', 'Exchange-Traded (ETF) Shares']) expect(ETF_CLASS_NAME.test(n)).toBe(true);
    for (const n of ['NETFLIX Class', 'Admiral Shares', 'Class FETF']) expect(ETF_CLASS_NAME.test(n)).toBe(false);
  });

  it('the vehicle: a registered fund by the class; a manual entry as stored', () => {
    expect(classVehicle('etf', false)).toBe('mutual_fund');
    expect(classVehicle('etf', true)).toBe('etf');
    expect(classVehicle('mutual_fund', true)).toBe('etf');
    expect(classVehicle('etf', null)).toBe('etf');
    expect(classVehicle('cit', true)).toBe('cit');
    expect(classVehicle(null, true)).toBeNull();
  });

  it('the Universe statement and its Kind filter use the class rule', () => {
    expect(BASE_SQL).toContain(`${classVehicleSql()} AS vehicle`);
    expect(BASE_SQL).toContain(`${classIsEtfSql()} AS is_etf`);
    expect(buildWhere(parseFilters({ kind: 'etf' }), 4, '$2').sql).toContain(`${classIsEtfSql()} IS TRUE`);
    expect(buildWhere(parseFilters({ kind: 'mutual_fund' }), 4, '$2').sql).toContain(`COALESCE(${classIsEtfSql()}, false) = false`);
    expect(classIsEtfSql()).toContain("~* '\\mETF\\M'");
  });
});
