// SEC XBRL "frames" API: one request returns a concept's value for every filer in a period. Used for public float (size)
// and basic financials (value/growth) of the companies that funds hold. Plus company_tickers.json for ticker -> CIK.
import { localDate } from '../engine/business-days.js';
import { bulkInsert, query } from '../db/pool.js';
import { companyMeasures, type CompanyInput } from '../engine/company.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { BudgetReached } from '../vendors/budget.js';
import { flag, intParam } from '../jobs/types.js';

const SOURCE = 'sec-frames';

/**
 * Latest closing price for every company that reports shares outstanding, from Tiingo, so market capitalization can be
 * shares times price. One request per company; a price less than 25 days old is kept unless forced. Returns the number
 * of prices loaded.
 */
async function loadCompanyPrices(ctx: JobContext, force: boolean, limit: number): Promise<{ loaded: number; skipped: number; failed: number }> {
  const provider = ctx.prices;
  // one request per company, several thousand in all: more than the free plan allows
  if (!provider.configured() || ctx.tiingoPlan !== 'business') { ctx.log('company sizes come from the public float in the SEC filings; prices for every company need Tiingo\'s business plan'); return { loaded: 0, skipped: 0, failed: 0 }; }
  // one ticker per company: the shortest plain symbol (no warrants, units or preferred classes)
  const rows = await query<{ cik: string; ticker: string; price_date: string | null }>(
    `WITH shares AS (SELECT DISTINCT cik FROM company_facts WHERE tag = 'EntityCommonStockSharesOutstanding'),
          pick AS (SELECT DISTINCT ON (t.cik) t.cik, t.ticker FROM company_tickers t JOIN shares s ON s.cik = t.cik WHERE t.ticker !~ '[-.^]' ORDER BY t.cik, length(t.ticker), t.ticker)
     SELECT p.cik, p.ticker, cp.price_date::text FROM pick p LEFT JOIN company_prices cp ON cp.cik = p.cik ORDER BY p.cik`, [], ctx.db);
  const cutoff = new Date(Date.now() - 25 * 86_400_000).toISOString().slice(0, 10);
  const todo = rows.filter((r) => force || !r.price_date || r.price_date < cutoff).slice(0, limit);
  const skipped = rows.length - todo.length;
  const today = localDate();
  const from = new Date(Date.now() - 12 * 86_400_000).toISOString().slice(0, 10);
  let loaded = 0; let failed = 0; let consecutive = 0;
  const batch: Array<Record<string, unknown>> = [];
  for (const [i, r] of todo.entries()) {
    ctx.signal?.throwIfAborted();
    ctx.progress?.(i, todo.length, 'companies');
    try {
      const px = await provider.dailyPrices(r.ticker, from, today);
      const last = px[px.length - 1];
      if (last && last.close > 0) { batch.push({ cik: r.cik, ticker: r.ticker, price_date: last.date, close: last.close, source: 'tiingo' }); loaded += 1; }
      else failed += 1;
      consecutive = 0;
    } catch (e) {
      failed += 1; consecutive += 1;
      if (e instanceof BudgetReached || consecutive >= 25) { ctx.log(`company prices: stopping after ${loaded} loaded (${(e as Error).message}); the rest load on the next run`); break; }
    }
    if (batch.length >= 200) { await bulkInsert('company_prices', { cik: 'text', ticker: 'text', price_date: 'date', close: 'numeric', source: 'text' }, batch.splice(0), '(cik) DO UPDATE SET ticker = EXCLUDED.ticker, price_date = EXCLUDED.price_date, close = EXCLUDED.close, loaded_at = now()', ctx.db); }
  }
  if (batch.length) await bulkInsert('company_prices', { cik: 'text', ticker: 'text', price_date: 'date', close: 'numeric', source: 'text' }, batch, '(cik) DO UPDATE SET ticker = EXCLUDED.ticker, price_date = EXCLUDED.price_date, close = EXCLUDED.close, loaded_at = now()', ctx.db);
  return { loaded, skipped, failed };
}

interface Frame { taxonomy: string; tag: string; ccp: string; uom: string; data: Array<{ accn: string; cik: number; entityName: string; end: string; val: number; loc?: string }> }

