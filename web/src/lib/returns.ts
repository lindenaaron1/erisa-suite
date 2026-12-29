import { month } from './show';

export interface MonthReturn { readonly month: string; readonly ret: number; readonly source: string | null }
export const MARKS: Record<string, { readonly mark: string; readonly text: string }> = {
  extended: { mark: '*', text: 'Taken from the oldest share class of the fund and adjusted for the difference in cost.' },
  manual: { mark: '†', text: 'Typed in by hand.' },
  'sibling-middle': { mark: '‡', text: "The SEC has not reported this month yet, and the price source was out of line with the fund's other share classes. The middle of their returns is used until the SEC's figure arrives." },
};
export interface YearRow { readonly year: string; readonly months: ReadonlyArray<MonthReturn | null>; /** All twelve months together; null when one is missing. */ readonly total: number | null }

/** One row for each year, newest first, with a place for each month. */
export function byYear(returns: readonly MonthReturn[]): YearRow[] {
  const years = new Map<string, Array<MonthReturn | null>>();
  for (const r of returns) {
    const [y, m] = [r.month.slice(0, 4), Number(r.month.slice(5, 7))];
    if (!years.has(y)) years.set(y, Array.from({ length: 12 }, () => null));
    years.get(y)![m - 1] = r;
  }
  return [...years.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([year, months]) => ({
    year, months, total: months.every((m) => m !== null) ? months.reduce((g, m) => g * (1 + m!.ret), 1) - 1 : null,
  }));
}
/** What $10,000 became, month by month, over at most the last `most` months without a gap. */
export function growth(returns: readonly MonthReturn[], most = 120): { readonly categories: string[]; readonly values: number[] } {
  const sorted = [...returns].sort((a, b) => a.month.localeCompare(b.month));
  const at = (r: MonthReturn): number => Number(r.month.slice(0, 4)) * 12 + Number(r.month.slice(5, 7));
  let first = sorted.length - 1;
  while (first > 0 && at(sorted[first]!) - at(sorted[first - 1]!) === 1) first -= 1;
  const run = sorted.slice(Math.max(first, sorted.length - most, 0));
  let money = 10_000;
  return { categories: run.map((r) => month(r.month)), values: run.map((r) => { money *= 1 + r.ret; return Math.round(money); }) };
}
export const marksIn = (returns: readonly MonthReturn[]): string[] => Object.keys(MARKS).filter((k) => returns.some((r) => r.source === k));
