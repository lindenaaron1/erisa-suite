import { altStrategyKind } from '../engine/classify.js';

/** The most levels of funds holding funds the completed look-through reads. */
export const MAX_LOOK_THROUGH_PASSES = 5;

/**
 * A fund's own holdings, by kind, in dollars (fund_profile.direct and long_value): what it holds other than other funds.
 */
export interface LookThroughDirect {
  longValue: number;
  eq: number; bd: number; cash: number; oth: number; fof: number;
  /**
   * stocks and bonds of U.S. and of foreign issuers, of emerging-market issuers, and foreign with securitized bonds by
   * their currency (null: the plain foreign value)
   */
  us: number; fgn: number; em: number; fgnCcy: number | null;
  /** U.S. and foreign stocks (composition, U.S. territories counted as U.S.) */
  usEq: number; fgnEq: number;
}
/** One holding in another fund, as lookThroughLinksSql finds it. */
export interface LookThroughLink {
  holder: string; v: number;
  /** the fund held, or null when none is found */
  under: string | null;
  /** how it was found: 'match' by the look-through's ticker and name tests, 'lei' by its issuer LEI */
  how: 'match' | 'lei' | null;
  /** the fund held is a money market fund (Form N-CEN) */
  mmf: boolean;
  altKind: string | null;
  heldName?: string | null;
  filed?: string | null;
}
/**
 * The completed look-through, as shares: of the fund's long holdings, and (us, foreign, emerging) of its stocks and
 * bonds.
 */
export interface FullMix {
  equityPct: number; bondPct: number; cashPct: number; otherPct: number;
  usPct: number | null; foreignPct: number | null; emergingPct: number | null; foreignPctByCurrency: number | null;
  usEquityPct: number; foreignEquityPct: number;
  /**
   * read through: in funds found and read (or counted as cash); found by LEI; held money market funds; held alternative
   * funds of the strategies the multistrategy definition counts
   */
  lookThroughPct: number; leiPct: number; mmfPct: number; altFundsPct: number;
  altKinds?: string[];
  settled?: boolean;
}

/**
 * Pure: a row of lookThroughLinksSql as completeLookThrough reads it, the held fund's strategy read from its own name,
 * and the names a link by LEI is judged by, for the profile build and the comparison alike.
 */
export function linkOf(r: { holder: unknown; v: unknown; under: unknown; how: unknown; mmf: unknown; alt_group: unknown; under_name?: unknown; issuer_name?: unknown; issuer_title?: unknown }): LookThroughLink {
  const how = r.how === 'match' || r.how === 'lei' ? r.how : null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  const filed = [text(r.issuer_title), text(r.issuer_name)].filter((t): t is string => t !== null).join(' | ');
  return { holder: String(r.holder), v: Number(r.v), under: r.under === null || r.under === undefined ? null : String(r.under), how, mmf: r.mmf === true,
    altKind: r.alt_group === true ? altStrategyKind(typeof r.under_name === 'string' ? r.under_name : null) : null,
    heldName: text(r.under_name), filed: filed === '' ? null : filed };
}

/** Words every fund name carries, which say nothing of which fund it is. */
const NAME_FILLER: ReadonlySet<string> = new Set(['fund', 'funds', 'fd', 'fds', 'trust', 'tr', 'etf', 'etfs', 'portfolio', 'portfolios', 'series', 'class', 'cl', 'shares', 'share', 'inc', 'the', 'and', 'of', 'llc', 'mutual', 'co']);
/**
 * The filers' short forms of words in fund names, read as the words (seen in the 2026q3 data set's titles: "Bd", "Glbl",
 * "VANG-TO INT-INV").
 */
const NAME_SHORT_FORMS: Readonly<Record<string, string>> = { bd: 'bond', bds: 'bond', glbl: 'global', intl: 'international', int: 'international', govt: 'government', gvt: 'government', eq: 'equity', mkts: 'markets', mkt: 'market', ter: 'term', gr: 'growth', em: 'emerging' };
const nameTokens = (t: string): string[] => t.toLowerCase().replace(/\(r\)/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length >= 2).map((w) => NAME_SHORT_FORMS[w] ?? w);
/** A holding's own words that say it is a bond fund, or a stock fund. */
const BOND_TITLE = /\b(bonds?|bd|fixed[- ]income|credit|high[- ]yield|treasur(?:y|ies)|municipal|muni|tax[- ]exempt|government|govt|mortgage|loans?|floating[- ]rate|duration)\b/i;
const STOCK_TITLE = /\b(equity|stocks?|small[- ]?cap|mid[- ]?cap|large[- ]?cap|dividend|growth|value)\b/i;

