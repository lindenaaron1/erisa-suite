import type { DerivExposure } from '../engine/classify.js';
import type { JobContext } from '../jobs/types.js';
import { query } from '../db/pool.js';
import { num, str } from './tsv.js';

/**
 * The data sets' tables of notional amounts (Item C.11.c is the option table, which is not read: options are not
 * counted).
 */
export const DERIV_NOTIONAL_TABLES: readonly string[] = ['FUT_FWD_NONFOREIGNCUR_CONTRACT.tsv', 'NONFOREIGN_EXCHANGE_SWAP.tsv', 'FWD_FOREIGNCUR_CONTRACT_SWAP.tsv', 'OTHER_DERIV_NOTIONAL_AMOUNT.tsv'];

/**
 * One notional amount of a holding as filed: its amount, its currency (upper case), and its side where the row gives
 * one.
 */
export interface NotionalPart { notional: number; currency: string | null; side: 1 | -1 | null }

const upper = (v: string | undefined): string | null => { const t = str(v); return t === null ? null : t.toUpperCase(); };

/**
 * Pure: one row of a notional table. A future or forward: its side from its own payoff profile (long +, short -). A
 * swap: long when the fund receives the reference return (the receipt leg is "Other", the reference instrument) and pays
 * a rate, short when it pays the reference return, else no side of its own. A currency forward or swap: the dollar leg
 * where there is one, else the currency bought (counted long plus short only). Another derivative: its amount, no side
 * of its own. A row with no holding id or a malformed amount is left out (null).
 */
export function mapNotionalRow(table: string, row: Record<string, string | undefined>): { holdingId: string; part: NotionalPart } | null {
  const holdingId = str(row.HOLDING_ID);
  if (!holdingId) return null;
  const ok = (n: number | null): n is number => n !== null && Number.isFinite(n);
  if (table === 'FUT_FWD_NONFOREIGNCUR_CONTRACT.tsv') {
    const n = num(row.NOTIONAL_AMOUNT); if (!ok(n)) return null;
    const p = (row.PAYOFF_PROFILE ?? '').trim().toLowerCase();
    return { holdingId, part: { notional: n, currency: upper(row.CURRENCY_CODE), side: p === 'short' ? -1 : p === 'long' ? 1 : null } };
  }
  if (table === 'NONFOREIGN_EXCHANGE_SWAP.tsv') {
    const n = num(row.NOTIONAL_AMOUNT); if (!ok(n)) return null;
    const rec = (row.FIXED_OR_FLOATING_RECEIPT ?? '').trim().toLowerCase() === 'other';
    const pay = (row.FIXED_OR_FLOATING_PAYMENT ?? '').trim().toLowerCase() === 'other';
    return { holdingId, part: { notional: n, currency: upper(row.CURRENCY_CODE), side: rec && !pay ? 1 : pay && !rec ? -1 : null } };
  }
  if (table === 'FWD_FOREIGNCUR_CONTRACT_SWAP.tsv') {
    const bought = upper(row.DESC_CURRENCY_PURCHASED); const sold = upper(row.DESC_CURRENCY_SOLD);
    const [amount, currency] = bought === 'USD' ? [row.CURRENCY_PURCHASED_AMOUNT, 'USD'] : sold === 'USD' ? [row.CURRENCY_SOLD_AMOUNT, 'USD'] : [row.CURRENCY_PURCHASED_AMOUNT, bought];
    const n = num(amount); if (!ok(n)) return null;
    return { holdingId, part: { notional: n, currency, side: 1 } };
  }
  if (table === 'OTHER_DERIV_NOTIONAL_AMOUNT.tsv') {
    const n = num(row.NOTIONAL_AMOUNT); if (!ok(n)) return null;
    return { holdingId, part: { notional: n, currency: upper(row.CURRENCY_CODE), side: null } };
  }
  return null;
}

/** The derivative categories of a holding (Item C.11.a) that are options: never counted. */
const OPTION_CATS = new Set(['OPT', 'SWO', 'WAR']);
/** Pure: whether a holding's derivative category (Item C.11.a) is an option's, so its notional is never counted. */
export const isOptionCategory = (cat: string | null | undefined): boolean => OPTION_CATS.has((cat ?? '').trim().toUpperCase());

/**
 * Each currency's median exchange rate (units per dollar) over a quarter's holdings, which each holding's own rate is
 * checked against.
 */
export type RateMedians = ReadonlyMap<string, number>;

/** Pure: the median of each currency's rates (above zero); a currency with none has no median. */
export function medianRates(samples: ReadonlyMap<string, readonly number[]>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [cur, xs] of samples) {
    const v = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
    if (!v.length) continue;
    const m = v.length >> 1;
    out.set(cur.toUpperCase(), v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2);
  }
  return out;
}

