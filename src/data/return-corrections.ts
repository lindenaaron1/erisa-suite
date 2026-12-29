// SEC-reported returns that are out of line with the fund's other share classes. The share classes of one fund hold the
// same portfolio, so in any month their returns differ only by their expenses. Some filers report a sales-load class's
// monthly return on Form N-PORT after the sales charge: a Class A return about 5.75 points below the no-load class,
// month after month. Where such a charge is found (data/sales-charge.ts) it is divided out of the class's own figure; what
// is left out of line after that takes the vendor's figure for the class or the other classes' figure.
import type pg from 'pg';
import { bulkInsert, query, withTransaction } from '../db/pool.js';
import { PUBLISHED_MATCH } from './return-choice.js';
import { noFigureSql, zeroWhySql } from './filed-zero.js';
import { chargesIn, CHARGE_NEAR, USUAL_CHARGES, withoutCharge, yearlyCharge, type ChargeInput } from './sales-charge.js';

/**
 * A class's SEC return may be this far below the fund's reference, after expenses, before it is out of line (0.003 =
 * 0.30 percentage points; the tolerance the vendor share-class check uses).
 */
export const OUT_OF_LINE_GAP = 0.003;
/**
 * With no vendor figure of its own to confirm it, a class is corrected from its sibling classes only beyond this (0.005
 * = 0.50 points): small gaps between classes can be real.
 */
export const CLASSES_ONLY_GAP = 0.005;
/** ... and only up to this (0.07 = 7 points): a larger gap is not a sales charge. */
export const CLASSES_ONLY_MAX = 0.07;
/**
 * ... and only for a class that is out of line in at least this many months of the period: the pattern of a filer that
 * reports the class after its sales charge.
 */
export const CLASSES_ONLY_MIN_MONTHS = 3;

export const OWN_VENDOR_STEADY_SHARE = 0.75;

export function ownVendorPattern(months: Array<{ month: string; reported: number; vendor: number; zeroCounts?: boolean }>, gap = OUT_OF_LINE_GAP): Map<string, number> {
  // a reported zero is a figure only where the rule of data/filed-zero.ts says so
  const usable = months.filter((m) => (m.reported !== 0 || m.zeroCounts === true) && Math.abs(m.reported) <= 1 && Math.abs(m.vendor) <= 1);
  const d = usable.map((m) => ({ ...m, gap: m.vendor - m.reported }));
  const pattern = d.filter((m) => m.gap > CLASSES_ONLY_GAP && m.gap <= CLASSES_ONLY_MAX).length;
  const below = d.filter((m) => m.gap > gap).length;
  const out = new Map<string, number>();
  if (pattern < CLASSES_ONLY_MIN_MONTHS || below < OWN_VENDOR_STEADY_SHARE * d.length) return out;
  for (const m of d) if (m.gap > gap && m.gap <= CLASSES_ONLY_MAX) out.set(m.month, m.vendor);
  return out;
}

export interface CorrectionCandidate {
  /** the class's SEC-reported return for the month, as a fraction */
  reported: number;
  /** its net expense ratio, a fraction per year (0 when unknown) */
  expenseRatio: number;
  /** the fund's reference for the month: the highest SEC class return with its expenses added back */
  reference: number;
  /** SEC class returns of the fund that month within the tolerance of the reference (the top one included) */
  classesAgreeing: number;
  vendorAgrees: boolean;
  /** the vendor's figure for this class and month, live or set aside, when one is on record */
  ownVendor: number | null;
  /**
   * months of the period in which this class's SEC figure is below its fund's supported reference by more than the
   * tolerance (this month included)
   */
  monthsOutOfLine: number;
}

export interface Correction { used: number; basis: 'vendor' | 'classes'; shortPp: number }

