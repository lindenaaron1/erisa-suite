// Daily alerts for every monitored fund: SEC filings (free data) and, with a Tiingo key, price checks against each
// fund's benchmark ETF.
import { localDate } from '../engine/business-days.js';
import { query } from '../db/pool.js';
import { chooseAlertBenchmark, classifyFilingText, filingDetail, filingTitle, priceChecks } from '../engine/alerts.js';
import { htmlToText } from '../ingest/managers.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam } from '../jobs/types.js';

const SOURCE = 'sec-alert-filings';

/**
 * Stores an alert once. One that says its filing could not be read yet gives way to what the filing says when a later
 * run can read it.
 */
async function upsertAlert(ctx: JobContext, a: Record<string, unknown>): Promise<boolean> {
  const r = await ctx.db.query(
    `INSERT INTO alerts (alert_date, kind, severity, series_id, class_id, ticker, fund_name, title, detail, likely_event, evidence, dedupe_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (dedupe_key) DO UPDATE SET severity = EXCLUDED.severity, title = EXCLUDED.title, detail = EXCLUDED.detail, likely_event = EXCLUDED.likely_event, evidence = EXCLUDED.evidence
       WHERE alerts.status = 'open' AND alerts.evidence->>'unread' = 'true' AND EXCLUDED.evidence->>'unread' IS NULL`,
    [a.alert_date, a.kind, a.severity ?? 'review', a.series_id ?? null, a.class_id ?? null, a.ticker ?? null, a.fund_name ?? null, a.title, a.detail ?? null, a.likely_event ?? null, a.evidence ? JSON.stringify(a.evidence) : null, a.dedupe_key],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Scan the daily index for filings by registrants of monitored funds and classify each. */
export async function filingAlerts(ctx: JobContext, from: string, to: string): Promise<{ filings: number; alerts: number; blocked: string | null }> {
  const forms = ctx.settings.alerts.filingForms.map((f) => f.toUpperCase());
  const rows = await query<{ accession: string; cik: string; company_name: string | null; form_type: string; filed: string; file_name: string | null }>(
    `SELECT DISTINCT d.accession, d.cik, d.company_name, d.form_type, d.filed::text AS filed, d.file_name
     FROM filings_daily d WHERE d.filed BETWEEN $1::date AND $2::date AND UPPER(d.form_type) = ANY($3)
       AND d.cik IN (SELECT f.cik FROM funds f WHERE f.cik IS NOT NULL AND f.series_id IN (SELECT series_id FROM monitored_classes))
     ORDER BY filed DESC`,
    [from, to, forms], ctx.db,
  );
  let alerts = 0;
  let blocked: string | null = null;
  for (const r of rows) {
    const held = await query<{ series_id: string; class_id: string | null; ticker: string | null; name: string | null }>(
      `SELECT DISTINCT mc.series_id, mc.class_id, mc.ticker, f.name FROM monitored_classes mc JOIN funds f ON f.series_id = mc.series_id WHERE f.cik = $1`, [r.cik], ctx.db);
    // a filing every fund already has its alert for is not fetched again, unless it could not be read then
    const key = (series: string) => `filing|${r.accession}|${series}`;
    const known = new Set((await query<{ dedupe_key: string }>('SELECT dedupe_key FROM alerts WHERE dedupe_key = ANY($1) AND NOT (status = \'open\' AND COALESCE(evidence->>\'unread\', \'\') = \'true\')', [held.map((h) => key(h.series_id))], ctx.db)).map((a) => a.dedupe_key));
    if (held.every((h) => known.has(key(h.series_id)))) continue;
    // fetch the filing's main document and look for the fund's name and the event wording
    const folder = `https://www.sec.gov/Archives/edgar/data/${Number(r.cik)}/${r.accession.replace(/-/g, '')}`;
    let text = '';
    let docUrl: string | null = null;
    try {
      if (blocked) throw new Error('the SEC takes no requests at the moment');
      const idx = await ctx.sec.getJson<{ directory: { item: Array<{ name: string; size: string }> } }>(`${folder}/index.json`);
      const htm = idx.directory.item.filter((i) => /\.htm$/i.test(i.name) && !/-index/i.test(i.name)).sort((a, b) => Number(b.size) - Number(a.size))[0];
      if (htm) {
        docUrl = `${folder}/${htm.name}`;
        const buf = await ctx.sec.getBuffer(docUrl);
        if (buf.length < 25 * 1024 * 1024) {
          await ctx.raw.save(SOURCE, docUrl, buf);
          text = htmlToText(buf.toString('utf8'));
        }
      }
    } catch (e) {
      // blocked: every further question would wait ten minutes and get the same answer
      if (/-> (?:403|429)\b/.test((e as Error).message)) blocked ??= (e as Error).message;
      ctx.log(`${r.accession}: could not read the filing: ${(e as Error).message}`);
    }
    const cls = classifyFilingText(text.slice(0, 400_000), r.form_type);
    for (const lf of held) {
      const nameHit = lf.name ? text.toLowerCase().includes(lf.name.toLowerCase().replace(/\s+/g, ' ').slice(0, 40)) : false;
      // a 485BPOS or N-CSR covers every fund in the trust; a 497 supplement may name only some
      const relevant = !/^497/i.test(r.form_type) || nameHit || text.length === 0;
      if (!relevant) {
        // an earlier run could not read the filing and spoke of every fund of the trust
        await query(`DELETE FROM alerts WHERE dedupe_key = $1 AND status = 'open' AND evidence->>'unread' = 'true'`, [key(lf.series_id)], ctx.db);
        continue;
      }
      const sev = cls.event === 'liquidation' || cls.event === 'merger' ? 'urgent' : 'review';
      const ok = await upsertAlert(ctx, {
        alert_date: r.filed, kind: 'filing', severity: sev, series_id: lf.series_id, class_id: lf.class_id, ticker: lf.ticker, fund_name: lf.name,
        title: filingTitle(r.company_name ?? 'a fund company', r.form_type, cls.event),
        detail: filingDetail({ fund: lf.name ?? lf.ticker ?? 'the fund', named: nameHit, read: text.length > 0, phrase: cls.phrases[0] ?? null }),
        likely_event: cls.event,
        evidence: { form: r.form_type, accession: r.accession, filed: r.filed, url: docUrl ?? `${folder}/`, confidence: cls.confidence, phrases: cls.phrases, fund_named: nameHit, ...(text.length === 0 ? { unread: true } : {}) },
        dedupe_key: key(lf.series_id),
      });
      if (ok) alerts += 1;
    }
  }
  return { filings: rows.length, alerts, blocked };
}

/** Price checks for monitored funds. */
export async function priceAlerts(ctx: JobContext, asOf: string): Promise<{ checked: number; alerts: number; configured: boolean }> {
  if (!ctx.prices.configured()) return { checked: 0, alerts: 0, configured: false };
  const s = ctx.settings.alerts;
  // Each fund is checked against the ETF for its own index when it is an index fund (a manual setting first, then the
  // index named in its filings), otherwise the peer group's benchmark. The choice and its basis are
  // recorded on every alert.
  const funds = (await query<{ class_id: string; series_id: string; ticker: string; name: string | null; is_index: boolean | null; index_tracked: string | null; index_tracked_source: string | null; index_proxy_ticker: string | null; group_bench: string | null }>(
    `SELECT DISTINCT mc.class_id, mc.series_id, mc.ticker, f.name, f.is_index, f.index_tracked, f.index_tracked_source, f.index_proxy_ticker, gb.etf_ticker AS group_bench
     FROM monitored_classes mc JOIN funds f ON f.series_id = mc.series_id
     LEFT JOIN peer_groups g ON g.code = f.peer_group_code
     LEFT JOIN benchmarks gb ON gb.code = g.benchmark_code
     WHERE mc.ticker IS NOT NULL AND f.is_manual = false`, [], ctx.db)).map((f) => ({ ...f, choice: chooseAlertBenchmark({ isIndex: f.is_index, indexTracked: f.index_tracked, indexSource: f.index_tracked_source, fundProxyTicker: f.index_proxy_ticker, groupBenchmarkEtf: f.group_bench }) }));
  let alerts = 0;
  let checked = 0;
  const from = new Date(Date.parse(`${asOf}T00:00:00Z`) - 200 * 86_400_000).toISOString().slice(0, 10);
  const cache = new Map<string, Array<{ date: string; adjClose: number }>>();
  const prices = async (t: string) => {
    if (!cache.has(t)) {
      const rows = await query<{ price_date: string; adj_close: number }>(`SELECT price_date::text, adj_close FROM daily_prices WHERE ticker = $1 AND price_date >= $2::date ORDER BY price_date`, [t, from], ctx.db);
      cache.set(t, rows.map((r) => ({ date: r.price_date, adjClose: Number(r.adj_close) })));
    }
    return cache.get(t)!;
  };
  // the vendor-returns job loads the prices; a fund it has not asked for lately (the plan's limit) is not judged
  const asked = new Set((await query<{ ticker: string }>(`SELECT ticker FROM vendor_loads WHERE updated_at > now() - interval '2 days' AND status IN ('ok', 'none')`, [], ctx.db)).map((r) => r.ticker));
  let skippedIndex = 0;
  for (const f of funds) {
    if (!asked.has(f.ticker)) continue;
    const fp = await prices(f.ticker);
    const bench = f.choice.ticker;
    // an index fund with no ETF standing in for its own index is not compared with the peer group's benchmark: the gap
    // would measure index mismatch, not the fund's tracking. Only the price-feed checks (missing, stale) run for it.
    const relative = !(f.is_index && f.choice.basis === 'peer-group benchmark');
    if (!relative) skippedIndex += 1;
    const bp = relative && bench ? await prices(bench) : [];
    checked += 1;
    for (const a of priceChecks({ ticker: f.ticker, fundPrices: fp, benchPrices: bp, asOf, trail1dPct: s.trail1dPct, trail1mPct: s.trail1mPct, trackingRiseThreshold: s.trackingErrorRiseThreshold, staleDays: s.stalePriceDays })) {
      // the same condition on the same fund within the last 30 days is one alert, not one a day
      const dup = await query<{ id: number }>(`SELECT id FROM alerts WHERE kind = $1 AND ticker = $2 AND status = 'open' AND alert_date >= $3::date - interval '30 days' LIMIT 1`, [a.kind, f.ticker, asOf], ctx.db);
      if (dup.length) continue;
      const ok = await upsertAlert(ctx, { alert_date: asOf, kind: a.kind, severity: 'review', series_id: f.series_id, class_id: f.class_id, ticker: f.ticker, fund_name: f.name, title: a.title, detail: a.detail, evidence: { value: a.value, benchmark: bench, benchmark_basis: f.choice.basis, index: f.choice.index }, dedupe_key: `${a.kind}|${f.ticker}|${asOf}|${bench ?? 'none'}` });
      if (ok) alerts += 1;
    }
  }
  if (skippedIndex) ctx.log(`prices: ${skippedIndex} index funds have no stand-in ETF for their own index; only their price-feed checks ran (set the index on the fund page to enable the comparison)`);
  return { checked, alerts, configured: true };
}

export const alertsJob: Job = {
  name: 'alerts',
  description: 'Daily alerts for the plan\'s funds, saved lists and watched funds: SEC filings, and price checks when there is a Tiingo key. Params: date=YYYY-MM-DD days=7 prices=true',
  async run(ctx: JobContext, params: JobParams) {
    const asOf = params.date ?? localDate();
    const days = intParam(params, 'days', 7);
    const from = new Date(Date.parse(`${asOf}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
    const run = await query<{ id: number }>('INSERT INTO alert_runs (run_date) VALUES ($1) RETURNING id', [asOf], ctx.db);
    const f = await filingAlerts(ctx, from, asOf);
    ctx.log(`filings: ${f.filings} by registrants of monitored funds since ${from}, ${f.alerts} new alerts`);
    const p = flag(params, 'prices', true) ? await priceAlerts(ctx, asOf) : { checked: 0, alerts: 0, configured: false };
    ctx.log(p.configured ? `prices: ${p.checked} funds checked, ${p.alerts} new alerts` : 'prices: no Tiingo key; price checks skipped');
    const summary = { filings: f.filings, filing_alerts: f.alerts, price_checked: p.checked, price_alerts: p.alerts, prices_configured: p.configured ? 1 : 0 };
    await query('UPDATE alert_runs SET finished_at = now(), summary = $2 WHERE id = $1', [run[0]!.id, JSON.stringify(summary)], ctx.db);
    // not a good run: the next one looks back to the last good one, so the filings that could not be read are asked for again
    if (f.blocked) throw new Error(f.blocked);
    return summary;
  },
};
