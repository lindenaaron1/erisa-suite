import { RemoteZip, tsvRowsOf } from './remote-zip.js';
import { listDatasetZips, labelMatches, SEC_PAGES, type DatasetZip } from './sec-datasets.js';
import { parseTsv, num, str, isoDate } from './tsv.js';
import { bulkInsert, query } from '../db/pool.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam } from '../jobs/types.js';
import { classExpenseFigureSql, expenseRuleOpts, feeTableDoubtfulSql } from './expense-rules.js';
import { applySecTickerRule, GONE_TICKER_SQL, SEC_LIST_NOW_SQL } from './tickers.js';
import { decodeEntities } from './tsr.js';

const SOURCE = 'sec-rr';

export const EXPENSE_TAGS: Record<string, string> = {
  NetExpensesOverAssets: 'net_expense_ratio',
  ExpensesOverAssets: 'gross_expense_ratio',
  DistributionAndService12b1FeesOverAssets: 'fee_12b1',
  ManagementFeesOverAssets: 'management_fee',
  OtherExpensesOverAssets: 'other_expenses',
  AcquiredFundFeesAndExpensesOverAssets: 'acquired_fund_fees',
  FeeWaiverOrReimbursementOverAssets: 'waiver',
  DistributionOrSimilarNon12b1FeesOverAssets: 'other_distribution_fee',
  MaximumSalesChargeImposedOnPurchasesOverOfferingPrice: 'max_front_load',
  MaximumDeferredSalesChargeOverOfferingPrice: 'max_deferred_load',
};

/** Is this numeric fact about the fund's own before-tax figures (not after-tax, not an index)? */
export function isFundOwnMeasure(otherdims: string | undefined): boolean {
  const d = otherdims ?? '';
  if (!d.includes('PerformanceMeasure=')) return true;
  return /PerformanceMeasure=ReturnBeforeTaxes;?/.test(d);
}

/** Pure: classify one num.tsv row. Exported for tests. */
export function classifyNumRow(row: Record<string, string>):
  | { kind: 'expense'; adsh: string; series: string | null; classId: string; field: string; value: number; ddate: string | null; iprx: number }
  | { kind: 'annual'; adsh: string; classId: string; year: number; value: number; iprx: number }
  | null {
  const tag = row.tag ?? '';
  const adsh = row.adsh ?? '';
  const classId = str(row.class);
  const value = num(row.value);
  if (!adsh || !classId || value === null) return null;
  const iprx = num(row.iprx) ?? 0;
  const field = EXPENSE_TAGS[tag];
  if (field) {
    if (!isFundOwnMeasure(row.otherdims)) return null;
    return { kind: 'expense', adsh, series: str(row.series), classId, field, value, ddate: isoDate(row.ddate), iprx };
  }
  if (tag === 'AnnlRtrPct' || tag === 'AnnualReturn') {
    if (!isFundOwnMeasure(row.otherdims)) return null;
    const d = isoDate(row.ddate);
    if (!d) return null;
    return { kind: 'annual', adsh, classId, year: Number(d.slice(0, 4)), value, iprx };
  }
  const m = /^AnnualReturn(\d{4})$/.exec(tag);
  if (m) {
    if (!isFundOwnMeasure(row.otherdims)) return null;
    return { kind: 'annual', adsh, classId, year: Number(m[1]), value, iprx };
  }
  return null;
}

const INCEPTION_TAGS = new Set(['PerfInceptionDate', 'AverageAnnualReturnInceptionDate']);

const NON_INDEX_MEASURES = /^(AfterTaxes|ReturnBeforeTaxes|ReturnAfterTaxes|BeforeTaxes)/i;

/**
 * Pure: the index member named in a PerformanceMeasure dimension, or null when it is the fund itself or an after-tax
 * line.
 */
export function indexMember(otherdims: string | undefined): string | null {
  const m = /PerformanceMeasure=([^;]+)/.exec(otherdims ?? '');
  if (!m) return null;
  const member = m[1]!.trim();
  if (NON_INDEX_MEASURES.test(member)) return null;
  return member;
}

/** Pure: is this a usable index name? Bare member codes and performance measures such as 'Based on NAV' are not. */
export function looksLikeIndexName(name: string | null | undefined): boolean {
  if (!name) return false;
  const s = name.trim();
  if (!/[a-z]/.test(s)) return false;
  if (/^based ?on|market price|\bnav\b|after tax|before tax|return after|return before|sales charge|\bload\b/i.test(s)) return false;
  return s.length >= 6;
}

