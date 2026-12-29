// SEC Form N-PORT quarterly data sets: monthly total returns by share class (each filing carries the three months of its
// quarter, oldest first), series net assets, and holdings with asset type and issuer country. Returns and net assets
// come from four small tables read by Range request; holdings are streamed for the latest quarter(s) only.
import { createHash } from 'node:crypto';
import { RemoteZip, tsvRowsOf } from './remote-zip.js';
import { listDatasetZips, labelMatches, SEC_PAGES, type DatasetZip } from './sec-datasets.js';
import { parseTsv, num, str, isoDate, monthStart, addMonths, type Row } from './tsv.js';
import pg from 'pg';
import { bulkInsert, query, type Queryable } from '../db/pool.js';
import { checkHeap, HeapGuard, heapWords, startHeapWatch } from './heap-watch.js';
import { refreshFundNames } from './fund-names.js';
import { FIRST_NPORT_MONTH_SQL, FIRST_RETURN_MONTH_SQL } from '../data/returns.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam } from '../jobs/types.js';
import { DERIV_NOTIONAL_TABLES, isOptionCategory, mapNotionalRow, medianRates, newRateTally, notionalUpdates, NOTIONAL_UPDATE_SQL, type NotionalPart, type PendingNotional } from './deriv-exposure.js';

const SOURCE = 'sec-nport';

interface Submission { accession: string; filingDate: string | null; reportDate: string | null; periodEnd: string | null; subType: string; isLast: boolean }

/** Pure mapping of one MONTHLY_TOTAL_RETURN row to three monthly return records. Exported for tests. */
export function mapMonthlyReturns(row: Record<string, string>, reportDate: string): Array<{ class_id: string; month: string; ret: number }> {
  const classId = str(row.CLASS_ID);
  if (!classId) return [];
  const m3 = monthStart(reportDate);
  const months = [addMonths(m3, -2), addMonths(m3, -1), m3];
  const out: Array<{ class_id: string; month: string; ret: number }> = [];
  for (let i = 0; i < 3; i++) {
    const v = num(row[`MONTHLY_TOTAL_RETURN${i + 1}`]);
    if (v === null) continue;
    out.push({ class_id: classId, month: months[i]!, ret: Number((v / 100).toFixed(10)) });
  }
  return out;
}

/** Pure mapping of a holdings row. Exported for tests. */
export function mapHolding(row: Record<string, string>, seriesId: string, asOf: string): Record<string, unknown> {
  return {
    accession: row.ACCESSION_NUMBER,
    series_id: seriesId,
    as_of: asOf,
    holding_id: str(row.HOLDING_ID),
    issuer_name: str(row.ISSUER_NAME),
    issuer_title: str(row.ISSUER_TITLE),
    cusip: str(row.ISSUER_CUSIP),
    balance: num(row.BALANCE),
    units: str(row.UNIT),
    currency: str(row.CURRENCY_CODE),
    value_usd: num(row.CURRENCY_VALUE),
    pct_value: num(row.PERCENTAGE),
    asset_cat: str(row.ASSET_CAT),
    issuer_cat: str(row.ISSUER_TYPE),
    issuer_country: str(row.INVESTMENT_COUNTRY),
    is_restricted: row.IS_RESTRICTED_SECURITY === 'Y' ? true : row.IS_RESTRICTED_SECURITY === 'N' ? false : null,
    fair_value_level: str(row.FAIR_VALUE_LEVEL),
    payoff_profile: str(row.PAYOFF_PROFILE),
    issuer_lei: leiOf(row.ISSUER_LEI),
  };
}
const leiOf = (v: string | undefined): string | null => { const t = (v ?? '').trim().toUpperCase(); return /^[A-Z0-9]{20}$/.test(t) ? t : null; };

export function mapOptionTerms(row: Record<string, string>): { option_put_call: string | null; option_written: boolean | null; option_shares_per_contract: number | null; option_exercise_price: number | null; option_currency: string | null; option_expiration: string | null } {
  const pc = (row.PUT_OR_CALL ?? '').trim().toLowerCase();
  const wp = (row.WRITTEN_OR_PURCHASED ?? '').trim().toLowerCase();
  const cur = str(row.CURRENCY_CODE);
  return { option_put_call: pc === 'put' || pc === 'call' ? pc : null, option_written: wp === 'written' ? true : wp === 'purchased' ? false : null, option_shares_per_contract: num(row.SHARES_CNT), option_exercise_price: num(row.EXERCISE_PRICE),
    option_currency: cur === null ? null : cur.toUpperCase(), option_expiration: isoDate(row.EXPIRATION_DATE) };
}
export function mapDebtTerms(row: Record<string, string>): { maturity_date: string | null; coupon_rate: number | null; coupon_type: string | null } {
  const t = str(row.COUPON_TYPE);
  return { maturity_date: isoDate(row.MATURITY_DATE), coupon_rate: num(row.ANNUALIZED_RATE), coupon_type: t === null ? null : (COUPON_TYPES.find((k) => k.toLowerCase() === t.toLowerCase()) ?? t) };
}
const COUPON_TYPES = ['Fixed', 'Floating', 'Variable', 'None'] as const;

