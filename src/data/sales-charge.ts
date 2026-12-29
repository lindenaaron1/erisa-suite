// Share classes whose reports give each month's return as if a buyer had just paid the class's sales charge: a Class A
// return about 5.75 points below the no-load class in every month. The charge is found and divided out of the class's own
// filed figure: (1 + filed) / (1 - charge) - 1. That fits the fund's published returns to a few hundredths of a point,
// which another class's figure less the difference in expenses does not.
//
// Two things show a charge, each by itself:
//   the fund's own published calendar-year returns: the same usual charge in every month makes two or more years right;
//   the fund's best class: the class is below it by the same usual charge in at least three months. The best class must be
//   trusted: a second class agrees with it, or the charge is one that a class of the fund has, or the gap holds for a year.

/** The usual charges, as fractions: 1%, 1.5%, and every quarter point from 2% to 8.5%, the most the rules allow. */
export const USUAL_CHARGES: readonly number[] = [0.01, 0.015, ...Array.from({ length: 27 }, (_, i) => (200 + 25 * i) / 10_000)];
/** A month's gap to the best class may differ from the charge by this much (0.003 = 0.30 points). */
export const CHARGE_NEAR = 0.003;
/** The charge that a whole published year asks for, month by month, must be a usual one within this. */
export const CHARGE_NEAR_YEAR = 0.0006;
export const CHARGE_MIN_MONTHS = 3;
export const CHARGE_MIN_YEARS = 2;
/** Without anything else that confirms the best class, the gap must hold for this many months. */
export const CHARGE_ALONE_MONTHS = 12;
/** A month between two months with the same charge has it too, up to this far from it. */
const BETWEEN = 0.015;

export interface ChargeMonth {
  month: string;
  /** the class's filed return */
  reported: number;
  /** the return of the fund's best class with this class's expenses, null where the class isn't below it or has no other beside it */
  reference: number | null;
  /** a second class agrees with the best one */
  supported: boolean;
  /** another class stands where this one does, below the best one */
  shared: boolean;
  /** no other class of the fund filed a return for the month */
  alone: boolean;
  /** the middle return of the fund's peer group */
  group: number | null;
}
export interface ChargeInput { months: ChargeMonth[]; published: Map<number, number[]>; /** this class's own front charge, as a fraction */ own: number | null; /** the front charges of all classes of the fund */ ofFund: number[] }

const usual = (x: number, near: number): number | null => { const u = USUAL_CHARGES.reduce((b, c) => (Math.abs(c - x) < Math.abs(b - x) ? c : b)); return Math.abs(u - x) <= near ? u : null; };
const middle = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); const k = Math.floor(s.length / 2); return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2; };
const mean = (xs: number[]): number => xs.reduce((t, x) => t + x, 0) / xs.length;

/** Pure: the class's return without the charge. */
export const withoutCharge = (reported: number, charge: number): number => (1 + reported) / (1 - charge) - 1;

/** Pure: the charge in every month that a year needs to come from the filed return to the published one. */
export const yearlyCharge = (filed: number, published: number): number => 1 - ((1 + filed) / (1 + published)) ** (1 / 12);

/** Pure: the years that the same usual charge in every month brings to the published return, with the charge. */
export function provenYears(c: Pick<ChargeInput, 'months' | 'published' | 'own'>): Map<number, number> {
  const years = new Map<number, number[]>();
  for (const m of c.months) { const y = Number(m.month.slice(0, 4)); const l = years.get(y); if (l) l.push(m.reported); else years.set(y, [m.reported]); }
  const found = new Map<number, number>();
  for (const [y, rets] of years) {
    if (rets.length !== 12 || rets.some((r) => r <= -1)) continue;
    const filed = rets.reduce((t, r) => t * (1 + r), 1) - 1;
    for (const p of c.published.get(y) ?? []) { const u = p > -1 ? usual(yearlyCharge(filed, p), CHARGE_NEAR_YEAR) : null; if (u !== null) { found.set(y, u); break; } }
  }
  const all = [...found.values()];
  return new Map([...found].filter(([, u]) => all.filter((x) => x === u).length >= CHARGE_MIN_YEARS || u === c.own));
}