/** Pure: whether a class's SEC return is corrected, to what, and on what basis; null when it stands as reported. */
export function correctionFor(c: CorrectionCandidate, gap = OUT_OF_LINE_GAP, classesOnlyGap = CLASSES_ONLY_GAP): Correction | null {
  const monthlyExpense = c.expenseRatio / 12;
  const short = c.reference - (c.reported + monthlyExpense);
  if (!(short > gap)) return null;
  if (c.classesAgreeing < 2 && !c.vendorAgrees) return null;         // the reference is one class's word against another's
  const shortPp = Number((short * 100).toFixed(4));
  if (c.ownVendor !== null && Math.abs(c.ownVendor + monthlyExpense - c.reference) <= gap) return { used: c.ownVendor, basis: 'vendor', shortPp };
  if (short > classesOnlyGap && short <= CLASSES_ONLY_MAX && c.monthsOutOfLine >= CLASSES_ONLY_MIN_MONTHS) return { used: Number((c.reference - monthlyExpense).toFixed(10)), basis: 'classes', shortPp };
  return null;
}

/** A filed figure that may be compared with the fund's other classes. A zero refused only because another class is far from it stays in: it may be that class that is wrong. */
const COMPARED_SQL = `r.source = 'nport' AND r.extended_from IS NULL AND abs(r.ret) <= 1 AND NOT (r.ret = 0 AND COALESCE(${zeroWhySql('r')}, 'sister') <> 'sister')`;
const FILED_SQL = `SELECT r.class_id, sc.series_id, r.month, r.ret, COALESCE(sc.net_expense_ratio, 0) / 12 AS mex, r.ret + COALESCE(sc.net_expense_ratio, 0) / 12 AS gross
         FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id JOIN funds f ON f.series_id = sc.series_id
         WHERE ${COMPARED_SQL} AND r.month >= $1::date AND r.month <= $2::date AND f.status = 'active'`;

