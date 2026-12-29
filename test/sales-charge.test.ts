import { describe, expect, it } from 'vitest';
import { chargesIn, provenYears, USUAL_CHARGES, withoutCharge, yearlyCharge, type ChargeInput, type ChargeMonth } from '../src/data/sales-charge.js';

const MARKET = [0.031, -0.024, 0.012, 0.044, -0.037, 0.006, -0.018, 0.027, 0.052, -0.041, 0.009, 0.035];
const month = (i: number): string => `${2023 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`;
const true_ = (i: number): number => MARKET[(i * 7) % 12]! - 0.0007;
/** The fund's best class with this class's expenses: right to a few hundredths. */
const best = (i: number): number => true_(i) + (((i * 5) % 7) - 3) / 10_000;
const charged = (r: number, charge: number): number => Number(((1 + r) * (1 - charge) - 1).toFixed(4));
const year = (y: number): number => Array.from({ length: 12 }, (_, i) => 1 + true_((y - 2023) * 12 + i)).reduce((a, b) => a * b, 1) - 1;

/** A class over `n` months; `charge` gives the charge taken off in month i. */
function cls(n: number, charge: (i: number) => number, o: Partial<ChargeMonth> = {}, more: Partial<ChargeInput> = {}): ChargeInput {
  const months = Array.from({ length: n }, (_, i): ChargeMonth => {
    const reported = charged(true_(i), charge(i));
    return { month: month(i), reported, reference: best(i) - reported > 0.003 ? best(i) : null, supported: true, shared: false, alone: false, group: null, ...o };
  });
  return { months, published: new Map(), own: null, ofFund: [], ...more };
}
const byCharge = (m: Map<string, number>): Record<string, number> => { const t: Record<string, number> = {}; for (const u of m.values()) t[u] = (t[u] ?? 0) + 1; return t; };

describe('the charge in a class\'s filed returns', () => {
  it('is divided out of the class\'s own figure', () => {
    expect(withoutCharge(-0.06151, 0.0525)).toBeCloseTo(-0.0095, 4);
    expect(USUAL_CHARGES).toEqual(expect.arrayContaining([0.01, 0.015, 0.0225, 0.0575, 0.085]));
    expect(USUAL_CHARGES).not.toContain(0.0125);
  });

  it('is found from the fund\'s best class, each month by itself, and may change over time', () => {
    const found = chargesIn(cls(36, (i) => (i < 12 ? 0.0475 : i < 24 ? 0.0575 : 0)));
    expect(byCharge(found)).toEqual({ 0.0475: 12, 0.0575: 12 });
    expect([...found.keys()].sort().at(-1)).toBe(month(23));
    for (let i = 0; i < 24; i++) expect(withoutCharge(charged(true_(i), found.get(month(i))!), found.get(month(i))!)).toBeCloseTo(true_(i), 3);
  });

  it('needs three months, and a gap that is steady', () => {
    expect(chargesIn(cls(36, (i) => (i < 2 ? 0.0575 : 0))).size).toBe(0);
    const uneven = cls(12, () => 0);
    uneven.months.forEach((m, i) => { m.reference = m.reported + 0.01 + 0.006 * i; });
    expect(chargesIn(uneven).size).toBeLessThanOrEqual(0);
  });

  it('with no second class that agrees: the class\'s own charge is enough, or one of the fund\'s, or a year of the same gap', () => {
    const alone = { supported: false };
    expect(chargesIn(cls(6, () => 0.0525, alone)).size).toBe(0);
    expect(chargesIn(cls(6, () => 0.0525, alone, { own: 0.0525 })).size).toBe(6);
    expect(chargesIn(cls(6, () => 0.01, alone, { ofFund: [0.0575, 0.01] })).size).toBe(6);
    expect(chargesIn(cls(12, () => 0.01, alone)).size).toBe(12);
  });

  it('several classes together below a single one are not pulled up to it', () => {
    expect(chargesIn(cls(24, () => 0.01, { supported: false, shared: true }, { ofFund: [0.01] })).size).toBe(0);
  });

  it('a month between two with the charge has it too, although the best class of that month is off', () => {
    const c = cls(12, () => 0.0575);
    c.months[5]!.reference = c.months[5]!.reference! - 0.0104;
    expect(byCharge(chargesIn(c))).toEqual({ 0.0575: 12 });
  });

  it('is found from published years where the fund has one class, and goes on in the months after them', () => {
    const one = { supported: false, alone: true, reference: null };
    const published = new Map([[2023, [year(2023)]], [2024, [year(2024)]]]);
    expect(yearlyCharge(charged(0.1, 0), 0.1)).toBeCloseTo(0, 9);
    const c = cls(30, () => 0.015, one, { published });
    expect([...provenYears(c)]).toEqual([[2023, 0.015], [2024, 0.015]]);
    expect(byCharge(chargesIn(c))).toEqual({ 0.015: 30 });
    // one year alone can fit by chance, unless it is the class's own charge
    const once = new Map([[2023, [year(2023)]]]);
    expect(chargesIn(cls(12, () => 0.015, one, { published: once })).size).toBe(0);
    expect(chargesIn(cls(12, () => 0.015, one, { published: once, own: 0.015 })).size).toBe(12);
  });

  it('ends where the peer group shows that the company changed its way', () => {
    const one = { supported: false, alone: true, reference: null };
    const c = cls(30, (i) => (i < 24 ? 0.0525 : 0), one, { published: new Map([[2023, [year(2023)]], [2024, [year(2024)]]]) });
    c.months.forEach((m, i) => { m.group = best(i); });
    expect(byCharge(chargesIn(c))).toEqual({ 0.0525: 24 });
  });

  it('where the best class carries a charge itself, the published years give the full one', () => {
    const c = cls(30, () => 0.0575, { supported: false }, { published: new Map([[2023, [year(2023)]], [2024, [year(2024)]]]), own: 0.0575 });
    c.months.forEach((m, i) => { m.reference = charged(best(i), 0.01); });
    expect(byCharge(chargesIn(c))).toEqual({ 0.0575: 30 });
  });

  it('nothing is found in a class whose returns are right', () => {
    expect(chargesIn(cls(36, () => 0, {}, { published: new Map([[2023, [year(2023)]], [2024, [year(2024)]]]), own: 0.0575 })).size).toBe(0);
  });
});
