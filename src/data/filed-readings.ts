// How a fund company fills in the three monthly returns of its reports to the SEC (Form N-PORT). The form wants the oldest
// month first, in percent, each month by itself. Some companies file the newest month first, some a fraction (0.0123 for
// 1.23%), and a few the return since January 1. Nothing in the report says so; it shows only against other funds.
//
// Each report of three months is compared with the middle return of its fund's peer group in those months, both as it is
// filed and read the other way. Where one way fits far better, that is one vote. A company files all its reports alike and
// seldom changes its way, so the votes of all its funds decide together, quarter by quarter: the reading with the fewest
// votes against it, where each change of the way counts as so many votes. A single fund that moves unlike its group
// (a country, a leveraged fund) is outvoted by the others, and months too alike to tell follow the reports around them.

/** One fund's report: its registrant, its peer group, the number of its last month (year * 12 + month - 1), and the three returns as filed, as fractions. */
export interface FiledReport { registrant: string; fund: string; group: string | null; end: number; rets: Array<number | null> }

/** How the reports of one registrant with one last month are read. `turned`: newest month first. `fraction`: which of the three are fractions. `sinceJanuary`: each figure is the return since January 1. */
export interface Reading { registrant: string; end: number; turned: boolean; fraction: [boolean, boolean, boolean]; sinceJanuary: boolean }

/** A vote needs one reading's squared distance from the group to be less than this part of the other's: half the distance. */
export const FITS_BETTER = 0.25;
/** The group's first and third month must differ by this much for a vote on their order (0.01 = 1 percentage point). */
export const MONTHS_APART = 0.01;
/** One of the two readings of a figure must stand this far from the group for a vote on the unit. */
export const UNITS_APART = 0.01;
/** A change of a company's way counts as this many votes. */
export const CHANGE_COSTS = 3;
/** A figure since January 1 is told from a month's after a sales charge (the most is 5.75%) by standing farther from the group than this (0.08 = 8 points). */
export const BEYOND_A_CHARGE = 0.08;
/** A figure whose hundredfold is a month beyond this (0.5 = 50%) was not filed as a fraction. Months filed as fractions reach 25%, single ones written in percent among them begin at 99%. */
export const NO_FRACTION = 0.5;
/** A group's middle is taken from this many funds or more. */
export const GROUP_LEAST = 10;

/** One vote: the place in the company's row of reports, and whether it is for the other reading. */
export interface Vote { at: number; other: boolean }

/**
 * Pure: for each place, whether the other reading holds there: the row of states with the least cost, a vote against
 * the state costing 1 and a change of state CHANGE_COSTS. The row begins as if the form had been filled in as asked. A
 * place without a vote takes the state of the place with votes before it (or the first one).
 */
export function steadyWay(votes: Vote[], changeCosts = CHANGE_COSTS): (at: number) => boolean {
  const places = [...new Set(votes.map((v) => v.at))].sort((a, b) => a - b);
  if (!places.length) return () => false;
  const forOther = new Map<number, number>(); const all = new Map<number, number>();
  for (const v of votes) { all.set(v.at, (all.get(v.at) ?? 0) + 1); if (v.other) forOther.set(v.at, (forOther.get(v.at) ?? 0) + 1); }
  let asked = 0; let other = changeCosts;                        // the cost of the best row that ends in each state
  const cameFrom: Array<[boolean, boolean]> = [];
  for (const p of places) {
    const against = forOther.get(p) ?? 0;
    const a = asked <= other + changeCosts; const o = other <= asked + changeCosts;
    cameFrom.push([!a, o]);
    const nextAsked = (a ? asked : other + changeCosts) + against;
    other = (o ? other : asked + changeCosts) + all.get(p)! - against;
    asked = nextAsked;
  }
  const state: boolean[] = [];
  let s = other < asked;
  for (let i = places.length - 1; i >= 0; i--) { state[i] = s; s = cameFrom[i]![s ? 1 : 0]; }
  return (at) => { let k = 0; for (let i = 0; i < places.length && places[i]! <= at; i++) k = i; return state[k]!; };
}

/** Pure: a class's three figures in one unit. A month written in percent among a company's fractions stays as it is, and so does the whole report when two of its months are like that. */
export function inOneUnit(filed: Array<number | null>, fraction: Reading['fraction']): Array<number | null> {
  const percent = filed.map((x, i) => x !== null && fraction[i]! && Math.abs(100 * x) > NO_FRACTION);
  const all = percent.filter(Boolean).length > 1;
  return filed.map((x, i) => (x !== null && fraction[i] && !all && !percent[i] ? 100 * x : x));
}

/** Pure: the three returns of a report as they are meant. `before`: the class's filed figure of the month before, in the same unit, for the return since January 1. */
export function asMeant(end: number, filed: Array<number | null>, reading: Omit<Reading, 'registrant' | 'end'>, before: number | null | undefined): Array<number | null> {
  let rets = inOneUnit(filed, reading.fraction);
  if (reading.sinceJanuary) {
    const own = rets;
    rets = own.map((x, i) => {
      if (x === null || (end - 2 + i) % 12 === 0) return x;
      const b = i ? own[i - 1] : before;
      return b === null || b === undefined || b <= -1 ? null : (1 + x) / (1 + b) - 1;
    });
  }
  return reading.turned ? rets.reverse() : rets;
}

const middle = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); const k = Math.floor(s.length / 2); return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2; };
const distance = (a: Array<number | null>, b: number[]): number => a.reduce<number>((t, x, i) => t + (x === null ? 0 : (x - b[i]!) ** 2), 0);
const vote = (asFiled: number, otherWay: number): boolean | null => (otherWay < FITS_BETTER * asFiled ? true : asFiled < FITS_BETTER * otherWay ? false : null);

