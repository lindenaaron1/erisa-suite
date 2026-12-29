import { compositionOf } from './score.js';

/**
 * Pure: how much of one holding is left out of the mix as reinvested cash collateral: the amount its filing marks,
 * never more than the holding's own value, and only for a holding in the profile's cash bucket or its fund bucket (a
 * holding in another fund, as its filing files it: a registered fund, RF, as asset category or issuer type), where
 * reinvested cash collateral sits. A stock or a bond marked "Y" is not left out; the profile counts such holdings
 * (keptMarked). A derivative is no holding of the mix. A mark with no amount leaves nothing out (counted: noAmount).
 */
export function collateralLeftOut(value: number, amount: number | null | undefined, assetCat: string | null | undefined, issuerType: string | null | undefined): number {
  if (!(value > 0) || amount === null || amount === undefined || !Number.isFinite(amount) || !(amount > 0)) return 0;
  if (assetCat && DERIVATIVE_CATS.has(assetCat)) return 0;
  const cashOrFund = assetCat === 'STIV' || assetCat === 'RA' || assetCat === 'RF' || issuerType === 'RF';
  return cashOrFund ? Math.min(amount, value) : 0;
}
const DERIVATIVE_CATS = new Set(['DFE', 'DIR', 'DCO', 'DCR', 'DE', 'DO', 'DCM', 'DFC', 'DWO']);

/**
 * A fund's reading of its latest report's collateral (fund_profile.lending_collateral, written by every profile
 * build): whether the report's lending marks were read at its holdings load, the value left out in all (v), of it in the
 * cash bucket (cashV) and in the fund bucket (fundV), and, for collateral held in a fund the look-through reads through
 * (tV), the parts that fund's own shares spread it over (stocks, bonds, cash; U.S., foreign and emerging issuers of its
 * stocks and bonds; U.S. and foreign stocks; foreign bonds), as the look-through spreads it; with the count of marked
 * holdings kept (stocks, bonds) and of marks with no amount. Values in U.S. dollars.
 */
export interface LendingCollateral { read: boolean; v: number; cashV: number; fundV: number; tV: number; tEqV: number; tBdV: number; tCashV: number; tUsV: number; tFgnV: number; tEmV: number; tUsEqV: number; tFgnEqV: number; tFgnBdV: number; keptMarked: number; noAmount: number }
const LENDING_KEYS = ['v', 'cashV', 'fundV', 'tV', 'tEqV', 'tBdV', 'tCashV', 'tUsV', 'tFgnV', 'tEmV', 'tUsEqV', 'tFgnEqV', 'tFgnBdV', 'keptMarked', 'noAmount'] as const;

/** Pure: the stored reading, or null for anything that is not one; a figure not on file reads 0. */
export function lendingCollateralOf(json: unknown): LendingCollateral | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  const out = { read: o.read === true } as LendingCollateral;
  for (const k of LENDING_KEYS) { const n = Number(o[k] ?? 0); out[k] = Number.isFinite(n) ? n : 0; }
  return out;
}

/**
 * The fund's shares as its profile holds them (percent of its long holdings; usPct, foreignPct and emergingPct of its
 * stocks and bonds), with its long value.
 */
export interface ProfileShares { longValue: number | null; equityPct: number | null; bondPct: number | null; cashPct: number | null; otherPct: number | null; fundOfFundsPct: number | null; usPct: number | null; foreignPct: number | null; emergingPct: number | null; usEquityPct: number | null; foreignEquityPct: number | null; foreignBondPct: number | null }
/**
 * The fund's readings for the two rules: the lending collateral, and the share of its long holdings in stocks counted foreign
 * by their country that the index funds hold (with the part filed under an emerging-market country), look-through
 * included; null where not read.
 */
export interface CompositionReadings { lending: LendingCollateral | null; usIndexEquityPct: number | null; usIndexEmergingPct: number | null; usIndexTerritoryPct?: number | null }

export const US_INDEX_FUNDS: readonly string[] = Object.freeze(['IVV', 'VOO', 'IJH', 'IVOO', 'SPMD', 'IJR', 'VIOO', 'SPSM', 'IWM', 'VTWO', 'VTI', 'ITOT', 'IWV', 'SCHB']);
export interface CompositionRules { lendingCollateralLeftOut: boolean; usByIndexFunds: boolean }