/** The months filed after a sales charge, corrected from the class's own figures. */
async function takeChargesOut(tx: pg.PoolClient, fromMonth: string, toMonth: string): Promise<void> {
  const below = await query<{ class_id: string; month: string; reference: number; supported: boolean; shared: boolean }>(
    `WITH g AS (${FILED_SQL}),
       fm AS (SELECT series_id, month, MAX(gross) AS top FROM g GROUP BY series_id, month HAVING COUNT(*) >= 2 AND MAX(gross) - MIN(gross) > $3),
       w AS (SELECT g.*, fm.top, COUNT(*) FILTER (WHERE g.gross >= fm.top - $3) OVER (PARTITION BY g.series_id, g.month) AS n,
                    LAG(g.gross) OVER o AS under, LEAD(g.gross) OVER o AS above
             FROM g JOIN fm ON fm.series_id = g.series_id AND fm.month = g.month WINDOW o AS (PARTITION BY g.series_id, g.month ORDER BY g.gross, g.class_id))
     SELECT class_id, month::text AS month, (top - mex)::float8 AS reference, n >= 2 AS supported, COALESCE(gross - under <= $3, false) OR COALESCE(above - gross <= $3 AND above < top - $3, false) AS shared
     FROM w WHERE gross < top - $3`, [fromMonth, toMonth, OUT_OF_LINE_GAP], tx);
  // the classes with a published year that is a usual charge a month away from the filed one
  const years = await query<{ class_id: string; filed: number; published: number }>(
    `WITH y AS (SELECT r.class_id, EXTRACT(YEAR FROM r.month)::int AS year, EXP(SUM(LN(1 + r.ret::float8))) - 1 AS filed FROM class_monthly_returns r
               WHERE r.source = 'nport' AND r.month >= $1::date AND r.month <= $2::date AND r.ret > -1 GROUP BY 1, 2 HAVING COUNT(*) = 12)
     SELECT y.class_id, y.filed, a.ret::float8 AS published FROM y JOIN annual_returns a ON a.class_id = y.class_id AND a.year = y.year WHERE a.ret > y.filed + 0.05`, [fromMonth, toMonth], tx);
  const least = USUAL_CHARGES[0]! - CHARGE_NEAR;
  const references = new Map<string, Map<string, (typeof below)[number]>>();
  for (const b of below) { let m = references.get(b.class_id); if (!m) { m = new Map(); references.set(b.class_id, m); } m.set(b.month, b); }
  const classes = [...new Set([...[...references].filter(([, m]) => m.size >= CLASSES_ONLY_MIN_MONTHS).map(([c]) => c), ...years.filter((y) => { const x = yearlyCharge(y.filed, y.published); return x > least && x < 0.09; }).map((y) => y.class_id)])];
  if (!classes.length) return;
  const filed = await query<{ class_id: string; series_id: string; month: string; ret: number }>(
    `SELECT class_id, series_id, month::text AS month, ret::float8 AS ret FROM (${FILED_SQL}) g WHERE series_id IN (SELECT series_id FROM share_classes WHERE class_id = ANY($3))`, [fromMonth, toMonth, classes], tx);
  const beside = new Map<string, number>();
  for (const r of filed) beside.set(`${r.series_id}|${r.month}`, (beside.get(`${r.series_id}|${r.month}`) ?? 0) + 1);
  const asked = new Set(classes);
  const alone = new Set(filed.filter((r) => asked.has(r.class_id) && beside.get(`${r.series_id}|${r.month}`) === 1).map((r) => r.class_id));
  const published = await query<{ class_id: string; year: number; ret: number }>('SELECT DISTINCT class_id, year, ret::float8 AS ret FROM annual_returns WHERE class_id = ANY($1)', [classes], tx);
  const loads = await query<{ class_id: string; series_id: string; front: number | null; deferred: number | null }>(
    `SELECT sc.class_id, sc.series_id, e.max_front_load::float8 AS front, e.max_deferred_load::float8 AS deferred FROM share_classes sc JOIN expense_facts e ON e.adsh = sc.expense_adsh AND e.class_id = sc.class_id
     WHERE sc.series_id IN (SELECT series_id FROM share_classes WHERE class_id = ANY($1)) AND (e.max_front_load > 0 OR e.max_deferred_load > 0)`, [classes], tx);
  const groups = new Map((await query<{ class_id: string; months: string[]; rets: number[] }>(
    `WITH mine AS (SELECT sc.class_id, f.peer_group_code AS g FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id = ANY($3) AND f.peer_group_code IS NOT NULL),
       m AS (SELECT f.peer_group_code AS g, r.month, percentile_cont(0.5) WITHIN GROUP (ORDER BY r.ret::float8) AS ret FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id JOIN funds f ON f.series_id = sc.series_id
             WHERE r.source = 'nport' AND r.month >= $1::date AND r.month <= $2::date AND f.peer_group_code IN (SELECT g FROM mine) GROUP BY 1, 2)
     SELECT mine.class_id, array_agg(m.month::text) AS months, array_agg(m.ret) AS rets FROM mine JOIN m ON m.g = mine.g GROUP BY 1`, [fromMonth, toMonth, [...alone]], tx)).map((r) => [r.class_id, new Map(r.months.map((m, i) => [m, r.rets[i]!]))]));

  const inputs = new Map<string, ChargeInput & { series: string }>();
  for (const r of filed) {
    if (!asked.has(r.class_id)) continue;
    let c = inputs.get(r.class_id);
    if (!c) { c = { series: r.series_id, months: [], published: new Map(), own: null, ofFund: [] }; inputs.set(r.class_id, c); }
    const b = references.get(r.class_id)?.get(r.month);
    c.months.push({ month: r.month, reported: r.ret, reference: b?.reference ?? null, supported: b?.supported ?? false, shared: b?.shared ?? false, alone: beside.get(`${r.series_id}|${r.month}`) === 1, group: groups.get(r.class_id)?.get(r.month) ?? null });
  }
  for (const p of published) { const y = inputs.get(p.class_id)?.published; if (y) y.set(p.year, [...(y.get(p.year) ?? []), p.ret]); }
  const bySeries = new Map<string, number[]>();
  for (const l of loads) { bySeries.set(l.series_id, [...(bySeries.get(l.series_id) ?? []), ...[l.front, l.deferred].filter((x): x is number => !!x)]); const c = inputs.get(l.class_id); if (c && l.front) c.own = l.front; }
  const rows: Record<string, unknown>[] = [];
  for (const [classId, c] of inputs) {
    const at = new Map(c.months.map((m) => [m.month, m]));
    for (const [month, charge] of chargesIn({ ...c, ofFund: bySeries.get(c.series) ?? [] })) {
      const m = at.get(month)!;
      const used = Number(withoutCharge(m.reported, charge).toFixed(10));
      rows.push({ class_id: classId, month, series_id: c.series, reported_ret: m.reported, used_ret: used, basis: 'charge', short_pp: Number(((used - m.reported) * 100).toFixed(4)), classes_agreeing: m.supported ? 2 : m.reference === null ? 0 : 1, vendor_agrees: false });
    }
  }
  await bulkInsert('return_corrections', { class_id: 'text', month: 'date', series_id: 'text', reported_ret: 'numeric', used_ret: 'numeric', basis: 'text', short_pp: 'numeric', classes_agreeing: 'int', vendor_agrees: 'boolean' }, rows, '(class_id, month) DO NOTHING', tx);
}

