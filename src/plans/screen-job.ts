// Screens the plan's funds and the saved lists by the tests in the settings, keeps the watch list, and looks for better
// funds in the same peer group under the same tests.
import { isRealDate, localDate } from '../engine/business-days.js';
import { bulkInsert, query, type Queryable } from '../db/pool.js';
import { loadMonthlySeries, trailingWindow } from '../data/returns.js';
import { tickerClassOrder } from '../data/ticker-class.js';
import { noFigureSql } from '../data/filed-zero.js';
import { LEVERAGED_NO_REVIEW_FLAG, defaultTerms, isLeveragedIndexInput, scoreReviewOf, secMarkCounts, screenFund, screenTargetDateSeries, screeningFor, termsLabel, type FundType, type IndexLimitKind, type ScreenInput, type ScreenResult } from '../engine/screen.js';
import { recordContradictsDate } from '../engine/universe-filters.js';
import { loadSourcePolicy } from '../data/return-choice.js';
import { annualized, trackingErrorPct } from '../engine/stats.js';
import { indexNameInWords, indexProxyOfFund, isTableEtf } from '../engine/index-proxies.js';
import { leveragedOrInverseNamed } from '../engine/classify.js';
import { isChoiceForPlan } from '../lists/best-funds.js';
import { KIND_RULES, popularIndexOf, trackingFromNcen, type IndexKind, type NcenYear } from '../lists/popular-index.js';
import { inferFundType } from '../engine/tickers.js';
import { FIVE_YEAR_GAP_NOTE } from '../engine/score.js';
import { scoreMonth, asOfMonthForQuarter } from '../scoring/score-job.js';
import { moneyMarketFullMonth } from '../scoring/money-market-month.js';
import { manualScreenFacts } from '../manual/manual-funds.js';
import { PROGRAM_NAME } from '../config/names.js';
import { Refusal } from '../config/refusal.js';
import { refreshPlanTypes } from './fund-refs.js';
import { inPlanSql } from './plan.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam } from '../jobs/types.js';
import { dayWords, monthWords } from '../engine/date-words.js';

