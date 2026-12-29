// Puts the readings of data/filed-readings.ts into the database: class_monthly_returns (source 'nport') holds the return
// each month had, and nport_filed_returns keeps the figures of every report that is read another way, as they were filed.
// It always starts from the filed figures, so doing it again changes nothing, and a changed reading is put right by itself.
import pg from 'pg';
import { bulkInsert, query, withTransaction } from '../db/pool.js';
import { asMeant, decideReadings, inOneUnit, type FiledReport, type Reading } from './filed-readings.js';

export interface FiledReturnsSummary { funds: number; companies: number; turned: number; fractions: number; sinceJanuary: number; written: number; removed: number }

const NOTHING: FiledReturnsSummary = { funds: 0, companies: 0, turned: 0, fractions: 0, sinceJanuary: 0, written: 0, removed: 0 };
/** The class whose reports speak for its fund: of the classes with nearly all months, the one with the highest average, which is one without a sales charge taken off. */
const SPEAKS_SQL = `WITH n AS (SELECT r.class_id, sc.series_id, COUNT(*) AS k, AVG(r.ret) AS a FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id WHERE r.source = 'nport' GROUP BY 1, 2),
    b AS (SELECT *, MAX(k) OVER (PARTITION BY series_id) AS most FROM n)
  SELECT DISTINCT ON (b.series_id) b.class_id, b.series_id, f.peer_group_code FROM b JOIN funds f ON f.series_id = b.series_id
  WHERE f.status = 'active' AND b.k >= 0.8 * b.most ORDER BY b.series_id, b.a DESC, b.class_id`;
/** Every N-PORT figure as filed, for classes given by `which`. */
const filedSql = (which: string): string => `SELECT f.class_id, f.accession, f.month, f.ret FROM nport_filed_returns f WHERE f.class_id ${which}
  UNION ALL SELECT r.class_id, r.accession, r.month, r.ret FROM class_monthly_returns r WHERE r.class_id ${which} AND r.source = 'nport'
    AND NOT EXISTS (SELECT 1 FROM nport_filed_returns f WHERE f.class_id = r.class_id AND f.accession = r.accession)`;
const CLASSES_AT_ONCE = 400;
const FETCH = 20_000;