/** Pure: a readable index name from a label or, failing that, from the camel-case member name. */
export function indexLabel(member: string, label: string | null | undefined): string {
  // the data set codes some characters ("Russell 3000&#174; Index")
  if (label) return decodeEntities(label).replace(/\s*\[Member\]\s*$/i, '').trim();
  return member
    .replace(/Member$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/\bS P\b/g, 'S&P')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseInceptionValue(v: string | undefined): string | null {
  const iso = isoDate(v);
  if (iso) return iso;
  if (!v) return null;
  const t = Date.parse(v.trim());
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

export const WAIVER_END_TAG = 'FeeWaiverOrReimbursementOverAssetsDateOfTermination';

export type TxtFact =
  | { kind: 'inception'; adsh: string; classId: string; date: string; source: 'rr-perf-inception' | 'rr-avg-return-inception' }
  | { kind: 'waiver-end'; adsh: string; series: string | null; classId: string | null; date: string }
  | { kind: 'annual-inception'; adsh: string; classId: string; date: string }
  | { kind: 'strategy'; adsh: string; series: string; text: string };

export const STRATEGY_TAG = 'StrategyNarrativeTextBlock';
export const STRATEGY_TEXT_MAX = 6000;

/**
 * Pure: the text as plain text: the data sets' written line breaks and tabs, any markup and the common character names
 * taken out, whitespace collapsed, cut at 6,000 characters. None when nothing is left.
 */
export function strategyTextOf(v: string | undefined | null): string | null {
  if (v === undefined || v === null) return null;
  const t = v.replace(/\\[nrt]/g, ' ').replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (_m, c: string) => { const n = c[0] === 'x' || c[0] === 'X' ? parseInt(c.slice(1), 16) : Number(c); return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ' '; })
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, STRATEGY_TEXT_MAX) : null;
}

/** A series' strategy text as kept: the filing it comes from and its filing date. */
export interface StrategyText { series_id: string; adsh: string; filed: string | null; text: string }

/**
 * Pure: keep the newest filing's text of each series in `m`: a later filing date wins; a dated filing wins over an
 * undated one; of two filed the same day (or both undated), the first read stays.
 */
export function keepNewestStrategy(m: Map<string, StrategyText>, fact: Extract<TxtFact, { kind: 'strategy' }>, filed: string | null): void {
  const cur = m.get(fact.series);
  const newer = !cur || (filed !== null && (cur.filed === null || filed > cur.filed));
  if (newer) m.set(fact.series, { series_id: fact.series, adsh: fact.adsh, filed, text: fact.text });
}

export const STRATEGY_TEXT_SQL = `INSERT INTO fund_strategy_text (series_id, text, filed, adsh, source)
     SELECT u.s, u.t, u.d, u.a, 'sec-rr' FROM UNNEST($1::text[], $2::text[], $3::date[], $4::text[]) AS u(s, a, d, t)
     WHERE EXISTS (SELECT 1 FROM funds fu WHERE fu.series_id = u.s)
     ON CONFLICT (series_id) DO UPDATE SET text = EXCLUDED.text, filed = EXCLUDED.filed, adsh = EXCLUDED.adsh, source = EXCLUDED.source, loaded_at = now()
     WHERE fund_strategy_text.filed IS NULL OR (EXCLUDED.filed IS NOT NULL AND EXCLUDED.filed >= fund_strategy_text.filed)`;

export const ANNUAL_INCEPTION_TAG = 'AnnualReturnInceptionDate';

/**
 * Pure: classify one txt.tsv row: a class's performance inception date, a waiver's end date, or nothing; with
 * `annualInception` (screening.launchFromPublishedYear on) also the third tag's inception date, kept apart
 * (class_inception_annual). Exported for tests.
 */
