import { z } from 'zod';
import { isRealDate, localDate } from '../engine/business-days.js';
import { query, withTransaction, type Queryable } from '../db/pool.js';
import { writeManualProfile } from './manual-profile.js';
import { percentileRank } from '../engine/stats.js';
import { assignPeerGroup, isAltGroup, isMunicipalGroup, isNewAltGroup, isNewMunicipalGroup, isNewSectorGroup, isSectorGroup, isTradingGroup, manualGroupChoice, PEER_GROUPS, suggestionInEffect, type FundFacts } from '../engine/classify.js';
import { ensureGroupRows, settleGroupActivity } from '../peers/in-effect.js';
import { Refusal } from '../config/refusal.js';
import type { Settings } from '../config/settings.js';
import { refreshPlanTypes } from '../plans/fund-refs.js';
import { withCalibratedLines } from '../peers/calibration.js';
import { dayWords, monthWords } from '../engine/date-words.js';

export const MANUAL_VEHICLES = ['cit', 'stable_value', 'separate_account', 'other'] as const;
export const VEHICLE_LABEL: Record<string, string> = { cit: 'Collective investment trust', stable_value: 'Stable value account', separate_account: 'Separate account', other: 'Other unregistered vehicle', mutual_fund: 'Mutual fund', etf: 'Exchange-traded fund' };

export interface ManualFundInput {
  vehicle?: string;
  name: string;
  identifier?: string | null;
  cusip?: string | null;
  trustee?: string | null;
  manager_firm?: string | null;
  peer_group_code: string;
  fund_type: 'active' | 'index' | 'cash' | 'target_date';
  inception_date?: string | null;
  net_expense_ratio?: number | null;
  gross_expense_ratio?: number | null;
  management_fee?: number | null;
  other_fee?: number | null;
  net_assets?: number | null;
  net_assets_date?: string | null;
  fact_sheet_date?: string | null;
  fact_sheet_source?: string | null;
  trailing_returns?: { ret1y?: number | null; ret3y?: number | null; ret5y?: number | null; ret10y?: number | null; since_inception?: number | null } | null;
  calendar_returns?: Record<string, number> | null;
  holdings_mix?: { equity_pct?: number | null; bond_pct?: number | null; cash_pct?: number | null; other_pct?: number | null; us_pct?: number | null; foreign_pct?: number | null; emerging_pct?: number | null } | null;
  managers?: Array<{ name: string; since_year?: number | null }> | null;
  index_name?: string | null;
  index_proxy_ticker?: string | null;
  monthly_returns?: Array<{ month: string; ret: number }> | null;
  notes?: string | null;
}

const ok = (v: unknown) => v !== undefined && v !== null && v !== '';
const numOrNull = (v: unknown) => (ok(v) && Number.isFinite(Number(v)) ? Number(v) : null);

const text = z.string().max(10_000).refine((s) => !s.includes('\0')).nullish();
const figure = z.union([z.number(), z.string().max(40)]).nullish();
const day = z.string().refine((s) => s === '' || isRealDate(s)).nullish();
const figures = z.record(z.string().max(40), figure).nullish();
/** What a fund entered by hand is made of, for what comes from outside: a page, another program, a backup. */
const Shape = z.object({
  vehicle: text, name: text, identifier: text, cusip: text, trustee: text, manager_firm: text, peer_group_code: text, fund_type: text, inception_date: day, net_expense_ratio: figure, gross_expense_ratio: figure,
  management_fee: figure, other_fee: figure, net_assets: figure, net_assets_date: day, fact_sheet_date: day, fact_sheet_source: text, trailing_returns: figures, calendar_returns: figures, holdings_mix: figures,
  managers: z.array(z.object({ name: text, since_year: figure })).max(1_000).nullish(), index_name: text, index_proxy_ticker: text, monthly_returns: z.array(z.object({ month: z.string().refine(isRealDate), ret: z.number().min(-1).max(100) })).max(2_000).nullish(), notes: text,
});

