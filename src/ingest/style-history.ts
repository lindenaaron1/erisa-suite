// A fund's size and style, holdings report by holdings report, for the style consistency criterion.
import { RemoteZip, tsvRowsOf } from './remote-zip.js';
import { listDatasetZips, labelMatches, SEC_PAGES, type DatasetZip } from './sec-datasets.js';
import { num, str } from './tsv.js';
import { bulkInsert, query } from '../db/pool.js';
import { filedNoEarlierSql } from './nport.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam } from '../jobs/types.js';
import { addHolding, finishStyle, newAccumulator, type StyleAccumulator } from '../engine/style-consistency.js';
import { stockTickerForMatch } from '../engine/tickers.js';
import { collateralLeftOut } from '../engine/composition-rules.js';

const SOURCE = 'sec-nport';
/** Quarterly data sets read by default: thirteen cover three years of reports and the filing lag. */
export const DEFAULT_QUARTERS = 13;

/** A real CUSIP identifies a security; filers write 000000000 or N/A where they have none. */
export const isRealCusip = (c: string | null | undefined): c is string => !!c && /^[0-9A-Z]{9}$/.test(c) && c !== '000000000' && /[0-9]/.test(c);

/**
 * U.S. issuers, U.S. territories included: Puerto Rico, Guam, the U.S. Virgin Islands, American Samoa, the Northern
 * Mariana Islands, the minor outlying islands.
 */
export const US_AND_TERRITORIES = ['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM'];
const US_SET = new Set(US_AND_TERRITORIES);
const DERIVATIVE_CATS = new Set(['DFE', 'DIR', 'DCO', 'DCR', 'DE', 'DO', 'DCM', 'DFC', 'DWO']);
const DEBT_CATS = new Set(['DBT', 'ABS-MBS', 'ABS-APCP', 'ABS-CBDO', 'ABS-O', 'LON', 'SN']);

/** One holdings report's asset mix as it is added up: long value (derivatives aside) and its parts. */
export interface MixAccumulator { long: number; equity: number; bond: number; cash: number; fund: number; eqBd: number; foreignEqBd: number; foreignEq: number }
export const newMix = (): MixAccumulator => ({ long: 0, equity: 0, bond: 0, cash: 0, fund: 0, eqBd: 0, foreignEqBd: 0, foreignEq: 0 });

/**
 * Pure: add one holding to a report's mix, sorted as the fund profile sorts holdings (a holding in another registered
 * fund is a fund holding, whatever it is filed as).
 */
export function addToMix(m: MixAccumulator, value: number, assetCat: string | null, issuerType: string | null, country: string | null): void {
  if (!(value > 0) || (assetCat && DERIVATIVE_CATS.has(assetCat))) return;
  m.long += value;
  const foreign = !!country && !US_SET.has(country);
  if (assetCat === 'STIV' || assetCat === 'RA') m.cash += value;
  else if (assetCat === 'RF' || issuerType === 'RF') m.fund += value;
  else if (assetCat === 'EC' || assetCat === 'EP') { m.equity += value; m.eqBd += value; if (foreign) { m.foreignEqBd += value; m.foreignEq += value; } }
  else if (assetCat && DEBT_CATS.has(assetCat)) { m.bond += value; m.eqBd += value; if (foreign) m.foreignEqBd += value; }
}

/** Pure: the mix as shares of long value, and the foreign share of stocks and bonds. */
export function finishMix(m: MixAccumulator): { long_value: number; equity_pct: number | null; bond_pct: number | null; cash_pct: number | null; fund_pct: number | null; foreign_pct: number | null; foreign_equity_pct: number | null } {
  if (!(m.long > 0)) return { long_value: 0, equity_pct: null, bond_pct: null, cash_pct: null, fund_pct: null, foreign_pct: null, foreign_equity_pct: null };
  const p = (x: number) => (100 * x) / m.long;
  return { long_value: m.long, equity_pct: p(m.equity), bond_pct: p(m.bond), cash_pct: p(m.cash), fund_pct: p(m.fund), foreign_pct: m.eqBd > 0 ? (100 * m.foreignEqBd) / m.eqBd : null, foreign_equity_pct: p(m.foreignEq) };
}

/**
 * One stock holding, as much of it as matching needs. `issuer` is kept only where the reported CUSIP is not a real one.
 */
export interface StockHolding { filing: number; value: number; cusip: string | null; ticker: string | null; issuer: string | null }

