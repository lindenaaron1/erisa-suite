// The last net under the monthly returns: a class whose filed months can't be right gets no score and no place in the
// ranks of its group, with the reason in words. Two things show it: a full calendar year of its months is far from the
// return the fund itself published for that year, or its returns are beyond what a fund earns and no published year
// confirms them. Nothing is put right here (data/filed-readings.ts and data/return-corrections.ts do that).
import type { MonthlyPoint } from './returns.js';

/** A year's months may differ from the published return by this much (0.02 = 2 points; in years above zero, 2% of the year's end value). */
export const YEAR_DIFFERS = 0.02;
/** A month above this, or three years above THREE_YEARS_BEYOND a year, needs a published year that confirms it; for leveraged and inverse funds both are LEVERAGED_TIMES as high. */
export const MONTH_BEYOND = 1;
export const THREE_YEARS_BEYOND = 1.5;
const LEVERAGED_TIMES = 3;

const compound = (rets: number[]): number => rets.reduce((t, r) => t * (1 + r), 1) - 1;
const percent = (x: number): string => `${(100 * x).toFixed(1)}%`;
const monthWords = (m: string): string => new Date(`${m}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Pure: why the class's returns can't be relied on, or null. `series`: the months the score uses, oldest first.
 * `published`: the fund's published calendar-year returns, all figures on file for each year. Some published figures are
 * wrong themselves (under the year before or after, without the minus sign, a hundred times too large): those say nothing.
 */
export function doubtfulReturns(series: MonthlyPoint[], published: Map<number, number[]>, leveraged = false): string | null {
  const times = leveraged ? LEVERAGED_TIMES : 1;
  const impossible = series.find((p) => p.ret < -1);
  if (impossible) return `The fund filed a return of ${percent(impossible.ret)} for ${monthWords(impossible.month)}. A fund can't lose more than everything, so it gets no score`;
  const months = new Map<number, number[]>();
  for (const p of series) { const y = Number(p.month.slice(0, 4)); const l = months.get(y); if (l) l.push(p.ret); else months.set(y, [p.ret]); }
  const years = new Map([...months].filter(([, l]) => l.length === 12).map(([y, l]) => [y, compound(l)]));
  const near = (p: number, year: number): boolean => Math.abs(p - year) <= YEAR_DIFFERS * Math.max(1, 1 + year);
  const isYear = (list: number[] | undefined, year: number | undefined): boolean => year !== undefined && (list ?? []).some((p) => near(p, year));
  // the fund's figures stand under the year before or after: it shows in another year that has the neighbour's return and not its own
  const shifted = (by: number): boolean => [...years.keys()].some((z) => isYear(published.get(z), years.get(z - by)) && !isYear(published.get(z), years.get(z)));
  const confirmed = new Set<number>();
  let differs: string | null = null;
  for (const [y, year] of years) {
    const own = published.get(y) ?? [];
    if (!own.length) continue;
    if (isYear(own, year)) { confirmed.add(y); continue; }
    if (isYear(own.flatMap((p) => [-p, p / 100]), year) || [-1, 1].some((by) => isYear(published.get(y + by), year) && shifted(by))) continue;
    const p = own.reduce((b, x) => (Math.abs(x - year) < Math.abs(b - year) ? x : b));
    differs = `The monthly returns this fund filed for ${y} come to ${percent(year)}, but it published ${percent(p)} for that year. One of the two is wrong, so it gets no score`;
  }
  if (differs) return differs;
  const high = series.find((p) => p.ret > times * MONTH_BEYOND && !confirmed.has(Number(p.month.slice(0, 4))));
  if (high) return `The fund filed a return of ${percent(high.ret)} for ${monthWords(high.month)}, and no published yearly return confirms it, so it gets no score`;
  const last = series.slice(-36);
  const three = last.length === 36 ? (1 + compound(last.map((p) => p.ret))) ** (1 / 3) - 1 : 0;
  if (three > times * THREE_YEARS_BEYOND && ![...confirmed].some((y) => y >= Number(last[0]!.month.slice(0, 4)))) return `The returns the fund filed come to ${percent(three)} a year over three years, and no published yearly return confirms them, so it gets no score`;
  return null;
}
