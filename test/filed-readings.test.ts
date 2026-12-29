import { describe, expect, it } from 'vitest';
import { asMeant, decideReadings, steadyWay, type FiledReport, type Reading } from '../src/data/filed-readings.js';

// a made-up market of two groups over four years: every fund moves with its group, a little to one side
const START = 2021 * 12;
const LAST = START + 47;
const STOCKS = Array.from({ length: 48 }, (_, i) => [0.031, -0.024, 0.012, 0.044, -0.037, 0.006, -0.018, 0.027, 0.052, -0.041, 0.009, 0.035][(i * 5) % 12]!);
const BONDS = STOCKS.map((x) => x / 20);
const near = (fund: number, month: number): number => (((fund * 7 + month * 3) % 11) - 5) / 10_000;

type Bend = (rets: number[], end: number, months: (m: number) => number) => Array<number | null>;
const asAsked: Bend = (r) => r;
const newestFirst: Bend = (r) => [...r].reverse();

function fund(registrant: string, n: number, group: 'STOCKS' | 'BONDS', bend: Bend = asAsked, move: (x: number, m: number) => number = (x) => x): FiledReport[] {
  const month = (m: number): number => { const x = (group === 'STOCKS' ? STOCKS : BONDS)[m - START]!; return move(x, m) + near(n, m); };
  const out: FiledReport[] = [];
  for (let end = START + 2; end <= LAST; end += 3) out.push({ registrant, fund: `F${n}`, group, end, rets: bend([month(end - 2), month(end - 1), month(end)], end, month) });
  return out;
}
const others = (): FiledReport[] => [
  ...Array.from({ length: 14 }, (_, i) => fund(`R${i % 5}`, i, 'STOCKS')).flat(),
  ...Array.from({ length: 14 }, (_, i) => fund(`R${i % 5}`, 20 + i, 'BONDS')).flat(),
];
const of = (all: Reading[], registrant: string): Reading[] => all.filter((r) => r.registrant === registrant).sort((a, b) => a.end - b.end);
const reports = 16;

