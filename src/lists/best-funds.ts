import { fundName } from '../funds/fund-name.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { query, withTransaction, type Queryable } from '../db/pool.js';
import { moneyMarketMonth, runUniverse, type UniverseRow } from '../universe/universe.js';
import { parseFilters } from '../engine/universe-filters.js';
import { peerMedians } from '../funds/fund-sheet.js';
import { SCORE_NAME } from '../config/names.js';
import { isAltGroup, isTradingGroup, targetDateGroupName } from '../engine/classify.js';

export const BEST_FUNDS_LIST_NAME = 'Best Funds';
export const BEST_FUNDS_PURPOSE = 'best_funds';

export interface Candidate {
  class_id: string; series_id: string; ticker: string | null; name: string | null; class_name: string | null; family: string | null; group_code: string | null;
  score: number | null; scored: boolean | null; net_expense_ratio: number | null; net_assets: number | null; has_distribution_fee: boolean; ips_passed: boolean | null; closed: boolean;
  /** the fund's own peer group median expense when the list group folds several groups together */
  median?: number | null;
  /** the test family the screen used for the fund, and what it follows when it is an index fund */
  fund_type?: string | null; index_tracked?: string | null; index_proxy_ticker?: string | null;
}

export function monthLabel(month: string | null | undefined): string {
  if (!month) return '';
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Pure: whether a group gets a row on the list. */
export const UNLISTED_SECTOR_GROUPS: readonly string[] = ['SECTOR_DIGITAL_ASSETS', 'SECTOR_ENERGY_LP'];
export const UNLISTED_OTHER_GROUPS: readonly string[] = [];
export function isListedGroup(code: string): boolean {
  return !isTradingGroup(code) && !isAltGroup(code) && !UNLISTED_SECTOR_GROUPS.includes(code) && !UNLISTED_OTHER_GROUPS.includes(code);
}
/**
 * Pure: the groups that get a row on the list, from the active groups the rebuild reads: odd target-date vintages folded
 * into the nearest standard one, and the trading groups left out (isListedGroup).
 */
export function listedGroupsOf(all: ReadonlyArray<{ code: string; name: string }>): Array<{ code: string; name: string }> {
  const groups = all.filter((g) => listVintageGroup(g.code) === g.code && isListedGroup(g.code));
  for (const g of all) { const to = listVintageGroup(g.code); if (to !== g.code && !groups.some((x) => x.code === to)) groups.push({ code: to, name: targetDateGroupName(Number(/^TDF_(\d+)$/.exec(to)?.[1] ?? 0)) }); }
  return groups;
}

/** Leveraged and inverse products by name or family; "ultra-short" bond funds are ordinary and stay. */
export function isLeveragedOrInverse(name: string | null | undefined, family: string | null | undefined): boolean {
  const n = name ?? ''; const f = family ?? '';
  if (/\bleveraged\b|\binverse\b|\b-?[23]x\b|\bbear\b/i.test(n)) return true;
  if (/proshares|direxion|rydex/i.test(f) || /^(proshares|direxion)\b/i.test(n)) return true;
  return false;
}

/**
 * Share classes a plan cannot buy: internal classes used inside other funds or separately managed accounts (a zero
 * expense ratio, "Series" and "SMACS" funds, completion and central funds, market liquidity, securities lending, cash
 * collateral and cash funds, pooled portfolios, Z classes).
 */
export function isInternalClass(name: string | null | undefined, className: string | null | undefined, expense: number | null | undefined): boolean {
  if (expense !== null && expense !== undefined && Number(expense) === 0) return true;
  const n = name ?? ''; const c = className ?? '';
  if (/\bSMACS\b|\bSeries\s+[A-Z][a-z]|Fidelity Series|Fidelity SAI\b|Six Circles|\bCompletion\b|\bCentral (Fund|Trust)\b|\bMarket Liquidity\b|\bSecurities Lending\b|\bCash Collateral\b|\bCash Funds?\b|\bPooled Portfolio\b/i.test(n)) return true;
  // class W of the funds named "... Series" is for accounts their adviser manages itself
  if (/\bSeries$/i.test(n.trim()) && /^class w$/i.test(c.trim())) return true;
  if (/Fixed Income SHares|Allocation Target Shares|\bSMA (Shares|Class|Series|Portfolio)\b|\bManaged Accounts? (Series|Portfolios?|Trust|Shares)\b/i.test(`${n} ${c}`)) return true;
  if (/\bSeries\s+[A-Z]{1,3}\b(?![a-z])/.test(n) || /\bSeries\s+[A-Z]{1,3}\b(?![a-z])/.test(c)) return true;
  if (/(^|[\s-])(class\s+)?[ZG](\s+(class|shares))?$/i.test(c.trim()) || /\b529\b/.test(c) || /\b529\b/.test(n)) return true;
  return false;
}

/**
 * Whether a share class may be named as another choice for the plan: no internal class, no leveraged or inverse fund and
 * no fee for selling. What the person entered by hand is theirs to judge.
 */
export function isChoiceForPlan(c: { name: string | null; class_name: string | null; adviser_name: string | null; net_expense_ratio: number | null; fee_12b1: number | null; other_distribution_fee: number | null; is_manual: boolean | null }): boolean {
  if (c.is_manual) return true;
  if (Number(c.fee_12b1 ?? 0) > 0 || Number(c.other_distribution_fee ?? 0) > 0) return false;
  return !isLeveragedOrInverse(c.name, c.adviser_name) && !isInternalClass(c.name, c.class_name, c.net_expense_ratio);
}

export const BEST_FUNDS_DESCRIPTION = 'Rebuilt after every scoring run: in each peer group (except the alternatives groups and the digital-asset and energy-partnership sector groups), the fund with the lowest ' + SCORE_NAME + ' among funds below the group median expense that pass every test, in its cheapest share class without a distribution fee.';

export function unlistedRemovals(prev: ReadonlyArray<{ group_code: string; group_name: string | null; class_id: string | null; ticker: string | null; series_id?: string | null; as_of_month?: string | null }>, inRebuild?: ReadonlySet<string>): Array<Record<string, unknown>> {
  return prev.filter((p) => p.class_id && (!isListedGroup(p.group_code) || (inRebuild && !inRebuild.has(p.group_code)))).map((p) => {
    const why = !isListedGroup(p.group_code)
      ? `${p.ticker ?? p.class_id} was the pick of "${p.group_name ?? p.group_code}", a group the list no longer picks in: no picks in the alternatives groups, or in the digital-asset and energy-partnership sector groups.`
      : `${p.ticker ?? p.class_id} was the pick of "${p.group_name ?? p.group_code}", a peer group no longer in use, so the list no longer picks in it.`;
    return { group_code: p.group_code, group_name: p.group_name ?? p.group_code, as_of_month: p.as_of_month ?? null, folded_from: null, class_id: null, series_id: null, ticker: null, fund_name: null, class_name: null, score: null, net_expense_ratio: null, group_median_expense: null, net_assets: null, candidates: 0, reason: why, change: 'removed', prior_class_id: p.class_id, prior_ticker: p.ticker, change_reason: why };
  });
}

/** Pure: why a group's pick counts as added. */
export function addedReason(before: { class_id: string | null; on_list?: boolean } | null, hadRun: boolean): string {
  return before && before.on_list !== false ? 'The group was empty on the previous rebuild.' : hadRun ? 'The group was not on the list at the previous rebuild.' : 'First rebuild.';
}

export function onListIds(rows: ReadonlyArray<{ id: number | string }>, groups: number | null | undefined): Set<number> {
  const ids = rows.map((r) => Number(r.id)).sort((a, b) => a - b);
  return new Set(groups === null || groups === undefined ? ids : ids.slice(0, Number(groups)));
}

export interface GroupPick { pick: Candidate | null; candidates: number; reason: string }

/** The standard target-date vintages the list shows: retirement income and every fifth year from 2005 to 2070. */
export const STANDARD_VINTAGES = [0, 2005, 2010, 2015, 2020, 2025, 2030, 2035, 2040, 2045, 2050, 2055, 2060, 2065, 2070];

/**
 * The list's group for a target-date vintage: a standard vintage stands; an odd year folds into the nearest standard one
 * (ties go to the later vintage).
 */
export function listVintageGroup(code: string): string {
  const m = /^TDF_(\d+)$/.exec(code);
  if (!m) return code;
  const v = Number(m[1]);
  if (STANDARD_VINTAGES.includes(v)) return code;
  const nearest = STANDARD_VINTAGES.filter((x) => x > 0).reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) || (Math.abs(x - v) === Math.abs(best - v) && x > best) ? x : best), 2005);
  return `TDF_${nearest}`;
}

