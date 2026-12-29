import { RemoteZip, tsvRowsOf } from './remote-zip.js';
import { listDatasetZips, labelMatches, SEC_PAGES, type DatasetZip } from './sec-datasets.js';
import { num, str } from './tsv.js';
import { tickerClassOrder } from '../data/ticker-class.js';
import { bulkInsert, query } from '../db/pool.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam, withPartial } from '../jobs/types.js';
import { DEFAULT_QUARTERS } from './style-history.js';
import { intlReadingOf, intlReferenceScale, type IntlForeignHolding, type IntlRefHolding } from '../engine/intl-history.js';

const SOURCE = 'sec-nport';
const DEBT_CATS = new Set(['DBT', 'ABS-MBS', 'ABS-APCP', 'ABS-CBDO', 'ABS-O', 'LON', 'SN']);
/**
 * The profile's line for an international candidate (internationalMeasures' cand: foreign_pct >= 40, the share of stocks
 * and bonds of foreign issuers).
 */
const CANDIDATE_MIN_FOREIGN_PCT = 40;

/**
 * The reference index funds' series, found by ticker exactly as the profile finds them (internationalMeasures; a test
 * holds the two the same).
 */
export const INTL_REFERENCE_SERIES_SQL = `SELECT DISTINCT ON (sc.ticker) sc.ticker, sc.series_id FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.ticker = ANY($1) ORDER BY sc.ticker, ${tickerClassOrder()}`;

export interface IntlFiling { accession: string; series_id: string; report_date: string; filing_date: string | null }
export type IntlRefRole = 'standard' | 'small' | 'value' | 'growth';
export type IntlRefs = Record<IntlRefRole, Array<{ ticker: string; series_id: string }>>;
export interface IntlHistoryRow { series_id: string; as_of: string; accession: string; dataset: string; filing_date: string | null; size_percentile: number | null; size_coverage_pct: number; style_tilt: number | null; style_coverage_pct: number; foreign_equity_value: number }
/**
 * What the reader needs of a data set's zip: one entry as a stream of decompressed chunks (RemoteZip, or the
 * comparison's saved file).
 */
export interface ZipLike { stream(name: string): AsyncIterable<Buffer> }

const ROLES: IntlRefRole[] = ['standard', 'small', 'value', 'growth'];

export const INTL_HISTORY_LIMIT_MIN = 360;
export class IntlTimeUp extends Error {
  constructor(readonly dataset: string) { super(`the job's own time limit of ${INTL_HISTORY_LIMIT_MIN} minutes was reached while reading ${dataset}`); this.name = 'IntlTimeUp'; }
}
/** An error's first line, short, never its stack (for the run's log and its partial message). */
const firstLine = (e: unknown): string => String(e instanceof Error ? e.message : e).split(/\r?\n/)[0]!.slice(0, 300);

/**
 * One data set: the reading of every report in it that the profile would read as an international fund's. Pure but for
 * reading the zip's two tables (FUND_REPORTED_HOLDING.tsv, then IDENTIFIERS.tsv for each holding's ISIN, the first one
 * filed, as the holdings load keeps it). The reference funds' reports: each reference fund's latest report in the data
 * set (by report date, then the later filing). `skipped` says why nothing was read when the standard, the value or the
 * growth fund has no report in it; `notes` says when a small-company reference fund filed none. Exported for the
 * comparison, which reads the saved data sets with it.
 */