export function classifyTxtRow(row: Record<string, string | undefined>, opts: { annualInception?: boolean } = {}): TxtFact | null {
  const adsh = str(row.adsh);
  if (!adsh) return null;
  const tag = row.tag ?? '';
  if (tag === STRATEGY_TAG) {
    const series = str(row.series);
    const text = strategyTextOf(row.value);
    return series && text ? { kind: 'strategy', adsh, series, text } : null;
  }
  if (tag === ANNUAL_INCEPTION_TAG) {
    if (opts.annualInception !== true) return null;
    const cid = str(row.class);
    if (!cid || !isFundOwnMeasure(row.otherdims)) return null;
    const d = parseInceptionValue(row.value);
    return d ? { kind: 'annual-inception', adsh, classId: cid, date: d } : null;
  }
  if (INCEPTION_TAGS.has(tag)) {
    const cid = str(row.class);
    if (!cid || !isFundOwnMeasure(row.otherdims)) return null;
    const d = parseInceptionValue(row.value);
    if (!d) return null;
    return { kind: 'inception', adsh, classId: cid, date: d, source: tag === 'PerfInceptionDate' ? 'rr-perf-inception' : 'rr-avg-return-inception' };
  }
  if (tag === WAIVER_END_TAG) {
    const series = str(row.series);
    const cid = str(row.class);
    if (!series && !cid) return null;
    const d = parseInceptionValue(row.value);
    if (!d) return null;
    return { kind: 'waiver-end', adsh, series, classId: cid, date: d };
  }
  return null;
}

/**
 * The statement that stores the waivers' end dates read from one data set ($1 filings, $2 series, $3 classes, $4 dates,
 * one element per fact). A date given for the class is taken over one given for its whole series; of two for the same,
 * the later.
 */
export const WAIVER_END_SQL = `UPDATE expense_facts e SET waiver_end_date = x.d
     FROM (SELECT DISTINCT ON (e2.adsh, e2.class_id) e2.adsh, e2.class_id, u.d
           FROM expense_facts e2 JOIN UNNEST($1::text[], $2::text[], $3::text[], $4::date[]) AS u(a, s, c, d)
             ON u.a = e2.adsh AND (u.c = e2.class_id OR (u.c IS NULL AND u.s = e2.series_id))
           ORDER BY e2.adsh, e2.class_id, (u.c IS NULL), u.d DESC) x
     WHERE e.adsh = x.adsh AND e.class_id = x.class_id AND e.waiver_end_date IS DISTINCT FROM x.d`;

export async function storeStrategyTexts(ctx: JobContext, texts: readonly StrategyText[]): Promise<number> {
  if (!texts.length) return 0;
  for (let i = 0; i < texts.length; i += 2000) {
    const c = texts.slice(i, i + 2000);
    await query(STRATEGY_TEXT_SQL, [c.map((x) => x.series_id), c.map((x) => x.adsh), c.map((x) => x.filed), c.map((x) => x.text)], ctx.db);
  }
  return texts.length;
}

export async function loadStrategyTexts(ctx: JobContext, zip: Pick<RemoteZip, 'read' | 'stream'>): Promise<{ txt_rows: number; strategy_texts: number }> {
  const filedByAdsh = new Map(parseTsv(await zip.read('sub.tsv')).map((r) => [r.adsh ?? '', isoDate(r.filed)]));
  const strategies = new Map<string, StrategyText>();
  let txtRows = 0;
  for await (const row of tsvRowsOf(zip.stream('txt.tsv'))) {
    txtRows += 1;
    if (row.tag !== STRATEGY_TAG) continue;
    const t = classifyTxtRow(row);
    if (t?.kind === 'strategy') keepNewestStrategy(strategies, t, filedByAdsh.get(t.adsh) ?? null);
  }
  return { txt_rows: txtRows, strategy_texts: await storeStrategyTexts(ctx, [...strategies.values()]) };
}