/** How the rates of the holdings converted were read, counted for the load's log (one count per holding). */
export interface RateTally { holdingRate: number; inverted: number; byMedian: number; unusable: number }
export const newRateTally = (): RateTally => ({ holdingRate: 0, inverted: 0, byMedian: 0, unusable: 0 });

/** A holding's own rate is taken where it, or its inverse, is within a quarter of the median (by ratio). */
const RATE_TOLERANCE = Math.log(1.25);

/**
 * Pure: the rate (units per dollar) a notional in `currency` is converted with. Its holding's own rate only where the
 * notional is in the holding's currency: checked against the quarter's median for it, the inverse taken where the rate
 * was filed upside down (the inverse is the nearer, within a quarter), none where neither fits; unchecked where the
 * quarter has no median for it. A notional in another currency than the holding's: the quarter's median for it, else
 * none.
 */
export function usableRate(currency: string, holding: { currency?: string | null; exchangeRate?: string | number | null }, medians?: RateMedians): { rate: number; how: 'holdingRate' | 'inverted' | 'byMedian' } | null {
  const cur = currency.toUpperCase();
  const hc = (holding.currency ?? '').trim().toUpperCase();
  const r0 = typeof holding.exchangeRate === 'number' ? holding.exchangeRate : num(holding.exchangeRate ?? null);
  const r = r0 !== null && Number.isFinite(r0) && r0 > 0 ? r0 : null;
  const m = medians?.get(cur);
  if (cur === hc && r !== null) {
    if (m === undefined) return { rate: r, how: 'holdingRate' };
    const d = Math.abs(Math.log(r / m)); const di = Math.abs(Math.log(1 / r / m));
    if (d <= di) return d <= RATE_TOLERANCE ? { rate: r, how: 'holdingRate' } : null;
    return di <= RATE_TOLERANCE ? { rate: 1 / r, how: 'inverted' } : null;
  }
  return m !== undefined ? { rate: m, how: 'byMedian' } : null;
}

/**
 * Pure: a holding's notional amount in dollars, signed (long +, short -), from its parts: a part in another currency
 * than the dollar converted with the rate usableRate gives (the quarter's medians where given); each part's side its
 * own, else the amount's sign or the holding's payoff profile ("Short"). A holding with a part that cannot be converted,
 * or a malformed amount, is left out whole (none, never counted in part), and counted in `tally`. An option, swaption or
 * warrant (its option terms on file, or its derivative category) is never counted. None when there are no parts.
 */
export function derivNotionalOfHolding(parts: readonly NotionalPart[] | undefined, holding: { currency?: string | null; exchangeRate?: string | number | null; payoff?: string | null; derivativeCat?: string | null; isOption?: boolean }, medians?: RateMedians, tally?: RateTally): number | null {
  if (!parts || !parts.length || holding.isOption || isOptionCategory(holding.derivativeCat)) return null;
  const shortHolding = (holding.payoff ?? '').trim().toLowerCase() === 'short';
  let total = 0; const hows = new Set<string>();
  for (const p of parts) {
    if (!Number.isFinite(p.notional)) { if (tally) tally.unusable++; return null; }
    let n = p.notional;
    if (p.currency && p.currency.toUpperCase() !== 'USD') {
      const u = usableRate(p.currency, holding, medians);
      if (!u) { if (tally) tally.unusable++; return null; }
      n = n / u.rate; hows.add(u.how);
    }
    const sign = p.side ?? (n < 0 || shortHolding ? -1 : 1);
    total += Math.abs(n) * sign;
  }
  if (tally) { if (hows.has('inverted')) tally.inverted++; else if (hows.has('byMedian')) tally.byMedian++; else if (hows.has('holdingRate')) tally.holdingRate++; }
  return total;
}

/** A derivative holding of the stream, waiting for the quarter's medians (the pass after the holdings stream). */
export interface PendingNotional { accession: string; holdingId: string; parts: readonly NotionalPart[]; holding: { currency?: string | null; exchangeRate?: string | number | null; payoff?: string | null; derivativeCat?: string | null; isOption?: boolean } }

/**
 * Pure: the dollar notionals to keep, by filing and holding id, once the quarter's median rates are known; the left out
 * counted in `tally`.
 */
export function notionalUpdates(pending: readonly PendingNotional[], medians: RateMedians, tally?: RateTally): { accessions: string[]; holdingIds: string[]; notionals: number[] } {
  const out = { accessions: [] as string[], holdingIds: [] as string[], notionals: [] as number[] };
  for (const p of pending) {
    const n = derivNotionalOfHolding(p.parts, p.holding, medians, tally);
    if (n === null) continue;
    out.accessions.push(p.accession); out.holdingIds.push(p.holdingId); out.notionals.push(n);
  }
  return out;
}