export function lastCompletedQuarterEnd(today?: Date): string {
  const day = today ? today.toISOString().slice(0, 10) : localDate();
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1;
  const q = Math.floor(m / 3); // current quarter 0..3
  const endMonth = q * 3; // last month of previous quarter, 0-based: 0 -> Dec prev year
  if (endMonth === 0) return `${y - 1}-12-31`;
  const mm = endMonth;
  const last = new Date(Date.UTC(y, mm, 0)).getUTCDate();
  return `${y}-${String(mm).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

export function yearsBetween(fromIso: string | null, toIso: string): number | null {
  if (!fromIso) return null;
  const a = new Date(`${fromIso}T00:00:00Z`).getTime();
  const b = new Date(`${toIso}T00:00:00Z`).getTime();
  return Number(((b - a) / (365.25 * 86_400_000)).toFixed(3));
}

export interface ScoreRow { class_id: string; series_id: string; group_code: string; scored: boolean; score: number | null; score_exact?: number | null; criteria: Array<{ key: string; rank: number | null; value: number | null; note?: string; peerMedian?: number | null }>; measures: { ret3y: number | null; ret5y: number | null }; as_of?: string }

function rankOf(row: ScoreRow | undefined, key: string): number | null {
  const c = row?.criteria?.find((x) => x.key === key);
  return c && c.rank !== null && c.rank !== undefined ? Number(c.rank) : null;
}

/**
 * Pure: which of the three index tracking limits applies, by the fund's peer group: emerging markets;
 * international developed, all-country and world; everything else, bond index funds included, the U.S. limit.
 */
export function indexLimitKindOfGroup(groupCode: string | null | undefined): IndexLimitKind {
  if (groupCode === 'EMERGING') return 'emerging';
  if (groupCode && (groupCode === 'GLOBAL' || /^INTL_/.test(groupCode))) return 'international';
  return 'us';
}

/**
 * Pure: the kind of index a fund tracks, by its peer group, for reading its Form N-CEN figures (which reported figures
 * are believable differs by kind).
 */
export function indexKindOfGroup(assetClass: string | null | undefined, groupCode: string | null | undefined): IndexKind {
  if (assetClass === 'fixed_income') return 'bond';
  if (groupCode && (groupCode === 'EMERGING' || groupCode === 'GLOBAL' || /^INTL_/.test(groupCode))) return 'foreign_stock';
  return 'us_stock';
}

/**
 * Pure: which figure the index return test uses. The fund's three-year Form N-CEN figure when it has one; otherwise the
 * comparison with an independent fund; otherwise the latest N-CEN year alone. With N-CEN as the source the independent
 * comparison is carried beside it as the cross-check.
 */
export function chooseIndexShortfall(ncen3: { diff: number; years: number; latest: string } | null, proxy: { value: number; label: string } | null, ncen1: { diff: number; period: string | null } | null): { shortfall: number | null; source: 'ncen3' | 'proxy' | 'ncen1' | null; years: number | null; through: string | null; crossCheck: { value: number; label: string } | null } {
  if (ncen3) return { shortfall: ncen3.diff, source: 'ncen3', years: ncen3.years, through: ncen3.latest, crossCheck: proxy };
  if (proxy) return { shortfall: proxy.value, source: 'proxy', years: null, through: null, crossCheck: null };
  if (ncen1) return { shortfall: ncen1.diff, source: 'ncen1', years: 1, through: ncen1.period, crossCheck: null };
  return { shortfall: null, source: null, years: null, through: null, crossCheck: null };
}

/** The screening's statement of one share class's own facts, as screenInputFor sends it. $1: the share class. */
export const PUBLISHED_SINCE_SQL = `SELECT MIN(a.year)::int AS y FROM annual_returns a WHERE a.class_id = $1`;
export const ANNUAL_SINCE_SQL = 'SELECT MIN(i.inception_date)::text AS d FROM class_inception_annual i JOIN share_classes x ON x.class_id = i.class_id WHERE x.series_id = $1';

export const SCREEN_FUND_SQL = `SELECT f.name AS fund_name, sc.net_expense_ratio::float AS net_expense_ratio, (SELECT g.asset_class FROM peer_groups g WHERE g.code = f.peer_group_code) AS asset_class, (SELECT COUNT(*)::int FROM share_classes x WHERE x.series_id = sc.series_id) AS classes,
            sc.series_id, sc.inception_date::text, sc.first_return_month::text, sc.fee_12b1, sc.other_distribution_fee, sc.is_lowest_cost, f.inception_date::text AS fund_inception, f.first_nport_month::text AS first_nport, f.is_manual, f.peer_group_code, f.is_money_market, f.peer_reason,
            f.ncen_tracking_diff_after AS ncen_diff, f.ncen_tracking_stddev_after AS ncen_stddev, f.ncen_tracking_period_end::text AS ncen_period, f.index_tracked, f.is_multi_inverse_index, f.is_index,
            LEAST(f.inception_date, (SELECT MIN(x.inception_date) FROM share_classes x WHERE x.series_id = sc.series_id))::text AS fund_launch,
            EXISTS (SELECT 1 FROM share_classes x WHERE x.series_id = sc.series_id AND x.inception_date IS NULL) AS launch_open,
            LEAST(f.first_nport_month, (SELECT MIN(r.month) FROM class_monthly_returns r JOIN share_classes x ON x.class_id = r.class_id
                                         WHERE x.series_id = sc.series_id AND r.source IN ('nport','corrected','tiingo','manual','nmfp') AND NOT ${noFigureSql('r')}))::text AS on_record_since
     FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id = $1`;

/**
 * Build the screening input for one class from stored scores and class facts (fact-sheet ranks for manual funds without
 * a score).
 */
export async function screenInputFor(
  ctx: JobContext,
  classId: string,
  fundType: FundType,
  quarterEnd: string,
  asOfMonth: string,
  scoreRow: ScoreRow | undefined,
  benchmarkClass: string | null,
  benchmarkLabel: string | null = null,
): Promise<{ input: ScreenInput; group: string | null; series: string | null; manualNote: string | null; inceptionUsed: string | null }> {
  const sc = (await query<{ fund_name: string | null; net_expense_ratio: number | null; asset_class: string | null; classes: number; series_id: string; inception_date: string | null; first_return_month: string | null; fee_12b1: number | null; other_distribution_fee: number | null; is_lowest_cost: boolean | null; fund_inception: string | null; first_nport: string | null; is_manual: boolean; peer_group_code: string | null; is_money_market: boolean | null; peer_reason: string | null; ncen_diff: number | null; ncen_stddev: number | null; ncen_period: string | null; fund_launch: string | null; launch_open?: boolean | null; on_record_since: string | null; index_tracked: string | null; is_multi_inverse_index?: boolean | null; is_index?: boolean | null }>(
    SCREEN_FUND_SQL, [classId], ctx.db))[0];
  let published: number | null = null;
  let annualSince: string | null = null;
  if (ctx.settings.screening.launchFromPublishedYear === true && sc && !sc.fund_launch) {
    const d = (await query<{ d: string | null }>(ANNUAL_SINCE_SQL, [sc.series_id], ctx.db))[0]?.d ?? null;
    if (d && (!sc.on_record_since || d < sc.on_record_since)) annualSince = d;
    const y = annualSince ? null : (await query<{ y: number | null }>(PUBLISHED_SINCE_SQL, [classId], ctx.db))[0]?.y ?? null;
    if (y !== null && y !== undefined && (!sc.on_record_since || `${Number(y)}-01-01` < sc.on_record_since)) published = Number(y);
  }
  const publishedSince = published !== null ? `${published}-01-01` : null;
  // returns from long before the date on file: that date is not the beginning, the record is
  const recordFirst = recordContradictsDate(sc?.on_record_since, sc?.fund_launch);
  const inception = (recordFirst ? null : sc?.fund_launch) ?? annualSince ?? publishedSince ?? sc?.on_record_since ?? null;
  const onRecordSince = (sc?.fund_launch && !recordFirst) || annualSince ? null : publishedSince ?? sc?.on_record_since ?? null;
  const years = yearsBetween(inception, quarterEnd);
  let shortfall: number | null = null;
  let te: number | null = null;
  let proxyShortfall: number | null = null;
  let standIn: { label: string; shortfall: number | null; te: number | null } | null = null;
  if (fundType === 'index' && benchmarkClass) {
    const table = indexProxyOfFund({ index: sc?.index_tracked, name: sc?.fund_name });
    const proxyTicker = (await query<{ ticker: string | null }>('SELECT ticker FROM share_classes WHERE class_id = $1', [benchmarkClass], ctx.db))[0]?.ticker ?? null;
    if (table?.standIn && proxyTicker && table.ticker === proxyTicker) standIn = { label: `${proxyTicker} (${table.index})`, shortfall: null, te: null };
  }
  if (fundType === 'index' && benchmarkClass) {
    const series = await loadMonthlySeries(ctx.db, [classId, benchmarkClass], asOfMonth, 40, await loadSourcePolicy(ctx.db, ctx.settings, [classId, benchmarkClass]));
    const f = trailingWindow(series.get(classId) ?? [], asOfMonth, 36);
    const b = trailingWindow(series.get(benchmarkClass) ?? [], asOfMonth, 36);
    if (f && b) {
      const af = annualized(f.map((p) => p.ret));
      const ab = annualized(b.map((p) => p.ret));
      if (af !== null && ab !== null) proxyShortfall = (af - ab) * 100;
      te = trackingErrorPct(f.map((p) => p.ret), b.map((p) => p.ret));
    }
    if (standIn) { standIn.shortfall = proxyShortfall; standIn.te = te; proxyShortfall = null; te = null; }
  }
  // The return test reads the fund's own Form N-CEN reports: the average yearly difference from its index before
  // expenses over its three latest fiscal years, cleaned as for the Popular Index Funds list, less this class's expense
  // ratio. The comparison with an independent fund is kept beside it as a cross-check and still gives the tracking
  // error. Without three believable N-CEN years the independent comparison decides; without that either, the latest
  // N-CEN year alone.
  let ncenNote: string | null = null;
  let ncenStddev: number | null = null;
  let chosen: ReturnType<typeof chooseIndexShortfall> = chooseIndexShortfall(null, null, null);
  if (fundType === 'index' && sc) {
    const reports = await query<NcenYear>(
      `SELECT DISTINCT ON (period_end) period_end::text AS period_end, index_return_diff_before::float AS before, index_return_diff_after::float AS after, index_stddev_before::float AS sd_before, index_stddev_after::float AS sd_after
       FROM ncen_facts WHERE series_id = $1 AND period_end IS NOT NULL AND (index_return_diff_before IS NOT NULL OR index_return_diff_after IS NOT NULL)
       ORDER BY period_end DESC, right(accession, 9) DESC`, [sc.series_id], ctx.db);
    const kind = indexKindOfGroup(sc.asset_class, sc.peer_group_code);
    const er = sc.net_expense_ratio === null || sc.net_expense_ratio === undefined ? null : Number(sc.net_expense_ratio) * 100;
    const t = trackingFromNcen(reports, { asOfMonth, maxDiff: KIND_RULES[kind].maxDiff, maxError: KIND_RULES[kind].maxError, singleClassExpensePct: sc.classes === 1 ? er : null });
    const ncen3 = t.gross !== null && t.latest !== null && er !== null ? { diff: Math.round((t.gross - er) * 10000) / 10000, years: t.years, latest: t.latest } : null;
    const ncen1 = sc.ncen_diff !== null && sc.ncen_diff !== undefined ? { diff: Number(sc.ncen_diff), period: sc.ncen_period } : null;
    chosen = chooseIndexShortfall(ncen3, proxyShortfall !== null ? { value: proxyShortfall, label: benchmarkLabel ?? 'an independent fund tracking the same index' } : null, ncen1);
    shortfall = chosen.shortfall;
    if (!benchmarkClass || standIn) ncenStddev = sc.ncen_stddev === null || sc.ncen_stddev === undefined ? null : Number(sc.ncen_stddev);
    if (chosen.source === 'ncen3') ncenNote = `Index return test from the fund's Form N-CEN reports: average yearly difference from its index after fees over ${t.years === 3 ? 'its three latest fiscal years' : `${t.years} of its three latest fiscal years`} (through ${monthWords(t.latest!)})${kind === 'foreign_stock' ? '. A foreign stock fund prices its holdings at fair value while its index uses the local close, so one year\'s figure can swing by half a point or more either way; read a result near the limit with that in mind' : ''}${t.notes.length ? `. Adjustments: ${t.notes.join('; ')}` : ''}${benchmarkClass ? '' : '. No independent fund tracks the same index, so there is no cross-check'}`;
    else if (chosen.source === 'proxy') ncenNote = `Index return test from the comparison with an independent fund: ${t.unmeasured ?? 'the Form N-CEN figures could not be used'}`;
    else if (chosen.source === 'ncen1') ncenNote = `Index return test from the fund's latest Form N-CEN year alone (ending ${sc.ncen_period ?? 'n/a'}): ${t.unmeasured ?? 'three believable years are not on file'}, and no independent fund tracks the same index`;
  }
  const has5y = scoreRow?.measures?.ret5y !== null && scoreRow?.measures?.ret5y !== undefined;
  let rank3y = rankOf(scoreRow, 'ret3y');
  let rank5y = has5y ? rankOf(scoreRow, 'ret5y') : null;
  let expensePct = rankOf(scoreRow, 'expense');
  let manualNote: string | null = null;
  let group = scoreRow?.group_code ?? null;
  if (sc?.is_manual && (!scoreRow || !scoreRow.scored)) {
    const m = await manualScreenFacts(ctx.db, classId, asOfMonth);
    if (m) { rank3y = m.rank3y; rank5y = m.rank5y; expensePct = m.expensePercentile; manualNote = m.note; group = group ?? sc.peer_group_code; }
  }
  // A money market fund is ranked on returns only against other money market funds.
  if (sc?.is_money_market && group !== 'MONEY_MARKET' && (rank3y !== null || rank5y !== null)) {
    rank3y = null; rank5y = null;
    manualNote = `Money market fund: return ranks not evaluated because fewer than ${ctx.settings.peers.minFunds} money market funds have return data (the price vendor covers few of them); the expense test uses the wider cash group`;
  }
  const fiveYearRecordGap = scoreRow?.scored === true && !has5y && rank5y === null && (scoreRow.criteria ?? []).some((c) => c.key === 'ret5y' && c.note?.includes(FIVE_YEAR_GAP_NOTE) === true) && years !== null && years >= ctx.settings.screening.fiveYearTestMinYears;
  const input: ScreenInput = {
    classId,
    fundType,
    yearsSinceInception: years,
    inceptionOnRecordSince: onRecordSince,
    ...(recordFirst && published === null ? { inceptionDateTooLate: sc!.fund_launch } : {}),
    ...(published !== null ? { inceptionFromPublishedYear: published } : {}),
    // the fund's date is the earliest any of its share classes has on file; with a class that has none, the fund may be older
    ...(sc?.fund_launch && !recordFirst && sc.launch_open === true ? { inceptionEarliestOnFile: sc.fund_launch } : {}),
    fiveYearRecordGap,
    rank3y,
    rank5y,
    expensePercentile: expensePct,
    ...expenseFacts(scoreRow),
    indexShortfallPerYear: shortfall,
    indexShortfallSource: chosen.source ?? undefined,
    indexShortfallYears: chosen.years,
    indexShortfallThrough: chosen.through,
    indexCrossCheck: chosen.crossCheck,
    indexStandIn: standIn,
    popularIndex: fundType === 'index' ? popularIndexOf(sc?.fund_name) : null,
    indexLimitKind: fundType === 'index' ? indexLimitKindOfGroup(sc?.peer_group_code ?? scoreRow?.group_code) : null,
    trackingError3y: te,
    ...(fundType === 'index' && (!benchmarkClass || standIn) ? { noIndexFund: sc?.index_tracked ? `No other fund on file follows the same index (${indexNameInWords(sc.index_tracked)})` : 'No other fund on file is known to follow the same index' } : {}),
    indexProxyMissing: fundType === 'index' && (!benchmarkClass || !!standIn) && shortfall === null,
    ncenTrackingStddev: ncenStddev,
    ncenPeriodEnd: sc?.ncen_period ?? null,
    score: scoreRow && scoreRow.scored ? scoreRow.score : null,
    scoreExact: scoreRow && scoreRow.scored && scoreRow.score_exact !== null && scoreRow.score_exact !== undefined ? Number(scoreRow.score_exact) : null,
    hasDistributionFee: sc ? (Number(sc.fee_12b1 ?? 0) > 0 || Number(sc.other_distribution_fee ?? 0) > 0) : null,
    isLowestCostClass: sc?.is_lowest_cost ?? null,
    leveragedOrInverse: fundType === 'index' ? leveragedOrInverseNamed(sc?.fund_name, sc?.index_tracked) : null,
    leveragedBySecMark: fundType === 'index' && secMarkCounts(sc?.is_multi_inverse_index, sc?.is_index, leveragedOrInverseNamed(sc?.fund_name, sc?.index_tracked)),
  };
  // inceptionUsed: the date the history test counted from, for Compare's Inception row
  return { input, group, series: sc?.series_id ?? null, manualNote: manualNote ?? ncenNote, inceptionUsed: inception };
}