/**
 * Pure: the fund's shares with the rules switched on put in. Every setting off, or a reading not on file: the shares
 * exactly as given (the same values), and no figure for the note. The collateral rule: the collateral leaves the whole and the bucket it
 * sits in (a fund read through leaves its parts too), so every other share is of what is left; a report whose marks were
 * not read is left as it is (`read` false), never moved on half-read data. The index-fund rule: the index companies' value moves from
 * foreign to U.S. in the stock shares and in the shares of stocks and bonds (and leaves the emerging share where filed
 * under an emerging-market country); nothing else. Shares below zero (a rounding of the stored figures) read 0.
 * `lendingPct` and `usIndexPct`: the share of the fund's long holdings left out, and counted as U.S., where the rule
 * applied.
 */
export function sharesWithRules(p: ProfileShares, r: CompositionReadings, rules: CompositionRules): { shares: ProfileShares; lendingPct: number | null; usIndexPct: number | null } {
  const L = num(p.longValue);
  const lend = rules.lendingCollateralLeftOut && r.lending && r.lending.read && L !== null && L > 0 && r.lending.v < L ? r.lending : null;
  const ix = rules.usByIndexFunds && L !== null && L > 0 && num(r.usIndexEquityPct) !== null ? (num(r.usIndexEquityPct)! * L) / 100 : null;
  if (!lend && ix === null) return { shares: p, lendingPct: null, usIndexPct: null };
  const ixTerr0 = ix === null ? 0 : ((num(r.usIndexTerritoryPct) ?? 0) * L!) / 100;
  if ((!lend || lend.v === 0) && (ix === null || (ix === 0 && ixTerr0 === 0))) return { shares: p, lendingPct: lend ? 0 : null, usIndexPct: ix === null ? null : num(r.usIndexEquityPct) };
  const V = (x: number | null) => (x === null ? null : (x * L!) / 100);
  const c = lend ?? { v: 0, cashV: 0, fundV: 0, tV: 0, tEqV: 0, tBdV: 0, tCashV: 0, tUsV: 0, tFgnV: 0, tEmV: 0, tUsEqV: 0, tFgnEqV: 0, tFgnBdV: 0 };
  const ixV = ix ?? 0;
  const ixEm = ix === null ? 0 : ((num(r.usIndexEmergingPct) ?? 0) * L!) / 100;
  const ixTerr = ix === null ? 0 : ((num(r.usIndexTerritoryPct) ?? 0) * L!) / 100;
  const L2 = L! - c.v;
  const tOth = Math.max(0, c.tV - c.tEqV - c.tBdV - c.tCashV);
  const eq = V(num(p.equityPct)); const bd = V(num(p.bondPct)); const cash = V(num(p.cashPct)); const oth = V(num(p.otherPct)); const fof = V(num(p.fundOfFundsPct));
  const usEq = V(num(p.usEquityPct)); const fgnEq = V(num(p.foreignEquityPct)); const fgnBd = V(num(p.foreignBondPct));
  const share = (x: number | null) => (x === null ? null : (100 * Math.max(0, x)) / L2);
  // the shares of stocks and bonds: their base is the fund's stocks and bonds (the look-through reads U.S. and foreign
  // over them)
  const sb = (num(p.equityPct) ?? 0) * L! / 100 + (num(p.bondPct) ?? 0) * L! / 100;
  const of = (x: number | null) => (x === null ? null : (x * sb) / 100);
  const usV = of(num(p.usPct)); const fgnV = of(num(p.foreignPct)); const emV = of(num(p.emergingPct));
  const us2 = usV === null ? null : usV - c.tUsV + ixV + ixTerr; const fgn2 = fgnV === null ? null : fgnV - c.tFgnV - ixV - ixTerr;
  const sb2 = Math.max(0, us2 ?? 0) + Math.max(0, fgn2 ?? 0);
  const ofSb = (x: number | null) => (x === null || us2 === null || fgn2 === null ? null : sb2 > 0 ? (100 * Math.max(0, x)) / sb2 : num(p.usPct) === null ? null : 0);
  const shares: ProfileShares = {
    longValue: L2,
    equityPct: share(eq === null ? null : eq - c.tEqV), bondPct: share(bd === null ? null : bd - c.tBdV), cashPct: share(cash === null ? null : cash - c.cashV - c.tCashV),
    otherPct: share(oth === null ? null : oth - tOth), fundOfFundsPct: share(fof === null ? null : fof - c.fundV),
    usPct: ofSb(us2), foreignPct: ofSb(fgn2), emergingPct: emV === null ? null : ofSb(emV - c.tEmV - ixEm),
    usEquityPct: share(usEq === null ? null : usEq - c.tUsEqV + ixV), foreignEquityPct: share(fgnEq === null ? null : fgnEq - c.tFgnEqV - ixV), foreignBondPct: share(fgnBd === null ? null : fgnBd - c.tFgnBdV),
  };
  return { shares, lendingPct: lend ? (100 * lend.v) / L! : null, usIndexPct: ix === null ? null : num(r.usIndexEquityPct) };
}
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const notePct = (v: number): string => (v >= 1 || v === 0 ? `${v.toFixed(0)}%` : v >= 0.05 ? `${v.toFixed(1)}%` : 'under 0.1%');
export const US_INDEX_WORDS = 'companies the broad U.S. index funds hold that its report files under another country';

