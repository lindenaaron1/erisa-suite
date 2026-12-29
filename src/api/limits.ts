// Checks of single values a page sends.
import { Refusal } from '../config/refusal.js';
import { isRealDate, localDate } from '../engine/business-days.js';

const NUMBER_TEXT = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/;

/** Pure: a list's limit from the address: a whole number from 1 to `max`, else the route's own. */
export function listLimit(raw: unknown, dflt: number, max: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && NUMBER_TEXT.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : dflt;
}

export const DATE_EARLIEST = '1980-01-01';
/** A fund's inception date reaches back decades. */
export const FUND_HISTORY_EARLIEST = '1900-01-01';
/** Pure: plans change at most a few years ahead. */
export function latestDate(today: string = localDate()): string { return `${Number(today.slice(0, 4)) + 3}-12-31`; }

/** Pure: why a date a page sent is refused, or null. */
export function dateProblem(v: unknown, label: string, today: string = localDate(), earliest: string = DATE_EARLIEST): string | null {
  if (v === undefined || v === null || v === '') return null;
  const last = latestDate(today);
  if (typeof v !== 'string' || !isRealDate(v) || v < earliest || v > last) return `${label}: enter a real date as YYYY-MM-DD, from ${earliest} to ${last}.`;
  return null;
}

/** A written reason: long enough to mean something later. */
export function writtenNote(v: unknown, min: number, what = 'The note'): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min) throw new Refusal(`${what} needs at least ${min} characters.`);
  if (s.length > 10_000) throw new Refusal(`${what} is too long (10,000 characters at most).`);
  return s;
}