/**
 * Pure: fill in the tickers many filers leave out, the way the universe job does for the holdings it stores. 1. A ticker
 * reported on placeholder-CUSIP holdings of more than fifty different issuers is a filler, not a symbol: it is cleared
 * from those holdings unless the issuer's name contains it as a word. 2. Every real CUSIP takes the ticker most often
 * reported with it (ties go to the first in alphabetical order). 3. A holding with a real CUSIP and no ticker takes that
 * ticker. A U.S.
 */
export function fillTickers(holdings: StockHolding[]): { cleared: number; filled: number } {
  const issuersOf = new Map<string, Set<string>>();
  for (const h of holdings) if (h.ticker && !isRealCusip(h.cusip)) { let s = issuersOf.get(h.ticker); if (!s) { s = new Set(); issuersOf.set(h.ticker, s); } s.add(h.issuer ?? ''); }
  const filler = new Set([...issuersOf].filter(([, s]) => s.size > 50).map(([t]) => t));
  let cleared = 0;
  if (filler.size) {
    const word = new Map([...filler].map((t) => [t, new RegExp(`(^|[^A-Za-z0-9_])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_])`, 'i')]));
    for (const h of holdings) if (h.ticker && filler.has(h.ticker) && !isRealCusip(h.cusip) && !word.get(h.ticker)!.test(h.issuer ?? '')) { h.ticker = null; cleared += 1; }
  }
  const counts = new Map<string, Map<string, number>>();
  for (const h of holdings) if (h.ticker && isRealCusip(h.cusip)) { let m = counts.get(h.cusip); if (!m) { m = new Map(); counts.set(h.cusip, m); } m.set(h.ticker, (m.get(h.ticker) ?? 0) + 1); }
  const byCusip = new Map<string, string>();
  for (const [cusip, m] of counts) { let best: string | null = null; let n = 0; for (const [t, c] of m) if (c > n || (c === n && best !== null && t < best)) { best = t; n = c; } if (best) byCusip.set(cusip, best); }
  let filled = 0;
  for (const h of holdings) if (!h.ticker && isRealCusip(h.cusip)) { const t = byCusip.get(h.cusip); if (t) { h.ticker = t; filled += 1; } }
  return { cleared, filled };
}

async function streamRows(ctx: JobContext, zip: RemoteZip, ds: DatasetZip, name: string, onRow: (row: Record<string, string>) => void): Promise<number> {
  let rows = 0; let lastLog = Date.now();
  const chunks = zip.stream(name, (got, total) => { if (Date.now() - lastLog > 20_000) { ctx.log(`${ds.label} ${name}: ${(got / 1048576).toFixed(0)} of ${(total / 1048576).toFixed(0)} MB compressed, ${rows} rows`); lastLog = Date.now(); } });
  for await (const row of tsvRowsOf(chunks)) { onRow(row); rows += 1; }
  return rows;
}

