// Which monthly return a share class uses for each month. The SEC-reported figure (Form N-PORT; the corrected figure
// where data/return-corrections.ts has corrected it) is used wherever there is one. The price vendor's figure (Tiingo)
// fills a month the SEC has not reported and is kept beside the SEC figure where both exist. Where the two differ by
// more than 0.25 point and the fund's published calendar-year return confirms the vendor's figure
// (data/return-choice.ts), the vendor's figure is used for those months instead. An SEC figure of exactly zero is a
// return only under the rule of data/filed-zero.ts; otherwise it stands for "no figure" and the month counts as
// missing. Money market funds use their Form N-MFP yields; a month entered by hand outranks everything. Months before a
// young class began are filled from the fund's class with the longest record (source 'extended') and rank last.
import type { Queryable } from '../db/pool.js';
import { query } from '../db/pool.js';
import { isReportedReturn, noFigureSql, zeroCountsSql } from './filed-zero.js';

/** One figure of one month as a reader hands it to chooseSource. `zeroCounts`: the rule's word on a reported zero (data/filed-zero.ts). */
export interface ReturnRow { month: string; ret: number; source: string; zeroCounts?: boolean | null }

export interface MonthlyPoint {
  month: string; ret: number; source: string;
  /** the vendor's figure for the month, kept beside the SEC figure used */
  vendorRet?: number;
}

export type SourcePolicy = {
  /** false: the SEC figure is always used where there is one, and no published-return confirmation is applied */
  preferVendor: boolean;
  secFirst?: Map<string, Set<string>>;
  vendorFirst?: Map<string, Set<string>>;
  secFirstWithinPct?: number;
  siblingMiddle?: Map<string, Map<string, number>>;
};

/**
 * Pure: the SEC figure as used for one month: the corrected one where there is one, else the reported one unless it is a
 * zero that stands for "no figure".
 */
function secAsUsed(list: Array<{ ret: number; source: string; zeroCounts?: boolean | null }>): { ret: number; source: string } | null {
  const corrected = list.find((r) => r.source === 'corrected');
  if (corrected) return corrected;
  const reported = list.find(isReportedReturn);
  return reported ?? null;
}

/**
 * Pure: one figure per month under the policy (see the head of this file). A month whose only figure is an SEC zero that
 * the rule does not take for a return is left out: it is missing, not a 0% month.
 */
export function chooseSource(
  rows: ReturnRow[],
  policy: SourcePolicy,
  secFirstMonths?: Set<string>,
  vendorFirstMonths?: Set<string>,
  siblingFills?: Map<string, number>,
): MonthlyPoint[] {
  const byMonth = new Map<string, Array<{ ret: number; source: string; zeroCounts?: boolean | null }>>();
  for (const r of rows) { let l = byMonth.get(r.month); if (!l) { l = []; byMonth.set(r.month, l); } l.push({ ret: r.ret, source: r.source, zeroCounts: r.zeroCounts }); }
  const out: MonthlyPoint[] = [];
  for (const [month, list] of byMonth) {
    const pick = (s: string) => list.find((r) => r.source === s);
    const fixed = pick('manual') ?? pick('nmfp');
    if (fixed) { out.push({ month, ret: fixed.ret, source: fixed.source }); continue; }
    const sec = secAsUsed(list);
    const vendor = pick('tiingo');
    if (sec && vendor) {
      if (policy.preferVendor && vendorFirstMonths?.has(month)) out.push({ month, ret: vendor.ret, source: 'tiingo' });
      else out.push({ month, ret: sec.ret, source: sec.source, vendorRet: vendor.ret });
      continue;
    }
    const fill = !sec && vendor ? siblingFills?.get(month) : undefined;
    if (vendor && fill !== undefined) { out.push({ month, ret: fill, source: 'sibling-middle', vendorRet: vendor.ret }); continue; }
    const one = sec ?? vendor ?? pick('extended') ?? list.find((r) => !['nport', 'corrected', 'tiingo', 'manual', 'nmfp', 'extended'].includes(r.source));
    if (one) out.push({ month, ret: one.ret, source: one.source });
  }
  void secFirstMonths;
  return out.sort((a, b) => a.month.localeCompare(b.month));
}

export const FIRST_RETURN_MONTH_SQL = `UPDATE share_classes sc SET first_return_month = x.m
  FROM (SELECT c.class_id, MIN(r.month) AS m FROM share_classes c LEFT JOIN class_monthly_returns r
          ON r.class_id = c.class_id AND r.source IN ('nport','corrected','tiingo','manual','nmfp') AND NOT ${noFigureSql('r')} GROUP BY c.class_id) x
  WHERE x.class_id = sc.class_id AND sc.first_return_month IS DISTINCT FROM x.m
    AND NOT EXISTS (SELECT 1 FROM funds f WHERE f.series_id = sc.series_id AND f.is_manual)`;