export async function readIntlDataset(zip: ZipLike, filings: IntlFiling[], refs: IntlRefs, shares: { standardPct: number; smallPct: number }, dataset: string, opts: { belowLine?: Set<string>; timeUp?: () => boolean } = {}): Promise<{ rows: IntlHistoryRow[]; counts: Record<string, number>; refReports: string[]; skipped: string | null; notes: string[] }> {
  const due = (n: number) => { if (opts.timeUp && n % 10_000 === 1 && opts.timeUp()) throw new IntlTimeUp(dataset); };
  const counts: Record<string, number> = { filings: filings.length };
  const later = (a: IntlFiling, b: IntlFiling) => a.report_date > b.report_date || (a.report_date === b.report_date && (a.filing_date ?? '') > (b.filing_date ?? ''));
  // the reference reports: the latest of each reference fund in the data set
  const refFiling = new Map<string, { role: IntlRefRole; ticker: string; f: IntlFiling }>();
  const refReports: string[] = []; const missing: string[] = []; const smallMissing: string[] = []; const smallHere: string[] = [];
  for (const role of ROLES) for (const r of refs[role]) {
    let best: IntlFiling | null = null;
    for (const f of filings) if (f.series_id === r.series_id && (!best || later(f, best))) best = f;
    if (best) { refFiling.set(best.accession, { role, ticker: r.ticker, f: best }); refReports.push(`${r.ticker} ${best.report_date}`); if (role === 'small') smallHere.push(r.ticker); }
    else if (role !== 'small') missing.push(r.ticker);
    else smallMissing.push(r.ticker);
  }
  const notes = smallMissing.length ? [`${smallMissing.join(' and ')} filed no report in this data set, so ${smallHere.length ? `the small-company part of its size scale rests on ${smallHere.join(' and ')} alone` : 'its size scale has no small-company part'}`] : [];
  const has = (role: IntlRefRole) => [...refFiling.values()].some((x) => x.role === role);
  if (!has('standard') || !has('value') || !has('growth')) {
    const none = ROLES.filter((r) => r !== 'small' && !has(r)).map((r) => refs[r].map((x) => x.ticker).join(', ') || `(no ${r} reference fund in the universe)`);
    return { rows: [], counts, refReports, notes, skipped: `no report of the reference index fund ${none.join(' or ')} in this data set${missing.length ? ` (${missing.join(', ')} filed none in it)` : ''}, so no report of it is read on the reference scale` };
  }
  const filingIndex = new Map(filings.map((f, i) => [f.accession, i]));
  // 1. the holdings: each fund's foreign stocks; the reference reports' stocks; and each report's stocks and bonds by
  // U.S. and foreign issuers, as the profile adds them up for its international candidates
  const foreign: Array<IntlForeignHolding & { filing: number }> = [];
  const refH: Array<IntlRefHolding & { role: IntlRefRole }> = [];
  const mix = new Map<number, { eq: number; us: number; fgn: number }>();
  const indexOf = new Map<string, { k: 'f' | 'r'; i: number }>();
  let rowsRead = 0;
  for await (const row of tsvRowsOf(zip.stream('FUND_REPORTED_HOLDING.tsv'))) {
    rowsRead += 1;
    due(rowsRead);
    const acc = row.ACCESSION_NUMBER ? row.ACCESSION_NUMBER.trim() : '';
    const filing = filingIndex.get(acc);
    if (filing === undefined) continue;
    const cat = str(row.ASSET_CAT);
    const stock = cat === 'EC' || cat === 'EP';
    if (!stock && !(cat && DEBT_CATS.has(cat))) continue;
    const v = num(row.CURRENCY_VALUE);
    if (v === null || !(v > 0)) continue;
    const hid = str(row.HOLDING_ID);
    const ref = stock ? refFiling.get(acc) : undefined;
    if (ref) { if (hid) indexOf.set(`r|${hid}`, { k: 'r', i: refH.length }); refH.push({ series: ref.f.series_id, isin: null, v, role: ref.role }); }
    // a holding in a registered fund is not a stock or a bond of the report (the profile's "fof")
    if (str(row.ISSUER_TYPE) === 'RF') continue;
    // no country counts as U.S., as the profile reads it
    const country = str(row.INVESTMENT_COUNTRY) ?? 'US';
    let m = mix.get(filing); if (!m) { m = { eq: 0, us: 0, fgn: 0 }; mix.set(filing, m); }
    if (stock) m.eq += v;
    if (country === 'US') { m.us += v; continue; }
    m.fgn += v;
    if (!stock) continue;
    if (hid) indexOf.set(`f|${hid}`, { k: 'f', i: foreign.length });
    foreign.push({ filing, v, isin: null });
  }
  counts.holding_rows = rowsRead;
  counts.foreign_stock_holdings = foreign.length;
  counts.reference_holdings = refH.length;
  // 2. each holding's ISIN: the first one filed for it
  let idRows = 0;
  for await (const row of tsvRowsOf(zip.stream('IDENTIFIERS.tsv'))) {
    idRows += 1;
    due(idRows);
    const hid = str(row.HOLDING_ID);
    if (!hid) continue;
    const isin = str(row.IDENTIFIER_ISIN);
    if (!isin) continue;
    const f = indexOf.get(`f|${hid}`); if (f && foreign[f.i]!.isin === null) foreign[f.i]!.isin = isin;
    const r = indexOf.get(`r|${hid}`); if (r && refH[r.i]!.isin === null) refH[r.i]!.isin = isin;
  }
  indexOf.clear();
  // 3. the scale of this quarter's reference reports, and each report's reading on it
  const sets = { standard: [] as string[], small: [] as string[], value: [] as string[], growth: [] as string[] };
  for (const x of refFiling.values()) if (!sets[x.role].includes(x.f.series_id)) sets[x.role].push(x.f.series_id);
  const scale = intlReferenceScale(refH, sets, shares);
  refH.length = 0;
  if (!scale) return { rows: [], counts, refReports, notes, skipped: 'the reference index funds\' reports in this data set hold no stock with an ISIN of the reference form, so no report of it is read on the reference scale' };
  const candidate = (i: number) => { const m = mix.get(i); return !!m && m.eq > 0 && m.us + m.fgn > 0 && (100 * m.fgn) / (m.us + m.fgn) >= CANDIDATE_MIN_FOREIGN_PCT; };
  const byFiling = new Map<number, IntlForeignHolding[]>();
  const below = new Set<number>();
  for (const h of foreign) { if (!candidate(h.filing)) { below.add(h.filing); continue; } let l = byFiling.get(h.filing); if (!l) { l = []; byFiling.set(h.filing, l); } l.push({ v: h.v, isin: h.isin }); }
  counts.below_line = below.size;
  if (opts.belowLine) for (const i of below) { const f = filings[i]!; opts.belowLine.add(`${f.series_id}|${f.report_date}`); }
  foreign.length = 0; mix.clear();
  // 4. one row per fund and report date; where a report was filed twice the later filing stands (as the U.S. history
  // job)
  const best = new Map<string, IntlHistoryRow>();
  for (const [i, hs] of byFiling) {
    const f = filings[i]!;
    const r = intlReadingOf(hs, scale);
    if (!r) continue;
    const key = `${f.series_id}|${f.report_date}`;
    const cur = best.get(key);
    if (cur && (cur.filing_date ?? '') >= (f.filing_date ?? '')) continue;
    best.set(key, { series_id: f.series_id, as_of: f.report_date, accession: f.accession, dataset, filing_date: f.filing_date, ...r });
  }
  const rows = [...best.values()];
  counts.reports = rows.length;
  return { rows, counts, refReports, skipped: null, notes };
}

