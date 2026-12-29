// Business days for the money market filing window: weekdays less the U.S. federal holidays, the days the SEC counts
// when it gives funds five business days to file Form N-MFP. Pure.

const iso = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);

/** The day of the month of the n-th given weekday (0 Sunday .. 6 Saturday) of a month; n = -1 for the last one. */
function nthWeekday(y: number, m0: number, weekday: number, n: number): number {
  if (n > 0) {
    const first = new Date(Date.UTC(y, m0, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  const last = new Date(Date.UTC(y, m0, lastDay)).getUTCDay();
  return lastDay - ((last - weekday + 7) % 7);
}

/** A fixed-date holiday falling on a weekend is observed on the Friday before or the Monday after. */
function observed(y: number, m0: number, d: number): string {
  const wd = new Date(Date.UTC(y, m0, d)).getUTCDay();
  if (wd === 6) return iso(y, m0, d - 1);
  if (wd === 0) return iso(y, m0, d + 1);
  return iso(y, m0, d);
}

/** Pure: the observed U.S. federal holidays of a year. */
export function usFederalHolidays(year: number): Set<string> {
  const y = year;
  const days = [
    observed(y, 0, 1),                         // New Year's Day
    iso(y, 0, nthWeekday(y, 0, 1, 3)),
    iso(y, 1, nthWeekday(y, 1, 1, 3)),
    iso(y, 4, nthWeekday(y, 4, 1, -1)),        // Memorial Day: last Monday of May
    observed(y, 5, 19),
    observed(y, 6, 4),                         // Independence Day
    iso(y, 8, nthWeekday(y, 8, 1, 1)),
    iso(y, 9, nthWeekday(y, 9, 1, 2)),
    observed(y, 10, 11),                       // Veterans Day
    iso(y, 10, nthWeekday(y, 10, 4, 4)),
    observed(y, 11, 25),                       // Christmas Day
    observed(y + 1, 0, 1),
  ];
  return new Set(days.filter((d) => d.startsWith(`${y}-`)));
}

/** Pure: whether a date (YYYY-MM-DD) is a business day. */
export function isBusinessDay(date: string): boolean {
  const d = new Date(`${date}T00:00:00Z`);
  const wd = d.getUTCDay();
  if (wd === 0 || wd === 6) return false;
  return !usFederalHolidays(d.getUTCFullYear()).has(date);
}

/** Pure: how many business days lie after `from`, up to and with `to` (0 when `to` is not later). */
export function businessDaysAfter(from: string, to: string): number {
  let n = 0;
  for (let t = Date.parse(`${from}T00:00:00Z`) + 86_400_000; t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) if (isBusinessDay(new Date(t).toISOString().slice(0, 10))) n += 1;
  return n;
}

/** Pure: the n-th business day (1 = the first) of the month that starts on monthStart. */
export function nthBusinessDay(monthStart: string, n: number): string {
  const y = Number(monthStart.slice(0, 4)); const m0 = Number(monthStart.slice(5, 7)) - 1;
  let count = 0;
  for (let d = 1; d <= 31; d++) {
    const day = iso(y, m0, d);
    if (Number(day.slice(5, 7)) - 1 !== m0) break;
    if (isBusinessDay(day) && ++count === n) return day;
  }
  throw new Error(`The month starting ${monthStart} has fewer than ${n} business days`);
}

/** Pure: the last day of a money market month's filing window: the n-th business day of the month after it. */
export function moneyMarketWindowEnd(month: string, businessDays: number): string {
  const y = Number(month.slice(0, 4)); const m0 = Number(month.slice(5, 7)) - 1;
  return nthBusinessDay(iso(y, m0 + 1, 1), businessDays);
}

/** The time zone of this computer (or of the TZ setting): a day begins and ends in it. */
export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The date here, YYYY-MM-DD: an evening run belongs to that day, not to the next day in UTC. */
export function localDate(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: localTimeZone() });
}

/** Pure: a real calendar date written as YYYY-MM-DD. */
export function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
