// Money market yields straight from each fund's monthly Form N-MFP filing on EDGAR, so the money market group is current
// within days of month end instead of waiting for the SEC's quarterly data sets.
import { XMLParser } from 'fast-xml-parser';
import { averageDailyYield } from './nmfp.js';
import { bulkInsert, query } from '../db/pool.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { intParam, flag } from '../jobs/types.js';
import { passesByItself } from '../jobs/plain-reason.js';
import { deriveNmfpReturns, type NmfpClassMonth } from './nmfp.js';
import { updateMoneyMarketMonths } from '../scoring/money-market.js';
import { rebuildBestFunds } from '../lists/best-funds.js';

interface Submissions { cik: string; name: string; filings: { recent: { accessionNumber: string[]; form: string[]; filingDate: string[]; reportDate: string[]; primaryDocument: string[] }; files?: Array<{ name: string }> } }

const asArray = <T,>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const num = (v: unknown): number | null => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v: unknown): string | null => (v === undefined || v === null ? null : String(v).trim() || null);

export function parseNmfpXml(xml: string, accession: string, filingDate: string | null, form: string | null): NmfpClassMonth[] {
  const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true });
  const doc = parser.parse(xml) as Record<string, unknown>;
  const root = (doc.edgarSubmission ?? doc['edgarSubmission'] ?? doc) as Record<string, unknown>;
  const formData = (root.formData ?? root) as Record<string, unknown>;
  const general = (formData.generalInfo ?? {}) as Record<string, unknown>;
  const reportDate = str(general.reportDate);
  if (!reportDate) return [];
  const seriesId = str(general.seriesId);
  const month = `${reportDate.slice(0, 7)}-01`;
  const out: NmfpClassMonth[] = [];
  for (const c of asArray(formData.classLevelInfo as Record<string, unknown> | Record<string, unknown>[] | undefined)) {
    const classId = str(c.classesId);
    if (!classId) continue;
    const yields = asArray(c.sevenDayNetYield as Record<string, unknown> | Record<string, unknown>[] | undefined)
      .map((y) => ({ date: str(y.sevenDayNetYieldDate) ?? '', value: num(y.sevenDayNetYieldValue) }))
      .filter((y): y is { date: string; value: number } => y.value !== null && !!y.date)
      .sort((a, b) => a.date.localeCompare(b.date));
    const navs = asArray(c.dailyNetAssetValuePerShareClass as Record<string, unknown> | Record<string, unknown>[] | undefined)
      .map((n) => ({ date: str(n.dailyNetAssetValuePerShareDateClass) ?? '', value: num(n.dailyNetAssetValuePerShareClass) }))
      .filter((n): n is { date: string; value: number } => n.value !== null && !!n.date)
      .sort((a, b) => a.date.localeCompare(b.date));
    const single = num(c.sevenDayNetYield) ?? (typeof c.sevenDayNetYield === 'object' ? null : num(c.sevenDayNetYield));
    out.push({
      class_id: classId, month, series_id: seriesId, accession, filing_date: filingDate, report_date: reportDate, form,
      net_yield_7d: yields.length ? ([...yields].reverse().find((y) => y.value !== 0) ?? yields[yields.length - 1]!).value : single, net_yield_7d_avg: averageDailyYield(yields.map((y) => y.value)), yield_days: yields.length || null,
      nav: navs.length ? navs[navs.length - 1]!.value : num(c.netAssetValuePerShare), net_assets: num(c.netAssetsOfClass), min_initial_investment: num(c.minInitialInvestment),
    });
  }
  return out;
}