/**
 * Pure: whether a link by issuer LEI joins the holding to the fund it is. A filer can give its trust's LEI as one
 * series' own, so that every holding in a sister series whose issuer LEI is the trust's is taken for that series (the
 * 2026q3 data set: holdings of iShares bond and country ETFs taken for the iShares S&P 100 ETF; "NYLI MacKay U.S.
 * Infrastructure Bd" for the NYLIM WMC Value Fund; "Artisan High Income" for the Artisan Small Cap Fund). The link is
 * used only where (1) the held fund's own name, less the words every fund name carries and less its family's name (its
 * first word, where the holding's own words carry it too), has half or more of its words, one at least, in the holding's
 * title or issuer name (`filed`; the filers' short forms read as the words), and (2) the holding's title does not name a
 * bond fund where the held fund holds 60% or more in stocks, nor a stock fund where it holds 60% or more in bonds
 * (`held`: its own stocks and bonds as shares of its long holdings; not judged without them). A held fund with no name
 * is not used.
 */
export function leiLinkAgrees(heldName: string | null | undefined, filed: string | null | undefined, held: { equityPct: number; bondPct: number } | null): boolean {
  if (!heldName) return false;
  const have = new Set(nameTokens(filed ?? ''));
  const words = nameTokens(heldName).filter((w) => w !== 'the');
  const rest = [...new Set((words.length && have.has(words[0]!) ? words.slice(1) : words).filter((w) => !NAME_FILLER.has(w)))];
  const k = rest.filter((w) => have.has(w)).length;
  const nameAgrees = rest.length === 0 ? words.length > 0 && have.has(words[0]!) : k >= 1 && k >= rest.length / 2;
  if (!nameAgrees) return false;
  if (held) {
    const bond = BOND_TITLE.test(filed ?? ''); const stock = STOCK_TITLE.test(filed ?? '');
    if (bond && !stock && held.equityPct >= 60) return false;
    if (stock && !bond && held.bondPct >= 60) return false;
  }
  return true;
}

/**
 * Pure: every fund's completed look-through. A fund's value in each kind is its own holdings' value plus, for each fund
 * it holds, that holding's value spread in the held fund's own completed proportions (a money market fund held: cash; a
 * fund not found, or found with no holdings read and no money market mark: left out, as the look-through has always left
 * out what it could not read). Passes are repeated, each reading the funds held as the pass before left them, until no
 * share moves by more than a millionth of a point or MAX_LOOK_THROUGH_PASSES have run: so a fund of funds of funds is
 * read one level further at each pass. `settled`: whether the last pass moved nothing, so the shares are whole; false
 * when the pass limit cut a chain longer than the limit, or a ring of funds holding each other, short.
 */