export function chooseForGroup(rows: Candidate[], medianExpense: number | null, setAside: Map<string, string> = new Map()): GroupPick {
  // funds set aside by the caller (an index fund whose index tests could not be measured, or failed) are out, by fund
  rows = rows.filter((r) => !setAside.has(r.series_id));
  const eligible = rows.filter((r) => r.scored && r.score !== null && r.ips_passed === true && !r.has_distribution_fee && r.ticker && r.net_expense_ratio !== null && !r.closed && !isLeveragedOrInverse(r.name, r.family) && !isInternalClass(r.name, r.class_name, r.net_expense_ratio));
  const byFund = new Map<string, Candidate>();
  for (const r of eligible) { const cur = byFund.get(r.series_id); if (!cur || Number(r.net_expense_ratio) < Number(cur.net_expense_ratio)) byFund.set(r.series_id, r); }
  const funds = [...byFund.values()];
  if (medianExpense === null) return { pick: null, candidates: funds.length, reason: 'No group median expense ratio is available for this scoring month.' };
  const below = funds.filter((r) => Number(r.net_expense_ratio) < (r.median ?? medianExpense));
  if (!below.length) {
    const why = !rows.length ? 'No fund in this group has a scored, passing share class.' : !eligible.length ? 'No scored fund in this group passes every test in a share class a plan can buy (a ticker, no distribution fee, not an internal class).' : `${funds.length} fund${funds.length === 1 ? ' passes' : 's pass'} every test, but none has a net expense ratio below the group median of ${(medianExpense * 100).toFixed(2)}%.`;
    return { pick: null, candidates: funds.length, reason: why };
  }
  below.sort((a, b) => Number(a.score) - Number(b.score) || Number(a.net_expense_ratio) - Number(b.net_expense_ratio) || Number(b.net_assets ?? 0) - Number(a.net_assets ?? 0));
  const p = below[0]!;
  const runnerUp = below[1];
  const tie = runnerUp && Number(runnerUp.score) === Number(p.score);
  const reason = `Lowest score (${p.score}) of ${below.length} qualifying fund${below.length === 1 ? '' : 's'}: passes every test, net expense ${(Number(p.net_expense_ratio) * 100).toFixed(2)}% against a group median of ${(medianExpense * 100).toFixed(2)}%, cheapest share class without a distribution fee${tie ? `; tie with ${runnerUp!.ticker ?? runnerUp!.class_id} broken by ${Number(p.net_expense_ratio) < Number(runnerUp!.net_expense_ratio) ? 'the lower expense ratio' : 'the larger fund assets'}` : ''}.`;
  return { pick: p, candidates: below.length, reason };
}