async function loadDataset(ctx: JobContext, ds: DatasetZip): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const zip = new RemoteZip(ctx.sec, ds.url);
  await zip.list();
  const readAndSave = async (name: string): Promise<Buffer> => {
    const buf = await zip.read(name);
    await ctx.raw.save(SOURCE, `${ds.url}#${name}`, buf, { etag: zip.head?.etag, lastModified: zip.head?.lastModified });
    return buf;
  };

  const subs = parseTsv(await readAndSave('sub.tsv'));
  const subRows = subs.map((r) => ({
    adsh: r.adsh,
    cik: r.cik ? String(Number(r.cik)) : null,
    registrant: str(r.name),
    form: str(r.form),
    filed: isoDate(r.filed),
    effective: isoDate(r.effdate),
    prospectus_date: isoDate(r.pdate),
    period: isoDate(r.pdate) ?? isoDate(r.filed),
    taxonomy: null as string | null,
    dataset: ds.label,
  }));
  counts.rr_submissions = await bulkInsert(
    'rr_submissions',
    { adsh: 'text', cik: 'text', registrant: 'text', form: 'text', filed: 'date', effective: 'date', prospectus_date: 'date', period: 'date', taxonomy: 'text', dataset: 'text' },
    subRows,
    '(adsh) DO UPDATE SET filed = EXCLUDED.filed, effective = EXCLUDED.effective, prospectus_date = EXCLUDED.prospectus_date, dataset = EXCLUDED.dataset',
    ctx.db,
  );

  // series/class names and tickers
  const scn = parseTsv(await readAndSave('scn.tsv'));
  const scnRows = new Map<string, Record<string, unknown>>();
  const fundRows = new Map<string, Record<string, unknown>>();
  const classRows = new Map<string, Record<string, unknown>>();
  const cikByAdsh = new Map(subRows.map((s) => [s.adsh, s.cik]));
  for (const r of scn) {
    const sid = str(r.seriesid);
    const cid = str(r.classid);
    if (sid) fundRows.set(sid, { series_id: sid, cik: cikByAdsh.get(r.adsh!) ?? null, name: str(r.seriesname) });
    if (sid && cid) {
      scnRows.set(`${r.adsh}|${cid}`, { adsh: r.adsh, series_id: sid, series_name: str(r.seriesname), class_id: cid, class_name: str(r.classname), ticker: str(r.ticker) });
      classRows.set(cid, { class_id: cid, series_id: sid, class_name: str(r.classname), ticker: str(r.ticker)?.toUpperCase() ?? null });
    }
  }
  counts.rr_series_classes = await bulkInsert(
    'rr_series_classes',
    { adsh: 'text', series_id: 'text', series_name: 'text', class_id: 'text', class_name: 'text', ticker: 'text' },
    [...scnRows.values()],
    '(adsh, class_id) DO UPDATE SET series_name = EXCLUDED.series_name, class_name = EXCLUDED.class_name, ticker = EXCLUDED.ticker',
    ctx.db,
  );
  counts.funds = await bulkInsert(
    'funds',
    { series_id: 'text', cik: 'text', name: 'text' },
    [...fundRows.values()],
    '(series_id) DO UPDATE SET cik = COALESCE(funds.cik, EXCLUDED.cik), name = COALESCE(funds.name, EXCLUDED.name), updated_at = now()',
    ctx.db,
  );
  counts.share_classes = await bulkInsert(
    'share_classes',
    { class_id: 'text', series_id: 'text', class_name: 'text', ticker: 'text' },
    [...classRows.values()],
    '(class_id) DO UPDATE SET series_id = EXCLUDED.series_id, class_name = COALESCE(EXCLUDED.class_name, share_classes.class_name), ticker = COALESCE(EXCLUDED.ticker, share_classes.ticker), updated_at = now()',
    ctx.db,
  );

  // member labels (for index names in the performance table)
  const labels = new Map<string, string>();
  for (const r of parseTsv(await readAndSave('lab.tsv'))) {
    const std = str(r.std) ?? str(r.terse);
    if (r.adsh && r.tag && std) labels.set(`${r.adsh}|${r.tag}`, std);
  }

  // numeric facts (streamed)
  const expense = new Map<string, Record<string, unknown> & { _iprx: number }>();
  const annual = new Map<string, Record<string, unknown> & { _iprx: number }>();
  const indexRows = new Map<string, Record<string, unknown>>();
  const taxonomyByAdsh = new Map<string, string>();
  let numRows = 0;
  for await (const row of tsvRowsOf(zip.stream('num.tsv'))) {
    numRows += 1;
    const v = row.version ?? '';
    if (row.adsh && !taxonomyByAdsh.has(row.adsh) && (v.startsWith('oef') || v.startsWith('rr'))) taxonomyByAdsh.set(row.adsh, v.split('/')[0]!);
    if ((row.tag === 'AvgAnnlRtrPct' || /^AverageAnnualReturn/.test(row.tag ?? '')) && row.class && row.series) {
      const member = indexMember(row.otherdims);
      if (member) {
        const name = indexLabel(member, labels.get(`${row.adsh}|${member}Member`) ?? labels.get(`${row.adsh}|${member}`));
        if (!looksLikeIndexName(name)) continue;
        indexRows.set(`${row.series}|${row.adsh}|${name}`, { series_id: row.series, class_id: row.class, accession: row.adsh, period_end: isoDate(row.ddate), index_kind: 'prospectus', index_name: name, source: 'rr-prospectus' });
      }
    }
    const c = classifyNumRow(row);
    if (!c) continue;
    if (c.kind === 'expense') {
      const key = `${c.adsh}|${c.classId}`;
      const cur = expense.get(key);
      if (cur && cur._iprx < c.iprx && cur[c.field] != null) continue;
      const rec = cur ?? { adsh: c.adsh, series_id: c.series, class_id: c.classId, ddate: c.ddate, _iprx: c.iprx };
      if (c.iprx <= rec._iprx || rec[c.field] == null) rec[c.field] = c.value;
      if (c.ddate && (!rec.ddate || (rec.ddate as string) < c.ddate)) rec.ddate = c.ddate;
      expense.set(key, rec);
    } else {
      const key = `${c.classId}|${c.year}|${c.adsh}`;
      const cur = annual.get(key);
      if (cur && cur._iprx <= c.iprx) continue;
      annual.set(key, { class_id: c.classId, year: c.year, ret: c.value, adsh: c.adsh, _iprx: c.iprx });
    }
  }
  counts.num_rows = numRows;
  const expenseRows = [...expense.values()].map(({ _iprx, ...r }) => r);
  counts.expense_facts = await bulkInsert(
    'expense_facts',
    { adsh: 'text', series_id: 'text', class_id: 'text', ddate: 'date', net_expense_ratio: 'numeric', gross_expense_ratio: 'numeric', fee_12b1: 'numeric', management_fee: 'numeric', other_expenses: 'numeric', acquired_fund_fees: 'numeric', waiver: 'numeric', other_distribution_fee: 'numeric', max_front_load: 'numeric', max_deferred_load: 'numeric' },
    expenseRows,
    '(adsh, class_id) DO UPDATE SET series_id = EXCLUDED.series_id, ddate = EXCLUDED.ddate, net_expense_ratio = EXCLUDED.net_expense_ratio, gross_expense_ratio = EXCLUDED.gross_expense_ratio, fee_12b1 = EXCLUDED.fee_12b1, management_fee = EXCLUDED.management_fee, other_expenses = EXCLUDED.other_expenses, acquired_fund_fees = EXCLUDED.acquired_fund_fees, waiver = EXCLUDED.waiver, other_distribution_fee = EXCLUDED.other_distribution_fee, max_front_load = EXCLUDED.max_front_load, max_deferred_load = EXCLUDED.max_deferred_load',
    ctx.db,
  );
  counts.annual_returns = await bulkInsert(
    'annual_returns',
    { class_id: 'text', year: 'int', ret: 'numeric', adsh: 'text' },
    [...annual.values()].map(({ _iprx, ...r }) => r),
    '(class_id, year, adsh) DO UPDATE SET ret = EXCLUDED.ret',
    ctx.db,
  );
  counts.index_names = await bulkInsert(
    'index_names',
    { series_id: 'text', class_id: 'text', accession: 'text', period_end: 'date', index_kind: 'text', index_name: 'text', source: 'text' },
    [...indexRows.values()],
    '(series_id, accession, index_kind, index_name) DO UPDATE SET period_end = EXCLUDED.period_end, loaded_at = now()',
    ctx.db,
  );
  if (taxonomyByAdsh.size) {
    await query(
      `UPDATE rr_submissions s SET taxonomy = x.t FROM (SELECT UNNEST($1::text[]) a, UNNEST($2::text[]) t) x WHERE x.a = s.adsh`,
      [[...taxonomyByAdsh.keys()], [...taxonomyByAdsh.values()]],
      ctx.db,
    );
  }

  // text facts (streamed): performance inception dates; and the dates fee waivers end
  const inception = new Map<string, Record<string, unknown>>();
  const waiverEnds = new Map<string, { adsh: string; series: string | null; classId: string | null; date: string }>();
  const annualInc = new Map<string, Record<string, unknown>>();
  const strategies = new Map<string, StrategyText>();
  const filedByAdsh = new Map(subRows.map((x) => [x.adsh, x.filed]));
  const txtOpts = { annualInception: ctx.settings.screening.launchFromPublishedYear === true };
  let txtRows = 0;
  for await (const row of tsvRowsOf(zip.stream('txt.tsv'))) {
    txtRows += 1;
    const t = classifyTxtRow(row, txtOpts);
    if (!t) continue;
    if (t.kind === 'inception') inception.set(`${t.classId}|${t.adsh}`, { class_id: t.classId, inception_date: t.date, adsh: t.adsh, source: t.source });
    else if (t.kind === 'annual-inception') annualInc.set(`${t.classId}|${t.adsh}`, { class_id: t.classId, adsh: t.adsh, inception_date: t.date });
    else if (t.kind === 'strategy') keepNewestStrategy(strategies, t, filedByAdsh.get(t.adsh ?? '') ?? null);
    else waiverEnds.set(`${t.adsh}|${t.series ?? ''}|${t.classId ?? ''}|${t.date}`, t);
  }
  if (annualInc.size) counts.class_inception_annual = await bulkInsert(
    'class_inception_annual', { class_id: 'text', adsh: 'text', inception_date: 'date' }, [...annualInc.values()],
    '(class_id, adsh) DO UPDATE SET inception_date = EXCLUDED.inception_date, loaded_at = now()', ctx.db);
  counts.txt_rows = txtRows;
  counts.class_inception = await bulkInsert(
    'class_inception',
    { class_id: 'text', inception_date: 'date', adsh: 'text', source: 'text' },
    [...inception.values()],
    '(class_id, adsh, source) DO UPDATE SET inception_date = EXCLUDED.inception_date',
    ctx.db,
  );
  if (waiverEnds.size) {
    const w = [...waiverEnds.values()];
    await query(WAIVER_END_SQL, [w.map((x) => x.adsh), w.map((x) => x.series), w.map((x) => x.classId), w.map((x) => x.date)], ctx.db);
  }
  counts.waiver_end_dates = waiverEnds.size;
  counts.strategy_texts = await storeStrategyTexts(ctx, [...strategies.values()]);
  return counts;
}

