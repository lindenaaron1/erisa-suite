// A monthly return of exactly 0.00% in a fund's report to the SEC (Form N-PORT), and when it is a return.
//
// A fund writes a zero for a share class that has no return to report, most often a class that does not operate yet. So a
// zero alone is not "this class returned nothing". But funds also file a zero for a class that did operate: the month's
// return, rounded as the fund reports it, is 0.00. Taking every zero for "no figure" leaves such a class with a hole in
// its record and without a Fund Score, although the fund reported every month.
//
// The rule, the same for every reader of monthly returns:
//   a reported zero is a return when the same class has a reported return other than zero in an earlier month and in a
//   later month (a class that operated before and after operated in between),
//   unless another share class of the fund reported a return of half a point or more away from zero for that month (the
//   classes of one fund hold the same investments, so the zero cannot be the class's return; a class whose return is
//   corrected, data/return-corrections.ts, is taken as corrected),
//   unless the price vendor has a return that far from zero for this class and month (its figure is taken then),
//   and never for a money market fund, whose returns come from its Form N-MFP reports (there a yield of exactly zero is no
//   figure in months when money market funds pay: ingest/nmfp.ts).
// "Later" is any later month on file, also one after the month that is being scored. A zero in the newest month a class
// has on file therefore stays "no figure" until the fund's next report gives the class a return other than zero.

import { query, type Queryable } from '../db/pool.js';

/** Another share class this far from zero in the same month (0.005 = half a percentage point) shows that a zero is not a return. */
export const SISTER_CLASS_LINE = 0.005;

/** Why a reported zero is not a return. */
export type ZeroWhy = 'money-market' | 'earlier' | 'sister' | 'vendor' | 'later';

const moneyMarket = (r: string): string =>
  `EXISTS (SELECT 1 FROM share_classes fza JOIN funds fzf ON fzf.series_id = fza.series_id WHERE fza.class_id = ${r}.class_id AND COALESCE(fzf.is_money_market, false))`;
const other = (r: string, side: '<' | '>'): string =>
  `EXISTS (SELECT 1 FROM class_monthly_returns fz WHERE fz.class_id = ${r}.class_id AND fz.source = 'nport' AND fz.month ${side} ${r}.month AND fz.ret <> 0)`;
const sister = (r: string): string =>
  `EXISTS (SELECT 1 FROM share_classes fza JOIN share_classes fzb ON fzb.series_id = fza.series_id AND fzb.class_id <> fza.class_id
           JOIN class_monthly_returns fzs ON fzs.class_id = fzb.class_id AND fzs.month = ${r}.month AND fzs.source = 'nport'
           LEFT JOIN class_monthly_returns fzk ON fzk.class_id = fzb.class_id AND fzk.month = ${r}.month AND fzk.source = 'corrected'
           WHERE fza.class_id = ${r}.class_id AND abs(COALESCE(fzk.ret, fzs.ret)) >= ${SISTER_CLASS_LINE})`;
const vendor = (r: string): string =>
  `EXISTS (SELECT 1 FROM class_monthly_returns fzv WHERE fzv.class_id = ${r}.class_id AND fzv.month = ${r}.month AND fzv.source = 'tiingo' AND abs(fzv.ret) >= ${SISTER_CLASS_LINE})`;

/**
 * SQL, for a row `r` of class_monthly_returns that is a reported zero: why it is not a return ('money-market', 'earlier',
 * 'sister', 'vendor' or 'later'), or NULL when it is one. Every other fragment here is built on this one.
 */
export const zeroWhySql = (r: string): string =>
  `(CASE WHEN ${moneyMarket(r)} THEN 'money-market' WHEN NOT ${other(r, '<')} THEN 'earlier' WHEN ${sister(r)} THEN 'sister' WHEN ${vendor(r)} THEN 'vendor' WHEN NOT ${other(r, '>')} THEN 'later' END)`;

/** SQL, true or false for any row `r` of class_monthly_returns: a reported zero that is a return. */
export const zeroCountsSql = (r: string): string => `(${r}.source = 'nport' AND ${r}.ret = 0 AND ${zeroWhySql(r)} IS NULL)`;

/** SQL, true or false for any row `r` of class_monthly_returns: a reported zero that stands for "no figure". */
export const noFigureSql = (r: string): string => `(${r}.source = 'nport' AND ${r}.ret = 0 AND ${zeroWhySql(r)} IS NOT NULL)`;

/**
 * Pure: whether a row is a return the fund reported. A reader that takes rows out of the database asks `zeroCountsSql`
 * for each of them as "zeroCounts"; a zero that comes without that word is "no figure".
 */
export function isReportedReturn(r: { source: string; ret: number | string; zeroCounts?: boolean | null }): boolean {
  return r.source === 'nport' && (Number(r.ret) !== 0 || r.zeroCounts === true);
}

/** The reported zeros of the months from `fromMonth` to `toMonth` that are not returns: for each class its months, each with why. */
export async function zerosNotCounted(db: Queryable, fromMonth: string, toMonth: string, classIds: string[] | null = null): Promise<Map<string, Map<string, ZeroWhy>>> {
  const rows = await query<{ class_id: string; month: string; why: ZeroWhy }>(
    `SELECT x.class_id, x.month::text AS month, x.why FROM (
       SELECT r.class_id, r.month, ${zeroWhySql('r')} AS why FROM class_monthly_returns r
       WHERE r.source = 'nport' AND r.ret = 0 AND r.month >= $1::date AND r.month <= $2::date AND ($3::text[] IS NULL OR r.class_id = ANY($3))) x
     WHERE x.why IS NOT NULL`, [fromMonth, toMonth, classIds], db);
  const out = new Map<string, Map<string, ZeroWhy>>();
  for (const r of rows) { let m = out.get(r.class_id); if (!m) { m = new Map(); out.set(r.class_id, m); } m.set(r.month, r.why); }
  return out;
}