export function validateManualFund(i: ManualFundInput): string | null {
  const wrong = Shape.safeParse(i).error?.issues[0]?.path[0];
  if (wrong !== undefined) return `The entry "${String(wrong).replaceAll('_', ' ')}" of the fund is not valid.`;
  if (!i.name || i.name.trim().length < 3) return 'A fund name is required.';
  if (!i.peer_group_code) return 'Choose the peer group the fund should be compared with.';
  if (!['active', 'index', 'cash', 'target_date'].includes(i.fund_type)) return 'Choose the test family (active, index, cash or target-date).';
  if (i.vehicle && !(MANUAL_VEHICLES as readonly string[]).includes(i.vehicle)) return 'Unknown vehicle type.';
  const er = numOrNull(i.net_expense_ratio);
  if (er !== null && (er < 0 || er > 0.05)) return 'The net expense ratio looks wrong (enter it as a fraction, for example 0.0045 for 0.45%).';
  for (const k of ['ret1y', 'ret3y', 'ret5y', 'ret10y', 'since_inception'] as const) {
    const v = numOrNull(i.trailing_returns?.[k]);
    if (v !== null && (v < -0.95 || v > 3)) return `The ${k} return looks wrong (enter returns as fractions, for example 0.123 for 12.3%).`;
  }
  return null;
}

export async function nextManualIds(db: Queryable): Promise<{ id: number; series_id: string; class_id: string }> {
  const r = await query<{ id: number }>(`SELECT nextval('manual_funds_id_seq') AS id`, [], db);
  return manualIds(Number(r[0]!.id));
}

/** Pure: the numbers of a fund entered by hand. No fund of the SEC has one like them. */
export function manualIds(id: number): ManualIds {
  const pad = String(id).padStart(6, '0');
  return { id, series_id: `MS${pad}`, class_id: `MC${pad}` };
}

/**
 * Pure: a hand-entered fund is flagged as a money market fund only when it is a cash fund placed in the money market
 * peer group. A stable value account or a cash collective trust is a cash option but not a money market fund; flagging
 * it as one made the screen throw away its return ranks with a note about money market data, so it always read "not
 * evaluated".
 */
export function isManualMoneyMarket(i: Pick<ManualFundInput, 'fund_type' | 'peer_group_code' | 'vehicle'>): boolean {
  return i.fund_type === 'cash' && i.peer_group_code === 'MONEY_MARKET' && (i.vehicle ?? 'cit') !== 'stable_value';
}