/**
 * Pure: the composition criterion's figure and note with the rules the peer run in use was made with
 * (compositionRulesOf). Both off, or no reading on file: exactly compositionOf on the stored shares. On: compositionOf
 * on the shares with the rules (sharesWithRules), its note followed by what the rule did: "; securities-lending
 * collateral, X%, left out as its filing marks it" where any was left out, and, for the U.S. and international stock
 * funds whose figure reads stocks by where the company counts, "; companies the broad U.S. index funds hold that its
 * report files under another country, X%, counted as U.S. stocks" where any were.
 */
export function compositionWithRules(assetClass: string, groupCode: string, p: ProfileShares, r: CompositionReadings, rules: CompositionRules): { pct: number; note: string } | null {
  const { shares: s, lendingPct, usIndexPct } = sharesWithRules(p, r, rules);
  const comp = compositionOf(assetClass, groupCode, { equityPct: s.equityPct, bondPct: s.bondPct, cashPct: s.cashPct, foreignPct: s.foreignPct, emergingPct: s.emergingPct, usEquityPct: s.usEquityPct, foreignEquityPct: s.foreignEquityPct, foreignBondPct: s.foreignBondPct });
  if (!comp) return comp;
  let note = comp.note;
  if (lendingPct !== null && lendingPct > 0) note += `; securities-lending collateral, ${notePct(lendingPct)}, left out as its filing marks it`;
  const byStocks = assetClass === 'equity' && (groupCode.startsWith('US_') || groupCode.startsWith('INTL_') || groupCode === 'EMERGING');
  if (byStocks && usIndexPct !== null && usIndexPct > 0) note += `; ${US_INDEX_WORDS}, ${notePct(usIndexPct)}, counted as U.S. stocks`;
  return { pct: comp.pct, note };
}

export function compositionRulesOf(runSettings: unknown): CompositionRules {
  const o = runSettings && typeof runSettings === 'object' && !Array.isArray(runSettings) ? (runSettings as Record<string, unknown>) : {};
  return { lendingCollateralLeftOut: o.lendingCollateralLeftOut === true, usByIndexFunds: o.usByIndexFunds === true };
}

/**
 * Pure (the allocation bands): the three-year average stock share without the collateral, on the basis the bands use
 * (stocks, bonds and cash: cashIn 1; stocks and bonds: 0), from each report's mix without its collateral
 * (fund_style_history.mix_ex_collateral, written by the history job where the data set holds the lending table). Only
 * where every report of the window carries that reading: otherwise null, and the placement keeps the three-year share it
 * reads today (never a mix of reports read with and without the marks).
 */
export function equityShare3yXcOf(win: ReadonlyArray<{ mix_ex_collateral: unknown }>, cashIn: 0 | 1): number | null {
  if (!win.length) return null;
  const shares: number[] = [];
  for (const r of win) {
    const x = r.mix_ex_collateral as Record<string, unknown> | null;
    const e = num(x?.equity_pct); const b = num(x?.bond_pct); const c = num(x?.cash_pct);
    if (!x || e === null || b === null) return null;
    const base = e + b + cashIn * (c ?? 0);
    if (!(base > 0)) return null;
    shares.push((100 * e) / base);
  }
  return shares.reduce((a, v) => a + v, 0) / shares.length;
}