/** Corrections of a year that is right as it was filed, by the fund's own published return, and wrong with them, go. */
const AGAINST_PUBLISHED_SQL = `WITH y AS (
    SELECT r.class_id, EXTRACT(YEAR FROM r.month)::int AS year, EXP(SUM(LN(1 + r.ret))) - 1 AS filed, EXP(SUM(LN(1 + COALESCE(c.used_ret, r.ret)))) - 1 AS corrected
    FROM class_monthly_returns r LEFT JOIN return_corrections c ON c.class_id = r.class_id AND c.month = r.month
    WHERE r.source = 'nport' AND r.ret > -1 AND COALESCE(c.used_ret, r.ret) > -1 AND r.class_id IN (SELECT class_id FROM return_corrections WHERE month >= $1::date AND month <= $2::date)
    GROUP BY 1, 2 HAVING COUNT(*) = 12 AND COUNT(c.class_id) > 0),
  wrong AS (SELECT y.class_id, y.year FROM y JOIN annual_returns a ON a.class_id = y.class_id AND a.year = y.year GROUP BY 1, 2 HAVING MIN(abs(a.ret - y.filed)) <= $3 AND MIN(abs(a.ret - y.corrected)) > $3)
  DELETE FROM return_corrections c USING wrong WHERE c.class_id = wrong.class_id AND EXTRACT(YEAR FROM c.month)::int = wrong.year AND c.month >= $1::date AND c.month <= $2::date`;

