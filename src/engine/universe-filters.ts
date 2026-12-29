import { SEARCH_TEXT_SQL, searchPatterns } from '../funds/fund-name.js';
import { addMonths } from '../ingest/tsv.js';
import { expandGroupCodes } from './classify.js';
import { classIsEtfSql } from './vehicle.js';

export type Tri = 'any' | 'yes' | 'no';

export interface UniverseFilters {
  text?: string;                 // words of the fund's name, share class, ticker or company
  tickers?: string;              // exact tickers or class IDs, comma or space separated
  kind?: 'any' | 'mutual_fund' | 'etf' | 'money_market' | 'cit' | 'target_date';
  management?: 'any' | 'index' | 'active';
  groups?: string;               // peer group codes, comma separated
  family?: string;
  scoreMin?: number | null;
  scoreMax?: number | null;
  includeUnscored?: boolean;     // default true
  rank1yMax?: number | null;
  rank3yMax?: number | null;
  rank5yMax?: number | null;
  expenseMin?: number | null;    // fraction (0.005 = 0.50%)
  expenseMax?: number | null;
  expenseRankMax?: number | null;
  assetsMin?: number | null;
  assetsMax?: number | null;
  tenureMin?: number | null;     // years, longest-serving manager
  minYears?: number | null;      // years since inception
  inceptionBefore?: string | null;
  inceptionAfter?: string | null;
  shareClass?: 'any' | 'lowest_cost' | 'with_ticker';
  className?: string;            // share class name contains
  fee12b1?: Tri;                 // yes = carries a 12b-1 or other distribution fee
  manual?: 'any' | 'only' | 'exclude';
  status?: 'active' | 'all';
  listId?: number | null;
  inPlan?: boolean;
  ipsResult?: 'any' | 'pass' | 'fail' | 'not_evaluated';   // applied after the tests run (not in SQL)
}

export const DEFAULT_FILTERS: UniverseFilters = { kind: 'any', management: 'any', includeUnscored: true, shareClass: 'any', fee12b1: 'any', manual: 'any', status: 'active', ipsResult: 'any' };

const num = (v: unknown): number | null => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v: unknown): string | undefined => (v === undefined || v === null ? undefined : String(v).trim() || undefined);

/** Read filters from a query string or a saved JSON object; unknown keys are ignored. */
export function parseFilters(q: Record<string, unknown>): UniverseFilters {
  const f: UniverseFilters = { ...DEFAULT_FILTERS };
  f.text = str(q.text);
  f.tickers = str(q.tickers);
  if (['any', 'mutual_fund', 'etf', 'money_market', 'cit', 'target_date'].includes(String(q.kind))) f.kind = q.kind as UniverseFilters['kind'];
  if (['any', 'index', 'active'].includes(String(q.management))) f.management = q.management as UniverseFilters['management'];
  f.groups = str(q.groups) ?? str(q.group);
  f.family = str(q.family);
  f.scoreMin = num(q.scoreMin); f.scoreMax = num(q.scoreMax);
  if (q.includeUnscored !== undefined) f.includeUnscored = !['false', '0', 'no'].includes(String(q.includeUnscored));
  f.rank1yMax = num(q.rank1yMax); f.rank3yMax = num(q.rank3yMax); f.rank5yMax = num(q.rank5yMax);
  f.expenseMin = num(q.expenseMin); f.expenseMax = num(q.expenseMax); f.expenseRankMax = num(q.expenseRankMax);
  f.assetsMin = num(q.assetsMin); f.assetsMax = num(q.assetsMax);
  f.tenureMin = num(q.tenureMin);
  f.minYears = num(q.minYears);
  f.inceptionBefore = str(q.inceptionBefore) ?? null; f.inceptionAfter = str(q.inceptionAfter) ?? null;
  if (['any', 'lowest_cost', 'with_ticker'].includes(String(q.shareClass))) f.shareClass = q.shareClass as UniverseFilters['shareClass'];
  f.className = str(q.className);
  if (['any', 'yes', 'no'].includes(String(q.fee12b1))) f.fee12b1 = q.fee12b1 as Tri;
  if (['any', 'only', 'exclude'].includes(String(q.manual))) f.manual = q.manual as UniverseFilters['manual'];
  if (['active', 'all'].includes(String(q.status))) f.status = q.status as UniverseFilters['status'];
  f.listId = num(q.listId);
  f.inPlan = ['true', '1', 'yes'].includes(String(q.inPlan ?? ''));
  if (['any', 'pass', 'fail', 'not_evaluated'].includes(String(q.ipsResult))) f.ipsResult = q.ipsResult as UniverseFilters['ipsResult'];
  return f;
}

