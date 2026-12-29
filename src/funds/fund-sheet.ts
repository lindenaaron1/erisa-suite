// Everything the fund page and the plan report show about one share class.
import { launchDateSql, RECORD_BEFORE_DATE_SQL } from '../engine/universe-filters.js';
import { fundName } from './fund-name.js';
import { loadSettings } from '../config/settings-store.js';
import { Refusal } from '../config/refusal.js';
import { loadSourcePolicy } from '../data/return-choice.js';
import { chooseSource, type MonthlyPoint, type ReturnRow, type SourcePolicy } from '../data/returns.js';
import { zeroCountsSql } from '../data/filed-zero.js';
import { query, type Queryable } from '../db/pool.js';
import { inferFundType } from '../engine/tickers.js';
import { classIsEtf } from '../engine/vehicle.js';
import { popularIndexNoteOf } from '../lists/rule-notes.js';

/** How many months of returns a fund page carries. */
export const FUND_SHEET_MONTHS = 72;

/**
 * Pure: the fund sheet's monthly returns, one per month, oldest first, at most the newest `maxMonths` months. A month
 * held by two sources (the usual case for a class with a ticker: the SEC filing and the price vendor) is shown once,
 * from the source the scores use for it (`chooseSource`), so a year never counts a month twice.
 */
export function fundSheetReturns(rows: ReturnRow[], policy: SourcePolicy, secFirst?: Set<string>, maxMonths = FUND_SHEET_MONTHS, vendorFirst?: Set<string>, siblingFills?: Map<string, number>): MonthlyPoint[] {
  return chooseSource(rows.map((r) => ({ month: r.month, ret: Number(r.ret), source: r.source, zeroCounts: r.zeroCounts })), policy, secFirst, vendorFirst, siblingFills).slice(-maxMonths);
}

export interface PeerMedians { group_code: string; n: number; ret1y: number | null; ret3y: number | null; ret5y: number | null; expense: number | null }

/**
 * Medians of the scored classes in each peer group as of a scoring month. The median cost is the one the scores were
 * worked out with, which also counts classes too young for a score, so that every page and the screen name the same one.
 */
export async function peerMedians(db: Queryable, groupCodes: Array<string | null | undefined>, asOfMonth: string | null): Promise<Map<string, PeerMedians>> {
  const codes = [...new Set(groupCodes.filter((c): c is string => !!c))];
  const out = new Map<string, PeerMedians>();
  if (!codes.length || !asOfMonth) return out;
  const rows = await query<PeerMedians>(
    `SELECT fs.group_code, COUNT(*)::int AS n,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY (fs.measures->>'ret1y')::numeric) AS ret1y,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY (fs.measures->>'ret3y')::numeric) AS ret3y,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY (fs.measures->>'ret5y')::numeric) AS ret5y,
            COALESCE(MAX((SELECT (c->>'peerMedian')::numeric FROM jsonb_array_elements(CASE WHEN jsonb_typeof(fs.criteria) = 'array' THEN fs.criteria ELSE '[]'::jsonb END) c WHERE c->>'key' = 'expense' LIMIT 1)),
                     percentile_cont(0.5) WITHIN GROUP (ORDER BY sc.net_expense_ratio)::numeric) AS expense
     FROM fund_scores fs JOIN share_classes sc ON sc.class_id = fs.class_id
     WHERE fs.as_of = $1::date AND fs.group_code = ANY($2) AND fs.scored
     GROUP BY fs.group_code`, [asOfMonth, codes], db);
  for (const r of rows) out.set(r.group_code, { group_code: r.group_code, n: Number(r.n), ret1y: r.ret1y === null ? null : Number(r.ret1y), ret3y: r.ret3y === null ? null : Number(r.ret3y), ret5y: r.ret5y === null ? null : Number(r.ret5y), expense: r.expense === null ? null : Number(r.expense) });
  return out;
}