/**
 * Pure mapping of a SECURITIES_LENDING row to the mark kept with its holding: IS_CASH_COLLATERAL as true or false, and
 * with "Y" CASH_COLLATERAL_AMOUNT. Read in any letter case; anything else is unknown (null). The profile leaves the
 * marked amount out of the fund's mix only with peers.lendingCollateralLeftOut on (src/engine/composition-rules.ts).
 * Exported for tests.
 */
export function mapLending(row: Record<string, string>): { is_cash_collateral: boolean | null; cash_collateral_usd: number | null } {
  const f = (row.IS_CASH_COLLATERAL ?? '').trim().toUpperCase();
  if (f === 'Y') return { is_cash_collateral: true, cash_collateral_usd: num(row.CASH_COLLATERAL_AMOUNT) };
  if (f === 'N') return { is_cash_collateral: false, cash_collateral_usd: null };
  return { is_cash_collateral: null, cash_collateral_usd: null };
}

/**
 * SQL for the end of an upsert into `table` (both rows with an accession on file in nport_filings): a row is replaced only
 * by a report filed as late or later, whatever order the data sets are read in. They are read newest first, and a
 * corrected report stands in a later set than the report it corrects.
 */
export const filedNoEarlierSql = (table: string): string => {
  const filed = (row: string): string => `COALESCE((SELECT nf.filing_date FROM nport_filings nf WHERE nf.accession = ${row}.accession), '-infinity'::date)`;
  return `${filed('EXCLUDED')} >= ${filed(table)}`;
};

/** The number closed-end funds without a series write in the place of one: reports of different companies stand under it. */
export const NO_SERIES = 'S000000000';

/**
 * Reports that stand under the number of a fund they are not about: `NO_SERIES`, or the number of a fund whose
 * prospectuses all come from another company (a slip of the filing agent). They are not read, and what an earlier load
 * took from them is removed.
 */
async function leaveOutForeignReports(ctx: JobContext, cikOf: Map<string, string | undefined>, seriesOf: Map<string, string>): Promise<string[]> {
  const prospectus = new Map((await query<{ series_id: string; ciks: string[] }>(
    'SELECT c.series_id, array_agg(DISTINCT s.cik) AS ciks FROM rr_series_classes c JOIN rr_submissions s ON s.adsh = c.adsh WHERE s.cik IS NOT NULL AND c.series_id = ANY($1) GROUP BY c.series_id',
    [[...new Set(seriesOf.values())]], ctx.db)).map((r) => [r.series_id, r.ciks]));
  const foreign = [...seriesOf].filter(([accession, series]) => {
    const cik = cikOf.get(accession);
    return series === NO_SERIES || (cik !== undefined && prospectus.has(series) && !prospectus.get(series)!.includes(cik));
  }).map(([accession]) => accession);
  if (!foreign.length) return foreign;
  for (const table of ['class_monthly_returns', 'series_net_assets', 'nport_filed_returns']) await query(`DELETE FROM ${table} WHERE accession = ANY($1)`, [foreign], ctx.db);
  await query('UPDATE nport_filings SET series_id = NULL WHERE accession = ANY($1)', [foreign], ctx.db);
  return foreign;
}

