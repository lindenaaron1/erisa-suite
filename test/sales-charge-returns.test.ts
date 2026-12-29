import { describe, expect, it } from 'vitest';
import { CLASSES_ONLY_GAP, CLASSES_ONLY_MAX, CLASSES_ONLY_MIN_MONTHS, OUT_OF_LINE_GAP, correctionFor, correctionsLine, type CorrectionCandidate } from '../src/data/return-corrections.js';
import { chooseSource } from '../src/data/returns.js';

const reference = 0.013 + 0.005 / 12;
const classA = (o: Partial<CorrectionCandidate> = {}): CorrectionCandidate => ({ reported: -0.0453, expenseRatio: 0.0075, reference, classesAgreeing: 3, vendorAgrees: true, ownVendor: 0.0128, monthsOutOfLine: 36, ...o });

describe('the limits', () => {
  it('are 0.30 points out of line, 0.50 to 7 points and three months for a correction from the other classes alone', () => {
    expect([OUT_OF_LINE_GAP, CLASSES_ONLY_GAP, CLASSES_ONLY_MAX, CLASSES_ONLY_MIN_MONTHS]).toEqual([0.003, 0.005, 0.07, 3]);
  });
});

describe('a class reported after its sales charge', () => {
  it('uses the vendor\'s own figure for the class when it agrees with the fund\'s other classes', () => {
    const c = correctionFor(classA());
    expect(c).toMatchObject({ basis: 'vendor', used: 0.0128 });
    expect(c!.shortPp).toBeCloseTo(5.79, 1);
  });
  it('with no vendor figure of its own, uses the other classes\' figure less its own expenses', () => {
    const c = correctionFor(classA({ ownVendor: null }));
    expect(c!.basis).toBe('classes');
    expect(c!.used).toBeCloseTo(reference - 0.0075 / 12, 9);
    expect(c!.used).toBeCloseTo(0.01279, 4);
  });
  it('ignores a vendor figure of its own that does not agree with the other classes, and falls back to them', () => {
    expect(correctionFor(classA({ ownVendor: -0.0453 }))!.basis).toBe('classes');
  });
});

describe('what is left as reported', () => {
  it('a class in line with the others, or above them', () => {
    expect(correctionFor(classA({ reported: 0.0128 }))).toBeNull();
    expect(correctionFor(classA({ reported: 0.0128 - 0.002 }))).toBeNull();
    expect(correctionFor(classA({ reported: 0.05, ownVendor: null }))).toBeNull();
  });
  it('a reference that nothing else supports: one class\'s word against another\'s', () => {
    expect(correctionFor(classA({ classesAgreeing: 1, vendorAgrees: false, ownVendor: null }))).toBeNull();
    expect(correctionFor(classA({ classesAgreeing: 1, vendorAgrees: true, ownVendor: null }))).not.toBeNull();
    expect(correctionFor(classA({ classesAgreeing: 2, vendorAgrees: false, ownVendor: null }))).not.toBeNull();
  });
  it('from the other classes alone: a gap of half a point or less, a gap too large to be a sales charge, or fewer than three months', () => {
    const noVendor = { ownVendor: null };
    expect(correctionFor(classA({ ...noVendor, reported: 0.0128 - 0.004 }))).toBeNull();
    expect(correctionFor(classA({ ...noVendor, reported: 0.0128 - 0.006 }))!.basis).toBe('classes');
    expect(correctionFor(classA({ ...noVendor, reported: 0.0128 - 0.069 }))!.basis).toBe('classes');
    expect(correctionFor(classA({ ...noVendor, reported: 0.0128 - 0.15 }))).toBeNull();
    expect(correctionFor(classA({ ...noVendor, monthsOutOfLine: 2 }))).toBeNull();
    expect(correctionFor(classA({ ...noVendor, monthsOutOfLine: 3 }))).not.toBeNull();
  });
  it('but the vendor\'s own agreeing figure corrects a gap of any size, in a single month too', () => {
    const c = correctionFor({ reported: -0.2603, expenseRatio: 0.004, reference: 0.0743 + 0.004 / 12, classesAgreeing: 1, vendorAgrees: true, ownVendor: 0.0743, monthsOutOfLine: 1 });
    expect(c).toMatchObject({ basis: 'vendor', used: 0.0743 });
  });
  it('three classes that agree are never pulled up to one class far above them', () => {
    expect(correctionFor({ reported: -0.004, expenseRatio: 0.01, reference: 0.1443 + 0.0125 / 12, classesAgreeing: 1, vendorAgrees: true, ownVendor: -0.004, monthsOutOfLine: 1 })).toBeNull();
  });
});

describe('which figure a month uses', () => {
  const policy = { preferVendor: true };
  it('the corrected SEC figure outranks the reported one, and the vendor\'s outranks both', () => {
    const rows = [{ month: '2025-01-01', ret: -0.0453, source: 'nport' }, { month: '2025-01-01', ret: 0.0128, source: 'corrected' }];
    expect(chooseSource(rows, policy)).toEqual([{ month: '2025-01-01', ret: 0.0128, source: 'corrected' }]);
    expect(chooseSource([...rows, { month: '2025-01-01', ret: 0.013, source: 'tiingo' }], policy)[0]!.source).toBe('corrected');
    expect(chooseSource([...rows, { month: '2025-01-01', ret: 0.013, source: 'tiingo' }], policy, undefined, new Set(['2025-01-01']))[0]!.source).toBe('tiingo');
  });
  it('in a month where the SEC outranks the vendor (the vendor\'s classes disagree), the corrected figure is the SEC figure used', () => {
    const rows = [{ month: '2025-01-01', ret: -0.0453, source: 'nport' }, { month: '2025-01-01', ret: 0.0128, source: 'corrected' }, { month: '2025-01-01', ret: 0.02, source: 'tiingo' }];
    expect(chooseSource(rows, policy, new Set(['2025-01-01']))[0]).toMatchObject({ source: 'corrected', ret: 0.0128 });
  });
  it('a month with no correction reads as without the rule; an extended month still ranks last', () => {
    expect(chooseSource([{ month: '2025-02-01', ret: 0.01, source: 'nport' }, { month: '2025-02-01', ret: 0.011, source: 'extended' }], policy)[0]!.source).toBe('nport');
    expect(chooseSource([{ month: '2025-02-01', ret: 0.011, source: 'extended' }, { month: '2025-02-01', ret: 0.012, source: 'corrected' }], policy)[0]!.source).toBe('corrected');
  });
});

describe('the job', () => {
  it('says what it did in one line', () => {
    expect(correctionsLine({ corrected: 0, classes: 0, funds: 0, from_vendor: 0, from_classes: 0 })).toContain('none out of line');
    expect(correctionsLine({ corrected: 43539, classes: 1063, funds: 499, from_vendor: 38717, from_classes: 4822 })).toContain('43539 class-months in 1063 share classes of 499 funds');
  });
});