/** Pure: the months of a class that were filed after a sales charge, each with the charge. */
export function chargesIn(c: ChargeInput): Map<string, number> {
  const months = [...c.months].sort((a, b) => a.month.localeCompare(b.month));
  const gap = months.map((m) => (m.reference === null ? null : 1 - (1 + m.reported) / (1 + m.reference)));
  const charge: Array<number | null> = months.map(() => null);
  const proven = provenYears(c);
  months.forEach((m, i) => { charge[i] = proven.get(Number(m.month.slice(0, 4))) ?? null; });

  // how far below the best class the class stands with each charge; the best class can have a charge in it itself
  const levels: Array<{ at: number; charge: number }> = [];
  for (const u of new Set(proven.values())) { const g = gap.filter((x, i): x is number => x !== null && charge[i] === u); if (g.length >= CHARGE_MIN_MONTHS) levels.push({ at: middle(g), charge: u }); }
  const known = [...(c.own === null ? [] : [c.own]), ...c.ofFund].filter((x) => x >= USUAL_CHARGES[0]!);
  let open = months.map((_, i) => i).filter((i) => gap[i] !== null && charge[i] === null && !levels.some((l) => Math.abs(gap[i]! - l.at) <= CHARGE_NEAR));
  for (;;) {
    let best: number[] = [];
    let least = 0;
    for (const u of USUAL_CHARGES) {
      const at = open.filter((i) => Math.abs(gap[i]! - u) <= CHARGE_NEAR);
      const off = at.reduce((t, i) => t + Math.abs(gap[i]! - u), 0);
      if (at.length > best.length || (at.length === best.length && at.length > 0 && off < least)) { best = at; least = off; }
    }
    if (best.length < CHARGE_MIN_MONTHS) break;
    const at = middle(best.map((i) => gap[i]!));
    const one = known.find((k) => Math.abs(k - at) <= CHARGE_NEAR / 2);
    // several classes together below one: it may be that one that is wrong
    const byItself = best.filter((i) => months[i]!.shared).length <= best.length / 2;
    const trusted = best.filter((i) => months[i]!.supported).length >= CHARGE_MIN_MONTHS || (one !== undefined && (one === c.own || byItself)) || (best.length >= CHARGE_ALONE_MONTHS && byItself);
    const u = one ?? usual(at, CHARGE_NEAR);
    if (trusted && u !== null) levels.push({ at, charge: u });
    open = open.filter((i) => !best.includes(i));
  }
  months.forEach((_, i) => {
    if (gap[i] === null || charge[i] !== null) return;
    const l = levels.filter((v) => Math.abs(gap[i]! - v.at) <= CHARGE_NEAR).sort((a, b) => Math.abs(gap[i]! - a.at) - Math.abs(gap[i]! - b.at))[0];
    if (l) charge[i] = l.charge;
  });
  for (let i = 1; i < months.length - 1; i++) {
    const u = charge[i - 1];
    if (u && charge[i] === null && gap[i] !== null && Math.abs(gap[i]! - u) <= BETWEEN && charge.slice(i + 1).find((x, k) => x !== null || gap[i + 1 + k] === null) === u) charge[i] = u;
  }

  // months beside those found that no other class can judge keep the charge, unless the peer group shows that it ended
  const unjudged = (i: number): boolean => charge[i] === null && (months[i]!.alone || !levels.length);
  if (charge.some((u) => u !== null)) {
    const short = (is: number[], u: number): number[] => is.filter((i) => months[i]!.group !== null).map((i) => months[i]!.group! - (u ? withoutCharge(months[i]!.reported, u) : months[i]!.reported));
    const found = months.map((_, i) => i).filter((i) => charge[i] !== null);
    for (let i = 0; i < months.length; i++) {
      if (!unjudged(i)) continue;
      let to = i;
      while (to + 1 < months.length && unjudged(to + 1)) to += 1;
      const run = Array.from({ length: to - i + 1 }, (_, k) => i + k);
      const u = (i > 0 ? charge[i - 1] : charge[to + 1]) ?? null;
      i = to;
      if (u === null) continue;
      const here = short(run, 0); const usually = short(found, u);
      if (here.length >= CHARGE_MIN_MONTHS && usually.length && mean(here) - mean(usually) <= u / 2) continue;
      for (const k of run) charge[k] = u;
    }
  }
  return new Map(months.flatMap((m, i) => (charge[i] ? [[m.month, charge[i]!] as [string, number]] : [])));
}
