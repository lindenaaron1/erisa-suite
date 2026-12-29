import { query, type Queryable } from '../db/pool.js';
import { isReportedReturn, zeroCountsSql } from './filed-zero.js';

/** `zeroCounts`: the rule's word on a reported zero (data/filed-zero.ts); a zero without it is "no figure". */
export interface SiblingRow { series_id: string; class_id: string; month: string; ret: number; source: string; sibling_er: number | null; zeroCounts?: boolean | null }

/**
 * The rows the rule reads: every class's SEC and vendor figures (not borrowed months) in the fund-months of the last 12
 * months up to the newest vendor month in which some class of an active fund has the vendor's figure only.
 */
export const SIBLING_MIDDLE_ROWS_SQL = `WITH top AS (SELECT MAX(month) AS m FROM class_monthly_returns WHERE source = 'tiingo'),
     rows AS (
       SELECT sc.series_id, r.class_id, r.month, r.ret, r.source, sc.net_expense_ratio, ${zeroCountsSql('r')} AS zero_counts
       FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id JOIN funds f ON f.series_id = sc.series_id, top
       WHERE r.source IN ('nport','corrected','tiingo') AND r.extended_from IS NULL AND r.month <= top.m AND r.month > (top.m - interval '12 months')::date
         AND f.status = 'active' AND NOT COALESCE(f.is_manual, false) AND NOT COALESCE(f.is_money_market, false)
         AND ($1::text[] IS NULL OR sc.series_id IN (SELECT x.series_id FROM share_classes x WHERE x.class_id = ANY($1)))),
     open AS (
       SELECT DISTINCT t.series_id, t.month FROM rows t
       WHERE t.source = 'tiingo' AND NOT EXISTS (SELECT 1 FROM rows s WHERE s.class_id = t.class_id AND s.month = t.month AND (s.source = 'corrected' OR (s.source = 'nport' AND (s.ret <> 0 OR s.zero_counts)))))
     SELECT rows.series_id, rows.class_id, rows.month::text AS month, rows.ret::float AS ret, rows.source, rows.net_expense_ratio::float AS sibling_er, rows.zero_counts AS "zeroCounts"
     FROM rows JOIN open ON open.series_id = rows.series_id AND open.month = rows.month
     ORDER BY rows.series_id, rows.month, rows.class_id`;

const middle = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2;
};

/**
 * One class's figure in one month as the scores use it: the corrected SEC figure, else the SEC's (not a zero that stands
 * for "no figure"), else the vendor's.
 */
function asUsed(list: SiblingRow[]): { ret: number; vendorOnly: boolean } | null {
  const corrected = list.find((r) => r.source === 'corrected');
  if (corrected) return { ret: Number(corrected.ret), vendorOnly: false };
  const sec = list.find(isReportedReturn);
  if (sec) return { ret: Number(sec.ret), vendorOnly: false };
  const v = list.find((r) => r.source === 'tiingo');
  return v ? { ret: Number(v.ret), vendorOnly: true } : null;
}

/**
 * Pure: for each class, the months whose vendor-only figure is replaced, and the figure used. A missing expense ratio
 * counts as zero (its effect, at most a few hundredths of a point a month, is far inside the line). `linePct` is in
 * percentage points.
 */
export function siblingMiddleFills(rows: SiblingRow[], linePct: number): Map<string, Map<string, number>> {
  const byFundMonth = new Map<string, Map<string, SiblingRow[]>>();
  for (const r of rows) {
    const k = `${r.series_id}|${r.month}`;
    let m = byFundMonth.get(k); if (!m) { m = new Map(); byFundMonth.set(k, m); }
    let l = m.get(r.class_id); if (!l) { l = []; m.set(r.class_id, l); } l.push(r);
  }
  const line = linePct / 100 + 1e-12;
  const out = new Map<string, Map<string, number>>();
  for (const [k, classes] of byFundMonth) {
    if (classes.size < 3) continue;
    const month = k.slice(k.indexOf('|') + 1);
    const pts: Array<{ cid: string; base: number; er: number; vendorOnly: boolean }> = [];
    for (const [cid, list] of classes) {
      const u = asUsed(list);
      if (!u) continue;
      const er = Number(list[0]!.sibling_er ?? 0);
      pts.push({ cid, base: u.ret + er / 12, er, vendorOnly: u.vendorOnly });
    }
    if (pts.length < 3) continue;
    const mid = middle(pts.map((p) => p.base));
    const outOfLine = new Set(pts.filter((p) => Math.abs(p.base - mid) > line).map((p) => p.cid));
    for (const p of pts) {
      if (!p.vendorOnly || !outOfLine.has(p.cid)) continue;
      const inLine = pts.filter((o) => o.cid !== p.cid && !outOfLine.has(o.cid));
      if (inLine.length < 2) continue;
      let m = out.get(p.cid); if (!m) { m = new Map(); out.set(p.cid, m); }
      m.set(month, middle(inLine.map((o) => o.base)) - p.er / 12);
    }
  }
  return out;
}

/** The rule's fills, read from the database (one statement). */
export async function loadSiblingMiddle(db: Queryable, linePct: number, classIds: string[] | null = null): Promise<Map<string, Map<string, number>>> {
  const rows = await query<SiblingRow>(SIBLING_MIDDLE_ROWS_SQL, [classIds], db);
  return siblingMiddleFills(rows, linePct);
}