/** The statement that keeps them ($1 filings, $2 holding ids, $3 dollar notionals), by the holding id's index. */
export const NOTIONAL_UPDATE_SQL = 'UPDATE holdings h SET deriv_notional_usd = x.n FROM unnest($1::text[], $2::text[], $3::numeric[]) AS x(acc, hid, n) WHERE h.holding_id = x.hid AND h.accession = x.acc';

/** One group of a fund's latest report (DERIV_GROUPS_SQL): its asset category, its kind, and its sums. */
export interface DerivGroup { cat: string | null; kind: 'deriv' | 'short' | 'unread' | 'option'; net: unknown; gross: unknown; short_v: unknown; n: unknown }

const val = (v: unknown): number => { const x = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(x) ? x : 0; };
const SHORT_DEBT = /^(DBT|LON|SN|ABS-)/;

/**
 * Pure: the net assets the reading divides by: the filing's own, else what its holdings' percentages give; none when
 * neither is above zero.
 */
export function navOf(r: { filed_nav: unknown; pct_nav: unknown }): number | null {
  const f = val(r.filed_nav); if (f > 0) return f;
  const p = val(r.pct_nav); return p > 0 ? p : null;
}

/**
 * Pure: a fund's reading from the groups of its latest report. The futures, forwards and swaps by asset category (equity
 * DE, interest rates DIR, credit DCR, commodities DCO, currencies DFE): long less short (net) and long plus short
 * (gross); the short sales of stocks (EC, EP) and of debt (DBT, LON, SN, ABS-), as positive amounts; each a percent of
 * net assets, rounded to 0.1; `rows`, the holdings whose notional amount was read; `unreadEq`, the equity futures and
 * swaps whose amount could not be read (no notional on file, or no usable exchange rate; never an option), on which the
 * rule stands aside. Options are not counted (a report of options alone reads zeros). A report with no derivative and no
 * short sale reads zeros. None when the net assets are not above zero, or when the report holds futures or swaps and not
 * one notional amount. A value that is not a number counts as nothing.
 */
export function derivExposureOf(groups: readonly DerivGroup[], nav: unknown): DerivExposure | null {
  const a = val(nav); if (!(a > 0)) return null;
  const e = { eqNet: 0, eqGross: 0, commNet: 0, commGross: 0, rateNet: 0, creditNet: 0, fxGross: 0, shortEq: 0, shortDebt: 0, rows: 0 };
  let unread = 0; let unreadEq = 0;
  for (const g of groups) {
    const cat = (g.cat ?? '').trim().toUpperCase();
    if (g.kind === 'unread') { unread += val(g.n); if (cat === 'DE') unreadEq += val(g.n); continue; }
    if (g.kind === 'short') {
      if (cat === 'EC' || cat === 'EP') e.shortEq += Math.abs(val(g.short_v));
      else if (SHORT_DEBT.test(cat)) e.shortDebt += Math.abs(val(g.short_v));
      continue;
    }
    if (g.kind !== 'deriv') continue;
    e.rows += val(g.n);
    const net = val(g.net); const gross = Math.abs(val(g.gross));
    if (cat === 'DE') { e.eqNet += net; e.eqGross += gross; }
    else if (cat === 'DIR') e.rateNet += net;
    else if (cat === 'DCR') e.creditNet += net;
    else if (cat === 'DCO') { e.commNet += net; e.commGross += gross; }
    else if (cat === 'DFE') e.fxGross += gross;
  }
  if (unread > 0 && e.rows === 0) return null;
  const pct = (x: number) => { const r = Math.round((1000 * x) / a) / 10; return r === 0 ? 0 : r; };
  return { eqNet: pct(e.eqNet), eqGross: pct(e.eqGross), commNet: pct(e.commNet), commGross: pct(e.commGross), rateNet: pct(e.rateNet), creditNet: pct(e.creditNet), fxGross: pct(e.fxGross), shortEq: pct(e.shortEq), shortDebt: pct(e.shortDebt), rows: e.rows, unreadEq };
}

const DERIV_CATS = "('DFE','DIR','DCO','DCR','DE','DO','DCM','DFC','DWO')";
/**
 * One filing of each fund's latest report date: the one whose net assets series_net_assets keeps for that date, else the
 * latest filed, else the greatest accession number. Shared by the two statements below (a CTE named pick, after latest).
 */
export const DERIV_PICK_SQL = `latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id),
    accs AS (SELECT DISTINCT h.series_id, h.accession, h.as_of FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of),
    pick AS (
      SELECT DISTINCT ON (a.series_id) a.series_id, a.accession, a.as_of
      FROM accs a LEFT JOIN series_net_assets sna ON sna.series_id = a.series_id AND sna.as_of = a.as_of
      LEFT JOIN nport_filings nf ON nf.accession = a.accession
      ORDER BY a.series_id, (sna.accession = a.accession) DESC NULLS LAST, nf.filing_date DESC NULLS LAST, a.accession DESC
    )`;
