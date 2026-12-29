import { describe, it, expect, vi, afterEach } from 'vitest';
import { checkHeap, heapOver, heapWords, HeapGuard, HeapLimitError, startHeapWatch, HEAP_STOP_SAMPLES, HEAP_STOP_SHARE } from '../src/ingest/heap-watch.js';

vi.hoisted(() => { process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none'; });
const { packIds, unpackIds, packDebt, unpackDebt, packOption, unpackOption, ownCopy, mapDebtTerms, mapOptionTerms } = await import('../src/ingest/nport.js');

const MB = 1024 * 1024;
afterEach(() => { vi.useRealTimers(); });

describe('the heap watch', () => {
  it('says the heap in use and its limit in MB, and stops only after 3 samples in a row past 90% (one may hold garbage not yet collected)', () => {
    expect(HEAP_STOP_SHARE).toBe(0.9);
    expect(HEAP_STOP_SAMPLES).toBe(3);
    expect(heapWords({ used: 1234 * MB, limit: 6192 * MB })).toBe('heap 1234 of 6192 MB');
    expect(heapWords()).toMatch(/^heap \d+ of \d+ MB$/);
    expect(heapOver({ used: 900 * MB, limit: 1000 * MB })).toBe(false);
    expect(heapOver({ used: 901 * MB, limit: 1000 * MB })).toBe(true);
    const seq = [950, 950, 500, 950, 950, 960];
    let i = 0;
    const guard = new HeapGuard(() => ({ used: seq[i++]! * MB, limit: 1000 * MB }));
    const logs: string[] = [];
    for (let k = 0; k < 5; k++) expect(() => checkHeap((l) => logs.push(l), guard)).not.toThrow();
    expect(logs).toEqual([]);
    expect(() => checkHeap((l) => logs.push(l), guard)).toThrow(HeapLimitError);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^stopping: heap 960 of 1000 MB in use, past 90% of the limit in 3 checks in a row; the load ends here and is not ok/);
  });

  it('row checks: a high sample counts only 5 seconds or more after the last one counted, so 3 quick rows never stop a load', () => {
    let t = 0; let used = 950;
    const guard = new HeapGuard(() => ({ used: used * MB, limit: 1000 * MB }), 3, 5_000, () => t);
    const at = (ms: number) => { t = ms; return guard.sample(); };
    expect(at(0)).toBeNull();
    expect(at(1_000)).toBeNull();
    expect(at(4_999)).toBeNull();
    expect(at(5_000)).toBeNull();
    expect(at(9_000)).toBeNull();
    expect(at(10_000)).toMatch(/^stopping: heap 950 of 1000 MB/);
    const g2 = new HeapGuard(() => ({ used: used * MB, limit: 1000 * MB }), 3, 5_000, () => t);
    t = 0; expect(g2.sample()).toBeNull();
    t = 5_000; expect(g2.sample()).toBeNull();
    used = 500; t = 6_000; expect(g2.sample()).toBeNull();
    used = 950; t = 7_000; expect(g2.sample()).toBeNull();
    t = 12_000; expect(g2.sample()).toBeNull();
    t = 17_000; expect(g2.sample()).not.toBeNull();
  });

  it('on a timer: trips once, after 3 checks in a row past 90%, logs the stopping line, hands over the error; stop() ends it', async () => {
    vi.useFakeTimers();
    let used = 100 * MB;
    const logs: string[] = []; const trips: HeapLimitError[] = [];
    const w = startHeapWatch((l) => logs.push(l), (e) => trips.push(e), 5_000, () => ({ used, limit: 1000 * MB }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(trips).toHaveLength(0);
    used = 960 * MB;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(trips).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(trips).toHaveLength(1);
    expect(trips[0]!.message).toMatch(/^stopping: heap 960 of 1000 MB/);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(trips).toHaveLength(1);
    expect(logs).toHaveLength(1);
    const w2 = startHeapWatch(() => undefined, (e) => trips.push(e), 5_000, () => ({ used, limit: 1000 * MB }));
    w2.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(trips).toHaveLength(1);
    w.stop();
  });
});

describe('the holdings load\'s compact memory reads back exactly', () => {
  it('identifiers', () => {
    for (const t of [{ isin: 'US0378331005', ticker: 'AAPL', other_id: 'SOME-OTHER-IDENTIFIER-1234' }, { isin: null, ticker: null, other_id: 'X' }, { isin: 'GB0000000001', ticker: null, other_id: null }]) {
      expect(unpackIds(packIds(t))).toEqual(t);
    }
  });
  it('debt terms, numbers to the last digit', () => {
    for (const row of [{ MATURITY_DATE: '15-JAN-2030', ANNUALIZED_RATE: '4.125', COUPON_TYPE: 'fixed' }, { MATURITY_DATE: '', ANNUALIZED_RATE: '0.000001234567891', COUPON_TYPE: 'Step-up as filed' }, { MATURITY_DATE: '2031-12-31', ANNUALIZED_RATE: '-0.5', COUPON_TYPE: '' }, { MATURITY_DATE: '', ANNUALIZED_RATE: 'N/A', COUPON_TYPE: '' }, { ANNUALIZED_RATE: '1e-9' }]) {
      const t = mapDebtTerms(row as Record<string, string>);
      expect(unpackDebt(packDebt(t))).toEqual(t);
    }
  });
  it('option terms', () => {
    for (const row of [{ PUT_OR_CALL: 'Call', WRITTEN_OR_PURCHASED: 'Written', SHARES_CNT: '100', EXERCISE_PRICE: '52.375', CURRENCY_CODE: 'usd', EXPIRATION_DATE: '30-SEP-2026' }, { PUT_OR_CALL: 'Put', WRITTEN_OR_PURCHASED: 'Purchased', SHARES_CNT: '', EXERCISE_PRICE: '0', CURRENCY_CODE: '', EXPIRATION_DATE: '' }, {}]) {
      const t = mapOptionTerms(row as Record<string, string>);
      expect(unpackOption(packOption(t))).toEqual(t);
    }
  });
  it('ownCopy keeps the value', () => {
    for (const s of ['', 'short', '0001234567-26-012345', 'x'.repeat(200)]) expect(ownCopy(s)).toBe(s);
  });
});