/** The fee tables on file that hold figures. */
const FEE_TABLES_SQL = 'ef.net_expense_ratio IS NOT NULL OR ef.gross_expense_ratio IS NOT NULL';

/**
 * The order that puts a class's newest fee table first. Two filings of one day are told apart by their accession
 * number, the later number first, so that the same data on file always gives a class the same table. A draft that isn't in
 * effect yet (form 485APOS) comes after every other filing.
 */
const NEWEST_TABLE_FIRST = '(s2.form IS NOT DISTINCT FROM \'485APOS\'), COALESCE(s2.effective, s2.filed) DESC NULLS LAST, s2.filed DESC NULLS LAST, ef.adsh DESC';

/**
 * A class whose only fee table cannot be right keeps no figure from it. Run after the statement that gives each class
 * its newest table that can be right: the classes still resting on a table that cannot be are those with no other.
 */
export const DOUBTFUL_ONLY_SQL = `UPDATE share_classes sc SET net_expense_ratio = NULL, gross_expense_ratio = NULL, fee_12b1 = NULL, management_fee = NULL, other_distribution_fee = NULL,
       expense_as_of = NULL, expense_adsh = NULL, updated_at = now()
     FROM expense_facts ef WHERE ef.class_id = sc.class_id AND ef.adsh = sc.expense_adsh AND ${feeTableDoubtfulSql('ef')}`;

