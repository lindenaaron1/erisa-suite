import { describe, it, expect } from 'vitest';
import { cleanFundName, nameSource } from '../src/ingest/fund-names.js';

describe('a fund\'s name comes from the newer of its latest N-PORT report and its latest N-CEN census', () => {
  it('the newer by its own date; the N-PORT report on the same date or without a census', () => {
    const np = { name: 'LVIP State Street S&P 500 Index Fund', date: '2026-06-30' };
    const nc = { name: 'LVIP SSGA S&P 500 Index Fund', date: '2025-12-31' };
    expect(nameSource(np, nc)).toEqual({ name: 'LVIP State Street S&P 500 Index Fund', source: 'nport' });
    expect(nameSource({ ...np, date: '2025-06-30' }, nc)).toEqual({ name: 'LVIP SSGA S&P 500 Index Fund', source: 'ncen' });
    expect(nameSource({ ...np, date: '2025-12-31' }, nc)!.source).toBe('nport');
    expect(nameSource(np, null)!.source).toBe('nport');
    expect(nameSource(null, nc)!.source).toBe('ncen');
    expect(nameSource(null, null)).toBeNull();
  });
  it('trademark marks are left out of the name shown, and nothing else changes', () => {
    expect(cleanFundName('YieldMax(R) Nvda Option Income Strategy ETF')).toBe('YieldMax Nvda Option Income Strategy ETF');
    expect(cleanFundName('State Street(R) S&P 500(R) Consumer Discretionary ETF')).toBe('State Street S&P 500 Consumer Discretionary ETF');
    expect(cleanFundName('Inverse Russell 2000® Strategy Fund')).toBe('Inverse Russell 2000 Strategy Fund');
    expect(cleanFundName('Acme Fund (TM)  Class')).toBe('Acme Fund Class');
    expect(cleanFundName('NYLIM MacKay Core Plus Bond ETF')).toBe('NYLIM MacKay Core Plus Bond ETF');
  });
});