/**
 * One data set read and written to fund_intl_style_history (the job's step for each data set). Its counts carry not_read
 * 1 when the data set was not read on the reference scale.
 */
export async function loadIntlStyleHistory(ctx: JobContext, zip: Pick<RemoteZip, 'stream'>, ds: DatasetZip, timeUp?: () => boolean): Promise<Record<string, number>> {
  const filings = await query<IntlFiling>(
    `SELECT accession, series_id, report_date::text AS report_date, filing_date::text AS filing_date FROM nport_filings WHERE dataset = $1 AND series_id IS NOT NULL AND report_date IS NOT NULL`, [ds.label], ctx.db);
  if (!filings.length) { ctx.log(`${ds.label}: no filings on file for this data set (the nport job loads them); skipped`); return { filings: 0 }; }
  const p = ctx.settings.peers;
  const tickers = p.intlReferenceFunds;
  const ser = await query<{ ticker: string; series_id: string }>(INTL_REFERENCE_SERIES_SQL, [[...tickers.standard, ...tickers.small, ...tickers.value, ...tickers.growth]], ctx.db);
  const of = (ts: string[]) => ts.flatMap((t) => { const s = ser.find((r) => r.ticker === t); return s ? [{ ticker: t, series_id: s.series_id }] : []; });
  const refs: IntlRefs = { standard: of(tickers.standard), small: of(tickers.small), value: of(tickers.value), growth: of(tickers.growth) };
  const outside = [...tickers.standard, ...tickers.small, ...tickers.value, ...tickers.growth].filter((t) => !ser.some((r) => r.ticker === t));
  let lastLog = Date.now();
  const stream = (name: string) => zip.stream(name, (got, total) => { if (Date.now() - lastLog > 20_000) { ctx.log(`${ds.label} ${name}: ${(got / 1048576).toFixed(0)} of ${(total / 1048576).toFixed(0)} MB compressed`); lastLog = Date.now(); } });
  const r = await readIntlDataset({ stream }, filings, refs, { standardPct: p.intlStandardSharePct, smallPct: p.intlSmallSharePct }, ds.label, timeUp ? { timeUp } : {});
  ctx.log(`${ds.label}: reference reports ${r.refReports.join(', ') || 'none'}`);
  for (const n of r.notes) ctx.log(`${ds.label}: ${n}`);
  if (r.skipped) {
    ctx.log(`${ds.label}: ${r.skipped}${outside.length ? ` (not in the universe, no share class with that ticker: ${outside.join(', ')})` : ''}; nothing written, and the data set is not marked as read (the next run reads it again)`);
    return { ...r.counts, reports: 0, not_read: 1 };
  }
  const written = await bulkInsert('fund_intl_style_history',
    { series_id: 'text', as_of: 'date', accession: 'text', dataset: 'text', filing_date: 'date', size_percentile: 'numeric', size_coverage_pct: 'numeric', style_tilt: 'numeric', style_coverage_pct: 'numeric', foreign_equity_value: 'numeric' },
    r.rows as unknown as Array<Record<string, unknown>>,
    // a row is replaced only by a filing as late or later, whatever order the data sets are read in
    "(series_id, as_of) DO UPDATE SET accession = EXCLUDED.accession, dataset = EXCLUDED.dataset, filing_date = EXCLUDED.filing_date, size_percentile = EXCLUDED.size_percentile, size_coverage_pct = EXCLUDED.size_coverage_pct, style_tilt = EXCLUDED.style_tilt, style_coverage_pct = EXCLUDED.style_coverage_pct, foreign_equity_value = EXCLUDED.foreign_equity_value, computed_at = now() WHERE COALESCE(EXCLUDED.filing_date, '-infinity'::date) >= COALESCE(fund_intl_style_history.filing_date, '-infinity'::date)",
    ctx.db, 2000);
  return { ...r.counts, reports: written };
}