export function completeLookThrough(profiles: ReadonlyMap<string, LookThroughDirect>, links: readonly LookThroughLink[], maxPasses = MAX_LOOK_THROUGH_PASSES): { mixes: Map<string, FullMix>; passes: number; settled: boolean; unsettled: string[]; leiDropped: number } {
  type V = { eq: number; bd: number; cash: number; oth: number; us: number; fgn: number; em: number; fgnCcy: number; usEq: number; fgnEq: number; read: number; lei: number; mmf: number; alt: number };
  const byHolder = new Map<string, LookThroughLink[]>();
  let leiDropped = 0;
  const heldMix = (sid: string | null) => { const p = sid ? profiles.get(sid) : undefined; return p && p.longValue > 0 ? { equityPct: (100 * p.eq) / p.longValue, bondPct: (100 * p.bd) / p.longValue } : null; };
  for (const l of links) {
    if (l.holder === l.under) continue;
    if (l.how === 'lei' && l.heldName !== undefined && !leiLinkAgrees(l.heldName, l.filed ?? null, heldMix(l.under))) { leiDropped += 1; continue; }
    const a = byHolder.get(l.holder) ?? []; a.push(l); byHolder.set(l.holder, a);
  }
  const own = (d: LookThroughDirect): V => ({ eq: d.eq, bd: d.bd, cash: d.cash, oth: d.oth, us: d.us, fgn: d.fgn, em: d.em, fgnCcy: d.fgnCcy ?? d.fgn, usEq: d.usEq, fgnEq: d.fgnEq, read: 0, lei: 0, mmf: 0, alt: 0 });
  let cur = new Map<string, V>([...profiles].map(([sid, d]) => [sid, own(d)]));
  let passes = 0; let settled = false; let movedLast = new Set<string>();
  for (let pass = 1; pass <= maxPasses; pass++) {
    passes = pass;
    const next = new Map<string, V>();
    let moved = 0; const movedNow = new Set<string>();
    for (const [sid, d] of profiles) {
      const v = own(d);
      for (const l of byHolder.get(sid) ?? []) {
        if (!(l.v > 0)) continue;
        const held = l.under ? cur.get(l.under) : undefined;
        const heldLong = l.under ? profiles.get(l.under)?.longValue ?? 0 : 0;
        if (l.under && l.altKind) v.alt += l.v;
        if (l.under && l.mmf) { v.cash += l.v; v.read += l.v; v.mmf += l.v; if (l.how === 'lei') v.lei += l.v; continue; }
        if (!held || !(heldLong > 0)) continue;
        const k = l.v / heldLong;
        v.eq += k * held.eq; v.bd += k * held.bd; v.cash += k * held.cash;
        v.oth += k * Math.max(0, heldLong - held.eq - held.bd - held.cash);
        v.us += k * held.us; v.fgn += k * held.fgn; v.em += k * held.em; v.fgnCcy += k * held.fgnCcy; v.usEq += k * held.usEq; v.fgnEq += k * held.fgnEq;
        v.read += l.v; if (l.how === 'lei') v.lei += l.v;
      }
      const before = cur.get(sid)!;
      let m = 0;
      for (const key of ['eq', 'bd', 'cash', 'oth', 'us', 'fgn', 'em', 'fgnCcy', 'usEq', 'fgnEq'] as const) m = Math.max(m, Math.abs(v[key] - before[key]) / (d.longValue || 1));
      if (m * 100 >= 1e-6) movedNow.add(sid);
      moved = Math.max(moved, m);
      next.set(sid, v);
    }
    cur = next; movedLast = movedNow;
    if (moved * 100 < 1e-6) { settled = true; break; }
  }
  const unsettledSet = new Set<string>();
  if (!settled) {
    const holdersOf = new Map<string, string[]>();
    for (const [holder, ls] of byHolder) for (const l of ls) if (l.under) { const a = holdersOf.get(l.under) ?? []; a.push(holder); holdersOf.set(l.under, a); }
    const todo = [...movedLast];
    while (todo.length) { const s = todo.pop()!; if (unsettledSet.has(s)) continue; unsettledSet.add(s); for (const h of holdersOf.get(s) ?? []) if (!unsettledSet.has(h)) todo.push(h); }
  }
  const mixes = new Map<string, FullMix>();
  for (const [sid, d] of profiles) {
    const v = cur.get(sid)!; const L = d.longValue;
    if (!(L > 0)) continue;
    const sb = v.us + v.fgn;
    const altKinds = [...new Set((byHolder.get(sid) ?? []).filter((l) => l.v > 0 && l.under && l.altKind).map((l) => l.altKind!))].sort();
    mixes.set(sid, {
      equityPct: (100 * v.eq) / L, bondPct: (100 * v.bd) / L, cashPct: (100 * v.cash) / L, otherPct: (100 * v.oth) / L,
      usPct: sb > 0 ? (100 * v.us) / sb : null, foreignPct: sb > 0 ? (100 * v.fgn) / sb : null, emergingPct: sb > 0 ? (100 * v.em) / sb : null, foreignPctByCurrency: sb > 0 ? (100 * v.fgnCcy) / sb : null,
      usEquityPct: (100 * v.usEq) / L, foreignEquityPct: (100 * v.fgnEq) / L,
      lookThroughPct: (100 * v.read) / L, leiPct: (100 * v.lei) / L, mmfPct: (100 * v.mmf) / L, altFundsPct: (100 * v.alt) / L, altKinds,
      settled: !unsettledSet.has(sid),
    });
  }
  return { mixes, passes, settled, unsettled: [...unsettledSet].sort(), leiDropped };
}