/** Pure: whether a screening's flags say the fund failed on its score as a leveraged or inverse index fund. */
export function failsOnScoreAsLeveraged(flags: readonly string[] | null | undefined): boolean {
  return (flags ?? []).some((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG));
}

export async function withdrawEarlierScoreReviews(db: Queryable, o: { planFundId: number; quarterEnd: string; runId: number }): Promise<number> {
  const note = `Withdrawn by the program, not a decision of yours: the screening of the quarter ending ${dayWords(o.quarterEnd)} (run ${o.runId}) failed this fund on its score as a leveraged or inverse index fund, which is not given the index-fund review, and the fund is on the watchlist. The watchlist entry is where the decision is recorded now. No decision had been recorded on this review.`;
  // (every parameter is used in the statement: PostgreSQL refuses one whose type it cannot tell)
  const w = await db.query(`UPDATE score_reviews SET status = 'withdrawn', decision = 'withdrawn', decision_note = $2, decided_by = '${PROGRAM_NAME}', decided_at = now() WHERE plan_fund_id = $1 AND status = 'open' AND run_id IS DISTINCT FROM $3`, [o.planFundId, note, o.runId]);
  return w.rowCount ?? 0;
}

export async function withdrawForLeveraged(db: Queryable, o: { rows: ReadonlyArray<{ plan_fund_id: unknown; passed: unknown }>; leveraged: ReadonlySet<number>; gone: ReadonlySet<number>; quarterEnd: string; runId: number }): Promise<number> {
  let n = 0;
  for (const r of o.rows) {
    const id = Number(r.plan_fund_id);
    if (r.passed !== false || !o.leveraged.has(id) || o.gone.has(id)) continue;
    const open = await query<{ id: number }>(`SELECT id FROM watchlist WHERE plan_fund_id = $1 AND status = 'watch'`, [id], db);
    if (!open[0]) continue;
    n += await withdrawEarlierScoreReviews(db, { planFundId: id, quarterEnd: o.quarterEnd, runId: o.runId });
  }
  return n;
}