describe('how a company fills in the monthly returns of its reports', () => {
  it('leaves companies alone that file as the form asks', () => {
    expect(decideReadings(others())).toEqual([]);
  });

  it('reads every report of a company that files the newest month first the other way round, its bond fund included', () => {
    const out = decideReadings([...others(), ...fund('TURN', 50, 'STOCKS', newestFirst), ...fund('TURN', 51, 'BONDS', newestFirst)]);
    expect(new Set(out.map((r) => r.registrant))).toEqual(new Set(['TURN']));
    expect(of(out, 'TURN')).toHaveLength(reports);
    expect(out.every((r) => r.turned && !r.sinceJanuary && !r.fraction.includes(true))).toBe(true);
  });

  it('a company that changes its way is read each way in its time', () => {
    const from = START + 24;
    const out = decideReadings([...others(), ...fund('CHANGE', 50, 'STOCKS', (r, end) => (end >= from ? [...r].reverse() : r)), ...fund('CHANGE', 52, 'STOCKS', (r, end) => (end >= from ? [...r].reverse() : r))]);
    expect(of(out, 'CHANGE').map((r) => r.end)).toEqual(Array.from({ length: 8 }, (_, i) => START + 26 + 3 * i));
  });

  it('a single odd report changes nothing', () => {
    expect(decideReadings([...others(), ...fund('ONCE', 50, 'STOCKS', (r, end) => (end === START + 14 ? [...r].reverse() : r))])).toEqual([]);
  });

  it('a fund that moves unlike its group is outvoted by the company\'s other funds', () => {
    // it follows the group's month two months later, so by itself it now and then looks turned
    const late = (_: number, m: number): number => STOCKS[(m - START + 46) % 48]!;
    const out = decideReadings([...others(), ...fund('R1', 60, 'STOCKS', asAsked, late)]);
    expect(out).toEqual([]);
    expect(decideReadings([...others(), ...fund('R2', 61, 'STOCKS', asAsked, (x) => 3 * x), ...fund('R2', 62, 'STOCKS', asAsked, (x) => -x)])).toEqual([]);
  });

  it('a company that files fractions, up to a month inside a report', () => {
    const lastFraction = START + 34;                               // the middle month of a report
    const bend: Bend = (r, end) => r.map((x, i) => (end - 2 + i <= lastFraction ? x / 100 : x));
    const out = of(decideReadings([...others(), ...fund('PARTS', 50, 'STOCKS', bend), ...fund('PARTS', 51, 'STOCKS', bend)]), 'PARTS');
    expect(out).toHaveLength(12);
    expect(out.slice(0, 11).every((r) => r.fraction.every(Boolean))).toBe(true);
    expect(out[11]).toMatchObject({ end: START + 35, fraction: [true, true, false], turned: false, sinceJanuary: false });
  });

  it('a month written in percent among a company\'s fractions stays as it is', () => {
    const fractions = { turned: false, fraction: [true, true, true] as [boolean, boolean, boolean], sinceJanuary: false };
    const read = (...percent: number[]): Array<number | null> => asMeant(START + 2, percent.map((x) => x / 100), fractions, null).map((x) => (x === null ? null : Number((100 * x).toFixed(6))));
    expect(read(0, 0, -13.29)).toEqual([0, 0, -13.29]);
    expect(read(0.0382, -0.0516, 7.66)).toEqual([3.82, -5.16, 7.66]);
    // two of the three can't be fractions: the report is in percent, its small third month too
    expect(read(-1.08, -0.99, 0.15)).toEqual([-1.08, -0.99, 0.15]);
    // a month as large as funds really have is still a fraction
    expect(read(-0.198, 0.0225, 0.25)).toEqual([-19.8, 2.25, 25]);
  });

  it('small true returns are not taken for fractions', () => {
    // a cash-like fund among bond funds: a few hundredths of a percent a month beside its group's
    expect(decideReadings([...others(), ...fund('CASH', 50, 'BONDS', asAsked, () => 0.0004), ...fund('CASH', 51, 'BONDS', asAsked, () => 0.0005)])).toEqual([]);
  });

  it('a company that files the return since January 1', () => {
    const bend: Bend = (_, end, month) => [end - 2, end - 1, end].map((m) => { let t = 1; for (let k = m - (m % 12); k <= m; k++) t *= 1 + month(k); return t - 1; });
    const strong = (x: number): number => x + 0.02;                // the figures of a year must part clearly from a month's
    const out = of(decideReadings([...others(), ...fund('YEAR', 50, 'STOCKS', bend, strong), ...fund('YEAR', 51, 'STOCKS', bend, strong)]), 'YEAR');
    expect(out).toHaveLength(reports);
    expect(out.every((r) => r.sinceJanuary && !r.turned && !r.fraction.includes(true))).toBe(true);
  });

  it('a class reported after its sales charge is not taken for one since January 1', () => {
    const charged: Bend = (r) => r.map((x) => (1 + x) * (1 - 0.0575) - 1);
    expect(decideReadings([...others(), ...fund('CHARGE', 50, 'STOCKS', charged), ...fund('CHARGE', 51, 'STOCKS', charged)])).toEqual([]);
  });

  it('reports with an empty month, and funds without a group, follow their company', () => {
    const young = fund('TURN', 53, 'STOCKS', newestFirst).slice(-1).map((r) => ({ ...r, rets: [r.rets[0]!, null, null] }));
    const loose = fund('TURN', 54, 'STOCKS', newestFirst).map((r) => ({ ...r, group: null }));
    const out = decideReadings([...others(), ...fund('TURN', 50, 'STOCKS', newestFirst).slice(0, -1), ...young, ...loose]);
    expect(of(out, 'TURN')).toHaveLength(reports);
  });
});

describe('the way that holds over time', () => {
  const votes = (s: string): Array<{ at: number; other: boolean }> => [...s].flatMap((c, at) => (c === '.' ? [] : [{ at, other: c === 'x' }]));
  const way = (s: string): string => { const f = steadyWay(votes(s)); return [...s].map((_, i) => (f(i) ? 'x' : 'o')).join(''); };
  it('needs more votes for a change than for staying', () => {
    expect(way('ooxoo')).toBe('ooooo');
    expect(way('xxxxoxxx')).toBe('xxxxxxxx');
    expect(way('oooo..xxxxx')).toBe('ooooooxxxxx');
    expect(way('xx')).toBe('oo');
    expect(way('xxxx')).toBe('xxxx');
    expect(way('.....')).toBe('ooooo');
  });
});