/** Pure: a filer's business location from the SEC frames is in the United States ("US-TX"). */
export const locatedInUs = (loc: string | null | undefined): boolean => typeof loc === 'string' && /^US-/.test(loc);

/**
 * Pure: a U.S. company for the size scale: a domestic filer (10-K, 10-Q); with no periodic report on file, one located
 * in the U.S.
 */
export const isUsCompany = (filerType: 'domestic' | 'foreign' | null, loc: string | null | undefined): boolean => (filerType ? filerType === 'domestic' : locatedInUs(loc));

/**
 * A share price above this (dollars) is a vendor glitch (Berkshire Hathaway's class A, the highest real one, is under $1
 * million).
 */
export const MAX_SHARE_PRICE = 2_000_000;

/** A company's value may be at most this many times its public float before its market value is doubted. */
export const CAP_TO_FLOAT_MAX = 10;
/** ... when its market value is also more than this many times its revenue, or it has none. */
export const CAP_TO_REVENUE_DOUBT = 100;
/** A value above this many times revenue ... */
export const VALUE_TO_REVENUE_MAX = 400;
/** ... and above this (dollars) is impossible: a figure filed at the wrong scale. */
export const IMPOSSIBLE_ABOVE = 50e9;

/**
 * Pure: the size figures of one company with the impossible ones set aside. - A market value more than ten times the
 * public float, for a company with no revenue or with a market value more than 100 times its revenue, is a share count
 * and a price at different scales (ordinary shares counted, a depositary share priced: Akari Therapeutics at $1.4
 * trillion, BeOne Medicines at $604 billion); the public float is used. A company controlled by a parent (Southern
 * Copper, Ubiquiti) or whose price has risen since its float date (Bloom Energy) has revenue to match. - A value above
 * $50 billion and more than 400 times revenue was filed at the wrong scale (Select Water Solutions' float of $837
 * billion on $1.4 billion of revenue, Repay Holdings' $400 billion: 575 to 1,290 times revenue): the company is left
 * out. A company that mainly holds bitcoin stands at about 220 times revenue
 * with a real value, so the line is 400 times.
 */
export function plausibleSize(i: { publicFloat: number | null; marketCap: number | null; revenue: number | null }): { publicFloat: number | null; marketCap: number | null; keep: boolean; note: string | null } {
  let { publicFloat, marketCap } = i; let note: string | null = null;
  const rev = i.revenue !== null && i.revenue > 0 ? i.revenue : null;
  if (marketCap !== null && publicFloat !== null && publicFloat > 0 && marketCap > CAP_TO_FLOAT_MAX * publicFloat && (rev === null || marketCap > CAP_TO_REVENUE_DOUBT * rev)) {
    note = `market value of $${(marketCap / 1e9).toFixed(1)} billion set aside: more than ${CAP_TO_FLOAT_MAX} times the public float with ${rev === null ? 'no revenue' : `more than ${CAP_TO_REVENUE_DOUBT} times revenue`} (shares and price at different scales); the public float is used`;
    marketCap = null;
  }
  const value = marketCap ?? publicFloat;
  if (value !== null && value > IMPOSSIBLE_ABOVE && rev !== null && value > VALUE_TO_REVENUE_MAX * rev) {
    return { publicFloat, marketCap, keep: false, note: `left out: a value of $${(value / 1e9).toFixed(1)} billion is more than ${VALUE_TO_REVENUE_MAX} times revenue of $${(rev / 1e9).toFixed(2)} billion (a figure filed at the wrong scale)` };
  }
  return { publicFloat, marketCap, keep: true, note };
}

export function recentInstantFrames(today: Date, n: number): string[] {
  // last n completed calendar quarters, newest first
  const out: string[] = [];
  let y = today.getUTCFullYear();
  let q = Math.floor(today.getUTCMonth() / 3); // completed quarters so far this year (0..3)
  for (let i = 0; i < n; i++) {
    if (q === 0) { y -= 1; q = 4; }
    out.push(`CY${y}Q${q}I`);
    q -= 1;
  }
  return out;
}