/** How far back a money market fund's latest filed month may be when the scoring month has no score for it. */
export const MONEY_MARKET_LOOKBACK_MONTHS = 3;

/** The stored scores of some classes for a scoring month. */
export async function scoresFor(ctx: JobContext, classIds: string[], asOfMonth: string): Promise<Map<string, ScoreRow>> {
  if (classIds.length === 0) return new Map();
  const rows = await query<ScoreRow>(
    `SELECT DISTINCT ON (s.class_id) s.class_id, s.series_id, s.group_code, s.scored, s.score, s.score_exact::float AS score_exact, s.criteria, s.measures, s.as_of::text AS as_of
     FROM fund_scores s JOIN share_classes sc ON sc.class_id = s.class_id JOIN funds f ON f.series_id = sc.series_id
     WHERE s.class_id = ANY($2) AND (s.as_of = $1::date OR (f.is_money_market IS TRUE AND s.scored AND s.as_of < $1::date AND s.as_of >= ($1::date - make_interval(months => $3))::date))
     ORDER BY s.class_id, s.scored DESC, s.as_of DESC`, [asOfMonth, classIds, MONEY_MARKET_LOOKBACK_MONTHS], ctx.db);
  return new Map(rows.map((r) => [r.class_id, r]));
}

export function moneyMarketMonthFlag(row: ScoreRow | undefined, asOfMonth: string): string | null {
  const used = row?.as_of?.slice(0, 10);
  if (!used || used === `${asOfMonth.slice(0, 7)}-01`) return null;
  const label = (m: string) => new Date(`${m.slice(0, 7)}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `Money market fund judged on its latest filed month, ${label(used)} (Form N-MFP); its ${label(asOfMonth)} filing was not yet on file`;
}

/** The fund's expense ratio and its peer group's median from the stored expense criterion. */
export function expenseFacts(row: ScoreRow | undefined): { expenseRatio: number | null; expensePeerMedian: number | null } {
  const c = row && row.scored ? row.criteria?.find((x) => x.key === 'expense') : undefined;
  const num = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  return { expenseRatio: num(c?.value), expensePeerMedian: num(c?.peerMedian) };
}

/** What a run screens: the plan and every monitored list, or only what is named. */
export interface ScreenScope { plan: boolean; listIds: number[] | 'monitored' | 'none' }

export interface IndexRefs { fund_proxy: string | null; index_tracked: string | null }

/**
 * The share class an index fund's tracking is measured against: an independent fund that tracks the fund's own index (set
 * by hand, or found by the index in its filings). The peer group's benchmark is never used,
 * because a different index would measure index mismatch, not tracking; and the fund (or another share class of it) is
 * never its own proxy. Returns null with the reason when no such fund exists; the screen then judges the option on peer
 * return ranks.
 */
export async function indexProxyClassFor(ctx: JobContext, f: IndexRefs, selfSeriesId: string | null = null): Promise<{ classId: string | null; label: string | null; reason?: string }> {
  const own = selfSeriesId ? (await query<{ name: string | null; by_hand: boolean }>("SELECT name, (index_tracked_source = 'manual' OR is_manual) IS TRUE AS by_hand FROM funds WHERE series_id = $1", [selfSeriesId], ctx.db))[0] : undefined;
  const table = indexProxyOfFund({ index: f.index_tracked, name: own?.name });
  // an ETF a person entered for this fund comes first; one the program stored earlier only while the table still gives it
  const stored = f.fund_proxy && (own?.by_hand || !isTableEtf(f.fund_proxy)) ? f.fund_proxy : null;
  const proxyTicker = (own?.by_hand ? stored : null) ?? table?.ticker ?? stored;
  if (proxyTicker) {
    const r = await query<{ class_id: string; series_id: string }>(`SELECT sc.class_id, sc.series_id FROM share_classes sc JOIN funds x ON x.series_id = sc.series_id WHERE sc.ticker = $1 ORDER BY ${tickerClassOrder('x')} LIMIT 1`, [proxyTicker], ctx.db);
    if (r[0] && selfSeriesId && r[0].series_id === selfSeriesId) return { classId: null, label: null, reason: `the only fund tracking this index in the universe is ${proxyTicker}, a share class of the fund itself` };
    if (r[0]) return { classId: r[0].class_id, label: proxyTicker };
  }
  return { classId: null, label: null, reason: 'no independent fund tracks the same index' };
}

export interface PlanFundRow { id: number; to_date: string | null; class_id: string; series_id: string; ticker: string | null; fund_type: FundType; suite: string | null; vintage: number | null; index_tracked: string | null; fund_proxy: string | null; is_manual: boolean | null }
export interface PlanFundEvaluation { fund: PlanFundRow; result: ScreenResult; group: string | null; flags: string[]; score: ScoreRow | undefined; leveraged?: boolean }

/**
 * The tests applied to every fund that is in the plan on a date, as of a period end (for years since inception) and a
 * scoring month (for scores and peer ranks). Writes only the type of a fund whose facts changed.
 */
export async function evaluatePlan(ctx: JobContext, periodEnd: string, asOfMonth: string, membershipAsOf: string = localDate()): Promise<PlanFundEvaluation[]> {
  const s = screeningFor(ctx.settings.screening, defaultTerms(ctx.settings.screening));
  await refreshPlanTypes(ctx.db);
  const funds = await query<PlanFundRow>(
    `SELECT pf.id, pf.to_date::text, pf.class_id, pf.series_id, sc.ticker, pf.fund_type, pf.suite, pf.vintage, f.index_tracked, f.index_proxy_ticker AS fund_proxy, f.is_manual
     FROM plan_funds pf LEFT JOIN share_classes sc ON sc.class_id = pf.class_id LEFT JOIN funds f ON f.series_id = pf.series_id WHERE ${inPlanSql('pf', '$1')} ORDER BY pf.id`, [membershipAsOf], ctx.db);
  const scores = await scoresFor(ctx, funds.map((f) => f.class_id), asOfMonth);
  const out: PlanFundEvaluation[] = [];
  const record = (f: PlanFundRow, r: ScreenResult, group: string | null, extraFlags: string[] = [], mark: { leveraged?: boolean } = {}) => {
    const flags = [...r.flags, ...extraFlags];
    const mm = moneyMarketMonthFlag(scores.get(f.class_id), asOfMonth);
    if (mm) flags.push(mm);
    if (f.is_manual) flags.push('Entered by hand (not in the SEC data)');
    out.push({ fund: f, result: r, group, flags, score: scores.get(f.class_id), ...(mark.leveraged ? { leveraged: true } : {}) });
  };
  // target-date suites
  const suites = new Map<string, PlanFundRow[]>();
  for (const f of funds) { if (f.fund_type === 'target_date' && f.suite) { if (!suites.has(f.suite)) suites.set(f.suite, []); suites.get(f.suite)!.push(f); } }
  for (const [suite, vintages] of suites) {
    const inputs: Array<{ f: PlanFundRow; input: ScreenInput; group: string | null; manualNote: string | null }> = [];
    for (const f of vintages) {
      const sr = scores.get(f.class_id);
      const { input, group, manualNote } = await screenInputFor(ctx, f.class_id, 'target_date', periodEnd, asOfMonth, sr, null);
      inputs.push({ f, input, group, manualNote });
    }
    const r = screenTargetDateSeries(inputs.map((i) => i.input), s);
    inputs.forEach((i, idx) => {
      const own = r.vintages[idx]!;
      const combined: ScreenResult = { classId: own.classId, fundType: 'target_date', passed: r.suite.passed, tests: [...own.tests, ...r.suite.tests.map((t) => ({ ...t, key: `suite_${t.key}`, label: `Series as a whole: ${t.label}` }))], flags: [...own.flags, ...r.suite.flags.filter((x) => !own.flags.includes(x))] };
      record(i.f, combined, i.group, [`Target-date series "${suite}" reviewed as a whole`, ...(i.manualNote ? [i.manualNote] : [])]);
    });
  }
  // everything else
  for (const f of funds) {
    if (f.fund_type === 'target_date' && f.suite) continue;
    const sr = scores.get(f.class_id);
    // the ETF tracking the fund's own index (never the peer group's benchmark, never the fund itself)
    const idx = f.fund_type === 'index' ? await indexProxyClassFor(ctx, f, f.series_id) : null;
    const idxClass = idx?.classId ?? null;
    const { input, group, manualNote } = await screenInputFor(ctx, f.class_id, f.fund_type, periodEnd, asOfMonth, sr, idxClass, idx?.label ?? null);
    const result = screenFund(input, s);
    if (f.fund_type === 'index' && idxClass) result.flags.push(`${input.indexShortfallSource === 'ncen3' ? 'Independent cross-check and tracking error measured against' : 'Index tests measured against'} ${idx?.label ?? 'an independent fund tracking the same index'}`);
    record(f, result, group, manualNote ? [manualNote] : [], { leveraged: isLeveragedIndexInput(input) && result.tests.some((t) => t.key === 'score' && !t.pass && !t.informational) });
  }
  return out;
}

const RESULT_COLUMNS = { run_id: 'bigint', plan_fund_id: 'bigint', list_id: 'bigint', list_item_id: 'bigint', class_id: 'text', series_id: 'text', fund_type: 'text', quarter_end: 'date', group_code: 'text', passed: 'boolean', flags: 'text[]', tests: 'jsonb', score: 'int', measures: 'jsonb' };

export const SUPERSEDED_NOTE = (quarterEnd: string, runId: number, nowFails = false) => `Withdrawn by the program, not a decision of yours: an earlier screening of the quarter ending ${dayWords(quarterEnd)} opened this entry. The quarter was screened again (run ${runId}) and ${nowFails ? 'the fund fails for other reasons than this entry gives, so a new entry was opened in its place' : 'the fund passes, so the entry no longer rests on a failed test'}. No decision had been recorded on it.`;

/** Pure: why a fund is on the watch list, as its entry states it. A test without data is named as not known, never as failed. */
export function failureReason(quarterEnd: string, tests: Array<{ label: string; pass: boolean; informational?: boolean; dataMissing?: boolean }>): string {
  const open = tests.filter((t) => !t.pass && !t.informational);
  const onlyBlanks = open.length > 0 && open.every((t) => t.dataMissing);
  return `${onlyBlanks ? 'Take a look, quarter' : 'Failed the screen of the quarter'} ending ${dayWords(quarterEnd)}: ${open.map((t) => `${t.label}${t.dataMissing ? ' (not known)' : ''}`).join('; ')}`;
}

/** What failed, without the quarter the sentence begins with: an entry may have been opened by an earlier quarter's screen. */
export const failedTests = (reason: string): string => reason.slice(reason.indexOf(': ') + 1);
const FAILED_TESTS_SQL = `substr(reason_opened, strpos(reason_opened, ': ') + 1)`;

export function supersedeAction(entryReason: string, passed: boolean | null, currentReason: string): 'withdraw: passes' | 'withdraw: reasons changed' | 'keep' {
  if (passed === true) return 'withdraw: passes';
  if (passed === false && entryReason !== currentReason) return 'withdraw: reasons changed';
  return 'keep';
}

type TestRow = { key: string; label: string; pass: boolean; informational?: boolean; dataMissing?: boolean; review?: boolean; value: number | null; limit: number | null };

/**
 * Pure: the day whose plan a screening of a quarter reads: today for the last completed quarter (and a later date),
 * the quarter's own end for an earlier quarter.
 */
export function planDateFor(quarterEnd: string, today: string, lastCompleted: string = lastCompletedQuarterEnd(new Date(`${today}T12:00:00Z`))): string {
  return quarterEnd < lastCompleted ? quarterEnd : today;
}

/**
 * Screens the plan and lists for a quarter. A fund of the plan that fails gets a watch list entry; an index fund above
 * the score limit gets a score review when the settings say so. `supersede`: entries an earlier run of the same quarter
 * opened, with no decision on them yet, are withdrawn when the fund now passes or fails for other reasons.
 */
export async function screenQuarter(ctx: JobContext, quarterEnd: string, scope: ScreenScope = { plan: true, listIds: 'monitored' }, opts: { supersede?: boolean } = {}): Promise<Record<string, number>> {
  if (!isRealDate(quarterEnd)) throw new Refusal('The quarter must be written YYYY-MM-DD (the last day of the quarter).');
  const { db } = ctx;
  const asOfMonth = await asOfMonthForQuarter(ctx, quarterEnd);
  if (asOfMonth !== `${quarterEnd.slice(0, 7)}-01`) ctx.log(`quarter ${quarterEnd}: return data is complete through ${asOfMonth.slice(0, 7)}; that month is used`);
  const terms = defaultTerms(ctx.settings.screening);
  if ((await query<{ n: number }>('SELECT COUNT(*)::int n FROM fund_scores WHERE as_of = $1', [asOfMonth], db))[0]!.n === 0) { ctx.log(`no scores for ${asOfMonth.slice(0, 7)} yet; scoring first`); await scoreMonth(ctx, asOfMonth, null); }
  const runId = (await query<{ id: number }>('INSERT INTO screening_runs (quarter_end, as_of_month, settings) VALUES ($1, $2, $3) RETURNING id', [quarterEnd, asOfMonth, JSON.stringify(ctx.settings.screening)], db))[0]!.id;
  const n = { results: 0, failed: 0, watchlist_opened: 0, score_reviews_opened: 0, watchlist_withdrawn: 0, score_reviews_withdrawn: 0, lists: 0, list_results: 0 };

  if (scope.plan) {
    // Which funds count as the plan. The last completed quarter is screened with the plan as it is today, on the data
    // of the quarter's end: a person who enters a plan today wants an answer today. When an earlier quarter is asked
    // for, the plan as it stood at that quarter's end counts.
    const today = localDate();
    const evaluated = await evaluatePlan(ctx, quarterEnd, asOfMonth, planDateFor(quarterEnd, today));
    // funds held at an earlier quarter's end that have left the plan since: recorded, but nothing is opened for them
    const gone = new Set(evaluated.filter((e) => e.fund.to_date !== null && e.fund.to_date <= today).map((e) => Number(e.fund.id)));
    const leveraged = new Set(evaluated.filter((e) => e.leveraged).map((e) => Number(e.fund.id)));
    const rows = evaluated.map((e) => ({ run_id: runId, plan_fund_id: Number(e.fund.id), list_id: null, list_item_id: null, class_id: e.fund.class_id, series_id: e.fund.series_id, fund_type: e.fund.fund_type, quarter_end: quarterEnd, group_code: e.group, passed: e.result.passed, flags: e.flags, tests: JSON.stringify(e.result.tests), score: e.score?.score ?? null, measures: JSON.stringify(e.score?.measures ?? null), testRows: e.result.tests as TestRow[] }));
    await bulkInsert('screening_results', RESULT_COLUMNS, rows, '(run_id, plan_fund_id) DO NOTHING', db);
    n.results = rows.length;
    n.failed = rows.filter((r) => r.passed === false).length;
    for (const r of rows) {
      const review = scoreReviewOf(r.testRows);
      if (opts.supersede) {
        const stale = await query<{ id: number; reason_opened: string }>(
          `SELECT w.id, w.reason_opened FROM watchlist w WHERE w.plan_fund_id = $1 AND w.status = 'watch' AND w.opened_quarter = $2 AND w.opened_run_id IS DISTINCT FROM $3
             AND NOT EXISTS (SELECT 1 FROM watchlist_notes n WHERE n.watchlist_id = w.id)`, [r.plan_fund_id, quarterEnd, runId], db);
        for (const w of stale) {
          const action = supersedeAction(w.reason_opened, r.passed, failureReason(quarterEnd, r.testRows));
          if (action === 'keep') continue;
          const note = SUPERSEDED_NOTE(quarterEnd, runId, action === 'withdraw: reasons changed');
          await query('INSERT INTO watchlist_notes (watchlist_id, quarter_end, decision, note, author) VALUES ($1, $2, $3, $4, $5)', [w.id, quarterEnd, 'note', note, PROGRAM_NAME], db);
          await query(`UPDATE watchlist SET status = 'withdrawn', closed_at = now(), closed_quarter = $2, closed_reason = $3 WHERE id = $1`, [w.id, quarterEnd, note], db);
          n.watchlist_withdrawn += 1;
        }
        if (!review) {
          const note = `Withdrawn by the program, not a decision of yours: the quarter ending ${dayWords(quarterEnd)} was screened again (run ${runId}) and the fund's score is no longer for review. No decision had been recorded on it.`;
          const w = await db.query(`UPDATE score_reviews SET status = 'withdrawn', decision = 'withdrawn', decision_note = $3, decided_by = $5, decided_at = now() WHERE plan_fund_id = $1 AND quarter_end = $2 AND status = 'open' AND run_id IS DISTINCT FROM $4`, [r.plan_fund_id, quarterEnd, note, runId, PROGRAM_NAME]);
          n.score_reviews_withdrawn += w.rowCount ?? 0;
        }
      }
      // a test that is not passed because its data is missing opens an entry too: somebody has to look at the fund
      if (gone.has(Number(r.plan_fund_id))) continue;
      // a fund the person decided to keep in this quarter, for the same reasons, stays decided until the next quarter
      const reason = failureReason(quarterEnd, r.testRows);
      if (r.passed === false && !(await query(`SELECT 1 FROM watchlist WHERE plan_fund_id = $1 AND (status = 'watch' OR (status = 'retained' AND closed_quarter = $2 AND ${FAILED_TESTS_SQL} = $3))`, [r.plan_fund_id, quarterEnd, failedTests(reason)], db)).length) {
        await query('INSERT INTO watchlist (plan_fund_id, class_id, series_id, opened_quarter, opened_run_id, reason_opened) VALUES ($1, $2, $3, $4, $5, $6)', [r.plan_fund_id, r.class_id, r.series_id, quarterEnd, runId, reason], db);
        n.watchlist_opened += 1;
      }
      // one that the program itself withdrew earlier in the quarter is opened again; one that a person decided is not
      if (review && !leveraged.has(Number(r.plan_fund_id)) && !(await query(`SELECT 1 FROM score_reviews WHERE plan_fund_id = $1 AND (status = 'open' OR (quarter_end = $2 AND status <> 'withdrawn'))`, [r.plan_fund_id, quarterEnd], db)).length) {
        await query('INSERT INTO score_reviews (plan_fund_id, class_id, series_id, quarter_end, run_id, score, score_limit) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (plan_fund_id, quarter_end) DO UPDATE SET status = \'open\', decision = NULL, decision_note = NULL, decided_by = NULL, decided_at = NULL, run_id = EXCLUDED.run_id, score = EXCLUDED.score, score_limit = EXCLUDED.score_limit WHERE score_reviews.status = \'withdrawn\'', [r.plan_fund_id, r.class_id, r.series_id, quarterEnd, runId, review.score, review.limit], db);
        n.score_reviews_opened += 1;
      }
    }
    n.score_reviews_withdrawn += await withdrawForLeveraged(db, { rows, leveraged, gone, quarterEnd, runId });
    ctx.log(`plan: ${n.results} funds screened, ${n.failed} not passed; ${termsLabel(terms)}`);
  }

  const lists = scope.listIds === 'none' ? [] : await query<{ id: number; name: string }>('SELECT id, name FROM fund_lists WHERE archived_at IS NULL AND CASE WHEN $1::bigint[] IS NULL THEN monitored ELSE id = ANY($1) END ORDER BY id', [scope.listIds === 'monitored' ? null : scope.listIds], db);
  // A list holds funds a person looks at, not funds of the plan: an index fund above the score limit fails there, as
  // every other fund does. There is nobody to write a decision about it.
  const s = ctx.settings.screening;
  for (const list of lists) {
    const items = await query<{ id: number; class_id: string; series_id: string | null; fund_type: FundType | null; is_target_date: boolean | null; is_money_market: boolean | null; is_index: boolean | null; name: string | null; vehicle: string | null; manual_fund_type: string | null; index_tracked: string | null; fund_proxy: string | null; is_manual: boolean | null }>(
      `SELECT i.id, i.class_id, i.series_id, i.fund_type, f.is_target_date, f.is_money_market, f.is_index, f.name, f.vehicle, mf.fund_type AS manual_fund_type, f.index_tracked, f.index_proxy_ticker AS fund_proxy, f.is_manual
       FROM fund_list_items i LEFT JOIN funds f ON f.series_id = i.series_id LEFT JOIN manual_funds mf ON mf.class_id = i.class_id WHERE i.list_id = $1 ORDER BY i.id`, [list.id], db);
    const scores = await scoresFor(ctx, items.map((i) => i.class_id), asOfMonth);
    const rows: Record<string, unknown>[] = [];
    for (const it of items) {
      const type = it.fund_type ?? inferFundType(it);
      const sr = scores.get(it.class_id);
      const proxy = type === 'index' ? await indexProxyClassFor(ctx, it, it.series_id) : null;
      const { input, group, manualNote } = await screenInputFor(ctx, it.class_id, type, quarterEnd, asOfMonth, sr, proxy?.classId ?? null, proxy?.label ?? null);
      const r = screenFund(input, s);
      const flags = [...r.flags];
      const mm = moneyMarketMonthFlag(sr, asOfMonth);
      if (mm) flags.push(mm);
      if (proxy?.classId) flags.push(`${input.indexShortfallSource === 'ncen3' ? 'Independent cross-check and tracking error measured against' : 'Index tests measured against'} ${proxy.label}`);
      if (manualNote) flags.push(manualNote);
      if (it.is_manual) flags.push('Entered by hand (not in the SEC data)');
      rows.push({ run_id: runId, plan_fund_id: null, list_id: list.id, list_item_id: it.id, class_id: it.class_id, series_id: it.series_id, fund_type: type, quarter_end: quarterEnd, group_code: group, passed: r.passed, flags, tests: JSON.stringify(r.tests), score: sr?.score ?? null, measures: JSON.stringify(sr?.measures ?? null) });
    }
    await bulkInsert('screening_results', RESULT_COLUMNS, rows, '(run_id, list_item_id) WHERE list_item_id IS NOT NULL DO NOTHING', db);
    n.lists += 1;
    n.list_results += rows.length;
    ctx.log(`list "${list.name}": ${rows.length} funds screened, ${rows.filter((x) => x.passed === false).length} not passed`);
  }
  await query('UPDATE screening_runs SET finished_at = now(), summary = $2 WHERE id = $1', [runId, JSON.stringify(n)], db);
  return { run_id: runId, ...n };
}