/**
 * Pure: a fund_profile row (its long holdings and its own holdings by kind, the direct jsonb) as completeLookThrough
 * reads it; a value not on file counts 0 (the foreign value by currency: none).
 */
export function directFromProfile(r: { long_value: unknown; direct: Record<string, unknown> | null }): LookThroughDirect {
  const n = (v: unknown): number => { const x = Number(v); return v === null || v === undefined || !Number.isFinite(x) ? 0 : x; };
  const d = r.direct ?? {};
  return { longValue: n(r.long_value), eq: n(d.eq_v), bd: n(d.bd_v), cash: n(d.cash_v), oth: n(d.oth_v), fof: n(d.fof_v), us: n(d.us_v), fgn: n(d.fgn_v), em: n(d.em_v),
    fgnCcy: d.fgn_v_ccy === undefined || d.fgn_v_ccy === null ? null : n(d.fgn_v_ccy), usEq: n(d.us_eq_v), fgnEq: n(d.fgn_eq_v) };
}

/**
 * Pure: the option reading of one fund from a row of optionReadingSql: the counts, and the written calls' and the
 * purchased puts' cover in percent of its net assets (the filing's own), else of `longValue`, rounded to a tenth; none
 * when neither is above zero, and none when any option's terms are not plain.
 */
export function optionReadingOf(r: { written_calls: unknown; purchased_puts: unknown; written_puts: unknown; purchased_calls: unknown; wc_notional: unknown; net_assets: unknown; pp_notional?: unknown; unplain?: unknown; expirations?: unknown; strikes?: unknown; wc_min_px?: unknown; pp_max_px?: unknown }, longValue: number | null): OptionReadingRow {
  const n = (v: unknown): number => { const x = Number(v); return v === null || v === undefined || !Number.isFinite(x) ? 0 : x; };
  const orNull = (v: unknown): number | null => { const x = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(x) ? null : x; };
  const nav = n(r.net_assets) > 0 ? n(r.net_assets) : longValue !== null && longValue > 0 ? longValue : 0;
  const unplain = n(r.unplain);
  const cover = (notional: unknown) => (nav > 0 && unplain === 0 ? Math.round((1000 * n(notional)) / nav) / 10 : null);
  return { writtenCalls: n(r.written_calls), purchasedPuts: n(r.purchased_puts), writtenPuts: n(r.written_puts), purchasedCalls: n(r.purchased_calls),
    writtenCallCoverPct: cover(r.wc_notional), unplainOptions: unplain, purchasedPutCoverPct: cover(r.pp_notional),
    expirations: orNull(r.expirations), strikes: orNull(r.strikes), lowestWrittenCallStrike: orNull(r.wc_min_px), highestPurchasedPutStrike: orNull(r.pp_max_px) };
}
/** The option reading as stored (the same shape as OptionReading in src/engine/classify.ts). */
export interface OptionReadingRow {
  writtenCalls: number; purchasedPuts: number; writtenPuts: number; purchasedCalls: number; writtenCallCoverPct: number | null;
  unplainOptions: number; purchasedPutCoverPct: number | null; expirations: number | null; strikes: number | null;
  lowestWrittenCallStrike: number | null; highestPurchasedPutStrike: number | null;
}

/**
 * The completed look-through's links: each holding of the latest reports that the look-through takes as a holding in
 * another fund (holding_funds, which findFundHoldings fills at every profile build), with the fund held: the one its
 * ticker and name tests found, else the one active fund whose own LEI (funds.lei, from its Form N-PORT filings) is the
 * holding's issuer LEI, never the holder itself and never a LEI two active funds carry; whether that fund is a money
 * market fund (Form N-CEN), whether its group in effect is an alternatives group, and its name; and the holding's issuer
 * name and title. Read only.
 */