/** SQL: the first month on record of what the date on file belongs to: the share class, or the fund when only another class has a date. */
const RECORD_BEGAN_SQL = '(CASE WHEN sc.inception_date IS NOT NULL THEN sc.first_return_month ELSE LEAST(sc.first_return_month, f.first_nport_month) END)';
/**
 * SQL, true or false: the record of returns begins three months or more before the month of the date on file. Such a date
 * is not the beginning (some filers put the date of the report or of a change into that field), so the record is what
 * counts. One or two months prove nothing: a report gives three months, and some new funds put their first return into
 * the wrong one of them.
 */
export const recordContradicts = (record: string, date: string): string => `COALESCE(${record} < date_trunc('month', ${date}) - interval '2 months', false)`;
/** Pure: the same for two dates (the record's first month, the date on file). */
export function recordContradictsDate(record: string | null | undefined, date: string | null | undefined): boolean {
  return !!record && !!date && record.slice(0, 10) < addMonths(`${date.slice(0, 7)}-01`, -2);
}
export const RECORD_BEFORE_DATE_SQL = recordContradicts(RECORD_BEGAN_SQL, 'COALESCE(sc.inception_date, f.inception_date)');

export const FUND_DATE_SQL = 'LEAST(sc.inception_date, f.inception_date)';
const FUND_RECORD_SQL = 'LEAST(sc.first_return_month, f.first_nport_month)';
/** The same two for the fund itself, whichever of its share classes has the earliest date. */
export const FUND_FROM_RECORD_SQL = `(${FUND_DATE_SQL} IS NULL OR ${recordContradicts(FUND_RECORD_SQL, FUND_DATE_SQL)})`;
export const FUND_BEGAN_SQL = `(CASE WHEN ${FUND_FROM_RECORD_SQL} THEN ${FUND_RECORD_SQL} ELSE ${FUND_DATE_SQL} END)`;

export function launchDateSql(fromPublishedYear: boolean): string {
  const orRecord = (date: string) => `(CASE WHEN ${RECORD_BEFORE_DATE_SQL} THEN ${RECORD_BEGAN_SQL} ELSE ${date} END)`;
  if (!fromPublishedYear) return orRecord('COALESCE(sc.inception_date, f.inception_date, sc.first_return_month, f.first_nport_month)');
  return orRecord(`COALESCE(sc.inception_date, f.inception_date, CASE WHEN ${annualInceptionUsedSql()} THEN ${ANNUAL_INCEPTION_SQL} END, LEAST(COALESCE(sc.first_return_month, f.first_nport_month), ${PUBLISHED_START_SQL}))`);
}
const ANNUAL_INCEPTION_SQL = '(SELECT MIN(i.inception_date) FROM class_inception_annual i JOIN share_classes x ON x.class_id = i.class_id WHERE x.series_id = sc.series_id)';
export function annualInceptionUsedSql(): string {
  return `${ANNUAL_INCEPTION_SQL} < COALESCE(sc.first_return_month, f.first_nport_month, 'infinity'::date)`;
}
const PUBLISHED_START_SQL = '(SELECT make_date(MIN(a.year), 1, 1) FROM annual_returns a WHERE a.class_id = sc.class_id)';

