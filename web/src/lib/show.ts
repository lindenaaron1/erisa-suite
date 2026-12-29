// How dates, money and figures are written on every page. Times are in this computer's own time zone.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DASH = '—';

export const zoneHere = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const missing = (v: unknown): v is null | undefined => v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v));

/** "2026-12-17" becomes "Dec 17, 2026". */
export function dayWords(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? '?'} ${Number(m[3])}, ${m[1]}` : ymd;
}
/** "2026-12" or "2026-12-31" becomes "Dec 2026". */
export function month(v: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ''));
  return m ? `${MONTHS[Number(m[2]) - 1] ?? '?'} ${m[1]}` : v ? String(v) : DASH;
}
/** A sentence of the server with its dates as people write them: "2026-09-30" and "2026-09" become "Sep 30, 2026" and "Sep 2026". */
// The character in front is caught and put back: a pattern that looks behind stops older browsers from reading the whole program.
export const plainDates = (text: string | null | undefined): string => (text ?? '').replace(/(^|[^\d-])((?:19|20)\d{2}-(?:0[1-9]|1[0-2])(-(?:0[1-9]|[12]\d|3[01]))?)(?![\d-])/g, (_, before: string, v: string, day?: string) => before + (day ? date(v) : month(v)));
/** A moment with its zone, in any of the forms a database writes ("…T…Z", "… …+00"); null when it is not one. */
export function parseStamp(v: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(v);
  if (!m) return null;
  const z = m[3]!;
  const zone = z === 'Z' ? 'Z' : z.length === 3 ? `${z}:00` : z.includes(':') ? z : `${z.slice(0, 3)}:${z.slice(3)}`;
  const t = new Date(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(t.getTime()) ? null : t;
}
const dayIn = (t: Date, zone: string): string => t.toLocaleDateString('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
export const today = (zone = zoneHere(), now = new Date()): string => dayIn(now, zone);

export function date(v: string | null | undefined, zone = zoneHere()): string {
  if (missing(v)) return DASH;
  const t = parseStamp(v);
  return t ? dayWords(dayIn(t, zone)) : dayWords(v);
}
/** A time of this computer's own clock, written without a zone: "2026-07-02T19:00" is "Jul 2, 2026, 7:00 PM" everywhere. */
function localTime(v: string): string {
  const m = /^\d{4}-\d{2}-\d{2}[T ](\d{2}):(\d{2})/.exec(v);
  if (!m) return dayWords(v);
  const h = Number(m[1]);
  return `${dayWords(v)}, ${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}
export function dateTime(v: string | null | undefined, zone = zoneHere()): string {
  if (missing(v)) return DASH;
  const t = parseStamp(v);
  if (!t) return localTime(v);
  return `${dayWords(dayIn(t, zone))}, ${t.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ')}`;
}

/** 0.0045 becomes "0.45%". */
export const pct = (v: number | null | undefined, places = 2): string => (missing(v) ? DASH : `${(Number(v) * 100).toFixed(places)}%`);
/** Percentage points above or below something: -0.04 becomes "-0.04%", 0.02 becomes "+0.02%". */
export function behind(v: number | null | undefined): string {
  if (missing(v)) return DASH;
  const text = Number(v).toFixed(2);
  return Number(text) === 0 ? '0.00%' : `${Number(text) > 0 ? '+' : ''}${text}%`;
}
/** 45.2 becomes "45.2%". */
export const share = (v: number | null | undefined, places = 0): string => (missing(v) ? DASH : `${Number(v).toFixed(places)}%`);
export const num = (v: number | null | undefined, places = 0): string => (missing(v) ? DASH : Number(v).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places }));
export const whole = (v: number | null | undefined): string => (missing(v) ? DASH : String(Math.round(Number(v))));
/** The day a fund began. "At the latest": the date on file is only the latest day it can have begun. */
export const beganOn = (d: string | null | undefined, atLatest: boolean | null | undefined): string => (missing(d) ? DASH : `${atLatest ? 'At the latest ' : ''}${date(d)}`);
/**
 * When a fund began and how many years ago, for the table that compares funds. `own` is the date on the fund's own
 * page; the years are counted from the screening's date. When that date is only the latest day the fund can have begun
 * (no inception date on file, or only another share class's), the words say so of the date and of the years.
 */