export interface FundSheetData {
  series_id: string; class_id: string; fund_name: string | null; class_name: string | null; ticker: string | null; adviser: string | null; inception_date: string | null;
  /** the date is the earliest another share class of the fund has, or the first month on record: it began then or earlier */
  inception_at_latest?: boolean;
  is_index: boolean | null; is_etf: boolean | null; index_tracked: string | null; broad_index: string | null; narrow_index: string | null;
  net_expense_ratio: number | null; gross_expense_ratio: number | null; fee_12b1: number | null; net_assets: number | null; net_assets_date: string | null;
  group_code: string | null; group_name: string | null; peer_reason: string | null;
  profile: Record<string, number | null> | null;
  score: { as_of: string; score: number | null; points: number | null; scored: boolean; unscored_reason: string | null; criteria: Array<{ key: string; label: string; points: number; pass: boolean | null; value: number | null; rank: number | null; note: string; frame?: string }>; measures: Record<string, number | null> } | null;
  rollups: { avg_12: number | null; avg_36: number | null; avg_60: number | null } | null;
  /** The fund's managers. */
  managers: Array<{ name: string; start_year: number | null; confidence: number; source?: string; left?: boolean }>;
  returns: Array<{ month: string; ret: number; source: string }>;
  classes: Array<{ class_id: string; class_name: string | null; ticker: string | null; net_expense_ratio: number | null; is_lowest_cost: boolean | null }>;
  /** the fund's peer group medians as of the score month */
  peer: PeerMedians | null;
  popular_index_note?: string | null;
  us_figures_note?: string | null;
  lending_collateral_note?: string | null;
}

/** Pure: the holdings block's line naming the lending collateral apart, or null. */
export function lendingCollateralNote(score: { criteria: Array<{ key: string; pass: boolean | null; note: string }> } | null | undefined): string | null {
  const c = score?.criteria.find((x) => x.key === 'composition');
  if (!c || c.pass === null) return null;
  const m = /securities-lending collateral, (under 0\.1%|\d+(?:\.\d+)?%), left out as its filing marks it/.exec(c.note);
  return m ? `${m[1]} of the fund's holdings, as its filing marks it: cash it holds as security for securities it has lent. The mix above includes it; the composition test leaves it out.` : null;
}

export const INTL_US_FIGURES_NOTE = 'not shown for an international fund: they would be read only from its few U.S.-listed stocks';

/**
 * Pure: whether the holdings block leaves out the U.S. size and style figures of a fund of this group: only with the
 * setting on, and only for the international stock groups (single country or region included) and the emerging-market
 * group, whose figures are made from a few U.S.-listed stocks; not global stock funds, which hold many U.S. stocks, nor
 * any other group.
 */
export function usFiguresHiddenFor(groupCode: string | null | undefined, on: boolean): boolean {
  return on && !!groupCode && (/^INTL_/.test(groupCode) || groupCode === 'EMERGING');
}

/** The fund sheet's statement of the fund's own facts, as fundSheetData sends it. */
export const FUND_SHEET_FUND_SQL = 'SELECT f.name, f.adviser_name, f.inception_date::text, f.is_index, f.is_etf, f.index_tracked, f.broad_index, f.narrow_index, f.latest_net_assets, f.latest_net_assets_date::text, f.peer_group_code, f.peer_reason, g.name AS group_name, f.is_target_date, f.is_money_market, f.vehicle, (SELECT mf.fund_type FROM manual_funds mf WHERE mf.series_id = f.series_id LIMIT 1) AS manual_fund_type, f.is_multi_inverse_index FROM funds f LEFT JOIN peer_groups g ON g.code = f.peer_group_code WHERE f.series_id = $1';