/**
 * Each fund's picked filing in groups: by asset category and kind ("deriv", a holding with its notional amount on file;
 * "option", a derivative with option terms and no notional; "unread", another derivative with none; "short", any other
 * holding filed short or with a value below zero), with the sums derivExposureOf reads. No values in it.
 */
export const DERIV_GROUPS_SQL = `
    WITH ${DERIV_PICK_SQL},
    k AS (
      SELECT h.series_id, COALESCE(h.asset_cat, '') AS cat, h.deriv_notional_usd AS dn, h.value_usd,
        CASE WHEN h.deriv_notional_usd IS NOT NULL THEN 'deriv'
             WHEN h.asset_cat IN ${DERIV_CATS} AND h.option_put_call IS NOT NULL THEN 'option'
             WHEN h.asset_cat IN ${DERIV_CATS} THEN 'unread'
             WHEN lower(btrim(COALESCE(h.payoff_profile, ''))) = 'short' OR h.value_usd < 0 THEN 'short'
        END AS kind
      FROM holdings h JOIN pick p ON p.series_id = h.series_id AND p.accession = h.accession AND p.as_of = h.as_of
    )
    SELECT series_id, cat, kind, SUM(dn)::float AS net, SUM(abs(dn))::float AS gross, SUM(abs(value_usd))::float AS short_v, COUNT(*)::int AS n
    FROM k WHERE kind IS NOT NULL GROUP BY series_id, cat, kind`;

/**
 * The net assets of each profile fund's picked filing: its own (series_net_assets, where it is that filing's), and what
 * its holdings' percentages give.
 */
export const DERIV_NAV_SQL = `
    WITH ${DERIV_PICK_SQL},
    pn AS (
      SELECT h.series_id, 100 * SUM(h.value_usd) / NULLIF(SUM(h.pct_value), 0) AS pnav
      FROM holdings h JOIN pick p ON p.series_id = h.series_id AND p.accession = h.accession AND p.as_of = h.as_of
      WHERE h.value_usd > 0 AND h.pct_value > 0 GROUP BY h.series_id
    )
    SELECT fp.series_id, (CASE WHEN sna.accession = p.accession THEN sna.net_assets END)::float AS filed_nav, pn.pnav::float AS pct_nav
    FROM fund_profile fp JOIN pick p ON p.series_id = fp.series_id
    LEFT JOIN series_net_assets sna ON sna.series_id = p.series_id AND sna.as_of = p.as_of
    LEFT JOIN pn ON pn.series_id = fp.series_id`;

export async function storeDerivExposure(ctx: JobContext): Promise<void> {
  const started = Date.now();
  const groups = await query<DerivGroup & { series_id: string }>(DERIV_GROUPS_SQL, [], ctx.db);
  const navs = await query<{ series_id: string; filed_nav: unknown; pct_nav: unknown }>(DERIV_NAV_SQL, [], ctx.db);
  const bySeries = new Map<string, DerivGroup[]>();
  for (const g of groups) { const l = bySeries.get(g.series_id); if (l) l.push(g); else bySeries.set(g.series_id, [g]); }
  const ids: string[] = []; const json: string[] = [];
  let withDeriv = 0; let unread = 0; let noNav = 0; let unreadEq = 0;
  for (const r of navs) {
    const nav = navOf(r);
    if (nav === null) { noNav++; continue; }
    const e = derivExposureOf(bySeries.get(r.series_id) ?? [], nav);
    if (!e) { unread++; continue; }
    if (e.rows > 0) withDeriv++;
    if ((e.unreadEq ?? 0) > 0) unreadEq++;
    ids.push(r.series_id); json.push(JSON.stringify(e));
  }
  await query(`UPDATE fund_profile p SET deriv_exposure = x.m::jsonb FROM unnest($1::text[], $2::text[]) AS x(series_id, m) WHERE p.series_id = x.series_id`, [ids, json], ctx.db);
  ctx.log(`derivatives and short sales (stored whatever the settings say): ${ids.length} funds read, ${withDeriv} of them holding futures, forwards or swaps with their notional amounts on file, ${unreadEq} of them with an equity future or swap whose amount could not be read (the rule stands aside on them); ${unread} funds' latest reports hold futures or swaps and not one notional amount (loaded before the holdings load kept them, or none convertible) and ${noNav} funds have no net assets on file: no reading for them; ${((Date.now() - started) / 1000).toFixed(1)} seconds`);
}
