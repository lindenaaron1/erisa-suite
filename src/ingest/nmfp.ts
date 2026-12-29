// SEC Form N-MFP data sets (free): monthly class-level facts for every money market fund. Money market funds are exempt
// from N-PORT, so this is the public source of their yields. The class's seven-day net yield is turned into a monthly
// income return, which lets money market funds be ranked against each other. Where the price vendor also has prices, the
// two are cross-checked.
import { RemoteZip } from './remote-zip.js';
import { extractZipLinks, listed, type DatasetZip } from './sec-datasets.js';
import { parseTsv, num, str, isoDate } from './tsv.js';
import { bulkInsert, query } from '../db/pool.js';
import { FIRST_RETURN_MONTH_SQL } from '../data/returns.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam, withPartial } from '../jobs/types.js';
import { passesByItself, plainReason } from '../jobs/plain-reason.js';

const SOURCE = 'sec-nmfp';
export const NMFP_PAGE = 'https://www.sec.gov/data-research/sec-markets-data/dera-form-n-mfp-data-sets';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Pure: the report months a data set label is expected to hold. Monthly windows start in the month after the report
 * month; quarterly sets hold the quarter's filings, which report the previous three month ends.
 */
export function nmfpLabelMonths(label: string): string[] {
  const m = /^(\d{4})(\d{2})\d{2}-\d{8}_nmfp$/i.exec(label);
  if (m) {
    let y = Number(m[1]); let mo = Number(m[2]) - 1;
    if (mo === 0) { mo = 12; y -= 1; }
    return [`${y}-${pad(mo)}-01`];
  }
  const q = /^(\d{4})q([1-4])_nmfp$/i.exec(label);
  if (q) {
    const y = Number(q[1]); const first = (Number(q[2]) - 1) * 3; // quarter's first month, 1-based minus 1
    const out: string[] = [];
    for (let k = 0; k < 3; k++) { let mo = first + k; let yy = y; if (mo === 0) { mo = 12; yy -= 1; } out.push(`${yy}-${pad(mo)}-01`); }
    return out;
  }
  return [];
}

/** Pure: a month's income return from a seven-day net yield quoted in percent a year. */
export function yieldToMonthlyReturn(yieldPct: number, month: string): number {
  const y = Number(month.slice(0, 4)); const m = Number(month.slice(5, 7));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return (yieldPct / 100) * (days / 365);
}

export interface NmfpClassMonth {
  class_id: string; month: string; series_id: string | null; accession: string; filing_date: string | null; report_date: string; form: string | null;
  net_yield_7d: number | null; net_yield_7d_avg: number | null; yield_days: number | null; nav: number | null; net_assets: number | null; min_initial_investment: number | null;
}

/**
 * Pure: build class-month rows from the data set tables. Later filings (amendments) replace earlier ones for the same
 * class and month.
 */