export async function fundSheetData(db: Queryable, classId: string, asOfMonth: string | null): Promise<FundSheetData> {
  const sc = (await query<{ series_id: string; class_name: string | null; ticker: string | null; net_expense_ratio: number | null; gross_expense_ratio: number | null; fee_12b1: number | null; began: string | null; began_open: boolean | null; sibling_names?: Array<string | null> | null }>(`SELECT series_id, class_name, ticker, net_expense_ratio, gross_expense_ratio, fee_12b1, (SELECT ${launchDateSql(false)}::text FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id = $1 AND COALESCE(sc.inception_date, f.inception_date) IS NOT NULL) AS began, (SELECT sc.inception_date IS NULL OR ${RECORD_BEFORE_DATE_SQL} FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id = $1) AS began_open, (SELECT array_agg(o.class_name) FROM share_classes o WHERE o.series_id = share_classes.series_id AND o.class_id <> share_classes.class_id) AS sibling_names FROM share_classes WHERE class_id = $1`, [classId], db))[0];
  if (!sc) throw new Refusal('This share class was not found.', 404);
  const f = (await query<{ name: string | null; adviser_name: string | null; inception_date: string | null; is_index: boolean | null; is_etf: boolean | null; index_tracked: string | null; broad_index: string | null; narrow_index: string | null; latest_net_assets: number | null; latest_net_assets_date: string | null; peer_group_code: string | null; peer_reason: string | null; group_name: string | null; is_target_date: boolean | null; is_money_market: boolean | null; vehicle: string | null; manual_fund_type: string | null; is_multi_inverse_index?: boolean | null }>(
    FUND_SHEET_FUND_SQL, [sc.series_id], db))[0]!;
  const score = (await query<FundSheetData['score'] & { as_of: string }>(`SELECT as_of::text, score, points, scored, unscored_reason, criteria, measures FROM fund_scores WHERE class_id = $1 AND ($2::date IS NULL OR as_of <= $2::date) ORDER BY as_of DESC LIMIT 1`, [classId, asOfMonth], db))[0] ?? null;
  const rollups = score ? (await query<{ avg_12: number | null; avg_36: number | null; avg_60: number | null }>('SELECT avg_12, avg_36, avg_60 FROM score_rollups WHERE class_id = $1 AND as_of = $2', [classId, score.as_of], db))[0] ?? null : null;
  const profile = (await query<Record<string, number | null>>('SELECT equity_pct, bond_pct, cash_pct, other_pct, us_pct, foreign_pct, emerging_pct, size_percentile, style_score, avg_years_to_maturity, holdings_count, cap_coverage_pct FROM fund_profile WHERE series_id = $1', [sc.series_id], db))[0] ?? null;
  const managers = await query<{ name: string; start_year: number | null; confidence: number }>('SELECT name, start_year, confidence FROM managers WHERE series_id = $1 ORDER BY start_year NULLS LAST, name', [sc.series_id], db);
  // every source's rows for the newest 72 months (a limit on months, not rows), then one source per month, chosen as the
  // scores choose it
  const returnRows = await query<{ month: string; ret: number; source: string; zeroCounts: boolean }>(
    `SELECT r.month::text AS month, r.ret, r.source, ${zeroCountsSql('r')} AS "zeroCounts" FROM class_monthly_returns r
     WHERE r.class_id = $1 AND r.source IN ('nport','corrected','tiingo','manual','extended','nmfp')
       AND r.month IN (SELECT DISTINCT x.month FROM class_monthly_returns x WHERE x.class_id = $1 AND x.source IN ('nport','corrected','tiingo','manual','extended','nmfp') ORDER BY x.month DESC LIMIT $2)
     ORDER BY r.month`, [classId, FUND_SHEET_MONTHS], db);
  const settings = await loadSettings(db);
  const policy = await loadSourcePolicy(db, settings, [classId]);
  const returns = fundSheetReturns(returnRows, policy, policy.secFirst?.get(classId), FUND_SHEET_MONTHS, policy.vendorFirst?.get(classId), policy.siblingMiddle?.get(classId));
  const classes = await query<FundSheetData['classes'][number]>('SELECT class_id, class_name, ticker, net_expense_ratio, is_lowest_cost FROM share_classes WHERE series_id = $1 ORDER BY net_expense_ratio NULLS LAST', [sc.series_id], db);
  const peer = score ? (await peerMedians(db, [f.peer_group_code], score.as_of)).get(f.peer_group_code ?? '') ?? null : null;
  const usHidden = usFiguresHiddenFor(f.peer_group_code, settings.reports.internationalUsFiguresHidden === true);
  const shownProfile = usHidden && profile ? { ...profile, size_percentile: null, style_score: null, cap_coverage_pct: null } : profile;
  // the wording step: the holdings block's line naming the lending collateral apart, read from the composition note of
  // the score shown; nothing more is read
  const lendingNote = profile ? lendingCollateralNote(score) : null;
  return {
    series_id: sc.series_id, class_id: classId, fund_name: fundName(f.name, sc.ticker, classId), class_name: sc.class_name, ticker: sc.ticker, adviser: f.adviser_name, inception_date: sc.began, inception_at_latest: !!sc.began && sc.began_open === true,
    is_index: f.is_index, is_etf: classIsEtf(f.is_etf, sc.class_name, sc.sibling_names ?? []), index_tracked: f.index_tracked, broad_index: f.broad_index, narrow_index: f.narrow_index,
    net_expense_ratio: sc.net_expense_ratio, gross_expense_ratio: sc.gross_expense_ratio, fee_12b1: sc.fee_12b1, net_assets: f.latest_net_assets, net_assets_date: f.latest_net_assets_date,
    group_code: f.peer_group_code, group_name: f.group_name, peer_reason: f.peer_reason, profile: shownProfile, score, rollups, managers,
    returns, classes, peer,
    ...(usHidden ? { us_figures_note: INTL_US_FIGURES_NOTE } : {}),
    ...(lendingNote ? { lending_collateral_note: lendingNote } : {}),
    // the fund is tested as an index fund (the same reading of its type as the screening) and follows a popular index
    popular_index_note: popularIndexNoteOf(f.name, inferFundType(f) === 'index', settings.screening, { indexTracked: f.index_tracked, secMark: f.is_multi_inverse_index, censusIndex: f.is_index }),
  };
}