/** How many of the most recent quarter-end frames are fetched again on every run. */
export const REFRESH_INSTANT_FRAMES = 6;

/**
 * Pure: whether a frame already on file should be fetched again. Yearly frames always are (late filers keep arriving); a
 * quarter-end frame is while it is among the recent ones.
 */
export function frameNeedsRefresh(frame: string, recentInstant: string[]): boolean {
  const instant = /Q[1-4]I$/.test(frame);
  return !instant || recentInstant.includes(frame);
}

/** Pure: each company's yearly figures from its own latest reported year. `years` runs newest first. */
export function latestYearFigures(years: number[], revenue: Array<Map<string, number>>, netIncome: Array<Map<string, number>>, equity: Array<Map<string, number>>): Map<string, { fiscalYear: number; revenue: number | null; revenuePrior: number | null; netIncome: number | null; netIncomePrior: number | null; equity: number | null }> {
  const out = new Map<string, { fiscalYear: number; revenue: number | null; revenuePrior: number | null; netIncome: number | null; netIncomePrior: number | null; equity: number | null }>();
  const ciks = new Set<string>();
  for (const m of [...revenue, ...netIncome]) for (const k of m.keys()) ciks.add(k);
  for (const cik of ciks) {
    // the newest year with revenue or net income on file; the last year in the list can only serve as a prior year
    let a = -1;
    for (let i = 0; i < years.length - 1; i++) { if (revenue[i]?.has(cik) || netIncome[i]?.has(cik)) { a = i; break; } }
    if (a < 0) continue;
    out.set(cik, { fiscalYear: years[a]!, revenue: revenue[a]?.get(cik) ?? null, revenuePrior: revenue[a + 1]?.get(cik) ?? null, netIncome: netIncome[a]?.get(cik) ?? null, netIncomePrior: netIncome[a + 1]?.get(cik) ?? null, equity: equity[a]?.get(cik) ?? null });
  }
  return out;
}

async function loadFrame(ctx: JobContext, taxonomy: string, tag: string, uom: string, frame: string, force: boolean): Promise<number> {
  const url = `https://data.sec.gov/api/xbrl/frames/${taxonomy}/${tag}/${uom}/${frame}.json`;
  if (!force) {
    const have = await query<{ n: number }>('SELECT COUNT(*)::int n FROM company_facts WHERE tag = $1 AND frame = $2', [tag, frame], ctx.db);
    // A quarter-end frame keeps filling for more than a year: the public float as of the end of a company's second
    // fiscal quarter is reported in its 10-K months later.
    if (have[0]!.n > 0 && !frameNeedsRefresh(frame, recentInstantFrames(new Date(), REFRESH_INSTANT_FRAMES))) return 0;
  }
  const res = await ctx.sec.fetchBody(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) { ctx.log(`frame ${tag} ${frame}: not available`); return 0; }
  if (!res.ok) throw new Error(`frame ${tag} ${frame}: HTTP ${res.status}`);
  const buf = res.body;
  await ctx.raw.save(SOURCE, url, buf);
  const j = JSON.parse(buf.toString('utf8')) as Frame;
  const rows = new Map<string, Record<string, unknown>>();
  for (const d of j.data) rows.set(String(d.cik), { cik: String(d.cik), tag, frame, period_end: d.end, val: d.val, accn: d.accn, loc: d.loc ?? null });
  const n = await bulkInsert('company_facts', { cik: 'text', tag: 'text', frame: 'text', period_end: 'date', val: 'numeric', accn: 'text', loc: 'text' }, [...rows.values()], '(cik, tag, frame) DO UPDATE SET period_end = EXCLUDED.period_end, val = EXCLUDED.val, accn = EXCLUDED.accn, loc = EXCLUDED.loc', ctx.db);
  ctx.log(`frame ${tag} ${frame}: ${rows.size} companies`);
  return n;
}

const REVENUE_TAGS = ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax'];