async function loadSmallTables(ctx: JobContext, zip: RemoteZip, ds: DatasetZip): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const readAndSave = async (name: string): Promise<Buffer> => {
    const buf = await zip.read(name);
    await ctx.raw.save(SOURCE, `${ds.url}#${name}`, buf, { etag: zip.head?.etag, lastModified: zip.head?.lastModified });
    return buf;
  };
  // the four tables are asked for at the same time (the SEC holds each connection to about a megabyte a second)
  const [submissions, registrants, fundInfo, monthly] = (await Promise.all(['SUBMISSION.tsv', 'REGISTRANT.tsv', 'FUND_REPORTED_INFO.tsv', 'MONTHLY_TOTAL_RETURN.tsv'].map(readAndSave))).map((buf) => parseTsv(buf)) as [Row[], Row[], Row[], Row[]];

  const subs = new Map<string, Submission>();
  for (const r of submissions) {
    subs.set(r.ACCESSION_NUMBER!, {
      accession: r.ACCESSION_NUMBER!,
      filingDate: isoDate(r.FILING_DATE),
      reportDate: isoDate(r.REPORT_DATE),
      periodEnd: isoDate(r.REPORT_ENDING_PERIOD),
      subType: r.SUB_TYPE ?? '',
      isLast: r.IS_LAST_FILING === 'Y',
    });
  }
  const regByAcc = new Map<string, { cik: string; name: string | null; lei: string | null }>();
  for (const r of registrants) {
    const cik = String(Number(r.CIK ?? '0'));
    regByAcc.set(r.ACCESSION_NUMBER!, { cik, name: str(r.REGISTRANT_NAME), lei: str(r.LEI) });
  }
  const fundByAcc = new Map<string, { seriesId: string; name: string | null; lei: string | null; netAssets: number | null; totalAssets: number | null }>();
  for (const r of fundInfo) {
    const sid = str(r.SERIES_ID);
    if (!sid) continue;
    fundByAcc.set(r.ACCESSION_NUMBER!, { seriesId: sid, name: str(r.SERIES_NAME), lei: str(r.SERIES_LEI), netAssets: num(r.NET_ASSETS), totalAssets: num(r.TOTAL_ASSETS) });
  }

  const foreign = await leaveOutForeignReports(ctx, new Map([...regByAcc].map(([a, r]) => [a, r.cik])), new Map([...fundByAcc].map(([a, f]) => [a, f.seriesId])));
  for (const a of foreign) fundByAcc.delete(a);

  // Order by filing date so amendments (filed later) overwrite originals.
  const ordered = [...subs.values()].sort((a, b) => (a.filingDate ?? '').localeCompare(b.filingDate ?? '') || a.accession.localeCompare(b.accession));

  const regRows = new Map<string, { cik: string; name: string | null; lei: string | null }>();
  for (const s of ordered) { const r = regByAcc.get(s.accession); if (r) regRows.set(r.cik, r); }
  counts.registrants = await bulkInsert(
    'registrants',
    { cik: 'text', name: 'text', lei: 'text' },
    [...regRows.values()],
    '(cik) DO UPDATE SET name = COALESCE(EXCLUDED.name, registrants.name), lei = COALESCE(EXCLUDED.lei, registrants.lei), updated_at = now()',
    ctx.db,
  );

  // funds (series)
  const fundRows = new Map<string, Record<string, unknown>>();
  for (const s of ordered) {
    const f = fundByAcc.get(s.accession);
    const r = regByAcc.get(s.accession);
    if (!f) continue;
    fundRows.set(f.seriesId, { series_id: f.seriesId, cik: r?.cik ?? null, name: f.name, lei: f.lei });
  }
  counts.funds = await bulkInsert(
    'funds',
    { series_id: 'text', cik: 'text', name: 'text', lei: 'text' },
    [...fundRows.values()],
    '(series_id) DO UPDATE SET cik = COALESCE(EXCLUDED.cik, funds.cik), name = COALESCE(funds.name, EXCLUDED.name), lei = COALESCE(EXCLUDED.lei, funds.lei), updated_at = now()',
    ctx.db,
  );
  counts.names_changed = await refreshFundNames(ctx.db);

  const filingRows = ordered.map((s) => {
    const f = fundByAcc.get(s.accession);
    const r = regByAcc.get(s.accession);
    return { accession: s.accession, cik: r?.cik ?? null, series_id: f?.seriesId ?? null, series_name: f?.name ?? null, report_date: s.reportDate, filing_date: s.filingDate, period_end: s.periodEnd, dataset: ds.label };
  });
  counts.nport_filings = await bulkInsert(
    'nport_filings',
    { accession: 'text', cik: 'text', series_id: 'text', series_name: 'text', report_date: 'date', filing_date: 'date', period_end: 'date', dataset: 'text' },
    filingRows,
    '(accession) DO UPDATE SET report_date = EXCLUDED.report_date, filing_date = EXCLUDED.filing_date, dataset = EXCLUDED.dataset',
    ctx.db,
  );

  const naRows: Record<string, unknown>[] = [];
  for (const s of ordered) {
    const f = fundByAcc.get(s.accession);
    if (!f || !s.reportDate) continue;
    naRows.push({ series_id: f.seriesId, as_of: s.reportDate, net_assets: f.netAssets, total_assets: f.totalAssets, accession: s.accession });
  }
  const naDedup = new Map<string, Record<string, unknown>>();
  for (const r of naRows) naDedup.set(`${r.series_id}|${r.as_of}`, r);
  counts.series_net_assets = await bulkInsert(
    'series_net_assets',
    { series_id: 'text', as_of: 'date', net_assets: 'numeric', total_assets: 'numeric', accession: 'text' },
    [...naDedup.values()],
    `(series_id, as_of) DO UPDATE SET net_assets = EXCLUDED.net_assets, total_assets = EXCLUDED.total_assets, accession = EXCLUDED.accession WHERE ${filedNoEarlierSql('series_net_assets')}`,
    ctx.db,
  );

  // monthly returns and class -> series links
  const retRows = new Map<string, Record<string, unknown>>();
  const classRows = new Map<string, Record<string, unknown>>();
  const subOrder = new Map(ordered.map((s, i) => [s.accession, i]));
  const monthlySorted = [...monthly].sort((a, b) => (subOrder.get(a.ACCESSION_NUMBER!) ?? 0) - (subOrder.get(b.ACCESSION_NUMBER!) ?? 0));
  for (const r of monthlySorted) {
    const s = subs.get(r.ACCESSION_NUMBER!);
    const f = fundByAcc.get(r.ACCESSION_NUMBER!);
    if (!s || !s.reportDate || !f) continue;
    for (const m of mapMonthlyReturns(r, s.reportDate)) {
      retRows.set(`${m.class_id}|${m.month}`, { class_id: m.class_id, month: m.month, source: 'nport', ret: m.ret, accession: s.accession });
    }
    const cid = str(r.CLASS_ID);
    if (cid) classRows.set(cid, { class_id: cid, series_id: f.seriesId });
  }
  counts.share_classes = await bulkInsert(
    'share_classes',
    { class_id: 'text', series_id: 'text' },
    [...classRows.values()],
    '(class_id) DO UPDATE SET series_id = EXCLUDED.series_id, updated_at = now()',
    ctx.db,
  );
  counts.class_monthly_returns = await bulkInsert(
    'class_monthly_returns',
    { class_id: 'text', month: 'date', source: 'text', ret: 'numeric', accession: 'text' },
    [...retRows.values()],
    `(class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret, accession = EXCLUDED.accession, loaded_at = now() WHERE ${filedNoEarlierSql('class_monthly_returns')}`,
    ctx.db,
  );
  return counts;
}