/** One data set: the size and style figures of every filing's stock holdings, written to fund_style_history. */
export async function loadStyleHistory(ctx: JobContext, zip: RemoteZip, ds: DatasetZip): Promise<Record<string, number>> {
  const filings = await query<{ accession: string; series_id: string; report_date: string; filing_date: string | null }>(
    `SELECT accession, series_id, report_date::text AS report_date, filing_date::text AS filing_date FROM nport_filings WHERE dataset = $1 AND series_id IS NOT NULL AND report_date IS NOT NULL`, [ds.label], ctx.db);
  if (!filings.length) { ctx.log(`${ds.label}: no filings on file for this data set (the nport job loads them); skipped`); return { filings: 0 }; }
  const filingIndex = new Map(filings.map((f, i) => [f.accession, i]));
  const counts: Record<string, number> = { filings: filings.length };
  const marks = new Map<string, number | null>();
  const lendingRead = !!(await zip.find('SECURITIES_LENDING.tsv'));
  if (lendingRead) {
    counts.lending_rows = await streamRows(ctx, zip, ds, 'SECURITIES_LENDING.tsv', (row) => {
      const hid = str(row.HOLDING_ID);
      if (hid && String(row.IS_CASH_COLLATERAL ?? '').trim().toUpperCase() === 'Y') marks.set(hid, num(row.CASH_COLLATERAL_AMOUNT));
    });
    counts.lending_marked = marks.size;
  }
  // 1. the stock holdings of those filings
  const holdings: StockHolding[] = []; const indexOf = new Map<string, number>();
  const mixes = new Map<number, MixAccumulator>();
  const mixesXc = new Map<number, MixAccumulator>();
  counts.holding_rows = await streamRows(ctx, zip, ds, 'FUND_REPORTED_HOLDING.tsv', (row) => {
    const cat = row.ASSET_CAT;
    const filing = row.ACCESSION_NUMBER ? filingIndex.get(row.ACCESSION_NUMBER) : undefined;
    if (filing === undefined) return;
    const value = num(row.CURRENCY_VALUE);
    if (value === null || !(value > 0)) return;
    let mx = mixes.get(filing); if (!mx) { mx = newMix(); mixes.set(filing, mx); }
    addToMix(mx, value, str(cat), str(row.ISSUER_TYPE), str(row.INVESTMENT_COUNTRY));
    if (lendingRead) {
      let mxc = mixesXc.get(filing); if (!mxc) { mxc = newMix(); mixesXc.set(filing, mxc); }
      const hid0 = str(row.HOLDING_ID);
      const left = hid0 && marks.has(hid0) ? collateralLeftOut(value, marks.get(hid0), str(cat), str(row.ISSUER_TYPE)) : 0;
      addToMix(mxc, value - left, str(cat), str(row.ISSUER_TYPE), str(row.INVESTMENT_COUNTRY));
    }
    if (cat !== 'EC' && cat !== 'EP') return;
    const cusip = str(row.ISSUER_CUSIP);
    const hid = str(row.HOLDING_ID);
    if (hid) indexOf.set(hid, holdings.length);
    holdings.push({ filing, value, cusip, ticker: null, issuer: isRealCusip(cusip) ? null : str(row.ISSUER_NAME) });
  });
  counts.stock_holdings = holdings.length;
  // 2. their tickers, and a U.S. ISIN where the CUSIP is missing
  counts.identifier_rows = await streamRows(ctx, zip, ds, 'IDENTIFIERS.tsv', (row) => {
    const hid = str(row.HOLDING_ID);
    const i = hid ? indexOf.get(hid) : undefined;
    if (i === undefined) return;
    const h = holdings[i]!;
    const ticker = str(row.IDENTIFIER_TICKER);
    if (ticker && !h.ticker) h.ticker = ticker.toUpperCase();
    const isin = str(row.IDENTIFIER_ISIN);
    if (!h.cusip && isin && isin.length === 12 && isin.startsWith('US')) h.cusip = isin.slice(2, 11);
  });
  indexOf.clear();
  const fill = fillTickers(holdings);
  counts.tickers_filled = fill.filled; counts.tickers_cleared = fill.cleared;
  // 3. company figures by ticker, as the fund profile joins them; added up per filing
  const companies = await query<{ ticker: string; cap: number | null; style: number | null }>(
    `SELECT ct.ticker, cp.cap_percentile::float AS cap, cp.style_score::float AS style FROM company_tickers ct JOIN company_profile cp ON cp.cik = ct.cik WHERE cp.cap_percentile IS NOT NULL OR cp.style_score IS NOT NULL`, [], ctx.db);
  const byTicker = new Map(companies.map((c) => [c.ticker.toUpperCase(), c]));
  const acc = new Map<number, StyleAccumulator>();
  for (const h of holdings) {
    let a = acc.get(h.filing);
    if (!a) { a = newAccumulator(); acc.set(h.filing, a); }
    const c = h.ticker ? byTicker.get(stockTickerForMatch(h.ticker) ?? h.ticker) : undefined;
    addHolding(a, h.value, c?.cap ?? null, c?.style ?? null);
  }
  holdings.length = 0;
  counts.reports_with_mix = mixes.size;
  // 4. one row per fund and report date; where a report was filed twice the later filing stands
  const best = new Map<string, Record<string, unknown> & { filing_date: string }>();
  const reports = new Set<number>([...acc.keys(), ...mixes.keys()]);
  for (const i of reports) {
    const a = acc.get(i) ?? newAccumulator();
    const f = filings[i]!;
    const fig = finishStyle(a);
    const mix = finishMix(mixes.get(i) ?? newMix());
    const mixXc = lendingRead ? finishMix(mixesXc.get(i) ?? newMix()) : null;
    const key = `${f.series_id}|${f.report_date}`;
    const cur = best.get(key);
    const filed = f.filing_date ?? '';
    if (cur && cur.filing_date >= filed) continue;
    best.set(key, { series_id: f.series_id, as_of: f.report_date, accession: f.accession, dataset: ds.label, size_percentile: fig.size_percentile, style_score: fig.style_score, cap_coverage_pct: fig.cap_coverage_pct, equity_value: fig.equity_value, ...mix, mix_ex_collateral: mixXc === null ? null : JSON.stringify(mixXc), filing_date: filed });
  }
  const rows = [...best.values()].map(({ filing_date: _f, ...r }) => r);
  counts.funds = await bulkInsert('fund_style_history',
    { series_id: 'text', as_of: 'date', accession: 'text', dataset: 'text', size_percentile: 'numeric', style_score: 'numeric', cap_coverage_pct: 'numeric', equity_value: 'numeric', long_value: 'numeric', equity_pct: 'numeric', bond_pct: 'numeric', cash_pct: 'numeric', fund_pct: 'numeric', foreign_pct: 'numeric', foreign_equity_pct: 'numeric', mix_ex_collateral: 'jsonb' },
    rows, `(series_id, as_of) DO UPDATE SET accession = EXCLUDED.accession, dataset = EXCLUDED.dataset, size_percentile = EXCLUDED.size_percentile, style_score = EXCLUDED.style_score, cap_coverage_pct = EXCLUDED.cap_coverage_pct, equity_value = EXCLUDED.equity_value, long_value = EXCLUDED.long_value, equity_pct = EXCLUDED.equity_pct, bond_pct = EXCLUDED.bond_pct, cash_pct = EXCLUDED.cash_pct, fund_pct = EXCLUDED.fund_pct, foreign_pct = EXCLUDED.foreign_pct, foreign_equity_pct = EXCLUDED.foreign_equity_pct, mix_ex_collateral = EXCLUDED.mix_ex_collateral, computed_at = now() WHERE ${filedNoEarlierSql('fund_style_history')}`, ctx.db, 2000);
  counts.funds_with_size = rows.filter((r) => r.size_percentile !== null).length;
  return counts;
}