export const companyFactsJob: Job = {
  name: 'company-facts',
  description: 'SEC XBRL frames: public float, shares, revenue, net income, equity for all filers; company tickers; Tiingo closing prices for market capitalization; derived size and style measures. Params: force=true prices=true priceLimit=N',
  async run(ctx: JobContext, params: JobParams) {
    const force = flag(params, 'force', false);
    const turl = 'https://www.sec.gov/files/company_tickers.json';
    const tbuf = await ctx.sec.getBuffer(turl);
    await ctx.raw.save(SOURCE, turl, tbuf);
    const tj = JSON.parse(tbuf.toString('utf8')) as Record<string, { cik_str: number; ticker: string; title: string }>;
    const trows = Object.values(tj).map((t) => ({ ticker: String(t.ticker).toUpperCase(), cik: String(t.cik_str), name: t.title }));
    const tickers = await bulkInsert('company_tickers', { ticker: 'text', cik: 'text', name: 'text' }, trows, '(ticker) DO UPDATE SET cik = EXCLUDED.cik, name = EXCLUDED.name', ctx.db);

    let facts = 0;
    // Public float is reported in the 10-K as of the end of the second fiscal quarter, so the latest value for most
    // companies sits two to four quarters back; take eight quarters.
    const instants = recentInstantFrames(new Date(), 8);
    const steps = instants.length + 3;
    for (const [i, fr] of instants.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, steps, 'parts');
      facts += await loadFrame(ctx, 'dei', 'EntityPublicFloat', 'USD', fr, force);
      facts += await loadFrame(ctx, 'dei', 'EntityCommonStockSharesOutstanding', 'shares', fr, force);
    }
    const y = new Date().getUTCFullYear();
    const years = [y - 1, y - 2, y - 3];
    for (const [i, yy] of years.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(instants.length + i, steps, 'parts');
      for (const tag of REVENUE_TAGS) facts += await loadFrame(ctx, 'us-gaap', tag, 'USD', `CY${yy}`, force);
      facts += await loadFrame(ctx, 'us-gaap', 'NetIncomeLoss', 'USD', `CY${yy}`, force);
      facts += await loadFrame(ctx, 'us-gaap', 'StockholdersEquity', 'USD', `CY${yy}Q4I`, force);
    }

    // derive the profile Some filers tag the float at the wrong scale (thousands or millions off). No company is worth
    // more than about $5 trillion, so anything above $6 trillion or below $1 million is dropped.
    const latestFloat = await query<{ cik: string; val: number; period_end: string; name: string | null }>(
      `SELECT DISTINCT ON (f.cik) f.cik, f.val, f.period_end::text AS period_end, t.name
       FROM company_facts f LEFT JOIN (SELECT DISTINCT ON (cik) cik, name FROM company_tickers ORDER BY cik, ticker) t ON t.cik = f.cik
       WHERE f.tag = 'EntityPublicFloat' AND f.val BETWEEN 1e6 AND 6e12 ORDER BY f.cik, f.period_end DESC`, [], ctx.db);
    const pick = async (tags: string[], frame: string) => new Map((await query<{ cik: string; val: number }>(
      `SELECT DISTINCT ON (cik) cik, val FROM company_facts WHERE tag = ANY($1) AND frame = $2 AND val IS NOT NULL ORDER BY cik, array_position($1, tag)`, [tags, frame], ctx.db)).map((r) => [r.cik, Number(r.val)]));
    // each company's own latest reported year, not one calendar year for all
    const revByYear: Array<Map<string, number>> = []; const niByYear: Array<Map<string, number>> = []; const eqByYear: Array<Map<string, number>> = [];
    for (const yy of years) { revByYear.push(await pick(REVENUE_TAGS, `CY${yy}`)); niByYear.push(await pick(['NetIncomeLoss'], `CY${yy}`)); eqByYear.push(await pick(['StockholdersEquity'], `CY${yy}Q4I`)); }
    const yearly = latestYearFigures(years, revByYear, niByYear, eqByYear);
    const usedYears = new Map<number, number>(); for (const v of yearly.values()) usedYears.set(v.fiscalYear, (usedYears.get(v.fiscalYear) ?? 0) + 1);
    ctx.log(`yearly figures by company: ${[...usedYears.entries()].sort((a, b) => b[0] - a[0]).map(([y2, n]) => `${n} from ${y2}`).join(', ') || 'none'}`);
    const shares = new Map((await query<{ cik: string; val: number }>(`SELECT DISTINCT ON (cik) cik, val FROM company_facts WHERE tag = 'EntityCommonStockSharesOutstanding' ORDER BY cik, period_end DESC`, [], ctx.db)).map((r) => [r.cik, Number(r.val)]));
    // market capitalization: shares outstanding times the latest Tiingo close (public float is the fallback)
    const priceStats = flag(params, 'prices', true) ? await loadCompanyPrices(ctx, force, intParam(params, 'priceLimit', 6000)) : { loaded: 0, skipped: 0, failed: 0 };
    ctx.log(`company prices: ${priceStats.loaded} loaded, ${priceStats.skipped} already fresh, ${priceStats.failed} without a price`);
    const prices = new Map((await query<{ cik: string; close: number; price_date: string }>('SELECT cik, close, price_date::text FROM company_prices', [], ctx.db)).map((r) => [r.cik, { close: Number(r.close), date: r.price_date }]));
    const capOfCik = (cik: string): { cap: number | null; date: string | null } => { const s = shares.get(cik); const p = prices.get(cik); return s && p && s > 0 && p.close > 0 && p.close <= MAX_SHARE_PRICE && s * p.close >= 1e6 && s * p.close <= 6e12 ? { cap: s * p.close, date: p.date } : { cap: null, date: null }; };
    const withFloat = new Set(latestFloat.map((r) => r.cik));
    const names = new Map((await query<{ cik: string; name: string | null }>('SELECT DISTINCT ON (cik) cik, name FROM company_tickers ORDER BY cik, ticker', [], ctx.db)).map((r) => [r.cik, r.name]));
    const locOf = new Map((await query<{ cik: string; loc: string }>(`SELECT DISTINCT ON (cik) cik, loc FROM company_facts WHERE loc IS NOT NULL ORDER BY cik, period_end DESC`, [], ctx.db)).map((r) => [r.cik, r.loc]));
    // the kind of filer decides (the issuers job keeps it from the forms filed: 10-K and 10-Q, or 20-F, 40-F and 6-K);
    // the location only where no periodic report is on file yet (a new filer such as Exxon Mobil's new parent): some
    // foreign filers give a U.S. office as their address
    const filerOf = new Map((await query<{ cik: string; filer_type: 'domestic' | 'foreign' }>('SELECT cik, filer_type FROM filer_types', [], ctx.db)).map((r) => [r.cik, r.filer_type]));
    const usCompany = (cik: string) => isUsCompany(filerOf.get(cik) ?? null, locOf.get(cik));
    const foreignWithFloat = latestFloat.filter((r) => filerOf.get(r.cik) === 'foreign');
    if (foreignWithFloat.length) { ctx.log(`company profiles left out as foreign filers although a public float is on file: ${foreignWithFloat.length} (${foreignWithFloat.slice(0, 6).map((r) => r.name ?? r.cik).join(', ')})`); latestFloat.splice(0, latestFloat.length, ...latestFloat.filter((r) => filerOf.get(r.cik) !== 'foreign')); }
    const capCandidates = [...shares.keys()].filter((cik) => !withFloat.has(cik) && capOfCik(cik).cap !== null);
    const capOnly = capCandidates.filter(usCompany);
    for (const cik of capOnly) latestFloat.push({ cik, val: null as unknown as number, period_end: null as unknown as string, name: names.get(cik) ?? null });
    ctx.log(`company profiles from market value alone (no public float on file, located in the U.S.): ${capOnly.length}; left out as located outside the U.S. or with no location on file: ${capCandidates.length - capOnly.length}`);
    const sizeNotes = new Map<string, string>();
    const plausible = latestFloat.filter((r) => {
      const p = plausibleSize({ publicFloat: r.val === null ? null : Number(r.val), marketCap: capOfCik(r.cik).cap, revenue: yearly.get(r.cik)?.revenue ?? null });
      if (p.note) sizeNotes.set(r.cik, p.note);
      return p.keep;
    });
    const doubtedCap = new Set([...sizeNotes.entries()].filter(([, n]) => n.startsWith('market value')).map(([c]) => c));
    const leftOut = latestFloat.length - plausible.length;
    ctx.log(`company sizes set aside as impossible: ${doubtedCap.size} market values (public float used), ${leftOut} companies left out${sizeNotes.size ? ` (${[...sizeNotes.entries()].slice(0, 8).map(([c, n]) => `${names.get(c) ?? c}: ${n}`).join('; ')})` : ''}`);
    latestFloat.splice(0, latestFloat.length, ...plausible);
    const capUsed = (cik: string) => (doubtedCap.has(cik) ? { cap: null, date: null } : capOfCik(cik));
    const inputs: CompanyInput[] = latestFloat.map((r) => ({
      cik: r.cik, publicFloat: r.val === null ? null : Number(r.val), marketCap: capUsed(r.cik).cap, revenue: yearly.get(r.cik)?.revenue ?? null, revenuePrior: yearly.get(r.cik)?.revenuePrior ?? null,
      netIncome: yearly.get(r.cik)?.netIncome ?? null, netIncomePrior: yearly.get(r.cik)?.netIncomePrior ?? null, equity: yearly.get(r.cik)?.equity ?? null,
    }));
    const measures = companyMeasures(inputs);
    const byCik = new Map(latestFloat.map((r) => [r.cik, r]));
    const rows = measures.map((m) => {
      const r = byCik.get(m.cik)!;
      const i = inputs.find((x) => x.cik === m.cik)!;
      const mc = capUsed(m.cik);
      return { cik: m.cik, name: r.name, public_float: i.publicFloat, float_date: r.period_end, shares_out: shares.get(m.cik) ?? null, market_cap: mc.cap, cap_source: mc.cap ? 'market cap: SEC shares outstanding x Tiingo close' : 'public float (SEC)', price_date: mc.date, revenue: i.revenue, revenue_prior: i.revenuePrior, net_income: i.netIncome, net_income_prior: i.netIncomePrior, equity: i.equity, cap_percentile: m.capPercentile, value_z: m.valueZ, growth_z: m.growthZ, style_score: m.styleScore, size_note: sizeNotes.get(m.cik) ?? null };
    });
    const profiles = await bulkInsert('company_profile',
      { cik: 'text', name: 'text', public_float: 'numeric', float_date: 'date', shares_out: 'numeric', market_cap: 'numeric', cap_source: 'text', price_date: 'date', revenue: 'numeric', revenue_prior: 'numeric', net_income: 'numeric', net_income_prior: 'numeric', equity: 'numeric', cap_percentile: 'numeric', value_z: 'numeric', growth_z: 'numeric', style_score: 'numeric', size_note: 'text' },
      rows,
      '(cik) DO UPDATE SET name = EXCLUDED.name, public_float = EXCLUDED.public_float, float_date = EXCLUDED.float_date, shares_out = EXCLUDED.shares_out, market_cap = EXCLUDED.market_cap, cap_source = EXCLUDED.cap_source, price_date = EXCLUDED.price_date, revenue = EXCLUDED.revenue, revenue_prior = EXCLUDED.revenue_prior, net_income = EXCLUDED.net_income, net_income_prior = EXCLUDED.net_income_prior, equity = EXCLUDED.equity, cap_percentile = EXCLUDED.cap_percentile, value_z = EXCLUDED.value_z, growth_z = EXCLUDED.growth_z, style_score = EXCLUDED.style_score, size_note = EXCLUDED.size_note, updated_at = now()',
      ctx.db);
    const gone = await ctx.db.query('DELETE FROM company_profile WHERE NOT (cik = ANY($1::text[]))', [rows.map((r) => r.cik)]);
    ctx.log(`company profiles: ${profiles} written; ${gone.rowCount ?? 0} no longer measured removed`);
    return { company_tickers: tickers, company_facts: facts, company_prices: priceStats.loaded, company_profiles: profiles, with_market_cap: rows.filter((r) => r.market_cap).length, removed: gone.rowCount ?? 0, cap_only: capOnly.length, cap_only_outside_us: capCandidates.length - capOnly.length, sizes_set_aside: sizeNotes.size };
  },
};