export function buildNmfpRows(
  submissions: Array<Record<string, string>>,
  classes: Array<Record<string, string>>,
  dailyYields: Array<Record<string, string>>,
  dailyNavs: Array<Record<string, string>>,
): NmfpClassMonth[] {
  const subs = new Map<string, { report_date: string; filing_date: string | null; form: string | null; series_id: string | null }>();
  for (const s of submissions) {
    const rd = isoDate(s.REPORTDATE);
    if (!s.ACCESSION_NUMBER || !rd) continue;
    subs.set(s.ACCESSION_NUMBER, { report_date: rd, filing_date: isoDate(s.FILING_DATE), form: str(s.SUBMISSIONTYPE), series_id: str(s.SERIESID) });
  }
  const yields = new Map<string, Array<{ date: string; value: number }>>();
  for (const y of dailyYields) {
    const v = num(y.SEVENDAYNETYIELDVALUE); const d = isoDate(y.SEVENDAYNETYIELDDATE);
    if (v === null || !d || !y.ACCESSION_NUMBER || !y.CLASSESID) continue;
    const k = `${y.ACCESSION_NUMBER}|${y.CLASSESID}`;
    if (!yields.has(k)) yields.set(k, []);
    yields.get(k)!.push({ date: d, value: v });
  }
  const navs = new Map<string, { date: string; value: number }>();
  for (const n of dailyNavs) {
    const v = num(n.DLYNETASSETVALUEPERSHARECLASS); const d = isoDate(n.DLYNETASSETVALUEPERSHAREDATEC);
    if (v === null || !d || !n.ACCESSION_NUMBER || !n.CLASSESID) continue;
    const k = `${n.ACCESSION_NUMBER}|${n.CLASSESID}`;
    const cur = navs.get(k);
    if (!cur || d > cur.date) navs.set(k, { date: d, value: v });
  }
  const out = new Map<string, NmfpClassMonth>();
  for (const c of classes) {
    const sub = c.ACCESSION_NUMBER ? subs.get(c.ACCESSION_NUMBER) : undefined;
    const cid = str(c.CLASSESID);
    if (!sub || !cid) continue;
    const month = `${sub.report_date.slice(0, 7)}-01`;
    const k = `${c.ACCESSION_NUMBER}|${cid}`;
    const daily = (yields.get(k) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    const legacyYield = num(c.SEVENDAYNETYIELD);
    const endYield = daily.length ? daily[daily.length - 1]!.value : legacyYield;
    const avgYield = averageDailyYield(daily.map((d) => d.value));
    const nav = navs.get(k)?.value ?? num(c.NETASSETPERSHAREFRIDAYWEEK5) ?? num(c.NETASSETPERSHAREFRIDAYWEEK4) ?? num(c.NETASSETVALUEPERSHARE_L);
    const row: NmfpClassMonth = {
      class_id: cid, month, series_id: sub.series_id, accession: c.ACCESSION_NUMBER!, filing_date: sub.filing_date, report_date: sub.report_date, form: sub.form,
      // the month-end yield is the last day that has one: a trailing weekend zero is not the yield at month end
      net_yield_7d: [...daily].reverse().find((d) => d.value !== 0)?.value ?? endYield, net_yield_7d_avg: avgYield, yield_days: daily.length || null, nav, net_assets: num(c.NETASSETSOFCLASS), min_initial_investment: num(c.MININITIALINVESTMENT),
    };
    const key = `${cid}|${month}`;
    const prev = out.get(key);
    if (!prev || (row.filing_date ?? '') >= (prev.filing_date ?? '')) out.set(key, row);
  }
  return [...out.values()];
}

/**
 * Pure: the month's average seven-day yield from its daily figures. When the month has any positive figure, days filed
 * as exactly zero are left out: some filers list weekends and holidays as 0, which pulled the average, and the month's
 * return, down by a third. A month whose figures are all zero averages to zero. Null when there are none.
 */
export function averageDailyYield(values: number[]): number | null {
  if (!values.length) return null;
  const positive = values.filter((v) => v > 0);
  const use = positive.length ? values.filter((v) => v !== 0) : values;
  return use.reduce((s, v) => s + v, 0) / use.length;
}

async function loadDataset(ctx: JobContext, ds: DatasetZip): Promise<{ classes: number; months: number; skipped_series: number }> {
  const zip = new RemoteZip(ctx.sec, ds.url);
  await zip.list();
  const readAndSave = async (table: string): Promise<Buffer | null> => {
    const name = (await zip.find(`NMFP_${table}`)) ? `NMFP_${table}` : (await zip.find(table)) ? table : null;
    if (!name) return null;
    const buf = await zip.read(name);
    await ctx.raw.save(SOURCE, `${ds.url}#${name}`, buf, { etag: zip.head?.etag, lastModified: zip.head?.lastModified });
    return buf;
  };
  const sub = await readAndSave('SUBMISSION.tsv');
  const cls = await readAndSave('CLASSLEVELINFO.tsv');
  if (!sub || !cls) throw new Error(`${ds.label}: SUBMISSION.tsv or CLASSLEVELINFO.tsv missing`);
  const yields = await readAndSave('SEVENDAYNETYIELD.tsv');
  const navs = await readAndSave('DLYNETASSETVALUEPERSHARC.tsv');
  const rows = buildNmfpRows(parseTsv(sub), parseTsv(cls), yields ? parseTsv(yields) : [], navs ? parseTsv(navs) : []);
  const known = new Set((await query<{ series_id: string }>('SELECT series_id FROM funds WHERE is_money_market IS TRUE OR series_id = ANY($1)', [[...new Set(rows.map((r) => r.series_id).filter(Boolean))]], ctx.db)).map((r) => r.series_id));
  const keep = rows.filter((r) => r.series_id && known.has(r.series_id));
  const skipped = new Set(rows.filter((r) => !r.series_id || !known.has(r.series_id)).map((r) => r.series_id)).size;
  await bulkInsert('share_classes', { class_id: 'text', series_id: 'text' }, [...new Map(keep.map((r) => [r.class_id, { class_id: r.class_id, series_id: r.series_id }])).values()], '(class_id) DO NOTHING', ctx.db);
  const n = await bulkInsert('nmfp_class_months',
    { class_id: 'text', month: 'date', series_id: 'text', accession: 'text', filing_date: 'date', report_date: 'date', form: 'text', net_yield_7d: 'numeric', net_yield_7d_avg: 'numeric', yield_days: 'int', nav: 'numeric', net_assets: 'numeric', min_initial_investment: 'numeric' },
    keep.map((r) => ({ ...r })) as Array<Record<string, unknown>>,
    '(class_id, month) DO UPDATE SET series_id = EXCLUDED.series_id, accession = EXCLUDED.accession, filing_date = EXCLUDED.filing_date, report_date = EXCLUDED.report_date, form = EXCLUDED.form, net_yield_7d = EXCLUDED.net_yield_7d, net_yield_7d_avg = EXCLUDED.net_yield_7d_avg, yield_days = EXCLUDED.yield_days, nav = EXCLUDED.nav, net_assets = EXCLUDED.net_assets, min_initial_investment = EXCLUDED.min_initial_investment, loaded_at = now() WHERE COALESCE(EXCLUDED.filing_date, DATE \'1900-01-01\') >= COALESCE(nmfp_class_months.filing_date, DATE \'1900-01-01\')',
    ctx.db);
  const yieldsNow = keep.map((r) => r.net_yield_7d).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const median = yieldsNow.length ? yieldsNow[Math.floor(yieldsNow.length / 2)]! : null;
  ctx.log(`${ds.label}: ${rows.length} class-months in the file, ${keep.length} kept (${skipped} series not in the universe); median seven-day net yield ${median === null ? 'n/a' : `${(median >= 0.25 ? median : median * 100).toFixed(2)}% a year`}`);
  if (median !== null && (median < -0.01 || median > 25)) ctx.log(`${ds.label}: WARNING yields look out of range; check the units`);
  await query('INSERT INTO nmfp_datasets (label, url, classes, months) VALUES ($1, $2, $3, $4) ON CONFLICT (label) DO UPDATE SET classes = EXCLUDED.classes, months = EXCLUDED.months, loaded_at = now()', [ds.label, ds.url, new Set(keep.map((r) => r.class_id)).size, n], ctx.db);
  return { classes: new Set(keep.map((r) => r.class_id)).size, months: n, skipped_series: skipped };
}

/**
 * A filed yield of exactly zero is no yield in a month in which the middle yield of all money market classes is above this
 * (a year). It is then an empty class, or a master fund that other funds hold and that files no yield of its own. Below it a
 * true zero is common: the costs of a class can take all it earns, as in 2021.
 */
export const NMFP_ZERO_LINE = 0.02;

/**
 * The yields as filed (v) and as used (rate), a year. Yields are filed as decimal fractions (0.0373 for 3.73% a year); a
 * filer that uses percent is recognised by a value at or above 0.25 (no money market fund yields 25%) or far above the
 * month's middle, and divided by 100. The reports have daily yields only since June 2024. Before that they give the last
 * day's alone: the month's yield is then the middle of the last day's and the one a month earlier, because the last day's
 * alone is too high all the while rates rise.
 */
const YIELDS = `WITH filed AS (
       SELECT n.class_id, n.month, n.accession, COALESCE(n.net_yield_7d_avg, n.net_yield_7d) AS v, n.net_yield_7d_avg IS NULL AS last_day
       FROM nmfp_class_months n JOIN share_classes sc ON sc.class_id = n.class_id
       WHERE COALESCE(n.net_yield_7d_avg, n.net_yield_7d) IS NOT NULL
     ), med AS (
       SELECT month, percentile_cont(0.5) WITHIN GROUP (ORDER BY CASE WHEN v >= 0.25 THEN v / 100 ELSE v END) AS m FROM filed GROUP BY month
     ), unit AS (
       SELECT f.*, f.v = 0 AND med.m > ${NMFP_ZERO_LINE} AS empty, CASE WHEN f.v >= 0.25 OR f.v > 10 * med.m + 0.005 THEN f.v / 100 ELSE f.v END AS own FROM filed f JOIN med ON med.month = f.month
     ), y AS (
       SELECT u.*, CASE WHEN u.last_day AND LAG(u.month) OVER w = (u.month - interval '1 month')::date AND NOT LAG(u.empty) OVER w THEN (u.own + LAG(u.own) OVER w) / 2 ELSE u.own END AS rate
       FROM unit u WINDOW w AS (PARTITION BY u.class_id ORDER BY u.month)
     )`;

/**
 * Turn the stored yields into monthly returns (source 'nmfp'), set first-return months, and cross-check against the
 * vendor.
 */
export async function deriveNmfpReturns(ctx: JobContext): Promise<{ months: number; checks: number; flagged: number }> {
  // the month's income return is yield x days / 365
  const r = await ctx.db.query(
    `${YIELDS}
     INSERT INTO class_monthly_returns (class_id, month, source, ret, accession)
     SELECT y.class_id, y.month, 'nmfp', y.rate * (((y.month + interval '1 month')::date - y.month)::numeric / 365.0),
            y.accession
     FROM y WHERE NOT y.empty
     ON CONFLICT (class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret, accession = EXCLUDED.accession, loaded_at = now()`);
  // one that was stored before its month's middle yield was known
  await ctx.db.query(`${YIELDS} DELETE FROM class_monthly_returns r USING y WHERE r.class_id = y.class_id AND r.month = y.month AND r.source = 'nmfp' AND y.empty`);
  await ctx.db.query(FIRST_RETURN_MONTH_SQL);
  // a money market fund's assets are the sum of its classes in each monthly filing (these funds file no N-PORT): the
  // history the score job reads, then the fund's latest figure
  await ctx.db.query(
    `INSERT INTO series_net_assets (series_id, as_of, net_assets, total_assets, accession)
     SELECT n.series_id, (n.month + interval '1 month - 1 day')::date, SUM(n.net_assets), NULL, MAX(n.accession)
     FROM nmfp_class_months n JOIN funds f ON f.series_id = n.series_id AND f.is_money_market IS TRUE
     WHERE n.series_id IS NOT NULL AND n.net_assets IS NOT NULL
     GROUP BY n.series_id, n.month
     ON CONFLICT (series_id, as_of) DO UPDATE SET net_assets = EXCLUDED.net_assets, accession = EXCLUDED.accession`);
  await ctx.db.query(
    `UPDATE funds f SET latest_net_assets = x.total, latest_net_assets_date = x.d
     FROM (SELECT n.series_id, (n.month + interval '1 month - 1 day')::date AS d, SUM(n.net_assets) AS total
           FROM nmfp_class_months n JOIN (SELECT series_id, MAX(month) AS month FROM nmfp_class_months WHERE series_id IS NOT NULL AND net_assets IS NOT NULL GROUP BY series_id) l ON l.series_id = n.series_id AND l.month = n.month
           WHERE n.net_assets IS NOT NULL GROUP BY n.series_id, n.month) x
     WHERE f.series_id = x.series_id AND f.is_money_market IS TRUE AND (f.latest_net_assets_date IS NULL OR f.latest_net_assets_date <= x.d)`);
  const tol = ctx.settings.data.returnCrossCheckTolerancePct / 100;
  const c = await ctx.db.query(
    `INSERT INTO nmfp_vendor_checks (class_id, month, nmfp_ret, vendor_ret, difference, flagged)
     SELECT a.class_id, a.month, a.ret, b.ret, b.ret - a.ret, abs(b.ret - a.ret) > $1
     FROM class_monthly_returns a JOIN class_monthly_returns b ON b.class_id = a.class_id AND b.month = a.month AND b.source = 'tiingo'
     WHERE a.source = 'nmfp'
     ON CONFLICT (class_id, month) DO UPDATE SET nmfp_ret = EXCLUDED.nmfp_ret, vendor_ret = EXCLUDED.vendor_ret, difference = EXCLUDED.difference, flagged = EXCLUDED.flagged, checked_at = now()`, [tol]);
  const flagged = (await query<{ n: number }>('SELECT COUNT(*)::int n FROM nmfp_vendor_checks WHERE flagged', [], ctx.db))[0]!.n;
  return { months: r.rowCount ?? 0, checks: c.rowCount ?? 0, flagged };
}

export const nmfpJob: Job = {
  name: 'nmfp',
  description: 'SEC Form N-MFP data sets: money market class yields, NAV and assets by month; derives monthly returns for ranking. Params: from=YYYY-MM (default 66 months back) to=YYYY-MM datasets=label,label force=true derive=true',
  async run(ctx: JobContext, params: JobParams) {
    const html = await ctx.sec.getText(NMFP_PAGE);
    const all = listed(extractZipLinks(html).filter((z) => /_nmfp$/i.test(z.label)));
    const wanted = listParam(params, 'datasets');
    const now = new Date();
    const back = intParam(params, 'months', 66);
    const fromDefault = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
    const from = `${params.from ?? fromDefault}-01`;
    const to = `${params.to ?? now.toISOString().slice(0, 7)}-01`;
    const inRange = (z: DatasetZip) => nmfpLabelMonths(z.label).some((m) => m >= from && m <= to);
    let list = wanted.length ? all.filter((z) => wanted.some((w) => z.label.toLowerCase() === w.toLowerCase() || z.label.toLowerCase().startsWith(w.toLowerCase()))) : all.filter(inRange);
    // oldest first; skip sets already loaded unless forced (the two newest are always refreshed for amendments)
    list.sort((a, b) => (nmfpLabelMonths(a.label)[0] ?? '').localeCompare(nmfpLabelMonths(b.label)[0] ?? ''));
    const loaded = new Set((await query<{ label: string }>('SELECT label FROM nmfp_datasets', [], ctx.db)).map((r) => r.label));
    const newest = new Set(list.slice(-2).map((z) => z.label));
    if (!flag(params, 'force', false)) list = list.filter((z) => !loaded.has(z.label) || newest.has(z.label));
    ctx.log(`${all.length} N-MFP data sets on the SEC page; ${list.length} to load for report months ${from.slice(0, 7)} to ${to.slice(0, 7)}`);
    const counts: Record<string, number> = { datasets: 0, classes: 0, months: 0 };
    const missed: Array<{ label: string; message: string }> = [];
    for (const [i, ds] of list.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, list.length, 'files');
      try {
        const r = await loadDataset(ctx, ds);
        counts.datasets! += 1; counts.months! += r.months; counts.classes = Math.max(counts.classes!, r.classes);
      } catch (e) {
        ctx.signal?.throwIfAborted();
        ctx.log(`${ds.label}: ${(e as Error).message}`);
        missed.push({ label: ds.label, message: (e as Error).message });
      }
    }
    if (flag(params, 'derive', true)) {
      const d = await deriveNmfpReturns(ctx);
      ctx.log(`derived ${d.months} monthly returns from yields; ${d.checks} months cross-checked against the price vendor, ${d.flagged} differ beyond ${ctx.settings.data.returnCrossCheckTolerancePct}%`);
      Object.assign(counts, { returns: d.months, cross_checks: d.checks, flagged: d.flagged });
    }
    if (!missed.length) return counts;
    // what passes by itself is tried again as a whole run (files already in are left out then); a damaged file holds up nothing
    const note = `${missed.length} of ${list.length} files with money market yields did not load. ${missed[0]!.label}: ${plainReason(missed[0]!.message)}`;
    if (missed.length === list.length || missed.some((m) => passesByItself(m.message))) throw new Error(note);
    return withPartial(counts, note);
  },
};