/** Pure: whether the index funds read at a universe run make the set the rule reads. */
export function usIndexSetStatus(read: ReadonlyArray<{ ticker: string; series_id: string; as_of: string | null }>, tickers: readonly string[], newest: string | null, maxAgeMonths = 12): { ok: boolean; used: Array<{ ticker: string; series_id: string; as_of: string }>; missing: string[]; why: string } {
  const months = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)));
  const used: Array<{ ticker: string; series_id: string; as_of: string }> = [];
  for (const t of tickers) {
    const f = read.find((x) => x.ticker === t && !!x.as_of);
    if (f && f.as_of && (!newest || months(f.as_of, newest) <= maxAgeMonths)) used.push({ ticker: t, series_id: f.series_id, as_of: f.as_of });
  }
  const missing = tickers.filter((t) => !used.some((u) => u.ticker === t));
  const words = (n: number) => ({ 13: 'thirteen', 14: 'fourteen' } as Record<number, string>)[n] ?? String(n);
  if (!missing.length) return { ok: true, used, missing, why: `all ${words(used.length)} index funds (${used.map((u) => `${u.ticker} ${u.as_of}`).join(', ')})` };
  if (missing.length === 1 && missing[0] === 'VTI') return { ok: true, used, missing, why: `the ${words(used.length)} index funds other than VTI, whose holdings report was not found` };
  return { ok: false, used, missing, why: `the set not read at this build: no holdings report within ${maxAgeMonths} months of the newest on file for ${missing.join(', ')} (only VTI may be missing)` };
}

/**
 * Pure: the readings a profile build writes. With the set read (usIndexSetStatus ok): this build's. With it failing (a
 * named fund other than VTI missing, or more than twelve months stale): each fund's readings of the last good build,
 * carried across the rebuild, so the figures of the peer run in use never fall back to the ones without the rule
 * without a new run; a fund with no earlier reading (new since) has none. `why` says which, naming the fund
 * missing.
 */
export function usIndexReadingsToWrite<T>(status: { ok: boolean; why: string }, computed: Map<string, T> | null, previous: Map<string, T>): { rows: Map<string, T>; carried: boolean; why: string } {
  if (status.ok && computed) return { rows: computed, carried: false, why: status.why };
  return { rows: previous, carried: true, why: `${status.why}; kept the last good build's readings for ${previous.size} fund${previous.size === 1 ? '' : 's'} instead (a fund with none from that build has none), so the figures stay those of the peer run in use until the set is read again` };
}

export function usIndexThrough(direct: ReadonlyMap<string, { ixV: number; emV: number; terrV?: number }>, links: ReadonlyArray<{ series_id: string; under: string; v: number }>, longValue: ReadonlyMap<string, number>, hasProfile: ReadonlySet<string>): Map<string, { pct: number; emPct: number; terrPct: number }> {
  let cur = new Map<string, { pct: number; emPct: number; terrPct: number }>();
  for (const [sid, L] of longValue) {
    if (!(L > 0)) continue;
    const d = direct.get(sid);
    cur.set(sid, { pct: (100 * (d?.ixV ?? 0)) / L, emPct: (100 * (d?.emV ?? 0)) / L, terrPct: (100 * (d?.terrV ?? 0)) / L });
  }
  const bySeries = new Map<string, Array<{ under: string; v: number }>>();
  for (const l of links) { if (l.under === l.series_id || !hasProfile.has(l.under)) continue; const a = bySeries.get(l.series_id) ?? []; a.push({ under: l.under, v: l.v }); bySeries.set(l.series_id, a); }
  for (let pass = 1; pass <= 2; pass++) {
    const next = new Map(cur);
    for (const [sid, ls] of bySeries) {
      const L = longValue.get(sid); if (!(L! > 0)) continue;
      const d = direct.get(sid);
      let ix = d?.ixV ?? 0; let em = d?.emV ?? 0; let terr = d?.terrV ?? 0;
      for (const l of ls) { const u = cur.get(l.under); if (!u) continue; ix += (l.v * u.pct) / 100; em += (l.v * u.emPct) / 100; terr += (l.v * u.terrPct) / 100; }
      next.set(sid, { pct: (100 * ix) / L!, emPct: (100 * em) / L!, terrPct: (100 * terr) / L! });
    }
    cur = next;
  }
  return cur;
}