/**
 * SQL fragments for the filters, as `AND ...` clauses against the aliases used by the universe query: sc
 * (share_classes), f (funds), r (registrants), fs (fund_scores for the scoring month), rk (ranks), mg (manager since
 * year). `startIndex` is the next $n to use; `asOfRef` is the placeholder (for example `$2`) that already carries the
 * reference date for history and tenure.
 */
export function buildWhere(f: UniverseFilters, startIndex: number, asOfRef: string, opts: { launchFromPublishedYear?: boolean } = {}): { sql: string; params: unknown[] } {
  const asOfDate = asOfRef;
  const launch = launchDateSql(opts.launchFromPublishedYear === true);
  const parts: string[] = [];
  const params: unknown[] = [];
  const add = (clause: (n: number) => string, value: unknown) => { params.push(value); parts.push(clause(startIndex + params.length - 1)); };
  if (f.status !== 'all') parts.push(`f.status = 'active'`);
  if (f.text) add((n) => `${SEARCH_TEXT_SQL} ILIKE ALL ($${n}::text[])`, searchPatterns(f.text));
  if (f.tickers) {
    const toks = f.tickers.toUpperCase().split(/[\s,;]+/).filter(Boolean);
    if (toks.length) add((n) => `(sc.ticker = ANY($${n}) OR sc.class_id = ANY($${n}) OR sc.series_id = ANY($${n}))`, toks);
  }
  switch (f.kind) {
    case 'mutual_fund': parts.push(`COALESCE(${classIsEtfSql()}, false) = false AND COALESCE(f.is_money_market, false) = false AND f.is_manual = false`); break;
    case 'etf': parts.push(`${classIsEtfSql()} IS TRUE`); break;
    case 'money_market': parts.push(`f.is_money_market IS TRUE`); break;
    case 'cit': parts.push(`f.is_manual = true`); break;
    case 'target_date': parts.push(`f.is_target_date IS TRUE`); break;
    default: break;
  }
  if (f.management === 'index') parts.push(`f.is_index IS TRUE`);
  if (f.management === 'active') parts.push(`COALESCE(f.is_index, false) = false`);
  if (f.groups) { const g = expandGroupCodes(f.groups.split(/[\s,]+/).filter(Boolean)); if (g.length) add((n) => `f.peer_group_code = ANY($${n})`, g); }
  if (f.family) add((n) => `(f.adviser_name ILIKE $${n} OR r.name ILIKE $${n})`, `%${f.family}%`);
  if (f.scoreMin !== null && f.scoreMin !== undefined) add((n) => `fs.score >= $${n}`, f.scoreMin);
  if (f.scoreMax !== null && f.scoreMax !== undefined) add((n) => `fs.score <= $${n} AND (fs.score < $${n} OR COALESCE(fs.score_exact, fs.score) <= $${n})`, f.scoreMax);
  if (f.includeUnscored === false) parts.push(`fs.scored IS TRUE`);
  if (f.rank1yMax !== null && f.rank1yMax !== undefined) add((n) => `rk.rank1y <= $${n}`, f.rank1yMax);
  if (f.rank3yMax !== null && f.rank3yMax !== undefined) add((n) => `rk.rank3y <= $${n}`, f.rank3yMax);
  if (f.rank5yMax !== null && f.rank5yMax !== undefined) add((n) => `rk.rank5y <= $${n}`, f.rank5yMax);
  if (f.expenseMin !== null && f.expenseMin !== undefined) add((n) => `sc.net_expense_ratio >= $${n}`, f.expenseMin);
  if (f.expenseMax !== null && f.expenseMax !== undefined) add((n) => `sc.net_expense_ratio <= $${n}`, f.expenseMax);
  if (f.expenseRankMax !== null && f.expenseRankMax !== undefined) add((n) => `rk.expense_rank <= $${n}`, f.expenseRankMax);
  if (f.assetsMin !== null && f.assetsMin !== undefined) add((n) => `f.latest_net_assets >= $${n}`, f.assetsMin);
  if (f.assetsMax !== null && f.assetsMax !== undefined) add((n) => `f.latest_net_assets <= $${n}`, f.assetsMax);
  if (f.tenureMin !== null && f.tenureMin !== undefined) add((n) => `(EXTRACT(YEAR FROM ${asOfDate}::date) + EXTRACT(MONTH FROM ${asOfDate}::date) / 12.0 - (mg.since_year + 0.5)) >= $${n}`, f.tenureMin);
  if (f.minYears !== null && f.minYears !== undefined) add((n) => `${launch} <= (${asOfDate}::date - ($${n} || ' years')::interval)`, String(f.minYears));
  if (f.inceptionBefore) add((n) => `${launch} < $${n}::date`, f.inceptionBefore);
  if (f.inceptionAfter) add((n) => `${launch} >= $${n}::date`, f.inceptionAfter);
  if (f.shareClass === 'lowest_cost') parts.push(`sc.is_lowest_cost IS TRUE`);
  if (f.shareClass === 'with_ticker') parts.push(`sc.ticker IS NOT NULL`);
  if (f.className) add((n) => `sc.class_name ILIKE $${n}`, `%${f.className}%`);
  if (f.fee12b1 === 'yes') parts.push(`(COALESCE(sc.fee_12b1, 0) > 0 OR COALESCE(sc.other_distribution_fee, 0) > 0)`);
  if (f.fee12b1 === 'no') parts.push(`COALESCE(sc.fee_12b1, 0) = 0 AND COALESCE(sc.other_distribution_fee, 0) = 0`);
  if (f.manual === 'only') parts.push(`f.is_manual = true`);
  if (f.manual === 'exclude') parts.push(`f.is_manual = false`);
  // The funds of a list or of the plan are named as a list of ids that is worked out first, so that the database starts
  // from these few funds. With IN (SELECT ...) it can work through every share class before it looks at the plan.
  if (f.listId) add((n) => `sc.class_id = ANY (ARRAY(SELECT class_id FROM fund_list_items WHERE list_id = $${n}))`, f.listId);
  if (f.inPlan) parts.push(`sc.class_id = ANY (ARRAY(SELECT pf.class_id FROM plan_funds pf WHERE (pf.from_date IS NULL OR pf.from_date <= CURRENT_DATE) AND (pf.to_date IS NULL OR pf.to_date > CURRENT_DATE)))`);
  return { sql: parts.length ? ` AND ${parts.join(' AND ')}` : '', params };
}

