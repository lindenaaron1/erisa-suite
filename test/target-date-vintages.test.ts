import { describe, it, expect } from 'vitest';
import { standardVintage, targetDateGroupCode, targetDateGroupName } from '../src/engine/classify.js';

describe('target-date vintages', () => {
  it('keeps the standard vintages and retirement income as they are', () => {
    for (const v of [2005, 2010, 2025, 2040, 2065, 2070]) expect(standardVintage(v)).toBe(v);
    expect(standardVintage(0)).toBe(0);
    expect(targetDateGroupCode(0)).toBe('TDF_0');
    expect(targetDateGroupName(0)).toBe('Target-date, retirement income');
  });
  it('folds an in-between vintage into the nearest standard one', () => {
    expect(targetDateGroupCode(2042)).toBe('TDF_2040');
    expect(targetDateGroupCode(2043)).toBe('TDF_2045');
    expect(targetDateGroupCode(2027)).toBe('TDF_2025');
    expect(targetDateGroupCode(2028)).toBe('TDF_2030');
    expect(targetDateGroupCode(2033)).toBe('TDF_2035');
    expect(targetDateGroupCode(2036)).toBe('TDF_2035');
    expect(targetDateGroupCode(2039)).toBe('TDF_2040');
  });
});
