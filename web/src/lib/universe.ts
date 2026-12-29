// The filters of the Funds page: shown in percent and millions, sent as fractions and dollars.
import { dayWords } from './show';

export type Filters = Readonly<Record<string, string>>;
export const NO_FILTERS: Filters = {
  text: '', tickers: '', kind: 'any', management: 'any', groups: '', family: '', scoreMin: '', scoreMax: '', includeUnscored: 'true', rank1yMax: '', rank3yMax: '', rank5yMax: '', expenseMin: '', expenseMax: '', expenseRankMax: '',
  assetsMin: '', assetsMax: '', tenureMin: '', minYears: '', inceptionBefore: '', inceptionAfter: '', shareClass: 'any', className: '', fee12b1: 'any', status: 'active', listId: '', inPlan: '', ipsResult: 'any',
};
/** Filters of the first row; the others stand behind "More filters". */
export const MAIN_FILTERS: readonly string[] = ['text', 'kind', 'management', 'groups', 'ipsResult'];

const tidy = (n: number): string => String(Number(n.toPrecision(10)));
const PERCENT = new Set(['expenseMin', 'expenseMax']);
const MILLIONS = new Set(['assetsMin', 'assetsMax']);
export function toServer(key: string, shown: string): string {
  if (shown.trim() === '' || !Number.isFinite(Number(shown))) return shown;
  return PERCENT.has(key) ? tidy(Number(shown) / 100) : MILLIONS.has(key) ? tidy(Number(shown) * 1e6) : shown;
}
export function fromServer(key: string, sent: string): string {
  if (sent.trim() === '' || !Number.isFinite(Number(sent))) return sent;
  return PERCENT.has(key) ? tidy(Number(sent) * 100) : MILLIONS.has(key) ? tidy(Number(sent) / 1e6) : sent;
}
export function filtersFrom(pairs: Iterable<readonly [string, unknown]>): Filters {
  const next: Record<string, string> = { ...NO_FILTERS };
  for (const [k, v] of pairs) if (k in NO_FILTERS && v !== null && v !== undefined) next[k] = k === 'inPlan' ? (String(v) === 'true' ? 'true' : '') : fromServer(k, String(v));
  return next;
}
/** Only what differs from "no filter", in the server's units. */
export function filterPairs(f: Filters): Array<[string, string]> {
  return Object.entries(f).filter(([k, v]) => k in NO_FILTERS && v.trim() !== NO_FILTERS[k]).map(([k, v]) => [k, toServer(k, v.trim())]);
}
/** How many filters are set that stand behind "More filters". */
export const hiddenCount = (f: Filters): number => filterPairs(f).filter(([k]) => !MAIN_FILTERS.includes(k)).length;
export const activeCount = (f: Filters, keys?: readonly string[]): number => filterPairs(f).filter(([k]) => !keys || keys.includes(k)).length;

/** The filters in words, for the line above the results and the saved filters. */
export function filterWords(f: Filters, names: { readonly group: (code: string) => string; readonly list: (id: string) => string }): string[] {
  const has = (k: string): boolean => (f[k] ?? '').trim() !== NO_FILTERS[k];
  const one = (k: string, words: Readonly<Record<string, string>>): string[] => { const w = words[f[k] ?? '']; return has(k) && w ? [w] : []; };
  const say = (k: string, words: (v: string) => string): string[] => (has(k) ? [words(f[k]!.trim())] : []);
  return [
    ...say('text', (v) => `"${v}" in the name, company or ticker`), ...say('tickers', (v) => `only ${v.split(/[\s,;]+/).filter(Boolean).join(', ')}`), ...say('inPlan', () => 'in your plan'), ...say('listId', (v) => `on the list "${names.list(v)}"`),
    ...one('kind', { mutual_fund: 'mutual funds', etf: 'ETFs', money_market: 'money market funds', target_date: 'target-date funds', cit: 'typed in by hand' }), ...one('management', { index: 'index funds', active: 'active funds' }),
    ...say('groups', (v) => `peer group ${v.split(/[\s,]+/).filter(Boolean).map(names.group).join(' or ')}`), ...say('family', (v) => `company has "${v}"`), ...one('ipsResult', { pass: 'pass the screen', fail: 'fail the screen', not_evaluated: 'data missing for the screen' }),
    ...say('scoreMin', (v) => `Fund Score from ${v}`), ...say('scoreMax', (v) => `Fund Score to ${v}`), ...one('includeUnscored', { false: 'with a Fund Score' }),
    ...say('expenseMin', (v) => `expense ratio from ${v}%`), ...say('expenseMax', (v) => `expense ratio to ${v}%`), ...say('expenseRankMax', (v) => `cost percentile to ${v}`),
    ...say('rank1yMax', (v) => `1-year percentile to ${v}`), ...say('rank3yMax', (v) => `3-year percentile to ${v}`), ...say('rank5yMax', (v) => `5-year percentile to ${v}`),
    ...say('assetsMin', (v) => `net assets from $${v} million`), ...say('assetsMax', (v) => `net assets to $${v} million`), ...say('tenureMin', (v) => `managers in charge for ${v} years or more`), ...say('minYears', (v) => `${v} years old or more`),
    ...say('inceptionAfter', (v) => `began on or after ${dayWords(v)}`), ...say('inceptionBefore', (v) => `began before ${dayWords(v)}`), ...one('shareClass', { lowest_cost: 'cheapest share class only', with_ticker: 'share classes with a ticker' }),
    ...say('className', (v) => `share class has "${v}"`), ...one('fee12b1', { no: 'without a 12b-1 fee', yes: 'with a 12b-1 fee' }), ...one('status', { all: 'also funds that stopped reporting' }),
  ];
}

export type SortDir = 'asc' | 'desc';
export const SORTS: readonly string[] = ['ticker', 'name', 'group_name', 'net_expense_ratio', 'score', 'rank3y', 'rank5y', 'latest_net_assets', 'ips_passed', 'years'];
export function sortFrom(key: string | null | undefined, dir: string | null | undefined): { readonly column: string; readonly direction: SortDir } {
  return key && SORTS.includes(key) ? { column: key, direction: dir === 'desc' ? 'desc' : 'asc' } : { column: 'score', direction: 'asc' };
}
/** Page 2 of 640 rows by 50: "51 to 100 of 640". */
export function rangeWords(offset: number, size: number, total: number): string {
  return total === 0 ? 'No funds' : `${(offset + 1).toLocaleString('en-US')} to ${Math.min(offset + size, total).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
}

/** Typed or pasted tickers: split at spaces, commas, semicolons and lines, without repeats. */
export const tickersIn = (text: string): string[] => [...new Set(text.toUpperCase().split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean))];

export const COMPARE_MOST = 5;
export const compareLink = (ids: readonly string[]): string => `/compare?classes=${ids.slice(0, COMPARE_MOST).map(encodeURIComponent).join(',')}`;