export function began(own: string | null | undefined, screening: { readonly inception_used?: string | null; readonly inception_at_least?: boolean; readonly input?: { readonly yearsSinceInception: number | null } } | null | undefined): string {
  const open = screening?.inception_at_least === true;
  const d = open ? screening?.inception_used ?? own : own ?? screening?.inception_used;
  if (missing(d)) return DASH;
  const y = screening?.input?.yearsSinceInception;
  return `${beganOn(d, open)}${missing(y) ? '' : ` (${open ? 'at least ' : ''}${num(y, 1)} years)`}`;
}
/** Points of a Fund Score: 15, or 12.5. */
export const points = (v: number | null | undefined): string => num(v, missing(v) || Number.isInteger(Number(v)) ? 0 : 1);
/** "$1,234", "$832.2M", "$15.8B". */
export function money(v: number | null | undefined): string {
  if (missing(v)) return DASH;
  const n = Number(v);
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  const one = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
  if (a >= 999_950_000) return `${sign}$${(a / 1e9).toLocaleString('en-US', one)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toLocaleString('en-US', one)}M`;
  return `${sign}$${a.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}
export const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;
/** "2 hr 5 min", "3 min", "40 sec". */
export function duration(seconds: number | null | undefined): string {
  if (missing(seconds) || Number(seconds) < 0) return DASH;
  const s = Math.floor(Number(seconds));
  if (s < 60) return `${s} sec`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h === 0 ? `${m} min` : m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}
/** The part of a share class's name that the fund's name does not say already. */
export function classBeyond(fund: string | null | undefined, cls: string | null | undefined): string {
  const c = (cls ?? '').trim();
  if (!c) return '';
  const f = (fund ?? '').trim().toLowerCase();
  const l = c.toLowerCase();
  if (!f) return c;
  if (l === f || f.endsWith(l)) return '';
  return l.startsWith(`${f} `) ? c.slice(f.length).replace(/^[\s:,-]+/, '') : c;
}
/** The name of a fund, also of one whose name has not arrived yet. */
export const fundNameOf = (name: string | null | undefined, ticker?: string | null): string => name?.trim() || (ticker ? `Unnamed fund (${ticker})` : 'Unnamed fund');
export const fundTitle = (ticker: string | null | undefined, name: string | null | undefined): string => (ticker ? `${ticker} · ${fundNameOf(name, ticker)}` : fundNameOf(name));
/** "832.2M on Sep 30, 2026": the day only stands beside a figure. */
export const moneyOn = (v: number | null | undefined, day: string | null | undefined): string => (missing(v) ? DASH : `${money(v)}${day ? ` on ${date(day)}` : ''}`);
/** A 12b-1 fee: "None" only when the filing says zero. */
export const feeWords = (v: number | null | undefined): string => (missing(v) ? DASH : Number(v) === 0 ? 'None' : pct(v));
/** Beside a manager whose dates the program could not read clearly in the filing. */
export const SURE = 0.8;
export const sureWords = (v: number | null | undefined): string => (missing(v) || Number(v) >= SURE ? '' : `read with ${Math.round(Number(v) * 100)}% certainty`);
/** A reason the server sends, as a sentence of its own. */
export const sentence = (v: string): string => { const t = v.trim(); return t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : ''; };
/** The title of an alert without the ticker in front, for places that show the ticker beside it. */
export function alertTitle(a: { readonly ticker: string | null; readonly title: string }): string {
  const front = a.ticker ? `${a.ticker}: ` : '';
  const text = front && a.title.startsWith(front) ? a.title.slice(front.length) : a.title;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