export const INTL_STYLE_DONE = 'INTL_STYLE_DONE';
/** What a run of the job adds up as it goes: its counts and what it could not read. */
export interface IntlRun { totals: Record<string, number>; problems: string[]; force: boolean; timeUp: () => boolean }

/**
 * One data set of the job: read and recorded unless it already is; what cannot be read is added to the run's problems.
 * `left` names the data sets after it. Returns 'time' when the job's own time limit was reached while reading it.
 * Shared with the job that reads both histories from one download.
 */
export async function intlHistoryStep(ctx: JobContext, run: IntlRun, ds: DatasetZip, zipOf: () => Promise<RemoteZip>, left: string): Promise<'read' | 'time'> {
  const { totals, problems } = run;
  try {
    const zip = await zipOf();
    const current = await ctx.raw.isCurrent(SOURCE, `${ds.url}#${INTL_STYLE_DONE}`, zip.head?.etag ?? null, zip.head?.lastModified ?? null);
    if (current && !run.force) { ctx.log(`${ds.label}: international size and style already recorded (unchanged since ${current.downloaded_at}); skipping`); totals.skipped! += 1; return 'read'; }
    ctx.log(`${ds.label}: reading foreign stock holdings for international size and style`);
    const c = await loadIntlStyleHistory(ctx, zip, ds, run.timeUp);
    ctx.log(`${ds.label}: ${JSON.stringify(c)}`);
    // the mark only for a data set read on the reference scale
    if (c.filings && !c.not_read) await ctx.raw.save(SOURCE, `${ds.url}#${INTL_STYLE_DONE}`, Buffer.from(JSON.stringify({ done: new Date().toISOString(), counts: c })), { etag: zip.head?.etag ?? null, lastModified: zip.head?.lastModified ?? null });
    for (const [k, v] of Object.entries(c)) totals[k] = (totals[k] ?? 0) + v;
    totals.quarters! += 1;
    if (!c.filings) problems.push(`${ds.label} has no filings on file (the nport job loads them)`);
    else if (c.not_read) problems.push(`${ds.label} was not read on the reference index funds' scale (its log says why)`);
  } catch (e) {
    if (e instanceof IntlTimeUp) {
      ctx.log(`${ds.label}: STOPPED at the job's own time limit of ${INTL_HISTORY_LIMIT_MIN} minutes; nothing written for it, and it is not marked as read${left ? `; not reached: ${left}` : ''}`);
      problems.push(`the job stopped at its own time limit of ${INTL_HISTORY_LIMIT_MIN} minutes while reading ${ds.label}${left ? `; not reached before that limit: ${left}` : ''}`);
      totals.stopped = 1;
      return 'time';
    }
    ctx.log(`${ds.label}: FAILED, ${firstLine(e)}; it is not marked as read (a later run that asks for it reads it again)`);
    problems.push(`${ds.label} could not be read (${firstLine(e)})`);
    totals.failed = (totals.failed ?? 0) + 1;
  }
  return 'read';
}