/** Columns the screen can sort by; each maps to a row field. */
export const SORT_KEYS = ['name', 'ticker', 'family', 'group_name', 'vehicle', 'management', 'score', 'avg_36', 'rank1y', 'rank3y', 'rank5y', 'ret1y', 'ret3y', 'ret5y', 'net_expense_ratio', 'expense_rank', 'fee_12b1', 'latest_net_assets', 'manager_tenure_years', 'inception_date', 'years', 'class_name', 'ips_passed', 'as_of'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export function isSortKey(k: string | undefined): k is SortKey {
  return !!k && (SORT_KEYS as readonly string[]).includes(k);
}

/** Pure: sort rows by a key, nulls last whatever the direction. */
export function sortRows<T extends Record<string, unknown>>(rows: T[], key: SortKey, dir: 'asc' | 'desc'): T[] {
  const sign = dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = a[key]; const y = b[key];
    const xn = x === null || x === undefined; const yn = y === null || y === undefined;
    if (xn && yn) return 0; if (xn) return 1; if (yn) return -1;
    if (typeof x === 'number' && typeof y === 'number') return sign * (x - y);
    if (typeof x === 'boolean' && typeof y === 'boolean') return sign * (Number(x) - Number(y));
    return sign * String(x).localeCompare(String(y), 'en', { sensitivity: 'base' });
  });
}