export const MAX_INDEX_SET_ASIDE = 30;

/**
 * Measure an index candidate the way a fund of the plan is measured: its return against its index from the fund's own Form
 * N-CEN reports over three fiscal years, with the comparison against a fund that tracks the same index as the
 * cross-check and the source of the tracking error; where the N-CEN figures cannot be used, that comparison decides. It
 * qualifies only when the comparison could be made and every test passed; "passes by rule because nothing could be
 * measured" does not qualify.
 */
export async function verifyIndexPick(ctx: JobContext, c: Candidate, asOfMonth: string): Promise<{ ok: boolean; note: string }> {
  const { indexProxyClassFor, lastCompletedQuarterEnd, scoresFor, screenInputFor } = await import('../plans/screen-job.js');
  const { screenFund } = await import('../engine/screen.js');
  const proxy = await indexProxyClassFor(ctx, { fund_proxy: c.index_proxy_ticker ?? null, index_tracked: c.index_tracked ?? null }, c.series_id);
  const sr = (await scoresFor(ctx, [c.class_id], asOfMonth)).get(c.class_id);
  const { input } = await screenInputFor(ctx, c.class_id, 'index', lastCompletedQuarterEnd(), asOfMonth, sr, proxy.classId, proxy.label ?? null);
  return judgeIndexPick(input, screenFund(input, ctx.settings.screening), proxy.label ?? null, proxy.reason ?? null);
}