/** The job's time limit reached before a data set was begun: said in the log and the run's problems. */
export function intlTimeUpBefore(ctx: JobContext, run: IntlRun, left: string): void {
  ctx.log(`STOPPED at the job's own time limit of ${INTL_HISTORY_LIMIT_MIN} minutes; not reached: ${left}`);
  run.problems.push(`the job reached its own time limit of ${INTL_HISTORY_LIMIT_MIN} minutes; not reached before that limit: ${left}`);
  run.totals.stopped = 1;
}

/**
 * The job's last line and counts: how much history is on file. The count is only the log's line: when it cannot be
 * read, a warning, and the run is not made partial for it (every data set read is written and marked).
 */
export async function intlHistoryCover(ctx: JobContext, totals: Record<string, number>): Promise<void> {
  try {
    const cover = (await query<{ funds: string; reports: string }>(`SELECT COUNT(DISTINCT series_id) AS funds, COUNT(*) AS reports FROM fund_intl_style_history WHERE size_percentile IS NOT NULL`, [], ctx.db))[0]!;
    ctx.log(`international size and style history: ${cover.reports} reports for ${cover.funds} funds`);
    totals.history_funds = Number(cover.funds); totals.history_reports = Number(cover.reports);
  } catch (e) {
    ctx.log(`WARNING: the international history's count could not be read (${firstLine(e)})`);
  }
}

/** Pure: the run's message when part of it was not read, naming each part; null when all of it was. */
export function intlPartialOf(run: IntlRun): string | null {
  return run.problems.length ? `Part of the international history was not read: ${run.problems.join('; ')}. ${PARTIAL_CLOSING}` : null;
}
/** The run's result: partial, naming what was not read, when there was any. */
export function intlResult(run: IntlRun): Record<string, number> {
  const partial = intlPartialOf(run);
  return partial ? withPartial(run.totals, partial) : run.totals;
}

const PARTIAL_CLOSING = 'A data set named here is not marked as read, so a later run that asks for it reads it again: the quarterly run asks for the two newest; for an older one, start the job by hand. A data set already read is skipped.';

/** The job's run. */
export async function runIntlStyleHistory(ctx: JobContext, params: JobParams, now: () => number = Date.now): Promise<Record<string, number>> {
  const started = now();
  const timeUp = () => now() - started >= INTL_HISTORY_LIMIT_MIN * 60_000;
  const run: IntlRun = { totals: { quarters: 0, skipped: 0 }, problems: [], force: flag(params, 'force', false), timeUp };
  const { problems } = run;
  let all: DatasetZip[] = [];
  try {
    all = await listDatasetZips(ctx.sec, SEC_PAGES.nport, /^\d{4}q[1-4]_nport$/i);
  } catch (e) {
    ctx.log(`FAILED: the SEC's list of quarterly Form N-PORT data sets could not be read (${firstLine(e)}); no data set read`);
    problems.push(`the SEC's list of quarterly Form N-PORT data sets could not be read (${firstLine(e)})`);
  }
  const wanted = listParam(params, 'quarters');
  const selected = wanted.length ? all.filter((z) => labelMatches(z, wanted)) : all.slice(0, intParam(params, 'latest', DEFAULT_QUARTERS));
  // oldest first (the page lists them newest first): a report filed again in a later quarter's data set is then written
  // last; whatever the order, the table keeps the row of the later filing
  const order = [...selected].reverse();
  for (const [i, ds] of order.entries()) {
    ctx.signal?.throwIfAborted();
    ctx.progress?.(i, order.length, 'files');
    if (timeUp()) { intlTimeUpBefore(ctx, run, order.slice(i).map((d) => d.label).join(', ')); break; }
    const zipOf = async () => { const zip = new RemoteZip(ctx.sec, ds.url); await zip.list(); return zip; };
    if ((await intlHistoryStep(ctx, run, ds, zipOf, order.slice(i + 1).map((d) => d.label).join(', '))) === 'time') break;
  }
  await intlHistoryCover(ctx, run.totals);
  return intlResult(run);
}

export const intlStyleHistoryJob: Job = {
  name: 'intl-style-history',
  description: `International stock funds' size and value-growth tilt on the public reference index funds, report by report, from the SEC's quarterly Form N-PORT data sets (for placing them on about three years of holdings; read only with peers.intlLongerTermPlacement on). The quarterly run starts it as its last step (latest=2); the earlier quarters are read once by hand (latest=13). What it cannot read ends the run "partial", naming each data set. Params: quarters=2026q3,2026q2 | latest=N (default ${DEFAULT_QUARTERS}), force=true`,
  run: (ctx: JobContext, params: JobParams) => runIntlStyleHistory(ctx, params),
};