/** Plain-English summary of active filters for the saved-screen list and the Excel cover row. */
export function describeFilters(f: UniverseFilters): string {
  const bits: string[] = [];
  if (f.text) bits.push(`name, company or ticker contains "${f.text}"`);
  if (f.tickers) bits.push(`tickers ${f.tickers}`);
  if (f.kind && f.kind !== 'any') bits.push({ mutual_fund: 'mutual funds', etf: 'ETFs', money_market: 'money market funds', cit: 'manually entered funds', target_date: 'target-date funds' }[f.kind]!);
  if (f.management && f.management !== 'any') bits.push(f.management === 'index' ? 'index funds' : 'actively managed');
  if (f.groups) bits.push(`peer groups ${f.groups}`);
  if (f.family) bits.push(`family contains "${f.family}"`);
  if (f.scoreMin !== null && f.scoreMin !== undefined) bits.push(`score at least ${f.scoreMin}`);
  if (f.scoreMax !== null && f.scoreMax !== undefined) bits.push(`score at most ${f.scoreMax}`);
  if (f.includeUnscored === false) bits.push('scored funds only');
  if (f.rank1yMax !== null && f.rank1yMax !== undefined) bits.push(`1-year rank at most ${f.rank1yMax}`);
  if (f.rank3yMax !== null && f.rank3yMax !== undefined) bits.push(`3-year rank at most ${f.rank3yMax}`);
  if (f.rank5yMax !== null && f.rank5yMax !== undefined) bits.push(`5-year rank at most ${f.rank5yMax}`);
  if (f.expenseMin !== null && f.expenseMin !== undefined) bits.push(`expense at least ${(f.expenseMin * 100).toFixed(2)}%`);
  if (f.expenseMax !== null && f.expenseMax !== undefined) bits.push(`expense at most ${(f.expenseMax * 100).toFixed(2)}%`);
  if (f.expenseRankMax !== null && f.expenseRankMax !== undefined) bits.push(`expense percentile at most ${f.expenseRankMax}`);
  if (f.assetsMin !== null && f.assetsMin !== undefined) bits.push(`assets at least $${(f.assetsMin / 1e6).toFixed(0)}M`);
  if (f.assetsMax !== null && f.assetsMax !== undefined) bits.push(`assets at most $${(f.assetsMax / 1e6).toFixed(0)}M`);
  if (f.tenureMin !== null && f.tenureMin !== undefined) bits.push(`manager tenure at least ${f.tenureMin} years`);
  if (f.minYears !== null && f.minYears !== undefined) bits.push(`at least ${f.minYears} years of history`);
  if (f.inceptionBefore) bits.push(`inception before ${f.inceptionBefore}`);
  if (f.inceptionAfter) bits.push(`inception on or after ${f.inceptionAfter}`);
  if (f.shareClass === 'lowest_cost') bits.push('lowest-cost share class only');
  if (f.shareClass === 'with_ticker') bits.push('share classes with a ticker');
  if (f.className) bits.push(`share class contains "${f.className}"`);
  if (f.fee12b1 === 'yes') bits.push('with a 12b-1 or distribution fee');
  if (f.fee12b1 === 'no') bits.push('no 12b-1 or distribution fee');
  if (f.manual === 'only') bits.push('manually entered funds only');
  if (f.manual === 'exclude') bits.push('excluding manually entered funds');
  if (f.status === 'all') bits.push('including funds that stopped filing');
  if (f.listId) bits.push(`members of list ${f.listId}`);
  if (f.inPlan) bits.push('funds in your plan');
  if (f.ipsResult && f.ipsResult !== 'any') bits.push({ pass: 'passing the tests', fail: 'failing a test', not_evaluated: 'not judged for missing data' }[f.ipsResult]!);
  return bits.length ? bits.join('; ') : 'every active fund';
}
