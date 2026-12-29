// Tailored shareholder reports (iXBRL inside Form N-CSR filings): the broad-based index and any additional (narrower)
// index each fund reports against, plus key statistics and whether material changes were noted. The XBRL instance file
// (*_htm.xml) that EDGAR extracts from the filing is parsed, not the HTML.
import { bulkInsert, query } from '../db/pool.js';
import { FILE_MARK, NEWEST_FIRST, namesToFollow, narrowIndexOf, trackedIndexOf, type IndexName } from '../funds/index-names.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam } from '../jobs/types.js';
import { withinTime } from '../jobs/time-limit.js';
import { forEachTogether } from './together.js';

const SOURCE = 'sec-ncsr-tsr';
/** Fund companies read at the same time. Each company's own reports are read one after the other, newest first. */
export const COMPANIES_TOGETHER = 6;

/**
 * An amount of money in a name: a dollar sign with digits right after it, in brackets or not. Written so that both
 * JavaScript and PostgreSQL read it.
 */
const AMOUNT = '\\(?\\$[0-9][0-9,]*(\\.[0-9]+)?\\)?';
const AMOUNT_AT_END = `\\s*${AMOUNT}$`;
const AMOUNT_AT_START = `^${AMOUNT}\\s+`;

/**
 * Pure: an index name without the amount some reports put with it. The name comes from the line of the report's growth
 * chart, and some filers write the chart's end value there: "Russell 2000 Index ($27,269)", "$40,742 S&P 500 Index". A
 * dollar sign that belongs to the name has no digits right after it ("Markit iBoxx $ Liquid High Yield Index") or does
 * not stand at an end ("Bloomberg Global Aggregate ex-USD >$1B: Corporate Bond Index"), and stays.
 */
export function withoutAmount(name: string): string {
  return name.replace(new RegExp(AMOUNT_AT_END), '').replace(new RegExp(AMOUNT_AT_START), '').trim();
}
/** The number of a footnote right after the last word of a name ("Made-up 500 Index2"), read by JavaScript and PostgreSQL alike. */
const FOOTNOTE = '([a-z ](index|benchmark|average|net))[0-9]$';
export const withoutFootnote = (name: string): string => name.replace(new RegExp(FOOTNOTE, 'i'), '$1');
/** SQL: whether a stored name has such an amount. */
export const hasAmountSql = (column: string): string => `(${column} ~ '${AMOUNT_AT_END}' OR ${column} ~ '${AMOUNT_AT_START}')`;
/** SQL: the stored name without it. */
export const withoutAmountSql = (column: string): string => `btrim(regexp_replace(regexp_replace(${column}, '${AMOUNT_AT_END}', ''), '${AMOUNT_AT_START}', ''))`;

export interface XbrlContext { id: string; dims: Record<string, string>; start: string | null; end: string | null; instant: string | null }
export interface XbrlFact { name: string; contextRef: string; value: string; order: number }

export function decodeEntities(s: string): string {
  // some filers code the ampersand twice or more ("S&amp;amp;P 500")
  return s
    .replace(/&(amp;)+/g, '&amp;')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/®|™/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Pure: contexts and facts of an XBRL instance, facts in document order. Exported for tests. */
export function parseInstance(xml: string): { contexts: Map<string, XbrlContext>; facts: XbrlFact[] } {
  const contexts = new Map<string, XbrlContext>();
  const ctxRe = /<(?:xbrli:)?context\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/g;
  let m: RegExpExecArray | null;
  while ((m = ctxRe.exec(xml))) {
    const body = m[2]!;
    const dims: Record<string, string> = {};
    const dimRe = /<xbrldi:explicitMember\s+dimension="([^"]+)"[^>]*>([^<]+)</g;
    let d: RegExpExecArray | null;
    while ((d = dimRe.exec(body))) dims[d[1]!] = d[2]!.trim();
    const pick = (tag: string) => { const r = new RegExp(`<(?:xbrli:)?${tag}>([^<]+)<`).exec(body); return r ? r[1]!.trim() : null; };
    contexts.set(m[1]!, { id: m[1]!, dims, start: pick('startDate'), end: pick('endDate'), instant: pick('instant') });
  }
  const facts: XbrlFact[] = [];
  const factRe = /<((?:oef|dei|us-gaap):[A-Za-z0-9]+)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g;
  let order = 0;
  while ((m = factRe.exec(xml))) {
    const attrs = m[2]!;
    const cr = /contextRef="([^"]+)"/.exec(attrs);
    if (!cr) continue;
    if (/xsi:nil="true"/.test(attrs)) continue;
    const raw = m[4] ?? '';
    facts.push({ name: m[1]!, contextRef: cr[1]!, value: raw, order: order++ });
  }
  return { contexts, facts };
}