const HEAP_CHECK_ROWS = 5_000;
export const HEAP_ROW_CHECK = { minGapMs: 5_000 };

/** Streams one TSV entry of a data set zip row by row; shared with the other SEC data set loaders. */
export async function streamEntry(
  ctx: JobContext,
  zip: RemoteZip,
  ds: DatasetZip,
  name: string,
  onRow: (row: Record<string, string>) => Promise<void> | void,
  source: string = SOURCE,
  streamed?: { bytes: number },
): Promise<number> {
  const hash = createHash('sha256');
  let bytes = 0;
  let rows = 0;
  let lastLog = Date.now();
  const heap = new HeapGuard(undefined, undefined, HEAP_ROW_CHECK.minGapMs);
  async function* tee(): AsyncGenerator<Buffer> {
    for await (const chunk of zip.stream(name, (got, total) => {
      if (streamed) ctx.progress?.(Math.round(got / 1048576), Math.round(total / 1048576), 'MB');
      if (Date.now() - lastLog > 15_000) { ctx.log(`${ds.label} ${name}: ${(got / 1048576).toFixed(0)} of ${(total / 1048576).toFixed(0)} MB compressed, ${rows} rows; ${heapWords()}`); lastLog = Date.now(); }
    })) {
      hash.update(chunk);
      bytes += chunk.length;
      yield chunk;
    }
  }
  for await (const row of tsvRowsOf(tee())) {
    ctx.signal?.throwIfAborted();
    if (rows % HEAP_CHECK_ROWS === 0) checkHeap((l) => ctx.log(`${ds.label} ${name}: ${l}`), heap);
    await onRow(row);
    rows += 1;
  }
  if (streamed) streamed.bytes = bytes;
  await ctx.raw.record(source, `${ds.url}#${name}`, { sha256: hash.digest('hex'), bytes, etag: zip.head?.etag, lastModified: zip.head?.lastModified, httpStatus: 206 });
  return rows;
}

export function ownCopy(s: string): string {
  return s.length < 13 ? s : (' ' + s).slice(1);
}

/** Pure: a holding's identifiers kept as one tab-joined string (a missing value as nothing), not an object. */
export function packIds(t: { isin: string | null; ticker: string | null; other_id: string | null }): string {
  return ownCopy(`${t.isin ?? ''}\t${t.ticker ?? ''}\t${t.other_id ?? ''}`);
}
/** Pure: packIds' string read back. */
export function unpackIds(p: string): { isin: string | null; ticker: string | null; other_id: string | null } {
  const [isin, ticker, other] = p.split('\t');
  return { isin: isin || null, ticker: ticker || null, other_id: other || null };
}
/** Pure: a holding's debt terms (mapDebtTerms) kept as one tab-joined string. */
export function packDebt(t: { maturity_date: string | null; coupon_rate: number | null; coupon_type: string | null }): string {
  return ownCopy(`${t.maturity_date ?? ''}\t${t.coupon_rate === null ? '' : String(t.coupon_rate)}\t${t.coupon_type ?? ''}`);
}
/** Pure: packDebt's string read back (a number written with String() reads back exactly). */
export function unpackDebt(p: string): { maturity_date: string | null; coupon_rate: number | null; coupon_type: string | null } {
  const [m, r, t] = p.split('\t');
  return { maturity_date: m || null, coupon_rate: r ? Number(r) : null, coupon_type: t || null };
}
type OptionTerms = ReturnType<typeof mapOptionTerms>;
/** Pure: an option's terms (mapOptionTerms) kept as one tab-joined string. */
export function packOption(t: OptionTerms): string {
  const n = (v: number | null) => (v === null ? '' : String(v));
  return ownCopy([t.option_put_call ?? '', t.option_written === null ? '' : t.option_written ? 'W' : 'P', n(t.option_shares_per_contract), n(t.option_exercise_price), t.option_currency ?? '', t.option_expiration ?? ''].join('\t'));
}
/** Pure: packOption's string read back. */
export function unpackOption(p: string): OptionTerms {
  const [pc, w, sh, px, cur, exp] = p.split('\t');
  return { option_put_call: pc || null, option_written: w === 'W' ? true : w === 'P' ? false : null, option_shares_per_contract: sh ? Number(sh) : null, option_exercise_price: px ? Number(px) : null,
    option_currency: cur || null, option_expiration: exp || null };
}