export const nmfpEdgarJob: Job = {
  name: 'nmfp-edgar',
  description: 'Money market yields from each fund\'s monthly N-MFP filing on EDGAR (months not yet in the data sets); derives monthly returns. Params: months=3 (how far back to look) limit=N ciks=A,B force=true derive=true',
  async run(ctx: JobContext, params: JobParams) {
    const back = intParam(params, 'months', 3);
    const limit = intParam(params, 'limit', 100_000);
    const force = flag(params, 'force', false);
    const wanted = (params.ciks ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const regs = await query<{ cik: string; series: string[] }>(
      `SELECT f.cik, array_agg(DISTINCT f.series_id) AS series FROM funds f WHERE f.is_money_market IS TRUE AND f.status = 'active' AND f.cik IS NOT NULL ${wanted.length ? 'AND f.cik = ANY($1)' : ''} GROUP BY f.cik ORDER BY f.cik`, wanted.length ? [wanted] : [], ctx.db);
    // the latest month already on file for each series: anything newer is fetched
    const have = new Map((await query<{ series_id: string; m: string }>(`SELECT series_id, MAX(month)::text AS m FROM nmfp_class_months WHERE series_id IS NOT NULL GROUP BY series_id`, [], ctx.db)).map((r) => [r.series_id, r.m]));
    // filings already loaded (by accession) are not fetched again: the daily run then costs one index request per
    // registrant
    const haveAccession = new Set((await query<{ a: string }>(`SELECT DISTINCT accession AS a FROM nmfp_class_months WHERE accession IS NOT NULL`, [], ctx.db)).map((r) => r.a));
    const floor = new Date(); floor.setUTCMonth(floor.getUTCMonth() - back, 1);
    const floorMonth = floor.toISOString().slice(0, 7);
    let registrants = 0; let filings = 0; let rows: NmfpClassMonth[] = []; let skipped = 0; let errors = 0;
    const todo = regs.slice(0, limit);
    // the SEC client has already waited and tried again for each of these: a block, or three companies in a row without
    // an answer, ends the run, which would otherwise stand still for hours or days
    let inARow = 0;
    const couldNot = async (e: unknown): Promise<void> => {
      errors++;
      const message = (e as Error).message;
      inARow = passesByItself(message) ? inARow + 1 : 0;
      if (inARow < 3 && !/-> (?:403|429)\b/.test(message)) return;
      await write(ctx, rows);
      throw e;
    };
    for (const reg of todo) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(registrants, todo.length, 'filers');
      const cik10 = String(reg.cik).padStart(10, '0');
      let sub: Submissions;
      try { sub = await ctx.sec.getJson<Submissions>(`https://data.sec.gov/submissions/CIK${cik10}.json`); } catch (e) { ctx.log(`CIK ${reg.cik}: filing index failed: ${(e as Error).message}`); await couldNot(e); continue; }
      inARow = 0;
      registrants++;
      const r = sub.filings.recent;
      for (let i = 0; i < r.form.length; i++) {
        if (!/^N-MFP[23]?(\/A)?$/.test(r.form[i]!)) continue;
        const report = r.reportDate[i] ?? '';
        if (!report || report.slice(0, 7) < floorMonth) continue;
        const acc = r.accessionNumber[i]!;
        if (!force && haveAccession.has(acc)) { skipped++; continue; }
        const url = `https://www.sec.gov/Archives/edgar/data/${Number(reg.cik)}/${acc.replace(/-/g, '')}/primary_doc.xml`;
        // one filing covers one series; skip when that series already has this month (unless forced)
        let xml: string;
        try { xml = await ctx.sec.getText(url); } catch (e) { ctx.log(`${acc}: ${(e as Error).message}`); await couldNot(e); continue; }
        inARow = 0;
        // one filing that cannot be read is logged and counted, and the run goes on to the next
        let parsed: NmfpClassMonth[];
        try { parsed = parseNmfpXml(xml, acc, r.filingDate[i] ?? null, r.form[i] ?? null); } catch (e) { errors++; ctx.log(`${acc}: the filing could not be read and was skipped: ${(e as Error).message}`); continue; }
        if (!parsed.length) continue;
        const sid = parsed[0]!.series_id;
        if (!force && sid && (have.get(sid) ?? '') >= parsed[0]!.month) { skipped++; continue; }
        if (sid && !reg.series.includes(sid)) { skipped++; continue; }   // a series of this registrant that is not in the universe
        filings++;
        rows.push(...parsed);
      }
      if (rows.length >= 2000) { await write(ctx, rows); rows = []; }
    }
    const written = await write(ctx, rows);
    const derived = flag(params, 'derive', true) ? await deriveNmfpReturns(ctx) : { months: 0, checks: 0, flagged: 0 };
    const latest = (await query<{ m: string | null }>(`SELECT MAX(month)::text AS m FROM nmfp_class_months WHERE source = 'edgar'`, [], ctx.db))[0]?.m;
    ctx.log(`N-MFP from EDGAR: ${registrants} registrants, ${filings} filings read, ${skipped} already on file, ${errors} errors; latest month ${latest ?? 'none'}; ${derived.months} monthly returns derived`);
    let rescored = 0;
    if (flag(params, 'score', true)) {
      const r = await updateMoneyMarketMonths(ctx);
      rescored = r.rescored;
      if (r.months.length) await rebuildBestFunds(ctx);
    }
    return { registrants, filings, class_months: written, skipped, errors, returns: derived.months, rescored };
  },
};

/** Pure: one row per share class and month. */
export function dedupeClassMonths<T extends { class_id: string; month: string; filing_date?: string | null; form?: string | null; accession?: string | null }>(rows: T[]): T[] {
  const later = (a: T, b: T): boolean => {   // is a from a later filing than b
    const da = a.filing_date ?? '', db = b.filing_date ?? '';
    if (da !== db) return da > db;
    const aa = /\/A$/.test(a.form ?? ''), ab = /\/A$/.test(b.form ?? '');
    if (aa !== ab) return aa;
    return (a.accession ?? '') > (b.accession ?? '');
  };
  const byKey = new Map<string, T>();
  for (const r of rows) {
    const key = `${r.class_id}|${r.month}`;
    const cur = byKey.get(key);
    if (!cur || later(r, cur)) byKey.set(key, r);
  }
  return [...byKey.values()];
}

async function write(ctx: JobContext, rows: NmfpClassMonth[]): Promise<number> {
  if (!rows.length) return 0;
  const known = new Set((await query<{ class_id: string }>('SELECT class_id FROM share_classes WHERE class_id = ANY($1)', [[...new Set(rows.map((r) => r.class_id))]], ctx.db)).map((r) => r.class_id));
  const keep = dedupeClassMonths(rows.filter((r) => known.has(r.class_id))).map((r) => ({ ...r, source: 'edgar' }));
  return bulkInsert('nmfp_class_months',
    { class_id: 'text', month: 'date', series_id: 'text', accession: 'text', filing_date: 'date', report_date: 'date', form: 'text', net_yield_7d: 'numeric', net_yield_7d_avg: 'numeric', yield_days: 'int', nav: 'numeric', net_assets: 'numeric', min_initial_investment: 'numeric', source: 'text' },
    keep,
    '(class_id, month) DO UPDATE SET series_id = EXCLUDED.series_id, accession = EXCLUDED.accession, filing_date = EXCLUDED.filing_date, report_date = EXCLUDED.report_date, form = EXCLUDED.form, net_yield_7d = EXCLUDED.net_yield_7d, net_yield_7d_avg = EXCLUDED.net_yield_7d_avg, yield_days = EXCLUDED.yield_days, nav = EXCLUDED.nav, net_assets = EXCLUDED.net_assets, min_initial_investment = EXCLUDED.min_initial_investment, source = EXCLUDED.source, loaded_at = now()', ctx.db);
}