/** How many classes' newest fee table cannot be right, and how many of them have no other table to take. */
export const DOUBTFUL_COUNT_SQL = `SELECT COUNT(*)::int AS passed, (COUNT(*) FILTER (WHERE NOT x.other))::int AS without FROM (
       SELECT DISTINCT ON (ef.class_id) ef.class_id, ${feeTableDoubtfulSql('ef')} AS doubtful,
              EXISTS (SELECT 1 FROM expense_facts o WHERE o.class_id = ef.class_id AND o.adsh <> ef.adsh AND (o.net_expense_ratio IS NOT NULL OR o.gross_expense_ratio IS NOT NULL) AND NOT ${feeTableDoubtfulSql('o')}) AS other
       FROM expense_facts ef JOIN rr_submissions s2 ON s2.adsh = ef.adsh
       WHERE ${FEE_TABLES_SQL}
       ORDER BY ef.class_id, ${NEWEST_TABLE_FIRST}) x
     WHERE x.doubtful`;

/** SQL: the newest filing on file that gives a class this column; a draft (form 485APOS) only where there is nothing else. */
const newestNameSql = (column: string) => `SELECT DISTINCT ON (c.class_id) c.class_id, trim(c.${column}) AS value
       FROM rr_series_classes c JOIN rr_submissions s ON s.adsh = c.adsh
       WHERE NULLIF(trim(c.${column}), '') IS NOT NULL
       ORDER BY c.class_id, (s.form IS NOT DISTINCT FROM '485APOS'), s.filed DESC NULLS LAST, c.adsh DESC`;