/** Pure: the verdict on a measured index candidate. */
export function judgeIndexPick(input: { indexShortfallPerYear: number | null; trackingError3y: number | null; indexShortfallSource?: 'ncen3' | 'proxy' | 'ncen1' }, result: { passed: boolean | null; tests: Array<{ label: string; pass: boolean; informational?: boolean }> }, proxyLabel: string | null, proxyReason: string | null): { ok: boolean; note: string } {
  if (input.indexShortfallPerYear === null) return { ok: false, note: `index tests not measurable (${proxyReason ?? 'no three-year return history for the comparison'})` };
  if (result.passed !== true) return { ok: false, note: `failed ${result.tests.filter((t) => !t.pass && !t.informational).map((t) => t.label).join('; ') || 'a test'}` };
  const sf = `${input.indexShortfallPerYear >= 0 ? '+' : ''}${input.indexShortfallPerYear.toFixed(2)}% a year`;
  if (input.indexShortfallSource === 'ncen3') return { ok: true, note: `index tests from the fund's Form N-CEN reports: ${sf} versus its index${input.trackingError3y !== null && proxyLabel ? `; tracking error ${input.trackingError3y.toFixed(2)} percentage points against ${proxyLabel}` : ''}` };
  return { ok: true, note: `index tests measured ${proxyLabel ? `against ${proxyLabel}` : 'from the fund\'s own Form N-CEN report'}: ${sf} versus its index${input.trackingError3y !== null ? `, tracking error ${input.trackingError3y.toFixed(2)} percentage points` : ''}` };
}