export function lookThroughLinksSql(): string {
  return `
    WITH lei AS (
      SELECT lei, MIN(series_id) AS series_id FROM funds WHERE status = 'active' AND lei ~ '^[A-Z0-9]{20}$' GROUP BY lei HAVING COUNT(*) = 1
    ),
    fh AS (
      SELECT hf.series_id AS holder, h.value_usd AS v, hf.under_series_id, h.issuer_lei, h.issuer_name, h.issuer_title
      FROM holding_funds hf JOIN holdings h ON h.id = hf.holding_id
      WHERE h.value_usd > 0
    ),
    x AS (
      SELECT fh.holder, fh.v, fh.issuer_name, fh.issuer_title,
        COALESCE(fh.under_series_id, CASE WHEN lei.series_id <> fh.holder THEN lei.series_id END) AS under,
        CASE WHEN fh.under_series_id IS NOT NULL THEN 'match' WHEN lei.series_id <> fh.holder THEN 'lei' END AS how
      FROM fh LEFT JOIN lei ON fh.under_series_id IS NULL AND lei.lei = upper(btrim(fh.issuer_lei))
    )
    SELECT x.holder, x.v::float AS v, x.under, x.how,
      COALESCE(u.is_money_market, false) AS mmf,
      COALESCE(u.peer_group_code ~ '^ALT(ERNATIVES$|_)', false) AS alt_group,
      u.name AS under_name, x.issuer_name, x.issuer_title
    FROM x LEFT JOIN funds u ON u.series_id = x.under`;
}

/**
 * The option reading's statement: for each fund's latest report, its equity options (asset category DE with option
 * terms) by put or call and written or purchased, the written calls' notional (contracts times shares per contract times
 * exercise price; a balance filed in shares counts its shares once), and the fund's net assets as its own filing gives
 * them (each holding's value over the percent of net assets the filing gives it, Form N-PORT Item C.2.d, summed over the
 * report's holdings with a positive value and percent), which the store divides the notional by (the profile's long
 * holdings where no percent is on file). Read only; it needs no table but the holdings. `series`: only the funds given
 * as $1 (text[]), for a reader that must stay within a time limit (the comparison); the profile build reads every fund.
 */
export function optionReadingSql(opts: { series?: boolean } = {}): string {
  return `
    WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings ${opts.series ? 'WHERE series_id = ANY($1::text[]) ' : ''}GROUP BY series_id),
    rep AS (
      SELECT h.series_id, h.as_of, h.option_put_call AS pc, h.option_written AS w, h.units, h.balance, h.option_shares_per_contract AS sh, h.option_exercise_price AS px,
        h.option_expiration AS exp, COALESCE(NULLIF(upper(btrim(h.option_currency)), ''), 'USD') AS ocur, upper(btrim(h.currency)) AS currency, h.asset_cat, h.value_usd, h.pct_value
      FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
    ),
    nav AS (
      SELECT series_id, 100 * SUM(value_usd) / NULLIF(SUM(pct_value), 0) AS net_assets FROM rep WHERE value_usd > 0 AND pct_value > 0 GROUP BY series_id
    ),
    opt AS (
      SELECT rep.*,
        COALESCE(currency = 'USD' AND ocur = 'USD' AND px > 0
          AND (CASE WHEN w THEN balance < 0 ELSE balance > 0 END) AND (units = 'NS' OR (units = 'NC' AND sh > 0)), false) AS plain,
        abs(balance) * (CASE WHEN units = 'NC' THEN sh ELSE 1 END) * px AS notional
      FROM rep WHERE asset_cat = 'DE' AND pc IS NOT NULL AND w IS NOT NULL
    ),
    agg AS (
      SELECT series_id,
        COUNT(*) FILTER (WHERE pc = 'call' AND w) AS written_calls,
        COUNT(*) FILTER (WHERE pc = 'put' AND NOT w) AS purchased_puts,
        COUNT(*) FILTER (WHERE pc = 'put' AND w) AS written_puts,
        COUNT(*) FILTER (WHERE pc = 'call' AND NOT w) AS purchased_calls,
        COUNT(*) FILTER (WHERE NOT plain) AS unplain,
        COALESCE(SUM(notional) FILTER (WHERE plain AND pc = 'call' AND w), 0) AS wc_notional,
        COALESCE(SUM(notional) FILTER (WHERE plain AND pc = 'put' AND NOT w), 0) AS pp_notional,
        CASE WHEN COUNT(*) FILTER (WHERE exp IS NULL) > 0 THEN NULL ELSE COUNT(DISTINCT exp) END AS expirations,
        COUNT(DISTINCT px) FILTER (WHERE px > 0) AS strikes,
        MIN(px) FILTER (WHERE pc = 'call' AND w) AS wc_min_px,
        MAX(px) FILTER (WHERE pc = 'put' AND NOT w) AS pp_max_px
      FROM opt GROUP BY series_id
    )
    SELECT agg.*, nav.net_assets FROM agg LEFT JOIN nav ON nav.series_id = agg.series_id`;
}
