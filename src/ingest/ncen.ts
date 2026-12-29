import { cleanTicker } from '../engine/tickers.js';
import { RemoteZip } from './remote-zip.js';
import { listDatasetZips, labelMatches, SEC_PAGES, type DatasetZip } from './sec-datasets.js';
import { parseTsv, num, str, isoDate } from './tsv.js';
import { bulkInsert, query } from '../db/pool.js';
import { refreshFundNames } from './fund-names.js';
import { NO_SERIES } from './nport.js';
import { applySecTickerRule } from './tickers.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam } from '../jobs/types.js';

const SOURCE = 'sec-ncen';

export function yn(v: string | undefined): boolean | null {
  if (v === 'Y' || v === 'true') return true;
  if (v === 'N' || v === 'false') return false;
  return null;
}

/** N-CEN fund-type items are checkboxes: blank means "not checked", so blank is false once the row exists. */
export function checkbox(v: string | undefined): boolean {
  return v === 'Y' || v === 'true';
}

/** Pure: a census row's fund-type checkboxes (Item C.3), as kept. */
export function ncenFundMarks(f: Record<string, string | undefined>): { is_etf: boolean; is_index: boolean; is_money_market: boolean; is_target_date: boolean; is_fund_of_funds: boolean; is_underlying: boolean; is_multi_inverse_index: boolean | null } {
  return {
    is_etf: checkbox(f.IS_ETF),
    is_index: checkbox(f.IS_INDEX),
    is_money_market: checkbox(f.IS_MONEY_MARKET),
    is_target_date: checkbox(f.IS_TARGET_DATE),
    is_fund_of_funds: checkbox(f.IS_FUND_OF_FUND),
    is_underlying: checkbox(f.IS_UNDERLYING_FUND),
    is_multi_inverse_index: f.IS_MULTI_INVERSE_INDEX === undefined ? null : checkbox(f.IS_MULTI_INVERSE_INDEX),
  };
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
  const submissions = parseTsv(await readAndSave('SUBMISSION.tsv'));
  const registrants = parseTsv(await readAndSave('REGISTRANT.tsv'));
  const fundInfo = parseTsv(await readAndSave('FUND_REPORTED_INFO.tsv'));
  const advisers = parseTsv(await readAndSave('ADVISER.tsv'));
  const classes = parseTsv(await readAndSave('SHARES_OUTSTANDING.tsv'));

  const subByAcc = new Map(submissions.map((r) => [r.ACCESSION_NUMBER!, r]));
  const regByAcc = new Map(registrants.map((r) => [r.ACCESSION_NUMBER!, r]));

  const regRows = new Map<string, Record<string, unknown>>();
  for (const r of registrants) {
    const cik = r.CIK ? String(Number(r.CIK)) : null;
    if (!cik) continue;
    regRows.set(cik, { cik, name: str(r.REGISTRANT_NAME), lei: str(r.LEI), file_number: str(r.FILE_NUM), company_type: str(r.INVESTMENT_COMPANY_TYPE) });
  }
  counts.registrants = await bulkInsert(
    'registrants',
    { cik: 'text', name: 'text', lei: 'text', file_number: 'text', company_type: 'text' },
    [...regRows.values()],
    '(cik) DO UPDATE SET name = COALESCE(EXCLUDED.name, registrants.name), lei = COALESCE(EXCLUDED.lei, registrants.lei), file_number = COALESCE(EXCLUDED.file_number, registrants.file_number), company_type = COALESCE(EXCLUDED.company_type, registrants.company_type), updated_at = now()',
    ctx.db,
  );

  const advByFund = new Map<string, { adviser: string | null; crd: string | null; subs: string[] }>();
  for (const a of advisers) {
    const fid = a.FUND_ID!;
    const rec = advByFund.get(fid) ?? { adviser: null, crd: null, subs: [] };
    const type = (a.ADVISER_TYPE ?? '').toLowerCase();
    const name = str(a.ADVISER_NAME);
    if (!name) continue;
    if (str(a.ADVISOR_TERMINATED_DATE)) continue;
    if (type.includes('sub')) rec.subs.push(name);
    else if (!rec.adviser) { rec.adviser = name; rec.crd = str(a.CRD_NUM); }
    advByFund.set(fid, rec);
  }

  const factRows: Record<string, unknown>[] = [];
  const fundIdToSeries = new Map<string, string>();
  for (const f of fundInfo) {
    const sid = str(f.SERIES_ID);
    if (!sid || sid === NO_SERIES) continue;
    fundIdToSeries.set(f.FUND_ID!, sid);
    const sub = subByAcc.get(f.ACCESSION_NUMBER!);
    const reg = regByAcc.get(f.ACCESSION_NUMBER!);
    const adv = advByFund.get(f.FUND_ID!);
    factRows.push({
      series_id: sid,
      accession: f.ACCESSION_NUMBER,
      period_end: isoDate(sub?.REPORT_ENDING_PERIOD),
      cik: sub?.CIK ? String(Number(sub.CIK)) : null,
      fund_name: str(f.FUND_NAME),
      ...ncenFundMarks(f),
      // Item C.7: index funds report their own tracking against their index for the fiscal year (percent)
      index_return_diff_before: num(f.RETURN_B4_FEES_AND_EXPENSES),
      index_return_diff_after: num(f.RETURN_AFTR_FEES_AND_EXPENSES),
      index_stddev_before: num(f.STDV_B4_FEES_AND_EXPENSES),
      index_stddev_after: num(f.STDV_AFTR_FEES_AND_EXPENSES),
      is_index_affiliated: yn(f.IS_INDEX_AFFILIATED),
      is_index_exclusive: yn(f.IS_INDEX_EXCLUSIVE),
      monthly_avg_net_assets: num(f.MONTHLY_AVG_NET_ASSETS),
      company_type: str(reg?.INVESTMENT_COMPANY_TYPE),
      adviser_name: adv?.adviser ?? null,
      adviser_crd: adv?.crd ?? null,
      subadvisers: adv?.subs ?? [],
      dataset: ds.label,
    });
  }
  const dedup = new Map<string, Record<string, unknown>>();
  for (const r of factRows) dedup.set(`${r.series_id}|${r.accession}`, r);
  counts.ncen_facts = await bulkInsert(
    'ncen_facts',
    { series_id: 'text', accession: 'text', period_end: 'date', cik: 'text', fund_name: 'text', is_etf: 'boolean', is_index: 'boolean', is_money_market: 'boolean', is_target_date: 'boolean', is_fund_of_funds: 'boolean', is_underlying: 'boolean', monthly_avg_net_assets: 'numeric', company_type: 'text', adviser_name: 'text', adviser_crd: 'text', subadvisers: 'text[]', dataset: 'text', index_return_diff_before: 'numeric', index_return_diff_after: 'numeric', index_stddev_before: 'numeric', index_stddev_after: 'numeric', is_index_affiliated: 'boolean', is_index_exclusive: 'boolean', is_multi_inverse_index: 'boolean' },
    [...dedup.values()],
    '(series_id, accession) DO UPDATE SET is_multi_inverse_index = EXCLUDED.is_multi_inverse_index, period_end = EXCLUDED.period_end, fund_name = EXCLUDED.fund_name, is_etf = EXCLUDED.is_etf, is_index = EXCLUDED.is_index, is_money_market = EXCLUDED.is_money_market, is_target_date = EXCLUDED.is_target_date, is_fund_of_funds = EXCLUDED.is_fund_of_funds, is_underlying = EXCLUDED.is_underlying, monthly_avg_net_assets = EXCLUDED.monthly_avg_net_assets, company_type = EXCLUDED.company_type, adviser_name = EXCLUDED.adviser_name, adviser_crd = EXCLUDED.adviser_crd, subadvisers = EXCLUDED.subadvisers, dataset = EXCLUDED.dataset, index_return_diff_before = EXCLUDED.index_return_diff_before, index_return_diff_after = EXCLUDED.index_return_diff_after, index_stddev_before = EXCLUDED.index_stddev_before, index_stddev_after = EXCLUDED.index_stddev_after, is_index_affiliated = EXCLUDED.is_index_affiliated, is_index_exclusive = EXCLUDED.is_index_exclusive',
    ctx.db,
  );

  const classRows = new Map<string, Record<string, unknown>>();
  const scRows = new Map<string, Record<string, unknown>>();
  for (const c of classes) {
    // filers write "N/A", "NONE" or an internal code where a class has no ticker; only a plain 1- to 6-letter symbol is
    // one (parentheses stripped)
    const cid = str(c.CLASS_ID);
    const sid = fundIdToSeries.get(c.FUND_ID!);
    if (!cid || !sid) continue;
    const acc = c.FUND_ID!.split('_')[0]!;
    const ticker = cleanTicker(str(c.TICKER));
    classRows.set(`${cid}|${acc}`, { class_id: cid, series_id: sid, class_name: str(c.CLASS_NAME), ticker, accession: acc });
    scRows.set(cid, { class_id: cid, series_id: sid, class_name: str(c.CLASS_NAME), ticker });
  }
  counts.ncen_classes = await bulkInsert(
    'ncen_classes',
    { class_id: 'text', series_id: 'text', class_name: 'text', ticker: 'text', accession: 'text' },
    [...classRows.values()],
    '(class_id, accession) DO UPDATE SET class_name = EXCLUDED.class_name, ticker = EXCLUDED.ticker',
    ctx.db,
  );
  counts.share_classes = await bulkInsert(
    'share_classes',
    { class_id: 'text', series_id: 'text', class_name: 'text', ticker: 'text' },
    [...scRows.values()],
    '(class_id) DO UPDATE SET class_name = COALESCE(share_classes.class_name, EXCLUDED.class_name), ticker = COALESCE(share_classes.ticker, EXCLUDED.ticker), updated_at = now()',
    ctx.db,
  );
  // make sure every series exists in funds
  const fundRows = [...dedup.values()].map((r) => ({ series_id: r.series_id, cik: r.cik, name: r.fund_name }));
  const fundDedup = new Map<string, Record<string, unknown>>();
  for (const r of fundRows) fundDedup.set(r.series_id as string, r);
  counts.funds = await bulkInsert(
    'funds',
    { series_id: 'text', cik: 'text', name: 'text' },
    [...fundDedup.values()],
    '(series_id) DO UPDATE SET cik = COALESCE(funds.cik, EXCLUDED.cik), name = COALESCE(funds.name, EXCLUDED.name), updated_at = now()',
    ctx.db,
  );
  return counts;
}