export async function rebuildBestFunds(ctx: JobContext): Promise<Record<string, number>> {
  const db = ctx.db;
  // every active, scored, passing class with a ticker and no distribution fee, in one pass
  const res = await runUniverse(db, parseFilters({ status: 'active', manual: 'exclude', includeUnscored: 'false', fee12b1: 'no', shareClass: 'with_ticker', ipsResult: 'pass' }), 'score', 'asc', 200_000, 200_000);
  // money market funds are judged as of their own latest N-MFP month
  const mmMonth = await moneyMarketMonth(db, res.as_of_month);
  const mmRes = mmMonth && mmMonth !== res.as_of_month ? await runUniverse(db, parseFilters({ status: 'active', manual: 'exclude', includeUnscored: 'false', fee12b1: 'no', shareClass: 'with_ticker', ipsResult: 'pass', groups: 'MONEY_MARKET' }), 'score', 'asc', 200_000, 200_000, mmMonth) : null;
  const closed = new Set((await query<{ series_id: string }>('SELECT series_id FROM funds WHERE closed_to_new_investors IS TRUE', [], db)).map((r) => r.series_id));
  const toCandidate = (r: UniverseRow): Candidate => ({ class_id: r.class_id, series_id: r.series_id, ticker: r.ticker, name: r.name, class_name: r.class_name, family: r.family, group_code: r.peer_group_code, score: r.score, scored: r.scored, net_expense_ratio: r.net_expense_ratio === null ? null : Number(r.net_expense_ratio), net_assets: r.latest_net_assets === null ? null : Number(r.latest_net_assets), has_distribution_fee: r.has_distribution_fee, ips_passed: r.ips_passed, closed: closed.has(r.series_id), fund_type: (r.fund_type as string | null | undefined) ?? null, index_tracked: r.index_tracked, index_proxy_ticker: r.index_proxy_ticker });
  const rows: Candidate[] = [...res.rows.filter((r) => !mmRes || r.peer_group_code !== 'MONEY_MARKET').map(toCandidate), ...(mmRes ? mmRes.rows.map(toCandidate) : [])];
  // every active group except the catch-all for funds the rules could not place; odd target-date vintages fold into the
  // nearest standard vintage
  const allGroups = await query<{ code: string; name: string }>(`SELECT code, name FROM peer_groups WHERE active AND code <> 'OTHER' ORDER BY asset_class, name`, [], db);
  const folded = new Map<string, string[]>();
  for (const g of allGroups) { const to = listVintageGroup(g.code); if (to !== g.code) folded.set(to, [...(folded.get(to) ?? []), g.code]); }
  const groups = listedGroupsOf(allGroups);
  const medians = await peerMedians(db, allGroups.map((g) => g.code), res.as_of_month);
  if (mmRes && mmMonth) for (const [k, v] of await peerMedians(db, ['MONEY_MARKET'], mmMonth)) medians.set(k, v);
  const prevRun = (await query<{ id: number; groups: number | null }>('SELECT id, groups FROM best_funds_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1', [], db))[0] ?? null;
  const prevRows = prevRun ? await query<{ id: number; group_code: string; group_name: string | null; class_id: string | null; series_id: string | null; ticker: string | null; score: number | null; as_of_month: string | null }>('SELECT id, group_code, group_name, class_id, series_id, ticker, score, as_of_month::text AS as_of_month FROM best_funds_picks WHERE run_id = $1', [prevRun.id], db) : [];
  const prevOnList = onListIds(prevRows, prevRun?.groups);
  const prev = new Map(prevRows.map(({ id, ...p }) => [p.group_code, { ...p, on_list: prevOnList.has(Number(id)) }]));
  const passing = new Set(rows.map((r) => r.class_id));
  const counts = { groups: groups.length, picked: 0, empty_groups: 0, added: 0, replaced: 0, removed: 0, kept: 0 };
  const picks: Array<Record<string, unknown>> = [];
  for (const g of groups) {
    const members = [g.code, ...(folded.get(g.code) ?? [])];
    const median = members.map((c) => medians.get(c)?.expense ?? null).find((m) => m !== null) ?? null;
    const inGroup = rows.filter((r) => r.group_code && members.includes(r.group_code)).map((r) => ({ ...r, median: medians.get(r.group_code!)?.expense ?? null }));
    const asOf = g.code === 'MONEY_MARKET' ? (mmMonth ?? res.as_of_month) : res.as_of_month;
    // An index fund reaches the list only when its index tests were measured and passed, as they would be in the plan.
    // The universe screen behind these rows applies the expense and history tests only, so the candidate at the head of
    // the line is measured here; one that cannot be measured, or fails, is set aside and the next is tried.
    const setAside = new Map<string, string>();
    let choice = chooseForGroup(inGroup, median, setAside);
    let indexNote: string | null = null;
    while (choice.pick && choice.pick.fund_type === 'index' && asOf) {
      const v = await verifyIndexPick(ctx, choice.pick, asOf);
      if (v.ok) { indexNote = v.note; break; }
      setAside.set(choice.pick.series_id, `${choice.pick.ticker ?? choice.pick.class_id}: ${v.note}`);
      if (setAside.size >= MAX_INDEX_SET_ASIDE) { choice = { pick: null, candidates: choice.candidates, reason: `The first ${MAX_INDEX_SET_ASIDE} index funds in line could not be measured against their index or failed the index tests; no pick was made.` }; break; }
      choice = chooseForGroup(inGroup, median, setAside);
    }
    const { pick, candidates } = choice;
    const reason = `${choice.reason}${pick && indexNote ? `; ${indexNote}` : ''}${setAside.size ? ` Set aside ahead of it: ${[...setAside.values()].slice(0, 6).join('; ')}${setAside.size > 6 ? `; and ${setAside.size - 6} more` : ''}.` : ''}`;
    const before = prev.get(g.code) ?? null;
    let change: 'added' | 'kept' | 'replaced' | 'removed' | 'empty'; let changeReason: string | null = null;
    if (pick && !before?.class_id) { change = 'added'; changeReason = addedReason(before, prevRun !== null); }
    else if (pick && before?.class_id === pick.class_id) change = 'kept';
    else if (pick && before?.class_id) {
      change = 'replaced';
      const old = rows.find((r) => r.class_id === before.class_id);
      changeReason = !passing.has(before.class_id) ? `${before.ticker ?? before.class_id} no longer passes every test, is no longer scored, or lost its ticker.` : old && median !== null && Number(old.net_expense_ratio) >= (old.median ?? median) ? `${before.ticker ?? before.class_id}'s net expense ratio is no longer below the group median.` : old ? `${pick.ticker ?? pick.class_id} now scores ${pick.score} against ${old.score} for ${before.ticker ?? before.class_id}.` : `${before.ticker ?? before.class_id} is no longer in the group.`;
    } else if (!pick && before?.class_id) { change = 'removed'; changeReason = reason; }
    else change = 'empty';
    counts[change === 'empty' ? 'empty_groups' : change]++;
    if (pick) counts.picked++;
    picks.push({ group_code: g.code, group_name: g.name, as_of_month: asOf, folded_from: folded.get(g.code)?.length ? folded.get(g.code)!.map((c) => c.replace('TDF_', '')).join(', ') : null, class_id: pick?.class_id ?? null, series_id: pick?.series_id ?? null, ticker: pick?.ticker ?? null, fund_name: pick ? fundName(pick.name, pick.ticker, pick.class_id) : null, class_name: pick?.class_name ?? null, score: pick?.score ?? null, net_expense_ratio: pick?.net_expense_ratio ?? null, group_median_expense: median, net_assets: pick?.net_assets ?? null, candidates, reason, change, prior_class_id: before?.class_id ?? null, prior_ticker: before?.ticker ?? null, change_reason: changeReason });
  }
  for (const r of unlistedRemovals([...prev.values()], new Set(groups.map((g) => g.code)))) { picks.push(r); counts.removed++; }
  await withTransaction(async (tx) => {
    let list = (await query<{ id: number }>('SELECT id FROM fund_lists WHERE name = $1 AND archived_at IS NULL', [BEST_FUNDS_LIST_NAME], tx))[0];
    if (!list) list = (await query<{ id: number }>(`INSERT INTO fund_lists (name, purpose, description, monitored) VALUES ($1, $2, $3, false) RETURNING id`, [BEST_FUNDS_LIST_NAME, BEST_FUNDS_PURPOSE, BEST_FUNDS_DESCRIPTION], tx))[0]!;
    const runId = (await query<{ id: number }>('INSERT INTO best_funds_runs (list_id, as_of_month, groups) VALUES ($1, $2, $3) RETURNING id', [list.id, res.as_of_month, groups.length], tx))[0]!.id;
    for (const p of picks) await query(`INSERT INTO best_funds_picks (run_id, group_code, group_name, class_id, series_id, ticker, fund_name, class_name, score, net_expense_ratio, group_median_expense, net_assets, candidates, reason, change, prior_class_id, prior_ticker, change_reason, as_of_month, folded_from) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
      [runId, p.group_code, p.group_name, p.class_id, p.series_id, p.ticker, p.fund_name, p.class_name, p.score, p.net_expense_ratio, p.group_median_expense, p.net_assets, p.candidates, p.reason, p.change, p.prior_class_id, p.prior_ticker, p.change_reason, p.as_of_month, p.folded_from], tx);
    await query('DELETE FROM fund_list_items WHERE list_id = $1', [list.id], tx);
    for (const p of picks) if (p.class_id) await query(`INSERT INTO fund_list_items (list_id, class_id, series_id, ticker, note) VALUES ($1, $2, $3, $4, $5)`, [list.id, p.class_id, p.series_id, p.ticker, `${p.group_name}: ${p.reason}${p.group_code === 'MONEY_MARKET' && p.as_of_month !== res.as_of_month ? ` Money market data as of ${monthLabel(p.as_of_month as string)}.` : ''}`], tx);
    await query('UPDATE fund_lists SET updated_at = now() WHERE id = $1', [list.id], tx);
    await query('UPDATE best_funds_runs SET finished_at = now(), picked = $2, empty_groups = $3, added = $4, replaced = $5, removed = $6, kept = $7, note = $8 WHERE id = $1', [runId, counts.picked, counts.empty_groups, counts.added, counts.replaced, counts.removed, counts.kept, `Scores through ${res.as_of_month ? monthLabel(res.as_of_month) : 'n/a'}${mmMonth && mmMonth !== res.as_of_month ? `; money market data as of ${monthLabel(mmMonth)}` : ''}; ${rows.length} passing classes considered`], tx);
  });
  ctx.log(`Best Funds: ${counts.picked} picks in ${groups.length} groups (${counts.empty_groups} empty; ${counts.added} added, ${counts.replaced} replaced, ${counts.removed} removed, ${counts.kept} kept); scores through ${res.as_of_month}`);
  return { ...counts, classes_considered: rows.length };
}

export const bestFundsJob: Job = {
  name: 'best-funds',
  description: 'Rebuild the Best Funds list: one fund per peer group, except the alternatives groups and the digital-asset and energy-partnership sector groups (lowest score, below-median expense, passes every test, cheapest no-12b-1 class). Runs after every scoring run.',
  async run(ctx: JobContext, _params: JobParams) { return rebuildBestFunds(ctx); },
};

/** The latest rebuild for the API: picks with their reasons and what changed. */
export async function latestBestFunds(db: Queryable): Promise<{ run: Record<string, unknown> | null; picks: Array<Record<string, unknown>>; list_id: number | null }> {
  const run = (await query<Record<string, unknown> & { id: number; list_id: number | null }>('SELECT id, list_id, as_of_month::text, started_at::text, finished_at::text, groups, picked, empty_groups, added, replaced, removed, kept, note FROM best_funds_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1', [], db))[0] ?? null;
  if (!run) return { run: null, picks: [], list_id: null };
  const rows = await query<Record<string, unknown> & { id: number | string }>('SELECT id, group_code, group_name, as_of_month::text, folded_from, class_id, ticker, fund_name, class_name, score, net_expense_ratio, group_median_expense, net_assets, candidates, reason, change, prior_class_id, prior_ticker, change_reason FROM best_funds_picks WHERE run_id = $1 ORDER BY (class_id IS NULL), group_name', [run.id], db);
  const ownRows = onListIds(rows, run.groups as number | null | undefined);
  const picks = rows.map(({ id, ...p }) => ({ ...p, on_list: ownRows.has(Number(id)) }));
  return { run, picks, list_id: run.list_id };
}