const numberOf = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthOf = (n: number): string => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}-01`;
const rounded = (x: number): number => Number(x.toFixed(10));

interface Filed { accession: string; cik: string; end: number; filed: string; rets: Array<number | null> }
/** Of two reports with a figure for one month the one filed later holds. */
const older = (a: Filed, b: Filed): number => a.filed.localeCompare(b.filed) || a.accession.localeCompare(b.accession);

async function reportsOfFunds(tx: pg.PoolClient): Promise<FiledReport[]> {
  const speaks = await query<{ class_id: string; series_id: string; peer_group_code: string | null }>(SPEAKS_SQL, [], tx);
  if (!speaks.some((s) => s.peer_group_code)) return [];
  const of = new Map(speaks.map((s) => [s.class_id, s]));
  await tx.query(`DECLARE filed NO SCROLL CURSOR FOR SELECT x.class_id, x.accession, x.month::text, x.ret::float8, n.cik, n.report_date::text, COALESCE(n.filing_date::text, '')
    FROM (${filedSql('= ANY($1)')}) x JOIN nport_filings n ON n.accession = x.accession WHERE n.cik IS NOT NULL AND n.report_date IS NOT NULL`, [[...of.keys()]]);
  // one report a quarter: the one filed last
  const reports = new Map<string, Filed>();
  for (;;) {
    const { rows } = await tx.query<[string, string, string, number, string, string, string]>({ text: `FETCH ${FETCH} FROM filed`, rowMode: 'array' });
    if (!rows.length) break;
    for (const [classId, accession, month, ret, cik, reportDate, filed] of rows) {
      const end = numberOf(reportDate);
      const i = numberOf(month) - end + 2;
      if (i < 0 || i > 2) continue;
      const k = `${classId}|${end}`;
      let r = reports.get(k);
      const one: Filed = { accession, cik, end, filed, rets: [null, null, null] };
      if (!r || (r.accession !== accession && older(r, one) < 0)) { r = one; reports.set(k, r); }
      if (r.accession === accession) r.rets[i] = ret;
    }
  }
  await tx.query('CLOSE filed');
  return [...reports].map(([k, r]) => { const s = of.get(k.slice(0, k.indexOf('|')))!; return { registrant: r.cik, fund: s.series_id, group: s.peer_group_code, end: r.end, rets: r.rets }; });
}

/** Reads the N-PORT returns of all months on file as their companies mean them. Without peer groups there is nothing to compare with, and nothing changes. */
export async function readFiledReturns(): Promise<FiledReturnsSummary> {
  return withTransaction(async (tx) => {
    const reports = await reportsOfFunds(tx);
    if (!reports.some((r) => r.group !== null)) return NOTHING;
    const readings = new Map<string, Reading>(decideReadings(reports).map((r) => [`${r.registrant}|${r.end}`, r]));
    const out: FiledReturnsSummary = { ...NOTHING };
    const funds = new Map<string, Reading>();
    for (const r of reports) { const d = readings.get(`${r.registrant}|${r.end}`); if (!d) continue; funds.set(`${r.fund}|${d.turned}|${d.sinceJanuary}|${d.fraction.includes(true)}`, d); }
    const count = (is: (d: Reading) => boolean): number => new Set([...funds].filter(([, d]) => is(d)).map(([k]) => k.split('|')[0])).size;
    Object.assign(out, { funds: count(() => true), companies: new Set([...readings.values()].map((r) => r.registrant)).size, turned: count((d) => d.turned), fractions: count((d) => d.fraction.includes(true)), sinceJanuary: count((d) => d.sinceJanuary) });

    const classes = (await query<{ class_id: string }>(
      `SELECT DISTINCT r.class_id FROM class_monthly_returns r JOIN nport_filings n ON n.accession = r.accession WHERE r.source = 'nport' AND n.cik = ANY($1)
       UNION SELECT class_id FROM nport_filed_returns`, [[...new Set([...readings.values()].map((r) => r.registrant))]], tx)).map((r) => r.class_id);
    for (let i = 0; i < classes.length; i += CLASSES_AT_ONCE) {
      const c = await settle(tx, classes.slice(i, i + CLASSES_AT_ONCE), readings);
      out.written += c.written; out.removed += c.removed;
    }
    return out;
  });
}

async function settle(tx: pg.PoolClient, classIds: string[], readings: Map<string, Reading>): Promise<{ written: number; removed: number }> {
  const rows = await query<{ class_id: string; accession: string; month: string; ret: number; cik: string; report_date: string; filed: string }>(
    `SELECT x.class_id, x.accession, x.month::text AS month, x.ret::float8 AS ret, n.cik, n.report_date::text AS report_date, COALESCE(n.filing_date::text, '') AS filed
     FROM (${filedSql('= ANY($1)')}) x JOIN nport_filings n ON n.accession = x.accession WHERE n.report_date IS NOT NULL`, [classIds], tx);
  const byClass = new Map<string, Map<string, Filed>>();
  for (const r of rows) {
    let l = byClass.get(r.class_id); if (!l) { l = new Map(); byClass.set(r.class_id, l); }
    let f = l.get(r.accession); if (!f) { f = { accession: r.accession, cik: r.cik, end: numberOf(r.report_date), filed: r.filed, rets: [null, null, null] }; l.set(r.accession, f); }
    const i = numberOf(r.month) - f.end + 2;
    if (i >= 0 && i <= 2) f.rets[i] = r.ret;
  }
  const now = new Map((await query<{ class_id: string; month: string; ret: number; accession: string }>(
    `SELECT r.class_id, r.month::text AS month, r.ret::float8 AS ret, r.accession FROM class_monthly_returns r JOIN nport_filings n ON n.accession = r.accession
     WHERE r.class_id = ANY($1) AND r.source = 'nport' AND n.report_date IS NOT NULL`, [classIds], tx)).map((r) => [`${r.class_id}|${r.month}`, r]));

  const asFiled: Record<string, unknown>[] = [];
  const write: Record<string, unknown>[] = [];
  for (const [classId, filings] of byClass) {
    const list = [...filings.values()].sort(older);
    const figures = new Map<number, number>();                     // as filed, in the right unit
    for (const f of list) { const d = readings.get(`${f.cik}|${f.end}`); (d ? inOneUnit(f.rets, d.fraction) : f.rets).forEach((x, i) => { if (x !== null) figures.set(f.end - 2 + i, x); }); }
    const wanted = new Map<number, { ret: number; accession: string }>();
    for (const f of list) {
      const d = readings.get(`${f.cik}|${f.end}`);
      if (d) f.rets.forEach((x, i) => { if (x !== null) asFiled.push({ class_id: classId, accession: f.accession, month: monthOf(f.end - 2 + i), ret: x }); });
      (d ? asMeant(f.end, f.rets, d, figures.get(f.end - 3)) : f.rets).forEach((x, i) => { if (x !== null) wanted.set(f.end - 2 + i, { ret: rounded(x), accession: f.accession }); });
    }
    for (const [m, w] of wanted) {
      const k = `${classId}|${monthOf(m)}`;
      const h = now.get(k);
      now.delete(k);
      if (!h || h.ret !== w.ret || h.accession !== w.accession) write.push({ class_id: classId, month: monthOf(m), source: 'nport', ret: w.ret, accession: w.accession });
    }
  }
  await bulkInsert('nport_filed_returns', { class_id: 'text', accession: 'text', month: 'date', ret: 'numeric' }, asFiled, '(class_id, accession, month) DO NOTHING', tx);
  // what is left of the months on file has no return of its own any more: an empty month of a report read the other way round
  const left = [...now.values()];
  if (left.length) await query(`DELETE FROM class_monthly_returns r USING UNNEST($1::text[], $2::date[]) AS x(class_id, month) WHERE r.class_id = x.class_id AND r.month = x.month AND r.source = 'nport'`, [left.map((r) => r.class_id), left.map((r) => r.month)], tx);
  const written = await bulkInsert('class_monthly_returns', { class_id: 'text', month: 'date', source: 'text', ret: 'numeric', accession: 'text' }, write, '(class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret, accession = EXCLUDED.accession, loaded_at = now()', tx);
  return { written, removed: left.length };
}

/** Pure: the one line a job logs. */
export function filedReturnsLine(s: FiledReturnsSummary): string {
  if (!s.funds) return 'fund reports: every company files its monthly returns as the form asks';
  const change = s.written + s.removed ? `${s.written + s.removed} class-months put right now` : 'nothing new to put right';
  return `fund reports: the monthly returns of ${s.funds} funds of ${s.companies} companies are read another way than the form asks (${s.turned} newest month first, ${s.fractions} fractions, ${s.sinceJanuary} since January 1); ${change}; the filed figures are kept`;
}