export const HOLDINGS_RELOAD_LOCK_KEY = 910_091;

export class CommitNotConfirmedError extends Error {
  constructor(cause: unknown) { super((cause as Error | null)?.message ?? String(cause), { cause }); this.name = 'CommitNotConfirmedError'; }
}

export async function inOneTransaction<T>(db: Queryable, fn: (db: Queryable) => Promise<T>): Promise<T> {
  const limits = "SELECT set_config('statement_timeout', '0', true), set_config('idle_in_transaction_session_timeout', '0', true), set_config('lock_timeout', '5min', true)";
  const lock = 'SELECT pg_advisory_xact_lock($1::bigint)';
  if (typeof (db as pg.Pool).connect === 'function' && !(db instanceof pg.Client)) {
    const client = await (db as pg.Pool).connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      await client.query(limits);
      await client.query(lock, [HOLDINGS_RELOAD_LOCK_KEY]);
      const out = await fn(client);
      try { await client.query('COMMIT'); } catch (e) { throw new CommitNotConfirmedError(e); }
      return out;
    } catch (e) {
      // a connection that cannot even roll back is thrown away (the database undoes an open transaction when it closes)
      await client.query('ROLLBACK').catch((re: unknown) => { broken = re instanceof Error ? re : new Error(String(re)); });
      throw e;
    } finally {
      client.release(broken);
    }
  }
  const c = db as pg.PoolClient;
  await c.query('SAVEPOINT holdings_reload');
  try {
    await c.query(lock, [HOLDINGS_RELOAD_LOCK_KEY]);
    const out = await fn(c);
    await c.query('RELEASE SAVEPOINT holdings_reload');
    return out;
  } catch (e) {
    await c.query('ROLLBACK TO SAVEPOINT holdings_reload').catch(() => undefined);
    await c.query('RELEASE SAVEPOINT holdings_reload').catch(() => undefined);
    throw e;
  }
}

export const HOLDINGS_HEAP_WATCH = { everyMs: 5_000 };

export const RELOAD_MIN_SHARE = 0.9;

async function loadHoldings(ctx: JobContext, zip: RemoteZip, ds: DatasetZip): Promise<Record<string, number>> {
  const stop = new AbortController();
  const onJobStop = () => stop.abort(ctx.signal?.reason ?? new Error('stopped'));
  if (ctx.signal?.aborted) onJobStop(); else ctx.signal?.addEventListener('abort', onJobStop, { once: true });
  const watch = startHeapWatch((l) => ctx.log(`${ds.label}: ${l}`), (e) => stop.abort(e), HOLDINGS_HEAP_WATCH.everyMs);
  try {
    return await loadHoldingsWatched({ ...ctx, signal: stop.signal }, zip, ds, () => watch.stop());
  } finally {
    watch.stop();
    ctx.signal?.removeEventListener('abort', onJobStop);
  }
}