export async function correctSecReturns(fromMonth: string, toMonth: string): Promise<CorrectionSummary> {
  return withTransaction(async (tx) => {
    await query(`DELETE FROM class_monthly_returns WHERE source = 'corrected' AND month >= $1::date AND month <= $2::date`, [fromMonth, toMonth], tx);
    await query(`DELETE FROM return_corrections WHERE month >= $1::date AND month <= $2::date`, [fromMonth, toMonth], tx);
    await takeChargesOut(tx, fromMonth, toMonth);
    // the same rule as correctionFor, in SQL
    await query(
      `WITH g AS (${FILED_SQL}),
       fm AS (SELECT series_id, month, MAX(gross) AS top FROM g GROUP BY series_id, month HAVING COUNT(*) >= 2 AND MAX(gross) - MIN(gross) > $3),
       gt AS (SELECT g.*, fm.top FROM g JOIN fm ON fm.series_id = g.series_id AND fm.month = g.month),
       agree AS (SELECT series_id, month, COUNT(*) FILTER (WHERE gross >= top - $3)::int AS n FROM gt GROUP BY series_id, month),
       v AS (
         SELECT sc.series_id, x.class_id, x.month, x.ret, x.ret + COALESCE(sc.net_expense_ratio, 0) / 12 AS gross
         FROM (SELECT class_id, month, ret FROM class_monthly_returns WHERE source = 'tiingo' AND extended_from IS NULL AND month >= $1::date AND month <= $2::date
               UNION SELECT class_id, month, vendor_ret FROM return_source_checks WHERE vendor_ret IS NOT NULL AND month >= $1::date AND month <= $2::date) x
         JOIN share_classes sc ON sc.class_id = x.class_id WHERE abs(x.ret) <= 1 AND x.ret <> 0
       ),
       vt AS (SELECT v.series_id, v.class_id, v.month, v.ret, (abs(v.gross - fm.top) <= $3) AS ok FROM v JOIN fm ON fm.series_id = v.series_id AND fm.month = v.month),
       vfund AS (SELECT series_id, month, bool_or(ok) AS agrees FROM vt GROUP BY series_id, month),
       vown AS (SELECT class_id, month, MIN(ret) AS ret FROM vt WHERE ok GROUP BY class_id, month),
       c AS (
         SELECT gt.class_id, gt.series_id, gt.month, gt.ret AS reported, gt.mex, gt.top, gt.top - gt.gross AS short, agree.n AS classes_agreeing, COALESCE(vfund.agrees, false) AS vendor_agrees, vown.ret AS own_vendor,
                COUNT(*) OVER (PARTITION BY gt.class_id) AS months_out
         FROM gt JOIN agree ON agree.series_id = gt.series_id AND agree.month = gt.month
         LEFT JOIN vfund ON vfund.series_id = gt.series_id AND vfund.month = gt.month
         LEFT JOIN vown ON vown.class_id = gt.class_id AND vown.month = gt.month
         WHERE gt.top - gt.gross > $3 AND (agree.n >= 2 OR COALESCE(vfund.agrees, false))
       )
       INSERT INTO return_corrections (class_id, month, series_id, reported_ret, used_ret, basis, short_pp, classes_agreeing, vendor_agrees)
       SELECT class_id, month, series_id, reported, CASE WHEN own_vendor IS NOT NULL THEN own_vendor ELSE round(top - mex, 10) END, CASE WHEN own_vendor IS NOT NULL THEN 'vendor' ELSE 'classes' END,
              round(short * 100, 4), classes_agreeing, vendor_agrees
       FROM c WHERE (own_vendor IS NOT NULL OR (short > $4 AND short <= $5 AND months_out >= $6))
         AND NOT (reported = 0 AND EXISTS (SELECT 1 FROM class_monthly_returns r WHERE r.class_id = c.class_id AND r.month = c.month AND ${noFigureSql('r')}))
       ON CONFLICT (class_id, month) DO NOTHING`,
      [fromMonth, toMonth, OUT_OF_LINE_GAP, CLASSES_ONLY_GAP, CLASSES_ONLY_MAX, CLASSES_ONLY_MIN_MONTHS], tx);
    await query(
      `WITH sec AS (
         SELECT r.class_id, sc.series_id, r.month, r.ret FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id JOIN funds f ON f.series_id = sc.series_id
         WHERE r.source = 'nport' AND r.extended_from IS NULL AND NOT ${noFigureSql('r')} AND abs(r.ret) <= 1 AND r.month >= $1::date AND r.month <= $2::date AND f.status = 'active'
           AND NOT EXISTS (SELECT 1 FROM return_corrections c WHERE c.class_id = r.class_id AND c.month = r.month)
       ),
       v AS (
         SELECT class_id, month, MIN(ret) AS ret FROM (
           SELECT class_id, month, ret FROM class_monthly_returns WHERE source = 'tiingo' AND extended_from IS NULL AND month >= $1::date AND month <= $2::date
           UNION SELECT class_id, month, vendor_ret FROM return_source_checks WHERE vendor_ret IS NOT NULL AND month >= $1::date AND month <= $2::date) x
         WHERE abs(ret) <= 1 GROUP BY class_id, month
       ),
       j AS (SELECT s.class_id, s.series_id, s.month, s.ret AS reported, v.ret AS vendor, v.ret - s.ret AS gap FROM sec s JOIN v ON v.class_id = s.class_id AND v.month = s.month),
       k AS (SELECT class_id FROM j GROUP BY class_id
             HAVING COUNT(*) FILTER (WHERE gap > $4 AND gap <= $5) >= $6 AND COUNT(*) FILTER (WHERE gap > $3) >= $7::numeric * COUNT(*))
       INSERT INTO return_corrections (class_id, month, series_id, reported_ret, used_ret, basis, short_pp, classes_agreeing, vendor_agrees)
       SELECT j.class_id, j.month, j.series_id, j.reported, j.vendor, 'own-vendor', round(j.gap * 100, 4), 0, true
       FROM j JOIN k ON k.class_id = j.class_id WHERE j.gap > $3 AND j.gap <= $5`,
      [fromMonth, toMonth, OUT_OF_LINE_GAP, CLASSES_ONLY_GAP, CLASSES_ONLY_MAX, CLASSES_ONLY_MIN_MONTHS, OWN_VENDOR_STEADY_SHARE], tx);
    await query(AGAINST_PUBLISHED_SQL, [fromMonth, toMonth, PUBLISHED_MATCH], tx);
    await query(
      `INSERT INTO class_monthly_returns (class_id, month, source, ret)
       SELECT class_id, month, 'corrected', used_ret FROM return_corrections WHERE month >= $1::date AND month <= $2::date
       ON CONFLICT (class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret, loaded_at = now()`, [fromMonth, toMonth], tx);
    const s = (await query<CorrectionSummary>(
      `SELECT COUNT(*)::int AS corrected, COUNT(DISTINCT class_id)::int AS classes, COUNT(DISTINCT series_id)::int AS funds,
              COUNT(*) FILTER (WHERE basis = 'vendor')::int AS from_vendor, COUNT(*) FILTER (WHERE basis = 'classes')::int AS from_classes, COUNT(*) FILTER (WHERE basis = 'charge')::int AS from_charge,
              COUNT(*) FILTER (WHERE basis = 'own-vendor')::int AS from_own_vendor, COUNT(DISTINCT class_id) FILTER (WHERE basis = 'own-vendor')::int AS own_vendor_classes
       FROM return_corrections WHERE month >= $1::date AND month <= $2::date`, [fromMonth, toMonth], tx))[0]!;
    return s;
  });
}

export interface CorrectionSummary { corrected: number; classes: number; funds: number; from_vendor: number; from_classes: number; from_charge?: number; from_own_vendor?: number; own_vendor_classes?: number }

/** Pure: the one line a job logs after bringing the corrections up to date. */
export function correctionsLine(s: CorrectionSummary): string {
  if (!s.corrected) return 'SEC share-class returns: none out of line with its fund\'s other classes or its own vendor figures';
  const own = s.from_own_vendor ? `; ${s.from_own_vendor} in ${s.own_vendor_classes ?? 0} share classes whose every month reads after a sales charge use the class's own vendor figure` : '';
  return `SEC share-class returns out of line with the fund's other classes: ${s.corrected - (s.from_own_vendor ?? 0)} class-months use a corrected figure (${s.from_charge ?? 0} the class's own figure with its sales charge taken out, ${s.from_vendor} the vendor's own figure for the class, ${s.from_classes} the other classes' figure less the class's expenses)${own}; ${s.corrected} class-months in ${s.classes} share classes of ${s.funds} funds in all; the reported figures are kept`;
}