/** Copy the latest N-CEN facts per series onto funds. */
export async function refreshFundFlags(ctx: JobContext): Promise<void> {
  await refreshFundNames(ctx.db);
  await query(
    `UPDATE funds f SET
       is_etf = x.is_etf, is_index = x.is_index, is_money_market = x.is_money_market, is_target_date = x.is_target_date,
       is_fund_of_funds = x.is_fund_of_funds, is_multi_inverse_index = x.is_multi_inverse_index, adviser_name = x.adviser_name, adviser_crd = x.adviser_crd, subadviser_names = x.subadvisers,
       ncen_tracking_diff_after = x.index_return_diff_after, ncen_tracking_stddev_after = x.index_stddev_after, ncen_tracking_period_end = CASE WHEN x.index_return_diff_after IS NULL THEN NULL ELSE x.period_end END,
       updated_at = now()
     FROM (SELECT DISTINCT ON (series_id) * FROM ncen_facts ORDER BY series_id, period_end DESC NULLS LAST, right(accession, 9) DESC, accession DESC) x
     WHERE x.series_id = f.series_id`,
    [],
    ctx.db,
  );
  await query(
    `UPDATE registrants r SET company_type = x.company_type FROM (SELECT DISTINCT ON (cik) cik, company_type FROM ncen_facts WHERE cik IS NOT NULL AND company_type IS NOT NULL ORDER BY cik, period_end DESC) x WHERE x.cik = r.cik`,
    [],
    ctx.db,
  );
}

export const ncenJob: Job = {
  name: 'ncen',
  description: 'SEC N-CEN data sets: fund type flags, advisers, registrant type, classes. Params: datasets=2026q3 | latest=N, force=true',
  async run(ctx: JobContext, params: JobParams) {
    const all = await listDatasetZips(ctx.sec, SEC_PAGES.ncen, /^\d{4}q[1-4]_ncen(_\d+)?$/i);
    const wanted = listParam(params, 'datasets');
    const selected = wanted.length ? all.filter((z) => labelMatches(z, wanted)) : all.slice(0, intParam(params, 'latest', 6));
    const force = flag(params, 'force', false);
    const totals: Record<string, number> = {};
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
    await refreshFundFlags(ctx);
    await applySecTickerRule(ctx);
    totals.datasets = selected.length;
    return totals;
  },
};