async function loadHoldingsWatched(ctx: JobContext, zip: RemoteZip, ds: DatasetZip, stopWatch: () => void): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const filings = await query<{ accession: string; series_id: string; report_date: string }>(
    'SELECT accession, series_id, report_date FROM nport_filings WHERE dataset = $1 AND series_id IS NOT NULL AND report_date IS NOT NULL',
    [ds.label],
    ctx.db,
  );
  const byAcc = new Map(filings.map((f) => [f.accession, f]));
  const accessions = filings.map((f) => f.accession);

  // 1. identifiers and debt terms into memory first (about 2.7 and 2.3 million rows for a quarter, a few hundred MB), so
  // every holding is inserted complete: no staging tables and no multi-million-row UPDATE afterwards
  const ids = new Map<string, string>();
  counts.identifier_rows = await streamEntry(ctx, zip, ds, 'IDENTIFIERS.tsv', async (row) => {
    const hid = str(row.HOLDING_ID);
    if (!hid) return;
    const isin = str(row.IDENTIFIER_ISIN);
    const ticker = str(row.IDENTIFIER_TICKER);
    const other = str(row.OTHER_IDENTIFIER);
    if (!isin && !ticker && !other) return;
    const packed = ids.get(hid);
    if (packed === undefined) { ids.set(ownCopy(hid), packIds({ isin, ticker, other_id: other })); return; }
    const prev = unpackIds(packed);
    if ((!prev.isin && isin) || (!prev.ticker && ticker) || (!prev.other_id && other)) {
      ids.set(hid, packIds({ isin: prev.isin ?? isin, ticker: prev.ticker ?? ticker, other_id: prev.other_id ?? other }));
    }
  });
  const debt = new Map<string, string>();
  const types = new Map<string, number>();
  counts.debt_rows = await streamEntry(ctx, zip, ds, 'DEBT_SECURITY.tsv', async (row) => {
    const hid = str(row.HOLDING_ID);
    if (!hid || debt.has(hid)) return;
    const terms = mapDebtTerms(row);
    types.set(terms.coupon_type ?? '(none)', (types.get(terms.coupon_type ?? '(none)') ?? 0) + 1);
    debt.set(ownCopy(hid), packDebt(terms));
  });
  ctx.log(`${ds.label}: coupon types of the debt rows: ${[...types].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`);
  const options = new Map<string, string>();
  if (await zip.find('SWAPTION_OPTION_WARNT_DERIV.tsv')) {
    counts.option_rows = await streamEntry(ctx, zip, ds, 'SWAPTION_OPTION_WARNT_DERIV.tsv', async (row) => {
      const hid = str(row.HOLDING_ID);
      if (hid && !options.has(hid)) options.set(ownCopy(hid), packOption(mapOptionTerms(row)));
    });
  } else ctx.log(`${ds.label}: no option table (SWAPTION_OPTION_WARNT_DERIV.tsv) in this data set; no option terms read`);
  const marks = new Map<string, number | null>();
  let lendingRead = false;
  if (await zip.find('SECURITIES_LENDING.tsv')) {
    lendingRead = true;
    counts.lending_rows = await streamEntry(ctx, zip, ds, 'SECURITIES_LENDING.tsv', async (row) => {
      const hid = str(row.HOLDING_ID);
      if (!hid) return;
      const m = mapLending(row);
      if (m.is_cash_collateral === true) marks.set(ownCopy(hid), m.cash_collateral_usd);
    });
    counts.lending_marked = marks.size;
  } else ctx.log(`${ds.label}: no securities-lending table (SECURITIES_LENDING.tsv) in this data set; no collateral marks read, so its holdings carry none (unknown, not "unmarked")`);
  const notionals = new Map<string, NotionalPart[]>();
  const rateSamples = new Map<string, number[]>();
  const pending: PendingNotional[] = [];
  let notionalRows = 0;
  for (const t of DERIV_NOTIONAL_TABLES) {
    if (!(await zip.find(t))) { ctx.log(`${ds.label}: no table ${t} in this data set; its notional amounts not read`); continue; }
    notionalRows += await streamEntry(ctx, zip, ds, t, async (row) => {
      const m = mapNotionalRow(t, row);
      if (!m) return;
      const l = notionals.get(m.holdingId);
      if (l) l.push(m.part); else notionals.set(ownCopy(m.holdingId), [m.part]);
    });
  }
  counts.notional_rows = notionalRows;
  ctx.log(`${ds.label}: ${ids.size} holdings with identifiers and ${debt.size} with debt terms read; replacing holdings for ${accessions.length} filings; ${heapWords()}`);

  const HOLD_COLS = {
    accession: 'text', series_id: 'text', as_of: 'date', holding_id: 'text', issuer_name: 'text', issuer_title: 'text', cusip: 'text',
    balance: 'numeric', units: 'text', currency: 'text', value_usd: 'numeric', pct_value: 'numeric', asset_cat: 'text', issuer_cat: 'text',
    issuer_country: 'text', is_restricted: 'boolean', fair_value_level: 'text', payoff_profile: 'text',
    isin: 'text', ticker: 'text', other_id: 'text', maturity_date: 'date', coupon_rate: 'numeric', coupon_type: 'text',
    issuer_lei: 'text', option_put_call: 'text', option_written: 'boolean', option_shares_per_contract: 'numeric', option_exercise_price: 'numeric',
    option_currency: 'text', option_expiration: 'date',
    is_cash_collateral: 'boolean', cash_collateral_usd: 'numeric',
  };
  ctx.log(`${ds.label}: one transaction begins: the delete of the ${accessions.length} filings' holdings and every insert are kept only when all of it finishes; until then every reader sees the quarter's holdings as they were`);
  ctx.markCommitted?.(false);
  try {
    await inOneTransaction(ctx.db, async (tx) => {
      const distinct = Number((await tx.query<{ n: unknown }>('SELECT count(*)::bigint AS n FROM (SELECT DISTINCT accession, holding_id FROM holdings WHERE accession = ANY($1)) d', [accessions])).rows?.[0]?.n ?? 0);
      const deleted = (await tx.query('DELETE FROM holdings WHERE accession = ANY($1)', [accessions])).rowCount ?? 0;
      const streamed = { bytes: 0 };
      let batch: Record<string, unknown>[] = [];
      let inserted = 0; let withIds = 0; let withDebt = 0;
      const flush = async () => {
        if (batch.length === 0) return;
        inserted += await bulkInsert('holdings', HOLD_COLS, batch, 'DO NOTHING', tx, 5000);
        batch = [];
      };
      const expectedBytes = (await zip.find('FUND_REPORTED_HOLDING.tsv'))?.uncompressedSize;
      counts.holding_rows_read = await streamEntry(ctx, zip, ds, 'FUND_REPORTED_HOLDING.tsv', async (row) => {
        const f = byAcc.get(row.ACCESSION_NUMBER!);
        if (!f) return;
        const h = mapHolding(row, f.series_id, f.report_date);
        const hid = h.holding_id as string | null;
        const idp = hid ? ids.get(hid) : undefined;
        const dp = hid ? debt.get(hid) : undefined;
        const id = idp === undefined ? undefined : unpackIds(idp);
        const d = dp === undefined ? undefined : unpackDebt(dp);
        if (id) withIds++;
        if (d) withDebt++;
        const op = hid ? options.get(hid) : undefined;
        const o = op === undefined ? undefined : unpackOption(op);
        const cur = (h.currency as string | null)?.toUpperCase(); const rate = num(row.EXCHANGE_RATE);
        if (cur && cur !== 'USD' && rate !== null && rate > 0) { const l = rateSamples.get(cur); if (l) l.push(rate); else rateSamples.set(ownCopy(cur), [rate]); }
        const parts = hid ? notionals.get(hid) : undefined;
        if (parts && hid && !o?.option_put_call && !isOptionCategory(row.DERIVATIVE_CAT)) {
          pending.push({ accession: f.accession, holdingId: ownCopy(hid), parts, holding: { currency: cur === undefined ? null : ownCopy(cur), exchangeRate: rate, payoff: (row.PAYOFF_PROFILE ?? '').trim().toLowerCase() === 'short' ? 'Short' : null } });
        }
        batch.push({ ...h, isin: id?.isin ?? null, ticker: id?.ticker ?? null, other_id: id?.other_id ?? null, maturity_date: d?.maturity_date ?? null, coupon_rate: d?.coupon_rate ?? null, coupon_type: d?.coupon_type ?? null,
          option_put_call: o?.option_put_call ?? null, option_written: o?.option_written ?? null, option_shares_per_contract: o?.option_shares_per_contract ?? null, option_exercise_price: o?.option_exercise_price ?? null,
          option_currency: o?.option_currency ?? null, option_expiration: o?.option_expiration ?? null,
          is_cash_collateral: lendingRead ? marks.has(hid ?? '') : null, cash_collateral_usd: hid && marks.has(hid) ? marks.get(hid) ?? null : null });
        if (batch.length >= 5000) await flush();
      }, SOURCE, streamed);
      await flush();
      ctx.log(`${ds.label}: before the commit: deleted ${deleted} holdings (${distinct} distinct), inserted ${inserted}; read ${streamed.bytes} of the holdings file's ${expectedBytes ?? 'unknown'} bytes`);
      if (accessions.length > 0 && inserted === 0) throw new Error(`refused before the commit: no holding was inserted for the ${accessions.length} filings`);
      if (streamed.bytes !== expectedBytes) throw new Error(`refused before the commit: read ${streamed.bytes} of the holdings file's ${expectedBytes ?? 'unknown'} bytes`);
      if (distinct > 0 && inserted < RELOAD_MIN_SHARE * distinct) throw new Error(`refused before the commit: inserted ${inserted} holdings, under ${Math.round(RELOAD_MIN_SHARE * 100)}% of the ${distinct} distinct holdings deleted`);
      ids.clear(); debt.clear(); options.clear(); marks.clear(); notionals.clear();
      const medians = medianRates(rateSamples); rateSamples.clear();
      const tally = newRateTally();
      const u = notionalUpdates(pending, medians, tally); pending.length = 0;
      // The new rows have no statistics yet, and on a first load the table has none at all: without them each batch below would read the whole table.
      if (u.holdingIds.length > 0) await query('ANALYZE holdings (accession, holding_id)', [], tx);
      for (let i = 0; i < u.holdingIds.length; i += 5000) {
        ctx.signal?.throwIfAborted();
        await query(NOTIONAL_UPDATE_SQL, [u.accessions.slice(i, i + 5000), u.holdingIds.slice(i, i + 5000), u.notionals.slice(i, i + 5000)], tx);
      }
      counts.holdings_with_notional = u.holdingIds.length;
      counts.notional_rate_inverted = tally.inverted;
      counts.notional_by_median_rate = tally.byMedian;
      counts.notional_unreadable = tally.unusable;
      ctx.log(`${ds.label}: notional amounts kept on ${u.holdingIds.length} derivative holdings; ${tally.inverted} of them read with the inverse of their exchange rate (filed upside down, against the quarter's median for the currency), ${tally.byMedian} with the quarter's median rate (a notional in another currency than its holding's); ${tally.unusable} left out, no usable exchange rate or amount (these read as not read, apart from reports loaded before the amounts were kept)`);
      counts.holdings = inserted;
      counts.holdings_with_identifiers = withIds;
      counts.holdings_with_debt_terms = withDebt;
      ctx.signal?.throwIfAborted();
      stopWatch();
    });
  } catch (e) {
    if (e instanceof CommitNotConfirmedError) ctx.log(`${ds.label}: the commit's outcome is not confirmed (${e.message}); the quarter stays marked not done, so the next run reloads it; ${heapWords()}`);
    else ctx.log(`${ds.label}: the transaction was rolled back: the quarter's holdings are exactly as they were before this run (${(e as Error).message ?? e}); ${heapWords()}`);
    throw e;
  }
  ctx.markCommitted?.();
  ctx.log(`${ds.label}: the transaction committed: the ${accessions.length} filings' holdings are replaced; ${heapWords()}`);
  return counts;
}