/**
 * Gives every share class the name and ticker of its newest filing, whatever order the data sets were read in. A ticker
 * that the SEC's list has for the class now stays; one that is gone from the list gives way to the class's new one.
 */
export async function refreshClassNames(ctx: JobContext): Promise<{ names: number; tickers: number }> {
  const names = await ctx.db.query(`UPDATE share_classes sc SET class_name = x.value, updated_at = now() FROM (${newestNameSql('class_name')}) x WHERE x.class_id = sc.class_id AND sc.class_name IS DISTINCT FROM x.value`);
  const newest = await ctx.db.query(`UPDATE share_classes sc SET ticker = upper(x.value), updated_at = now() FROM (${newestNameSql('ticker')}) x
     WHERE x.class_id = sc.class_id AND sc.ticker IS DISTINCT FROM upper(x.value)
       AND NOT EXISTS (SELECT 1 FROM ${SEC_LIST_NOW_SQL} l WHERE l.class_id = sc.class_id AND l.ticker = sc.ticker)`);
  const gone = await ctx.db.query(GONE_TICKER_SQL);
  return { names: names.rowCount ?? 0, tickers: (newest.rowCount ?? 0) + (gone.rowCount ?? 0) };
}

/**
 * Gives every share class the figures of its newest fee table. A table that cannot be right (expense-rules.ts) is passed
 * over for the newest table before it that can; the date of the figures is then that earlier filing's. Returns how many
 * classes this touched.
 */
export async function refreshClassExpenses(ctx: JobContext): Promise<{ passed: number; without: number }> {
  await query(
    `UPDATE share_classes sc SET
       net_expense_ratio = ${classExpenseFigureSql('x', expenseRuleOpts(ctx.settings))},
       gross_expense_ratio = x.gross_expense_ratio,
       fee_12b1 = x.fee_12b1,
       management_fee = x.management_fee,
       other_distribution_fee = x.other_distribution_fee,
       expense_as_of = COALESCE(s.effective, s.filed),
       expense_adsh = x.adsh,
       updated_at = now()
     FROM (
       SELECT DISTINCT ON (ef.class_id) ef.*
       FROM expense_facts ef JOIN rr_submissions s2 ON s2.adsh = ef.adsh
       WHERE (${FEE_TABLES_SQL}) AND NOT ${feeTableDoubtfulSql('ef')}
       ORDER BY ef.class_id, ${NEWEST_TABLE_FIRST}
     ) x JOIN rr_submissions s ON s.adsh = x.adsh
     WHERE x.class_id = sc.class_id`,
    [],
    ctx.db,
  );
  await query(DOUBTFUL_ONLY_SQL, [], ctx.db);
  const doubtful = (await query<{ passed: number; without: number }>(DOUBTFUL_COUNT_SQL, [], ctx.db))[0] ?? { passed: 0, without: 0 };
  await query(
    `UPDATE share_classes sc SET inception_date = x.d FROM (SELECT class_id, MIN(inception_date) d FROM class_inception GROUP BY class_id) x
     WHERE x.class_id = sc.class_id AND (sc.inception_date IS NULL OR sc.inception_date <> x.d)`,
    [],
    ctx.db,
  );
  await query(
    `UPDATE funds f SET inception_date = x.d FROM (SELECT series_id, MIN(inception_date) d FROM share_classes WHERE inception_date IS NOT NULL GROUP BY series_id) x
     WHERE x.series_id = f.series_id AND (f.inception_date IS NULL OR f.inception_date <> x.d)`,
    [],
    ctx.db,
  );
  await query(
    `UPDATE share_classes sc SET is_lowest_cost = (sc.class_id = x.class_id)
     FROM (SELECT DISTINCT ON (series_id) series_id, class_id FROM share_classes WHERE net_expense_ratio IS NOT NULL ORDER BY series_id, net_expense_ratio ASC, class_id) x
     WHERE x.series_id = sc.series_id`,
    [],
    ctx.db,
  );
  await applySecTickerRule(ctx);
  return { passed: Number(doubtful.passed), without: Number(doubtful.without) };
}