/** A reported month that shows that the date on file isn't when the class began. */
const CONTRADICTS_SQL = `s.source IN ('nport','corrected','nmfp') AND NOT ${noFigureSql('s')}
      AND (s.month <= r.month OR s.month < date_trunc('month', COALESCE(sc.inception_date, f.inception_date)) - interval '2 months')`;

/**
 * Drops the vendor's months from before a class existed. A ticker is given out again after a fund has closed, and the vendor's
 * prices of a ticker can begin with the earlier fund. A date on file that the class's own reports to the SEC contradict (they
 * begin more than two months before its month) is no such line; the fund's date, taken for a class without one of its own, isn't
 * when the reports of any class of the fund do. Two conditions and not one with OR: with that the database reads the whole
 * table of returns for every month.
 */
export const VENDOR_BEFORE_START_SQL = `DELETE FROM class_monthly_returns r USING share_classes sc, funds f
  WHERE sc.class_id = r.class_id AND f.series_id = sc.series_id AND r.source = 'tiingo' AND r.extended_from IS NULL
    AND r.month < date_trunc('month', COALESCE(sc.inception_date, f.inception_date))
    AND NOT EXISTS (SELECT 1 FROM class_monthly_returns s WHERE s.class_id = r.class_id AND ${CONTRADICTS_SQL})
    AND NOT (sc.inception_date IS NULL AND EXISTS (SELECT 1 FROM share_classes own JOIN class_monthly_returns s ON s.class_id = own.class_id WHERE own.series_id = sc.series_id AND ${CONTRADICTS_SQL}))`;

/** The first month on record of any share class of the fund. The column is older than money market funds' reports (Form N-MFP) in it. */
export const FIRST_NPORT_MONTH_SQL = `UPDATE funds f SET first_nport_month = x.m
  FROM (SELECT sc.series_id, MIN(r.month) AS m FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id
        WHERE r.source IN ('nport','corrected','tiingo','nmfp') AND NOT ${noFigureSql('r')} GROUP BY sc.series_id) x
  WHERE x.series_id = f.series_id AND NOT COALESCE(f.is_manual, false) AND f.first_nport_month IS DISTINCT FROM x.m`;

export function differsBeyond(secRet: number, vendorRet: number, linePct: number): boolean {
  return Math.abs(secRet - vendorRet) > linePct / 100 + 1e-12;
}

/** Monthly series for many classes at once, newest `maxMonths` months ending at or before `asOfMonth`. */
export async function loadMonthlySeries(
  db: Queryable,
  classIds: string[],
  asOfMonth: string,
  maxMonths: number,
  policy: SourcePolicy,
): Promise<Map<string, MonthlyPoint[]>> {
  const out = new Map<string, MonthlyPoint[]>();
  if (classIds.length === 0) return out;
  const rows = await query<{ class_id: string; month: string; ret: number; source: string; zeroCounts: boolean }>(
    `SELECT r.class_id, r.month::text AS month, r.ret, r.source, ${zeroCountsSql('r')} AS "zeroCounts" FROM class_monthly_returns r
     WHERE r.class_id = ANY($1) AND r.month <= $2::date AND r.month > ($2::date - ($3 || ' months')::interval)
     ORDER BY r.class_id, r.month`,
    [classIds, asOfMonth, String(maxMonths + 1)],
    db,
  );
  const grouped = new Map<string, ReturnRow[]>();
  for (const r of rows) {
    if (!grouped.has(r.class_id)) grouped.set(r.class_id, []);
    grouped.get(r.class_id)!.push({ month: r.month, ret: Number(r.ret), source: r.source, zeroCounts: r.zeroCounts });
  }
  for (const [cid, list] of grouped) out.set(cid, chooseSource(list, policy, policy.secFirst?.get(cid), policy.vendorFirst?.get(cid), policy.siblingMiddle?.get(cid)).slice(-maxMonths));
  return out;
}

/** Pure: the trailing window of exactly n consecutive months ending at asOfMonth, or null if any month is missing. */
export function trailingWindow(series: MonthlyPoint[], asOfMonth: string, n: number): MonthlyPoint[] | null {
  const idx = series.findIndex((p) => p.month === asOfMonth);
  if (idx < 0 || idx - n + 1 < 0) return null;
  const win = series.slice(idx - n + 1, idx + 1);
  for (let i = 1; i < win.length; i++) {
    const a = win[i - 1]!.month;
    const b = win[i]!.month;
    const ay = Number(a.slice(0, 4)), am = Number(a.slice(5, 7));
    const by = Number(b.slice(0, 4)), bm = Number(b.slice(5, 7));
    if (!((by === ay && bm === am + 1) || (by === ay + 1 && am === 12 && bm === 1))) return null;
  }
  return win;
}