export const STYLE_DONE = 'STYLE_DONE';

/**
 * One data set of the job: read and recorded unless it already is. Returns its counts, or null when it was skipped.
 * Shared with the job that reads both histories from one download.
 */
export async function styleHistoryStep(ctx: JobContext, zip: RemoteZip, ds: DatasetZip, force: boolean): Promise<Record<string, number> | null> {
  const current = await ctx.raw.isCurrent(SOURCE, `${ds.url}#${STYLE_DONE}`, zip.head?.etag ?? null, zip.head?.lastModified ?? null);
  if (current && !force) { ctx.log(`${ds.label}: size and style already recorded (unchanged since ${current.downloaded_at}); skipping`); return null; }
  ctx.log(`${ds.label}: reading stock holdings for size and style`);
  const c = await loadStyleHistory(ctx, zip, ds);
  ctx.log(`${ds.label}: ${JSON.stringify(c)}`);
  if (c.filings) await ctx.raw.save(SOURCE, `${ds.url}#${STYLE_DONE}`, Buffer.from(JSON.stringify({ done: new Date().toISOString(), counts: c })), { etag: zip.head?.etag ?? null, lastModified: zip.head?.lastModified ?? null });
  return c;
}

/** The job's last line and counts: how much history is on file. */
export async function styleHistoryCover(ctx: JobContext, totals: Record<string, number>): Promise<void> {
  const cover = (await query<{ funds: string; reports: string }>(`SELECT COUNT(DISTINCT series_id) AS funds, COUNT(*) AS reports FROM fund_style_history WHERE size_percentile IS NOT NULL`, [], ctx.db))[0]!;
  ctx.log(`size and style history: ${cover.reports} reports for ${cover.funds} funds`);
  totals.history_funds = Number(cover.funds); totals.history_reports = Number(cover.reports);
}

export const styleHistoryJob: Job = {
  name: 'style-history',
  description: `Each fund's size and style from its holdings, report by report, for the style consistency criterion. Params: quarters=2026q3,2026q2 | latest=N (default ${DEFAULT_QUARTERS}), force=true`,
  async run(ctx: JobContext, params: JobParams) {
    const all = await listDatasetZips(ctx.sec, SEC_PAGES.nport, /^\d{4}q[1-4]_nport$/i);
    const wanted = listParam(params, 'quarters');
    const selected = wanted.length ? all.filter((z) => labelMatches(z, wanted)) : all.slice(0, intParam(params, 'latest', DEFAULT_QUARTERS));
    const force = flag(params, 'force', false);
    const totals: Record<string, number> = { quarters: 0, skipped: 0 };
    for (const [i, ds] of selected.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, selected.length, 'files');
      const zip = new RemoteZip(ctx.sec, ds.url);
      await zip.list();
      const c = await styleHistoryStep(ctx, zip, ds, force);
      if (!c) { totals.skipped! += 1; continue; }
      for (const [k, v] of Object.entries(c)) totals[k] = (totals[k] ?? 0) + v;
      totals.quarters! += 1;
    }
    await styleHistoryCover(ctx, totals);
    return totals;
  },
};