export const riskReturnJob: Job = {
  name: 'riskreturn',
  description: 'SEC prospectus risk/return XBRL data sets: expense ratios, 12b-1, loads, annual returns, inception dates, strategy texts. Params: datasets=2026q3,2026-10 | latest=N (quarters), months=true, force=true; strategyOnly=true reads only the strategy texts (sub.tsv, txt.tsv) of every data set chosen, loaded before or not, and writes only fund_strategy_text',
  async run(ctx: JobContext, params: JobParams) {
    const all = await listDatasetZips(ctx.sec, SEC_PAGES.rr, /^(\d{4}q[1-4]|\d{4}-\d{2}|\d{4})_rr1$/i);
    const wanted = listParam(params, 'datasets');
    let selected: DatasetZip[];
    if (wanted.length) {
      selected = all.filter((z) => labelMatches(z, wanted));
    } else {
      const quarters = all.filter((z) => /q[1-4]_rr1$/i.test(z.label)).slice(0, intParam(params, 'latest', 8));
      const newestQuarter = quarters[0];
      const months = flag(params, 'months', true)
        ? all.filter((z) => /^\d{4}-\d{2}_rr1$/i.test(z.label) && (!newestQuarter || z.year > newestQuarter.year || (z.year === newestQuarter.year && z.month > newestQuarter.month)))
        : [];
      selected = [...months, ...quarters];
    }
    const force = flag(params, 'force', false);
    const totals: Record<string, number> = {};
    if (flag(params, 'strategyOnly', false)) {
      for (const ds of selected) {
        const zip = new RemoteZip(ctx.sec, ds.url);
        await zip.list();
        const c = await loadStrategyTexts(ctx, zip);
        for (const [k, v] of Object.entries(c)) totals[k] = (totals[k] ?? 0) + v;
        ctx.log(`${ds.label}: strategy texts only: ${JSON.stringify(c)}`);
      }
      totals.datasets = selected.length;
      return totals;
    }
    for (const [i, ds] of selected.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, selected.length, 'files');
      const zip = new RemoteZip(ctx.sec, ds.url);
      await zip.list();
      const current = await ctx.raw.isCurrent(SOURCE, `${ds.url}#LOADED`, zip.head?.etag ?? null, zip.head?.lastModified ?? null);
      if (current && !force) {
        ctx.log(`${ds.label}: already loaded (unchanged); skipping`);
        continue;
      }
      ctx.log(`${ds.label}: loading`);
      const c = await loadDataset(ctx, ds);
      for (const [k, v] of Object.entries(c)) totals[k] = (totals[k] ?? 0) + v;
      ctx.log(`${ds.label}: ${JSON.stringify(c)}`);
      // written once the whole set is in, so a load that was cut off is made again
      await ctx.raw.save(SOURCE, `${ds.url}#LOADED`, Buffer.from(JSON.stringify({ done: new Date().toISOString(), counts: c })), { etag: zip.head?.etag ?? null, lastModified: zip.head?.lastModified ?? null });
    }
    ctx.progress?.(selected.length, selected.length, 'files');
    const renamed = await refreshClassNames(ctx);
    if (renamed.names || renamed.tickers) ctx.log(`From the newest filings: ${renamed.names} new share class names, ${renamed.tickers} new tickers.`);
    const doubtful = await refreshClassExpenses(ctx);
    if (doubtful.passed) ctx.log(`${doubtful.passed} share class${doubtful.passed === 1 ? '' : 'es'}: the newest fee table cannot be right (its total is below its own lines, and its net figure does not follow from the total). The newest table before it is used${doubtful.without ? `; ${doubtful.without} have no other table and keep no expense figure` : ''}.`);
    totals.fee_tables_passed_over = doubtful.passed;
    totals.fee_tables_without_other = doubtful.without;
    totals.datasets = selected.length;
    return totals;
  },
};