export async function moneyMarketScoringMonth(ctx: JobContext, asOfMonth: string): Promise<string> {
  return (await moneyMarketFullMonth(ctx.db, asOfMonth)) ?? asOfMonth;
}

/** Screen every fund in the same peer group under the same tests; return the passing candidates. */
export async function replacementCandidates(ctx: JobContext, groupCode: string, quarterEnd: string, excludeSeries: string | null, limit = 25): Promise<Array<Record<string, unknown>>> {
  const quarterMonth = await asOfMonthForQuarter(ctx, quarterEnd);
  const asOfMonth = groupCode === 'MONEY_MARKET' ? await moneyMarketScoringMonth(ctx, quarterMonth) : quarterMonth;
  const s = ctx.settings.screening;
  // one class per series, of those a plan can buy: the lowest-cost class with a ticker, else the lowest-cost class
  const all = await query<{ class_name: string | null; adviser_name: string | null; fee_12b1: number | null; other_distribution_fee: number | null; class_id: string; series_id: string; name: string; ticker: string | null; net_expense_ratio: number | null; is_manual: boolean; is_index: boolean | null; is_money_market: boolean | null; is_target_date: boolean | null; vehicle: string | null; manual_fund_type: string | null; index_tracked: string | null; index_proxy_ticker: string | null }>(
    `SELECT sc.class_id, sc.series_id, sc.class_name, f.adviser_name, sc.fee_12b1, sc.other_distribution_fee, f.name, sc.ticker, sc.net_expense_ratio, f.is_manual, f.is_index, f.is_money_market, f.is_target_date, f.vehicle, mf.fund_type AS manual_fund_type, f.index_tracked, f.index_proxy_ticker
     FROM fund_scores fs JOIN share_classes sc ON sc.class_id = fs.class_id JOIN funds f ON f.series_id = sc.series_id LEFT JOIN manual_funds mf ON mf.series_id = f.series_id
     WHERE fs.as_of = $1 AND fs.group_code = $2 AND fs.scored AND ($3::text IS NULL OR sc.series_id <> $3)
     ORDER BY sc.series_id, (sc.ticker IS NOT NULL) DESC, sc.net_expense_ratio ASC NULLS LAST`,
    [asOfMonth, groupCode, excludeSeries], ctx.db,
  );
  const seen = new Set<string>();
  const classes = all.filter((c) => isChoiceForPlan(c) && !seen.has(c.series_id) && seen.add(c.series_id));
  const scores = await scoresFor(ctx, classes.map((c) => c.class_id), asOfMonth);
  const out: Array<Record<string, unknown>> = [];
  for (const c of classes) {
    const sr = scores.get(c.class_id);
    const ownType = inferFundType(c);
    const proxy = ownType === 'index' ? await indexProxyClassFor(ctx, { fund_proxy: c.index_proxy_ticker, index_tracked: c.index_tracked }, c.series_id) : null;
    const { input } = await screenInputFor(ctx, c.class_id, ownType, quarterEnd, asOfMonth, sr, proxy?.classId ?? null, proxy?.label ?? null);
    if (ownType === 'index' && input.indexShortfallPerYear === null) continue;   // its index tests cannot be measured
    const r = screenFund(input, s);
    if (!r.passed) continue;
    out.push({ fund_type: ownType, index_proxy: proxy?.label ?? null, class_id: c.class_id, series_id: c.series_id, name: c.name, ticker: c.ticker, net_expense_ratio: c.net_expense_ratio, is_manual: c.is_manual, score: sr?.score ?? null, rank3y: input.rank3y, rank5y: input.rank5y, expense_percentile: input.expensePercentile, years: input.yearsSinceInception, flags: r.flags, tests: r.tests });
  }
  out.sort((a, b) => ((a.score as number | null) ?? 999) - ((b.score as number | null) ?? 999) || ((a.expense_percentile as number | null) ?? 999) - ((b.expense_percentile as number | null) ?? 999));
  return out.slice(0, limit);
}