/** The quarters read when the job is not told how many: six years, for the 5-year figures with some to spare. */
const RETURN_QUARTERS = 24;

export const nportJob: Job = {
  name: 'nport',
  description: 'SEC N-PORT data sets: monthly class returns, series net assets, holdings. Params: quarters=2026q3,2026q2 | latest=N, holdings=true|false, force=true',
  async run(ctx: JobContext, params: JobParams) {
    const all = await listDatasetZips(ctx.sec, SEC_PAGES.nport, /^\d{4}q[1-4]_nport$/i);
    const wanted = listParam(params, 'quarters');
    const selected = wanted.length ? all.filter((z) => labelMatches(z, wanted)) : all.slice(0, intParam(params, 'latest', RETURN_QUARTERS));
    const holdingsQuarters = flag(params, 'holdings', false)
      ? selected.slice(0, intParam(params, 'holdingsQuarters', 1)).map((z) => z.label)
      : [];
    const force = flag(params, 'force', false);
    const totals: Record<string, number> = {};
    for (const [i, ds] of selected.entries()) {
      ctx.signal?.throwIfAborted();
      // one file alone tells how far it is by its size
      if (selected.length > 1) ctx.progress?.(i, selected.length, 'files');
      const zip = new RemoteZip(ctx.sec, ds.url);
      await zip.list();
      // completion markers: written after a load finishes, so a run that died half-way is redone rather than skipped
      const mark = (what: string, counts: Record<string, number>) => ctx.raw.save(SOURCE, `${ds.url}#${what}_DONE`, Buffer.from(JSON.stringify({ done: new Date().toISOString(), counts })), { etag: zip.head?.etag ?? null, lastModified: zip.head?.lastModified ?? null });
      if (force && holdingsQuarters.includes(ds.label)) {
        await ctx.raw.save(SOURCE, `${ds.url}#HOLDINGS_DONE`, Buffer.from(JSON.stringify({ done: false, reloadStarted: new Date().toISOString() })), { etag: null, lastModified: null });
      }
      const current = await ctx.raw.isCurrent(SOURCE, `${ds.url}#RETURNS_DONE`, zip.head?.etag ?? null, zip.head?.lastModified ?? null);
      if (current && !force) {
        ctx.log(`${ds.label}: returns already loaded (unchanged since ${current.downloaded_at}); skipping`);
      } else {
        ctx.log(`${ds.label}: loading returns and net assets`);
        const c = await loadSmallTables(ctx, zip, ds);
        for (const [k, v] of Object.entries(c)) totals[k] = (totals[k] ?? 0) + v;
        ctx.log(`${ds.label}: ${JSON.stringify(c)}`);
        await mark('RETURNS', c);
      }
      if (holdingsQuarters.includes(ds.label)) {
        const hCurrent = await ctx.raw.isCurrent(SOURCE, `${ds.url}#HOLDINGS_DONE`, zip.head?.etag ?? null, zip.head?.lastModified ?? null);
        if (hCurrent && !force) {
          ctx.log(`${ds.label}: holdings already loaded; skipping`);
        } else {
          ctx.log(`${ds.label}: streaming holdings (this takes a while)`);
          const c = await loadHoldings(ctx, zip, ds);
          for (const [k, v] of Object.entries(c)) totals[k] = (totals[k] ?? 0) + v;
          ctx.log(`${ds.label}: ${JSON.stringify(c)}`);
          await mark('HOLDINGS', c);
        }
      }
    }
    // derived: first month with a return per class and per fund
    await query(FIRST_RETURN_MONTH_SQL, [], ctx.db);
    await query(FIRST_NPORT_MONTH_SQL, [], ctx.db);
    await query(`UPDATE funds f SET latest_net_assets = x.net_assets, latest_net_assets_date = x.as_of FROM (SELECT DISTINCT ON (series_id) series_id, net_assets, as_of FROM series_net_assets ORDER BY series_id, as_of DESC) x WHERE x.series_id = f.series_id`, [], ctx.db);
    totals.quarters = selected.length;
    return totals;
  },
};