/** The groups' middle return of each month, from the reports as `read` gives them. */
function middles(reports: FiledReport[], read: (r: FiledReport) => Array<number | null>): (group: string, month: number) => number | undefined {
  const all = new Map<string, Map<number, number[]>>();
  for (const r of reports) {
    if (r.group === null) continue;
    let months = all.get(r.group);
    if (!months) { months = new Map(); all.set(r.group, months); }
    const rets = read(r);
    for (let i = 0; i < 3; i++) { const x = rets[i]!; if (x === null) continue; const l = months.get(r.end - 2 + i); if (l) l.push(x); else months.set(r.end - 2 + i, [x]); }
  }
  const mid = new Map([...all].map(([group, months]) => [group, new Map([...months].filter(([, l]) => l.length >= GROUP_LEAST).map(([m, l]) => [m, middle(l)]))]));
  return (group, month) => mid.get(group)?.get(month);
}

/** Pure: the readings of all registrants that differ from the way the form asks for. */
export function decideReadings(reports: FiledReport[]): Reading[] {
  const key = (r: { registrant: string; end: number }): string => `${r.registrant}|${r.end}`;
  const byRegistrant = (votes: Map<string, Vote[]>): Map<string, (at: number) => boolean> => new Map([...votes].map(([k, v]) => [k, steadyWay(v)]));
  const cast = (votes: Map<string, Vote[]>, registrant: string, at: number, other: boolean | null): void => { if (other === null) return; const l = votes.get(registrant); if (l) l.push({ at, other }); else votes.set(registrant, [{ at, other }]); };
  const groupOf = (mid: ReturnType<typeof middles>, r: FiledReport): number[] | null => { if (r.group === null) return null; const g = [0, 1, 2].map((i) => mid(r.group!, r.end - 2 + i)); return g.includes(undefined) ? null : (g as number[]); };

  // 1. the unit: figure by figure, because a company can change it inside one report
  const filedMiddle = middles(reports, (r) => r.rets);
  const unitVotes = new Map<string, Vote[]>();
  for (const r of reports) {
    if (r.group === null) continue;
    r.rets.forEach((x, i) => {
      const g = filedMiddle(r.group!, r.end - 2 + i);
      if (x === null || x === 0 || g === undefined || Math.max(Math.abs(x - g), Math.abs(100 * x - g)) < UNITS_APART) return;
      cast(unitVotes, r.registrant, r.end * 3 + i, vote((x - g) ** 2, (100 * x - g) ** 2));
    });
  }
  const isFraction = byRegistrant(unitVotes);
  const inUnit = (r: FiledReport): Array<number | null> => { const f = isFraction.get(r.registrant); return f ? inOneUnit(r.rets, [f(r.end * 3), f(r.end * 3 + 1), f(r.end * 3 + 2)]) : r.rets; };

  // 2. the return since January 1: the month's own is what it adds to the figure before it
  const unitMiddle = middles(reports, inUnit);
  const filed = new Map<string, Map<number, number>>();
  for (const r of reports) { let m = filed.get(r.fund); if (!m) { m = new Map(); filed.set(r.fund, m); } inUnit(r).forEach((x, i) => { if (x !== null) m.set(r.end - 2 + i, x); }); }
  const ownMonths = (r: FiledReport): Array<number | null> => asMeant(r.end, inUnit(r), { turned: false, fraction: [false, false, false], sinceJanuary: true }, filed.get(r.fund)?.get(r.end - 3));
  const januaryVotes = new Map<string, Vote[]>();
  for (const r of reports) {
    const g = groupOf(unitMiddle, r); const own = ownMonths(r); const now = inUnit(r);
    if (!g || own.includes(null)) continue;
    const other = vote(distance(now, g), distance(own, g));
    if (other && !now.some((x, i) => Math.abs(x! - g[i]!) > BEYOND_A_CHARGE)) continue;
    cast(januaryVotes, r.registrant, r.end, other);
  }
  const sinceJanuary = byRegistrant(januaryVotes);
  const inMonths = (r: FiledReport): Array<number | null> => (sinceJanuary.get(r.registrant)?.(r.end) ? ownMonths(r) : inUnit(r));

  // 3. the order, twice: the second time the groups' middles come from the reports read in the right order
  let turned = new Map<string, (at: number) => boolean>();
  for (let pass = 0; pass < 2; pass++) {
    const before = turned;
    const mid = middles(reports, (r) => (before.get(r.registrant)?.(r.end) ? [...inMonths(r)].reverse() : inMonths(r)));
    const votes = new Map<string, Vote[]>();
    for (const r of reports) {
      const g = groupOf(mid, r); const now = inMonths(r);
      if (!g || now.includes(null) || Math.abs(g[0]! - g[2]!) < MONTHS_APART) continue;
      cast(votes, r.registrant, r.end, vote(distance(now, g), distance([...now].reverse(), g)));
    }
    turned = byRegistrant(votes);
  }

  const out = new Map<string, Reading>();
  for (const r of reports) {
    const k = key(r);
    if (out.has(k)) continue;
    const f = isFraction.get(r.registrant);
    const reading: Reading = { registrant: r.registrant, end: r.end, turned: turned.get(r.registrant)?.(r.end) ?? false, fraction: [0, 1, 2].map((i) => f?.(r.end * 3 + i) ?? false) as [boolean, boolean, boolean], sinceJanuary: sinceJanuary.get(r.registrant)?.(r.end) ?? false };
    if (reading.turned || reading.sinceJanuary || reading.fraction.includes(true)) out.set(k, reading);
  }
  return [...out.values()];
}