export const screenJob: Job = {
  name: 'screen',
  description: 'Screens the plan\'s funds and the monitored lists, and keeps the watch list. Params: quarterEnd=YYYY-MM-DD (default: the last completed quarter) lists=3,4 (only these lists) supersede=true (withdraws open entries of the same quarter that no longer hold)',
  async run(ctx: JobContext, params: JobParams) {
    const listIds = listParam(params, 'lists').map(Number).filter((n) => n > 0);
    return screenQuarter(ctx, params.quarterEnd ?? lastCompletedQuarterEnd(), listIds.length ? { plan: false, listIds } : undefined, { supersede: flag(params, 'supersede', false) });
  },
};

export const replacementsJob: Job = {
  name: 'replacements',
  description: 'Looks for better funds for the open watch list entries: same peer group, same tests. Params: watchlist=ID quarterEnd=YYYY-MM-DD limit=25',
  async run(ctx: JobContext, params: JobParams) {
    const quarterEnd = params.quarterEnd ?? lastCompletedQuarterEnd();
    const limit = intParam(params, 'limit', 25);
    const items = await query<{ id: number; class_id: string; series_id: string; group_code: string | null }>(
      `SELECT w.id, w.class_id, w.series_id, f.peer_group_code AS group_code FROM watchlist w LEFT JOIN funds f ON f.series_id = w.series_id
       WHERE w.status = 'watch' AND ($1::bigint = 0 OR w.id = $1) ORDER BY w.id`, [intParam(params, 'watchlist', 0)], ctx.db);
    let searches = 0;
    for (const [i, it] of items.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, items.length, 'funds');
      if (!it.group_code) { ctx.log(`watch list entry ${it.id}: the fund has no peer group`); continue; }
      const found = await replacementCandidates(ctx, it.group_code, quarterEnd, it.series_id, limit);
      await query('INSERT INTO replacement_searches (watchlist_id, group_code, quarter_end, candidates) VALUES ($1, $2, $3, $4)', [it.id, it.group_code, quarterEnd, JSON.stringify(found)], ctx.db);
      searches += 1;
      ctx.log(`watch list entry ${it.id}: ${found.length} funds of ${it.group_code} pass`);
    }
    return { watchlist_items: items.length, searches };
  },
};