export function classIdOf(member: string | undefined): string | null {
  if (!member) return null;
  const r = /(C\d{9})/.exec(member);
  return r ? r[1]! : null;
}

export interface TsrClass {
  classId: string;
  fundName: string | null;
  className: string | null;
  ticker: string | null;
  expenseRatio: number | null;
  netAssets: number | null;
  holdingsCount: number | null;
  turnover: number | null;
  advisoryFees: number | null;
  /** The last day of the period the report is about. */
  periodEnd: string | null;
  materialChanges: boolean;
  materialChangeText: string | null;
  broadIndexes: string[];
  additionalIndexes: string[];
}

/** Pure: reduce an instance to per-class facts and index names. Exported for tests. */
export function extractTsr(xml: string): TsrClass[] {
  const { contexts, facts } = parseInstance(xml);
  const classes = new Map<string, TsrClass>();
  const get = (cid: string): TsrClass => {
    let c = classes.get(cid);
    if (!c) {
      c = { classId: cid, fundName: null, className: null, ticker: null, expenseRatio: null, netAssets: null, holdingsCount: null, turnover: null, advisoryFees: null, periodEnd: null, materialChanges: false, materialChangeText: null, broadIndexes: [], additionalIndexes: [] };
      classes.set(cid, c);
    }
    return c;
  };
  const numv = (s: string) => { const n = Number(s.trim()); return Number.isFinite(n) ? n : null; };
  let current: string | null = null;
  // the expense ratio and the net assets are of the report's own period; the points of the growth chart have older dates
  const ends = new Map<string, { sure: string | null; latest: string | null }>();
  const later = (a: string | null, b: string | null): string | null => (a !== null && (b === null || a > b) ? a : b);
  for (const f of facts) {
    const ctx = contexts.get(f.contextRef);
    if (!ctx) continue;
    const cid = classIdOf(ctx.dims['oef:ClassAxis']);
    const broad = ctx.dims['oef:BroadBasedIndexAxis'];
    const addl = ctx.dims['oef:AdditionalIndexAxis'];
    if (cid) {
      current = cid;
      const c = get(cid);
      const have = ends.get(cid) ?? { sure: null, latest: null };
      ends.set(cid, { sure: f.name === 'oef:ExpenseRatioPct' || f.name === 'us-gaap:AssetsNet' ? later(ctx.end ?? ctx.instant, have.sure) : have.sure, latest: later(ctx.end, have.latest) });
      if (ctx.dims['oef:SalesLoadAxis'] || ctx.dims['oef:LargestHoldingAxis'] || ctx.dims['oef:IndustrySectorAxis'] || ctx.dims['us-gaap:InvestmentTypeAxis'] || ctx.dims['oef:CreditQualityAxis'] || ctx.dims['oef:GeographicRegionAxis']) continue;
      switch (f.name) {
        case 'oef:FundName': c.fundName = decodeEntities(f.value); break;
        case 'oef:ClassName': c.className = decodeEntities(f.value); break;
        case 'dei:TradingSymbol': c.ticker = decodeEntities(f.value).toUpperCase() || null; break;
        case 'oef:ExpenseRatioPct': c.expenseRatio = numv(f.value); break;
        case 'us-gaap:AssetsNet': c.netAssets = numv(f.value); break;
        case 'oef:HoldingsCount': c.holdingsCount = numv(f.value); break;
        case 'us-gaap:InvestmentCompanyPortfolioTurnover': c.turnover = numv(f.value); break;
        case 'oef:AdvisoryFeesPaidAmt': c.advisoryFees = numv(f.value); break;
        case 'oef:MaterialFundChngTextBlock': c.materialChanges = true; c.materialChangeText = decodeEntities(f.value.replace(/<[^>]+>/g, ' ')).slice(0, 2000); break;
        default: break;
      }
      continue;
    }
    if ((broad || addl) && f.name === 'oef:LineGraphAndTableMeasureName' && current) {
      // a few filers wrap the index name in styled spans; keep the text only tags may be escaped as entities inside the
      // fact value; strip them again after decoding
      const name = withoutFootnote(withoutAmount(decodeEntities(f.value.replace(/<[^>]+>/g, ' ')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));
      const c = get(current);
      const list = broad ? c.broadIndexes : c.additionalIndexes;
      if (name && !list.includes(name)) list.push(name);
    }
  }
  // some families tag the fund's own line of the table as an index
  for (const c of classes.values()) {
    const end = ends.get(c.classId);
    c.periodEnd = end?.sure ?? end?.latest ?? null;
    const own = new Set([c.fundName, c.className].filter((x): x is string => !!x).map((x) => x.toLowerCase()));
    c.broadIndexes = c.broadIndexes.filter((n) => !own.has(n.toLowerCase()));
    c.additionalIndexes = c.additionalIndexes.filter((n) => !own.has(n.toLowerCase()));
  }
  return [...classes.values()];
}

interface Submissions { cik: string; filings: { recent: { accessionNumber: string[]; form: string[]; filingDate: string[]; primaryDocument: string[] }; files?: Array<{ name: string }> } }

async function latestNcsrFilings(ctx: JobContext, cik: string, max: number): Promise<Array<{ accession: string; filed: string }>> {
  const url = `https://data.sec.gov/submissions/CIK${cik.padStart(10, '0')}.json`;
  const subs = await ctx.sec.getJson<Submissions>(url);
  await ctx.raw.save(SOURCE, url, Buffer.from(JSON.stringify(subs)));
  const r = subs.filings.recent;
  const all: Array<{ accession: string; filed: string; corrected: boolean }> = [];
  for (let i = 0; i < r.form.length; i++) {
    if (r.form[i] === 'N-CSR' || r.form[i] === 'N-CSR/A') all.push({ accession: r.accessionNumber[i]!, filed: r.filingDate[i]!, corrected: r.form[i] === 'N-CSR/A' });
  }
  all.sort((a, b) => b.filed.localeCompare(a.filed));
  // `max` reports, and the corrected ones among them besides
  let reports = 0;
  return all.filter((f) => reports < max && (f.corrected || ++reports <= max));
}

/** A yearly report is filed about 70 days after its period ends; a period that ended longer ago than this was read wrong. */
const REPORT_AFTER_DAYS = 200;
const tooEarly = (periodEnd: string, filed: string): boolean => (Date.parse(filed) - Date.parse(periodEnd)) / 86_400_000 > REPORT_AFTER_DAYS;

async function loadFiling(ctx: JobContext, cik: string, accession: string, filed: string): Promise<{ classes: number; indexes: number; found: Set<string> }> {
  const folder = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, '')}`;
  const idx = await ctx.sec.getJson<{ directory: { item: Array<{ name: string; size: string }> } }>(`${folder}/index.json`);
  const inst = idx.directory.item.find((i) => /_htm\.xml$/i.test(i.name));
  const found = new Set<string>();
  if (!inst) return { classes: 0, indexes: 0, found };
  const url = `${folder}/${inst.name}`;
  const xml = await ctx.sec.getBuffer(url);
  await ctx.raw.save(SOURCE, url, xml);
  const classes = withinTime(() => extractTsr(xml.toString('utf8')));
  const classIds = classes.map((c) => c.classId);
  const seriesOf = new Map((await query<{ class_id: string; series_id: string }>('SELECT class_id, series_id FROM share_classes WHERE class_id = ANY($1)', [classIds], ctx.db)).map((r) => [r.class_id, r.series_id]));
  const factRows: Record<string, unknown>[] = [];
  const indexRows = new Map<string, Record<string, unknown>>();
  for (const c of classes) {
    const sid = seriesOf.get(c.classId);
    if (!sid) continue;
    found.add(c.classId);
    const pe = c.periodEnd !== null && tooEarly(c.periodEnd, filed) ? null : c.periodEnd;
    const push = (tag: string, value: unknown) => { if (value !== null && value !== undefined && value !== '') factRows.push({ series_id: sid, class_id: c.classId, accession, period_end: pe, tag, value: String(value) }); };
    push('fund_name', c.fundName); push('class_name', c.className); push('ticker', c.ticker); push('expense_ratio', c.expenseRatio); push('net_assets', c.netAssets);
    push('holdings_count', c.holdingsCount); push('turnover', c.turnover); push('advisory_fees_paid', c.advisoryFees); push('material_changes', c.materialChanges ? 'Y' : 'N');
    if (c.materialChangeText) push('material_change_text', c.materialChangeText);
    for (const n of c.broadIndexes) indexRows.set(`${sid}|broad|${n}`, { series_id: sid, class_id: c.classId, accession, period_end: pe, index_kind: 'broad', index_name: n, source: 'ncsr-tsr', filed });
    for (const n of c.additionalIndexes) indexRows.set(`${sid}|additional|${n}`, { series_id: sid, class_id: c.classId, accession, period_end: pe, index_kind: 'additional', index_name: n, source: 'ncsr-tsr', filed });
  }
  const dedupFacts = new Map<string, Record<string, unknown>>();
  for (const r of factRows) dedupFacts.set(`${r.series_id}|${r.class_id}|${r.tag}`, r);
  await bulkInsert('tsr_facts', { series_id: 'text', class_id: 'text', accession: 'text', period_end: 'date', tag: 'text', value: 'text' }, [...dedupFacts.values()], '(accession, series_id, class_id, tag) DO UPDATE SET value = EXCLUDED.value, period_end = EXCLUDED.period_end', ctx.db);
  const n = await bulkInsert('index_names', { series_id: 'text', class_id: 'text', accession: 'text', period_end: 'date', index_kind: 'text', index_name: 'text', source: 'text', filed: 'date' }, [...indexRows.values()], '(series_id, accession, index_kind, index_name) DO UPDATE SET class_id = EXCLUDED.class_id, period_end = EXCLUDED.period_end, filed = EXCLUDED.filed, loaded_at = now()', ctx.db);
  return { classes: found.size, indexes: n, found };
}

/**
 * Cleans stored names in place. A row whose clean name is already on file, or would come twice, stays as it is: the name
 * is part of the key.
 */
async function cleanNames(ctx: JobContext, clean: string, where: string, params: unknown[] = []): Promise<void> {
  await query(
    `UPDATE index_names i SET index_name = c.clean FROM (
       SELECT DISTINCT ON (series_id, accession, index_kind, clean) * FROM (SELECT series_id, accession, index_kind, index_name, ${clean} AS clean FROM index_names WHERE ${where}) d
       ORDER BY series_id, accession, index_kind, clean, index_name
     ) c WHERE i.series_id = c.series_id AND i.accession = c.accession AND i.index_kind = c.index_kind AND i.index_name = c.index_name
       AND NOT EXISTS (SELECT 1 FROM index_names o WHERE o.series_id = c.series_id AND o.accession = c.accession AND o.index_kind = c.index_kind AND o.index_name = c.clean)`,
    params, ctx.db,
  );
}

/** SQL: whether a stored name has a character written as a number ("Russell 3000&#174; Index"). */
const hasCodeSql = (column: string): string => `${column} ~* '&#(x[0-9a-f]+|[0-9]+);'`;

/** Writes coded characters out, in the stored names and in the names copied onto funds, except those set by hand. */
async function decodeNames(ctx: JobContext): Promise<void> {
  const COPIED = ['broad_index', 'narrow_index', 'index_tracked'];
  const coded = await query<{ name: string }>(
    ['index_names.index_name', ...COPIED.map((c) => `funds.${c}`)].map((c) => { const [table, column] = c.split('.') as [string, string]; return `SELECT ${column} AS name FROM ${table} WHERE ${hasCodeSql(column)}`; }).join(' UNION '), [], ctx.db);
  if (!coded.length) return;
  const pairs = [coded.map((c) => c.name), coded.map((c) => decodeEntities(c.name))];
  await cleanNames(ctx, '(SELECT m.clean FROM unnest($1::text[], $2::text[]) AS m(raw, clean) WHERE m.raw = index_name)', 'index_name = ANY($1::text[])', pairs);
  for (const column of COPIED) {
    await query(`UPDATE funds SET ${column} = NULLIF(m.clean, '') FROM unnest($1::text[], $2::text[]) AS m(raw, clean) WHERE m.raw = funds.${column}${column === 'index_tracked' ? ` AND index_tracked_source IS DISTINCT FROM 'manual'` : ''}`, pairs, ctx.db);
  }
}

/** A share class in a report's table, tagged like an index by some families: "Class K", "Service Class 2", "Premier Class". */
const SHARE_CLASS_NAME = '^((initial|service|investor|premier|institutional|premium|advisor|retail|select|i{1,3}) )*(class|shares?)( [a-z0-9]{1,3})?( shares)?( with(out)? .*)?$';

/**
 * index_names n: not the fund's own name (some families tag the fund's own line as an index), nor one that could not be
 * cleaned.
 */
export const REAL_INDEX_NAME = `n.index_name !~* '${FILE_MARK}' AND n.index_name NOT LIKE '%&amp;%' AND NOT (${hasCodeSql('n.index_name')}) AND n.index_name !~ '<[a-zA-Z/]' AND NOT ${hasAmountSql('n.index_name')} AND NOT EXISTS (SELECT 1 FROM funds own WHERE own.series_id = n.series_id AND lower(own.name) = lower(n.index_name))`;

/** Copy the latest broad and additional index names onto funds. */
export async function refreshFundIndexes(ctx: JobContext): Promise<void> {
  await cleanNames(ctx, `btrim(regexp_replace(regexp_replace(index_name, '<[^>]*>', ' ', 'g'), '\\s+', ' ', 'g'))`, `index_name ~ '<[a-zA-Z/]'`);
  // names loaded with a doubly coded ampersand
  await cleanNames(ctx, `replace(index_name, '&amp;', '&')`, `index_name LIKE '%&amp;%'`);
  // names loaded with other coded characters
  await decodeNames(ctx);
  // names loaded with the amount of the report's chart
  await cleanNames(ctx, withoutAmountSql('index_name'), hasAmountSql('index_name'));
  // names loaded with the number of a footnote
  await cleanNames(ctx, `regexp_replace(index_name, '${FOOTNOTE}', '\\1', 'i')`, `index_name ~* '${FOOTNOTE}'`);
  await query(`DELETE FROM index_names WHERE length(index_name) < 3`, [], ctx.db);
  await query(`DELETE FROM index_names n WHERE index_name ~* '${SHARE_CLASS_NAME}' OR EXISTS (SELECT 1 FROM share_classes own WHERE own.series_id = n.series_id AND lower(own.class_name) = lower(n.index_name) AND own.class_name !~* '\\mindex\\M')`, [], ctx.db);
  // copied from a name that is no index name: the fund's own, a share class, a mark of the file, or one with a coded ampersand
  const wrong = (column: string): string => `(lower(${column}) = lower(name) OR ${column} LIKE '%&amp;%' OR ${column} ~* '${FILE_MARK}' OR ${column} ~* '${SHARE_CLASS_NAME}' OR EXISTS (SELECT 1 FROM share_classes own WHERE own.series_id = funds.series_id AND lower(own.class_name) = lower(${column})))`;
  await query(`UPDATE funds SET broad_index = NULL WHERE ${wrong('broad_index')}`, [], ctx.db);
  await query(`UPDATE funds SET narrow_index = NULL WHERE ${wrong('narrow_index')}`, [], ctx.db);
  await query(`UPDATE funds SET index_tracked = NULL WHERE index_tracked_source IS DISTINCT FROM 'manual' AND ${wrong('index_tracked')}`, [], ctx.db);
  // copied from a name with an amount: the name without it (nothing, when the amount was all of it)
  for (const column of ['broad_index', 'narrow_index', 'index_tracked']) {
    await query(`UPDATE funds SET ${column} = regexp_replace(${column}, '${FOOTNOTE}', '\\1', 'i') WHERE ${column === 'index_tracked' ? `index_tracked_source IS DISTINCT FROM 'manual' AND ` : ''}${column} ~* '${FOOTNOTE}'`, [], ctx.db);
    await query(`UPDATE funds SET ${column} = NULLIF(${withoutAmountSql(column)}, '') WHERE ${column === 'index_tracked' ? `index_tracked_source IS DISTINCT FROM 'manual' AND ` : ''}${hasAmountSql(column)}`, [], ctx.db);
  }
  // names that are not index names (bare member codes, performance measures) are cleared unless set by hand
  await query(`UPDATE funds SET index_tracked = NULL WHERE index_tracked IS NOT NULL AND index_tracked_source IS DISTINCT FROM 'manual' AND (index_tracked !~ '[a-z]' OR length(index_tracked) < 6 OR index_tracked ~* '^based ?on|market price|\\mnav\\M|after tax|before tax|sales charge')`, [], ctx.db);
  await query(
    `UPDATE funds f SET broad_index = x.index_name FROM (
       SELECT DISTINCT ON (series_id) series_id, index_name FROM index_names n WHERE index_kind = 'broad' AND source = 'ncsr-tsr' AND ${REAL_INDEX_NAME} ORDER BY series_id, ${NEWEST_FIRST}
     ) x WHERE x.series_id = f.series_id`,
    [], ctx.db,
  );
  // the narrower index, chosen among all additional ones of the reports
  const additional = await query<IndexName & { series_id: string }>(`SELECT n.series_id, n.index_kind, n.index_name FROM index_names n WHERE n.index_kind = 'additional' AND n.source = 'ncsr-tsr' AND ${REAL_INDEX_NAME} ORDER BY n.series_id, ${NEWEST_FIRST}`, [], ctx.db);
  await setIndex(ctx, 'narrow_index', bySeries(additional, (names) => narrowIndexOf(names)), 'true');
  // index funds: the index they track
  const tracked = await namesToFollow(ctx.db, null, REAL_INDEX_NAME);
  await setIndex(ctx, 'index_tracked', bySeries(tracked, (names) => trackedIndexOf(names, names[0]!.fund)), `f.is_index IS TRUE AND f.index_tracked_source IS DISTINCT FROM 'manual'`);
}

/** One choice for each fund, from rows that come fund by fund. */
function bySeries<T extends { series_id: string }>(rows: T[], choose: (names: T[]) => string | null): Array<{ series_id: string; name: string }> {
  const all = new Map<string, T[]>();
  for (const r of rows) { const have = all.get(r.series_id); if (have) have.push(r); else all.set(r.series_id, [r]); }
  return [...all].flatMap(([series_id, names]) => { const name = choose(names); return name === null ? [] : [{ series_id, name }]; });
}

async function setIndex(ctx: JobContext, column: 'narrow_index' | 'index_tracked', chosen: Array<{ series_id: string; name: string }>, where: string): Promise<void> {
  await query(
    `UPDATE funds f SET ${column} = x.name FROM unnest($1::text[], $2::text[]) AS x(series_id, name) WHERE x.series_id = f.series_id AND ${where}`,
    [chosen.map((c) => c.series_id), chosen.map((c) => c.name)], ctx.db);
}

export const tsrJob: Job = {
  name: 'tsr',
  description: 'Tailored shareholder report facts from N-CSR: broad and additional indexes, key statistics. Params: series=S000... | ciks=... | plan=true (default) | all=true, filingsPerCik=4, limit=N',
  async run(ctx: JobContext, params: JobParams) {
    const perCik = intParam(params, 'filingsPerCik', 4);
    const limit = intParam(params, 'limit', 0);
    type SeriesRow = { series_id: string; cik: string };
    let series: SeriesRow[] = [];
    const wantedSeries = listParam(params, 'series');
    const wantedCiks = listParam(params, 'ciks');
    if (wantedSeries.length) series = await query<SeriesRow>('SELECT series_id, cik FROM funds WHERE series_id = ANY($1) AND cik IS NOT NULL', [wantedSeries], ctx.db);
    else if (wantedCiks.length) series = await query<SeriesRow>('SELECT series_id, cik FROM funds WHERE cik = ANY($1)', [wantedCiks.map((c) => String(Number(c)))], ctx.db);
    else if (flag(params, 'all', false)) series = await query<SeriesRow>('SELECT series_id, cik FROM funds WHERE cik IS NOT NULL ORDER BY series_id', [], ctx.db);
    else series = await query<SeriesRow>('SELECT f.series_id, f.cik FROM funds f WHERE f.cik IS NOT NULL AND f.series_id IN (SELECT series_id FROM plan_funds)', [], ctx.db).catch((): SeriesRow[] => []);
    const allCiks = [...new Set(series.map((s) => s.cik))];
    const ciks = limit > 0 ? allCiks.slice(0, limit) : allCiks;
    const cikOf = new Map(series.map((s) => [s.series_id, s.cik]));
    const classesOf = new Map<string, string[]>();
    for (const c of await query<{ class_id: string; series_id: string }>('SELECT class_id, series_id FROM share_classes WHERE series_id = ANY($1)', [series.map((s) => s.series_id)], ctx.db)) {
      const cik = cikOf.get(c.series_id)!;
      classesOf.set(cik, [...(classesOf.get(cik) ?? []), c.class_id]);
    }
    let filings = 0;
    let classes = 0;
    let indexes = 0;
    // a report filed by two companies together is read by one of them; the other waits and finds it on file
    const beingRead = new Map<string, Promise<void>>();
    await forEachTogether(ciks, COMPANIES_TOGETHER, async (cik, i) => {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, ciks.length, 'fund companies');
      let list: Array<{ accession: string; filed: string }>;
      try {
        list = await latestNcsrFilings(ctx, cik, perCik);
      } catch (e) {
        ctx.log(`CIK ${cik}: submissions unavailable: ${(e as Error).message}`);
        return;
      }
      // newest first, until every share class of the company was found
      const need = new Set(classesOf.get(cik) ?? []);
      for (const f of list) {
        if (!need.size) break;
        ctx.signal?.throwIfAborted();
        while (beingRead.has(f.accession)) await beingRead.get(f.accession);
        let free!: () => void;
        beingRead.set(f.accession, new Promise<void>((r) => { free = r; }));
        try {
          const done = await query<{ class_id: string; again: boolean }>('SELECT class_id, bool_or(COALESCE(period_end < $2::date - $3::int, false)) AS again FROM tsr_facts WHERE accession = $1 GROUP BY class_id', [f.accession, f.filed, REPORT_AFTER_DAYS], ctx.db);
          await query('UPDATE index_names SET filed = $2 WHERE accession = $1 AND filed IS DISTINCT FROM $2', [f.accession, f.filed], ctx.db);
          // a report whose period was read wrong is read again
          if (done.length && !done.some((d) => d.again) && !flag(params, 'force', false)) { filings += 1; for (const d of done) need.delete(d.class_id); continue; }
          try {
            const r = await loadFiling(ctx, cik, f.accession, f.filed);
            filings += 1; classes += r.classes; indexes += r.indexes;
            ctx.log(`CIK ${cik} ${f.accession} (${f.filed}): ${r.classes} classes, ${r.indexes} index names`);
            for (const c of r.found) need.delete(c);
          } catch (e) {
            ctx.log(`CIK ${cik} ${f.accession}: ${(e as Error).message}`);
          }
        } finally {
          beingRead.delete(f.accession);
          free();
        }
      }
    });
    await refreshFundIndexes(ctx);
    return { ciks: ciks.length, filings, classes, index_names: indexes };
  },
};