async function writeUniverseRows(tx: Queryable, ids: { series_id: string; class_id: string }, i: ManualFundInput, fundGroup: string = i.peer_group_code, fundReason: string | null = null): Promise<void> {
  const vehicle = i.vehicle ?? 'cit';
  const ident = i.identifier?.trim().toUpperCase() || null;
  const ticker = ident && /^[A-Z0-9.-]{2,12}$/.test(ident) ? ident : null;
  const months = i.monthly_returns ?? [];
  const mix = i.holdings_mix ?? null;
  const netAssets = numOrNull(i.net_assets);
  await query(
    `INSERT INTO funds (series_id, cik, name, is_etf, is_index, is_money_market, is_target_date, is_fund_of_funds, target_year, adviser_name, inception_date, first_nport_month, latest_net_assets, latest_net_assets_date, index_tracked, index_proxy_ticker, source_flags, status, is_manual, vehicle, peer_group_code, peer_rule, peer_reason, peer_as_of, history_months, oldest_class_id, lowest_cost_class_id, updated_at)
     VALUES ($1, NULL, $2, false, $3, $4, $5, false, NULL, $6, $7, $8, $9, $10, $11, $12, $13, 'active', true, $14, $15, 'manual', $16, CURRENT_DATE, $17, $18, $18, now())
     ON CONFLICT (series_id) DO UPDATE SET name = EXCLUDED.name, is_index = EXCLUDED.is_index, is_money_market = EXCLUDED.is_money_market, is_target_date = EXCLUDED.is_target_date, adviser_name = EXCLUDED.adviser_name, inception_date = EXCLUDED.inception_date, first_nport_month = EXCLUDED.first_nport_month, latest_net_assets = EXCLUDED.latest_net_assets, latest_net_assets_date = EXCLUDED.latest_net_assets_date, index_tracked = EXCLUDED.index_tracked, index_proxy_ticker = EXCLUDED.index_proxy_ticker, vehicle = EXCLUDED.vehicle, peer_group_code = EXCLUDED.peer_group_code, peer_reason = EXCLUDED.peer_reason, history_months = EXCLUDED.history_months, updated_at = now()`,
    [ids.series_id, i.name.trim(), i.fund_type === 'index', isManualMoneyMarket(i), i.fund_type === 'target_date', i.manager_firm?.trim() || i.trustee?.trim() || null, i.inception_date || null, months[0]?.month ?? null, netAssets, i.net_assets_date || i.fact_sheet_date || null, i.index_name?.trim() || null, i.index_proxy_ticker?.trim().toUpperCase() || null,
      JSON.stringify({ manual: true, vehicle, fact_sheet_date: i.fact_sheet_date ?? null, fact_sheet_source: i.fact_sheet_source ?? null }), vehicle, fundGroup, fundReason ?? `Entered by hand from the fact sheet${i.fact_sheet_date ? ` dated ${i.fact_sheet_date}` : ''}; peer group chosen on the entry form`, months.length, ids.class_id], tx);
  await query(
    `INSERT INTO share_classes (class_id, series_id, ticker, class_name, inception_date, first_return_month, net_expense_ratio, gross_expense_ratio, fee_12b1, management_fee, other_distribution_fee, expense_as_of, is_lowest_cost, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, 0, $10, true, now())
     ON CONFLICT (class_id) DO UPDATE SET ticker = EXCLUDED.ticker, class_name = EXCLUDED.class_name, inception_date = EXCLUDED.inception_date, first_return_month = EXCLUDED.first_return_month, net_expense_ratio = EXCLUDED.net_expense_ratio, gross_expense_ratio = EXCLUDED.gross_expense_ratio, management_fee = EXCLUDED.management_fee, expense_as_of = EXCLUDED.expense_as_of, updated_at = now()`,
    [ids.class_id, ids.series_id, ticker, `${VEHICLE_LABEL[vehicle] ?? vehicle} (manual entry)`, i.inception_date || null, months[0]?.month ?? null, numOrNull(i.net_expense_ratio), numOrNull(i.gross_expense_ratio) ?? numOrNull(i.net_expense_ratio), numOrNull(i.management_fee), i.fact_sheet_date || null], tx);
  // holdings mix as a profile (the classifier and the composition criterion read this); every profile build writes it
  // again
  await writeManualProfile(tx, ids.series_id, i.fact_sheet_date || null, mix);
  await query(`DELETE FROM managers WHERE series_id = $1`, [ids.series_id], tx);
  for (const m of i.managers ?? []) {
    if (!m.name?.trim()) continue;
    await query(`INSERT INTO managers (series_id, name, start_year, start_month, title, accession, filed, confidence, evidence) VALUES ($1, $2, $3, NULL, 'Portfolio manager', 'manual', $4, 1.0, 'Entered by hand from the fact sheet') ON CONFLICT (series_id, name, accession) DO UPDATE SET start_year = EXCLUDED.start_year, filed = EXCLUDED.filed`, [ids.series_id, m.name.trim(), numOrNull(m.since_year), i.fact_sheet_date || null], tx);
  }
  // net assets history point
  if (netAssets !== null) await query(`INSERT INTO series_net_assets (series_id, as_of, net_assets, total_assets, accession) VALUES ($1, $2, $3, $3, 'manual') ON CONFLICT (series_id, as_of) DO UPDATE SET net_assets = EXCLUDED.net_assets`, [ids.series_id, i.net_assets_date || i.fact_sheet_date || localDate(), netAssets], tx);
  // monthly returns (source 'manual' always wins in the series chooser)
  await query(`DELETE FROM class_monthly_returns WHERE class_id = $1 AND source = 'manual'`, [ids.class_id], tx);
  for (const r of months) await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret, accession) VALUES ($1, $2, 'manual', $3, 'manual') ON CONFLICT (class_id, month, source) DO UPDATE SET ret = EXCLUDED.ret`, [ids.class_id, r.month, r.ret], tx);
  // the peer group is an override so the universe job never moves it. A save that changes the group resets the pin's
  // date, so such a save after those groups reads as new
  await query(MANUAL_PIN_UPSERT_SQL, [ids.series_id, i.peer_group_code, 'Manual fund: peer group chosen on the entry form from the fact sheet'], tx);
}

/** The hand-entered fund's pin: a save that changes the group gives the pin a new date; one that keeps it, not. */
export const MANUAL_PIN_UPSERT_SQL = `INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ($1, $2, $3, true) ON CONFLICT (series_id) DO UPDATE SET group_code = EXCLUDED.group_code, reason = EXCLUDED.reason, active = true, created_at = CASE WHEN peer_overrides.group_code IS DISTINCT FROM EXCLUDED.group_code THEN now() ELSE peer_overrides.created_at END`;

/**
 * Pure: the group a hand-entered fund is written in at a save. A fund saved in the one sector (or alternatives) group
 * before those groups was placed by their rules in a run; a later save that keeps its stored group does not put
 * it back in the one group: it keeps the group in effect the rules gave it, and its pin its date.
 */
export function manualGroupKept(chosen: string, stored: string | null, inEffect: string | null): string {
  if (!inEffect || chosen !== stored || inEffect === chosen) return chosen;
  if (chosen === 'SECTOR' && (isSectorGroup(inEffect) || isTradingGroup(inEffect))) return inEffect;
  if (chosen === 'ALTERNATIVES' && isAltGroup(inEffect)) return inEffect;
  if (isNewSectorGroup(chosen) && isSectorGroup(inEffect)) return inEffect;
  if (isNewAltGroup(chosen) && isAltGroup(inEffect)) return inEffect;
  if (isNewMunicipalGroup(chosen) && isMunicipalGroup(inEffect)) return inEffect;
  return chosen;
}

async function groupForSave(tx: Queryable, chosen: string, seriesId: string | null, stored: string | null, input?: ManualFundInput): Promise<string> {
  const groups = await query<{ code: string; active: boolean }>('SELECT code, active FROM peer_groups', [], tx);
  const active = new Set(groups.filter((g) => g.active).map((g) => g.code));
  const rulesOff = (chosen === 'PREFERRED' || chosen === 'ALLOC_TACTICAL') && !active.has(chosen) && input ? await preferredOffGroup(tx, input, active, chosen) : undefined;
  const inEffect = seriesId ? (await query<{ code: string | null }>('SELECT peer_group_code AS code FROM funds WHERE series_id = $1', [seriesId], tx))[0]?.code ?? null : null;
  const r = manualGroupChoice(chosen, { known: new Set(groups.map((g) => g.code)), active, inEffect, stored, ...(rulesOff ? { rulesOff } : {}) });
  if ('error' in r) throw new Refusal(r.error);
  await ensureGroupRows(tx, [r.code]);
  return r.code;
}

async function preferredOffGroup(tx: Queryable, input: ManualFundInput, active: ReadonlySet<string>, chosen = 'PREFERRED'): Promise<string> {
  const { loadSettings } = await import('../config/settings-store.js');
  const peers = (await loadSettings(tx)).peers;
  const off = suggestPeerGroup(input, chosen === 'ALLOC_TACTICAL' ? { ...peers, tacticalAllocationGroup: false } : { ...peers, preferredStockGroup: false });
  return suggestionInEffect(off.code, active, off.fallback, off.range);
}

interface ManualIds { id: number; series_id: string; class_id: string }

export async function createManualFund(input: ManualFundInput): Promise<ManualIds> {
  const err = validateManualFund(input);
  if (err) throw new Refusal(err);
  return withTransaction(async (tx) => putManualFund(tx, await nextManualIds(tx), input));
}

/** Writes a fund with the ids it has: a new one, or one from a backup. */
export async function putManualFund(tx: Queryable, ids: ManualIds, given: object): Promise<ManualIds> {
  const input = given as ManualFundInput;
  const err = validateManualFund(input);
  if (err) throw new Refusal(err);
  const i: ManualFundInput = { ...input, peer_group_code: await groupForSave(tx, input.peer_group_code, null, null, input) };
  await query(
    `INSERT INTO manual_funds (id, series_id, class_id, vehicle, name, identifier, cusip, trustee, manager_firm, peer_group_code, fund_type, inception_date, net_expense_ratio, gross_expense_ratio, management_fee, other_fee, net_assets, net_assets_date, fact_sheet_date, fact_sheet_source, trailing_returns, calendar_returns, holdings_mix, managers, index_name, index_proxy_ticker, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)`,
    [ids.id, ids.series_id, ids.class_id, i.vehicle ?? 'cit', i.name.trim(), i.identifier?.trim() || null, i.cusip?.trim() || null, i.trustee?.trim() || null, i.manager_firm?.trim() || null, i.peer_group_code, i.fund_type, i.inception_date || null, numOrNull(i.net_expense_ratio), numOrNull(i.gross_expense_ratio), numOrNull(i.management_fee), numOrNull(i.other_fee), numOrNull(i.net_assets), i.net_assets_date || null, i.fact_sheet_date || null, i.fact_sheet_source?.trim() || null,
      i.trailing_returns ? JSON.stringify(i.trailing_returns) : null, i.calendar_returns ? JSON.stringify(i.calendar_returns) : null, i.holdings_mix ? JSON.stringify(i.holdings_mix) : null, i.managers ? JSON.stringify(i.managers) : null, i.index_name?.trim() || null, i.index_proxy_ticker?.trim().toUpperCase() || null, i.notes?.trim() || null], tx);
  await writeUniverseRows(tx, ids, i);
  await settleGroupActivity(tx, 'save');   // the fund is in its group at once: that group comes on if it was off
  return ids;
}

export async function updateManualFund(id: number, input: ManualFundInput): Promise<{ id: number; series_id: string; class_id: string }> {
  const err = validateManualFund(input);
  if (err) throw new Refusal(err);
  return withTransaction(async (tx) => {
    const row = (await query<{ series_id: string; class_id: string; peer_group_code: string | null }>('SELECT series_id, class_id, peer_group_code FROM manual_funds WHERE id = $1 AND archived_at IS NULL', [id], tx))[0];
    if (!row) throw new Refusal('This fund was not found.', 404);
    const cur = { series_id: row.series_id, class_id: row.class_id };
    const i: ManualFundInput = { ...input, peer_group_code: await groupForSave(tx, input.peer_group_code, cur.series_id, row.peer_group_code, input) };
    await query(
      `UPDATE manual_funds SET vehicle = $2, name = $3, identifier = $4, cusip = $5, trustee = $6, manager_firm = $7, peer_group_code = $8, fund_type = $9, inception_date = $10, net_expense_ratio = $11, gross_expense_ratio = $12, management_fee = $13, other_fee = $14, net_assets = $15, net_assets_date = $16, fact_sheet_date = $17, fact_sheet_source = $18, trailing_returns = $19, calendar_returns = $20, holdings_mix = $21, managers = $22, index_name = $23, index_proxy_ticker = $24, notes = $25, updated_at = now() WHERE id = $1`,
      [id, i.vehicle ?? 'cit', i.name.trim(), i.identifier?.trim() || null, i.cusip?.trim() || null, i.trustee?.trim() || null, i.manager_firm?.trim() || null, i.peer_group_code, i.fund_type, i.inception_date || null, numOrNull(i.net_expense_ratio), numOrNull(i.gross_expense_ratio), numOrNull(i.management_fee), numOrNull(i.other_fee), numOrNull(i.net_assets), i.net_assets_date || null, i.fact_sheet_date || null, i.fact_sheet_source?.trim() || null,
        i.trailing_returns ? JSON.stringify(i.trailing_returns) : null, i.calendar_returns ? JSON.stringify(i.calendar_returns) : null, i.holdings_mix ? JSON.stringify(i.holdings_mix) : null, i.managers ? JSON.stringify(i.managers) : null, i.index_name?.trim() || null, i.index_proxy_ticker?.trim().toUpperCase() || null, i.notes?.trim() || null], tx);
    const inEffect = (await query<{ code: string | null }>('SELECT peer_group_code AS code FROM funds WHERE series_id = $1', [cur.series_id], tx))[0]?.code ?? null;
    const kept = manualGroupKept(i.peer_group_code, row.peer_group_code, inEffect);
    const keptReason = kept !== i.peer_group_code ? (await query<{ reason: string | null }>('SELECT peer_reason AS reason FROM funds WHERE series_id = $1', [cur.series_id], tx))[0]?.reason ?? null : null;
    await writeUniverseRows(tx, cur, i, kept, keptReason);
    await settleGroupActivity(tx, 'save');
    await refreshPlanTypes(tx); // the plan tests it by its kind
    return { id, ...cur };
  });
}

/** Remove a manual fund and every row that belongs to it. Refused while the plan or a list still holds it. */
export async function deleteManualFund(id: number): Promise<{ ok: true; archived: true } | { ok: false; error: string }> {
  return withTransaction(async (tx) => {
    const cur = (await query<{ series_id: string; class_id: string; name: string; archived_at: string | null }>('SELECT series_id, class_id, name, archived_at FROM manual_funds WHERE id = $1', [id], tx))[0];
    if (!cur) return { ok: false, error: 'This fund was not found.' };
    if (cur.archived_at) return { ok: false, error: `${cur.name} is already archived.` };
    const held = await query<{ where: string }>(
      `SELECT 'your plan' AS where FROM plan_funds WHERE class_id = $1 AND (to_date IS NULL OR to_date > CURRENT_DATE)
       UNION ALL SELECT 'the list ' || fl.name FROM fund_list_items i JOIN fund_lists fl ON fl.id = i.list_id WHERE i.class_id = $1 AND fl.archived_at IS NULL`, [cur.class_id], tx);
    if (held.length) return { ok: false, error: `${cur.name} is still in ${held.map((h) => h.where).join(' and in ')}. Take it out there first.` };
    await query('UPDATE manual_funds SET archived_at = now(), updated_at = now() WHERE id = $1', [id], tx);
    await query(`UPDATE funds SET status = 'inactive' WHERE series_id = $1`, [cur.series_id], tx);
    await query('UPDATE fund_watch SET enabled = false WHERE class_id = $1', [cur.class_id], tx);
    await query('UPDATE peer_overrides SET active = false WHERE series_id = $1', [cur.series_id], tx);
    return { ok: true, archived: true };
  });
}

export interface ManualScreenFacts { rank1y: number | null; rank3y: number | null; rank5y: number | null; expensePercentile: number | null; peers: number; note: string; source: 'fact-sheet' }

/**
 * For a manual fund without a computed score: percentile ranks of its fact-sheet trailing returns and expense ratio
 * among the peer group's scored classes for the scoring month. Lower rank is better for returns (1 = best) and for
 * expenses (1 = cheapest), matching the score's convention.
 */
export async function manualScreenFacts(db: Queryable, classId: string, asOfMonth: string): Promise<ManualScreenFacts | null> {
  const mf = (await query<{ peer_group_code: string; net_expense_ratio: number | null; trailing_returns: Record<string, number | null> | null; fact_sheet_date: string | null }>('SELECT COALESCE(f.peer_group_code, mf.peer_group_code) AS peer_group_code, mf.net_expense_ratio, mf.trailing_returns, mf.fact_sheet_date::text FROM manual_funds mf LEFT JOIN funds f ON f.series_id = mf.series_id WHERE mf.class_id = $1', [classId], db))[0];
  if (!mf) return null;
  const peers = await query<{ ret1y: number | null; ret3y: number | null; ret5y: number | null; er: number | null }>(
    `SELECT (fs.measures->>'ret1y')::numeric AS ret1y, (fs.measures->>'ret3y')::numeric AS ret3y, (fs.measures->>'ret5y')::numeric AS ret5y, sc.net_expense_ratio AS er
     FROM fund_scores fs JOIN share_classes sc ON sc.class_id = fs.class_id WHERE fs.as_of = $1 AND fs.group_code = $2 AND fs.scored AND fs.class_id <> $3`, [asOfMonth, mf.peer_group_code, classId], db);
  const rankOf = (v: number | null | undefined, key: 'ret1y' | 'ret3y' | 'ret5y') => {
    if (v === null || v === undefined) return null;
    const sample = peers.map((p) => p[key]).filter((x): x is number => x !== null && x !== undefined).map(Number);
    return sample.length ? percentileRank(Number(v), sample, true) : null;
  };
  const erSample = peers.map((p) => p.er).filter((x): x is number => x !== null && x !== undefined).map(Number);
  const t = mf.trailing_returns ?? {};
  return {
    rank1y: rankOf(t.ret1y, 'ret1y'), rank3y: rankOf(t.ret3y, 'ret3y'), rank5y: rankOf(t.ret5y, 'ret5y'),
    expensePercentile: mf.net_expense_ratio !== null && erSample.length ? percentileRank(Number(mf.net_expense_ratio), erSample, false) : null,
    peers: peers.length,
    note: `Manually entered: ranks computed from the fact sheet${mf.fact_sheet_date ? ` dated ${dayWords(mf.fact_sheet_date)}` : ''} against ${peers.length} peers measured through ${monthWords(asOfMonth)}`,
    source: 'fact-sheet',
  };
}

/** Suggest a peer group from the fact-sheet facts using the same rules ladder as the universe. */
export function suggestPeerGroup(i: Pick<ManualFundInput, 'name' | 'fund_type' | 'holdings_mix' | 'index_name'>, peers: Settings['peers']): { code: string; name: string; rule: string; reason: string; fallback?: string; range?: 'SHORT' | 'INTERMEDIATE' | 'LONG' } {
  const mix = i.holdings_mix;
  const facts: FundFacts = {
    name: i.name ?? null, isTargetDate: i.fund_type === 'target_date', isIndex: i.fund_type === 'index', isMoneyMarket: i.fund_type === 'cash', isFundOfFunds: null,
    indexTracked: i.index_name ?? null, narrowIndex: null, broadIndex: null,
    mix: mix && (ok(mix.equity_pct) || ok(mix.bond_pct) || ok(mix.cash_pct)) ? { equityPct: numOrNull(mix.equity_pct) ?? 0, bondPct: numOrNull(mix.bond_pct) ?? 0, cashPct: numOrNull(mix.cash_pct) ?? 0, otherPct: numOrNull(mix.other_pct) ?? 0, usPct: numOrNull(mix.us_pct) ?? 100 - (numOrNull(mix.foreign_pct) ?? 0), foreignPct: numOrNull(mix.foreign_pct) ?? 0, emergingPct: numOrNull(mix.emerging_pct) ?? 0, realEstatePct: 0, fundOfFundsPct: 0 } : null,
    sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null,
  };
  const d = assignPeerGroup(facts, withCalibratedLines(peers));
  const g = PEER_GROUPS.find((x) => x.code === d.code);
  return { code: d.code, name: g?.name ?? d.code, rule: d.rule, reason: d.reason, ...(d.fallback ? { fallback: d.fallback } : {}), ...(d.range ? { range: d.range } : {}) };
}
