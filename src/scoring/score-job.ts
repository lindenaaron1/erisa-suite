// Monthly scoring job: gathers the inputs for every class in every peer group, runs the pure scoring engine, and records
// scores, criteria and rolling averages.
import { bulkInsert, query, withTransaction } from '../db/pool.js';
import { loadMonthlySeries, trailingWindow, type MonthlyPoint, type SourcePolicy } from '../data/returns.js';
import { recordDisagreements } from '../data/return-disagreements.js';
import { noFigureSql, zerosNotCounted } from '../data/filed-zero.js';
import { correctSecReturns, correctionsLine } from '../data/return-corrections.js';
import { doubtfulReturns } from '../data/doubtful-returns.js';
import { filedReturnsLine, readFiledReturns } from '../data/filed-returns.js';
import { choicesLine, decideReturnSources, loadSourcePolicy } from '../data/return-choice.js';
import { scoreGroupWithOverlay, rollingAverage, type ScoreInput, type ScoreResult } from '../engine/score.js';
import { compositionRulesOf, compositionWithRules, lendingCollateralOf } from '../engine/composition-rules.js';
import { alphaBenchmarkCode, groupListed } from '../engine/classify.js';
import { namedStyleOf, styleAgainstGroup, styleConsistency, type GroupTrend, type PooledDist, type StyleFrame, type StylePoint, type StyleRule } from '../engine/style-consistency.js';
import { loadGroupTrends, loadIntlStyleReadings, loadPooledTrend, loadStyleHistories, loadTrackedIndexes, US_STYLE_GROUPS } from './style-data.js';
import { intlStyleRuleOf, styleWithInternational, type IntlReading } from '../engine/intl-style.js';
import { styleLinesFor } from '../peers/calibration.js';
import { withSizeScale } from './size-scale.js';
import { addMonths } from '../ingest/tsv.js';
import { recordContradicts } from '../engine/universe-filters.js';
import { coverageNeeded } from './coverage.js';
import { LATEST_MANAGERS_SQL, tenureFromManagers } from '../ingest/managers.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam } from '../jobs/types.js';
import { PROGRAM_VERSION } from '../config/names.js';

/**
 * The latest month with broad return coverage. N-PORT data reaches the public data sets about two to five months after
 * month end, so the newest months are only partly covered; with Tiingo's business plan the vendor fills the latest
 * months for every class with a ticker (about 83% of all classes). A month counts as covered when it has at least the
 * share coverageNeeded gives (the setting, 80% as shipped, with that plan; 90% from the funds' reports alone) of the
 * best recent month's classes.
 */
export async function defaultAsOfMonth(ctx: JobContext, minCoverage = coverageNeeded((ctx.settings.scoring as { minCoverage?: number }).minCoverage ?? 0.8, ctx.tiingoPlan)): Promise<string> {
  const rows = await query<{ month: string; n: number }>(`SELECT month::text AS month, COUNT(DISTINCT class_id)::int n FROM class_monthly_returns WHERE source IN ('nport','tiingo','manual','nmfp') AND month >= (SELECT MAX(month) FROM class_monthly_returns) - interval '24 months' GROUP BY month ORDER BY month DESC LIMIT 12`, [], ctx.db);
  // Nothing is loaded yet: no month is worse covered than another, so nothing holds back the month that is asked for.
  if (!rows[0]) return `${new Date().toISOString().slice(0, 7)}-01`;
  const best = Math.max(...rows.map((r) => r.n));
  const ok = rows.find((r) => r.n >= best * minCoverage);
  return ok ? ok.month : rows[0].month;
}

/** The scoring month to use for a quarter end: the quarter-end month if covered, else the latest covered month. */
export async function asOfMonthForQuarter(ctx: JobContext, quarterEnd: string): Promise<string> {
  const wanted = `${quarterEnd.slice(0, 7)}-01`;
  const covered = await defaultAsOfMonth(ctx);
  return covered < wanted ? covered : wanted;
}

/** Monthly risk-free rates from the daily 13-week bill: last observation of each month, converted to a monthly rate. */
async function monthlyRiskFree(ctx: JobContext, from: string, to: string): Promise<Map<string, number>> {
  const rows = await query<{ month: string; rate: number }>(
    `SELECT DISTINCT ON (date_trunc('month', rate_date)) date_trunc('month', rate_date)::date::text AS month, bill_13w AS rate
     FROM tbill_rates WHERE bill_13w IS NOT NULL AND rate_date >= $1::date AND rate_date < ($2::date + interval '1 month') ORDER BY date_trunc('month', rate_date), rate_date DESC`,
    [from, to], ctx.db,
  );
  return new Map(rows.map((r) => [r.month, Number(r.rate) / 100 / 12]));
}

/**
 * Pure: of the months behind a class's 1-, 3- and 5-year returns (its tail of consecutive months, the scoring month
 * last), how many are borrowed from the fund's oldest class ('extended') or corrected ('corrected'). Null when none is:
 * reports mark a return or rank resting on such months.
 */
export function constructedMonths(tail: Array<{ source: string }>): Record<'ret1y' | 'ret3y' | 'ret5y', number> | null {
  const count = (n: number) => (tail.length >= n ? tail.slice(-n).filter((p) => p.source === 'extended' || p.source === 'corrected' || p.source === 'sibling-middle').length : 0);
  const out = { ret1y: count(12), ret3y: count(36), ret5y: count(60) };
  return out.ret1y || out.ret3y || out.ret5y ? out : null;
}

/**
 * Pure: for a class that has a return for the scoring month, the months inside the `n` months ending there that have
 * none (from any source), counting only from the class's first month on file. Empty when the scoring month itself is
 * missing (the class is then not yet reported) or nothing is missing.
 */
export function missingInWindow(series: Array<{ month: string }>, asOf: string, n: number): string[] {
  const have = new Set(series.map((p) => p.month));
  if (!have.has(asOf) || series.length === 0) return [];
  const first = series.reduce((a, p) => (p.month < a ? p.month : a), series[0]!.month);
  const out: string[] = [];
  for (let i = n - 1; i >= 1; i--) { const m = addMonths(asOf, -i); if (m >= first && !have.has(m)) out.push(m); }
  return out;
}

/**
 * Pure: the months of a class's Sharpe and alpha window (its newest `lookbackMonths` months, or all it has when fewer)
 * that have no risk-free rate on file. The calculation takes such a month's rate as 0, as it always has; this only finds
 * them so the run can say so.
 */
export function monthsWithoutRate(months: string[], rf: { has(month: string): boolean }, lookbackMonths: number): string[] {
  const look = Math.min(lookbackMonths, months.length);
  return look <= 0 ? [] : months.slice(months.length - look).filter((m) => !rf.has(m));
}

/**
 * Pure: the one warning line a scoring run logs when months in the Sharpe and alpha window have no risk-free rate; null
 * when none is missing.
 */
export function riskFreeGapWarning(asOf: string, missing: string[]): string | null {
  const months = [...new Set(missing)].sort();
  if (!months.length) return null;
  return `WARNING ${asOf}: no 13-week Treasury bill rate is on file for ${months.length} month${months.length === 1 ? '' : 's'} used in the Sharpe ratio and alpha (${months.map((m) => m.slice(0, 7)).join(', ')}). The risk-free rate for ${months.length === 1 ? 'that month' : 'those months'} was taken as 0, as before. Run the treasury job and check that it finished without an error.`;
}

/** Longest consecutive run of months ending at asOf, at most max. */
function consecutiveTail(series: MonthlyPoint[], asOf: string, max: number): MonthlyPoint[] {
  for (let n = max; n >= 1; n--) {
    const w = trailingWindow(series, asOf, n);
    if (w) return w;
  }
  return [];
}

/**
 * Pure: the benchmark's returns over the newest months of a class's record, up to the first gap going back; null when the
 * newest month has none. The stand-in fund's own record can begin later than the class's: alpha reads the last three
 * years, so a missing month before them takes nothing from it.
 */
export function unbrokenEnd(rets: Array<number | undefined>): number[] | null {
  const end = rets.slice(rets.lastIndexOf(undefined) + 1) as number[];
  return end.length ? end : null;
}

/**
 * The number of the rules behind a stored score. It goes up when a rule changes what a score would be (2: a zero in a
 * fund's report can be a return, data/filed-zero.ts; 3: alpha needs the benchmark's months of its own
 * three years only, and an inception date long after the class's first return is not its beginning; 4: an empty money market class's yield of
 * zero is no return, ingest/nmfp.ts; 5: a young class borrows months from the class with the longest record;
 * 6: months are read as their company files them, a sales charge is divided out of the class's own figure, and returns
 * that a published year contradicts give no score, data/filed-readings.ts, sales-charge.ts and doubtful-returns.ts).
 * A month that was scored under a lower number is scored again by
 * the next run over whole months, so that every stored month follows the same rules.
 */
export const SCORE_RULES = 6;

/** The stored months before `before` that hold a score made under older rules, oldest first. */
export async function monthsUnderOlderRules(db: JobContext['db'], before: string): Promise<string[]> {
  return (await query<{ month: string }>(
    `SELECT s.as_of::text AS month FROM fund_scores s JOIN score_runs r ON r.id = s.run_id WHERE s.as_of < $1::date
     GROUP BY s.as_of HAVING MIN(COALESCE((r.summary->>'rules')::int, 1)) < $2 ORDER BY s.as_of`, [before, SCORE_RULES], db)).map((r) => r.month);
}

/** The published calendar-year returns of the years a score of `year` can use, and one beside them, for each class. */
async function publishedYears(db: JobContext['db'], year: number): Promise<Map<string, Map<number, number[]>>> {
  const out = new Map<string, Map<number, number[]>>();
  for (const r of await query<{ class_id: string; year: number; rets: number[] }>('SELECT class_id, year, array_agg(DISTINCT ret::float8) AS rets FROM annual_returns WHERE year >= $1 AND year <= $2 GROUP BY 1, 2', [year - 6, year + 1], db)) {
    let m = out.get(r.class_id); if (!m) { m = new Map(); out.set(r.class_id, m); }
    m.set(r.year, r.rets);
  }
  return out;
}

export interface MonthScoreSummary { run_id: number; fund_scores: number; scored: number; unscored: number; groups: number; results?: ScoreResult[] }

/**
 * Pure: a U.S. fund's style note, as the score run writes it: the verdict against the peer group's box, then the check
 * against the fund's own earlier reports, for information only.
 */
export function usStyleNoteOf(v: { note: string }, h: { consistent: boolean | null; note: string }): string {
  return `${v.note}. Information only, not scored: ${h.consistent === false ? 'against its own history, ' : ''}${h.note.charAt(0).toLowerCase()}${h.note.slice(1)}`;
}

export async function scoreMonth(ctx: JobContext, asOf: string, groups: string[] | null, write = true): Promise<MonthScoreSummary> {
  const s = ctx.settings.scoring;
  if (write) {
    const d = await recordDisagreements(ctx.db, addMonths(asOf, -61), asOf);
    if (d.added || d.cleared) ctx.log(`${asOf}: ${d.flagged} fund-months with share classes that disagree (${d.added} new, ${d.cleared} no longer disagreeing)`);
  }
  const policy: SourcePolicy = await loadSourcePolicy(ctx.db, ctx.settings);
  // write = false recalculates without touching the tables
  const runId = write ? (await query<{ id: number }>('INSERT INTO score_runs (as_of, settings, code_version) VALUES ($1, $2, $3) RETURNING id', [asOf, JSON.stringify(s), PROGRAM_VERSION], ctx.db))[0]!.id : 0;
  const from = addMonths(asOf, -62);
  const rf = await monthlyRiskFree(ctx, from, asOf);

  const benchRows = await query<{ code: string; class_id: string | null; index_name: string | null; etf_ticker: string | null }>('SELECT code, class_id, index_name, etf_ticker FROM benchmarks', [], ctx.db);
  const benchClass = new Map(benchRows.map((b) => [b.code, b.class_id]));
  const benchLabel = new Map(benchRows.map((b) => [b.code, `${b.index_name ?? b.code}, through ${b.etf_ticker ?? 'its stand-in fund'}`]));
  const groupRows = (await query<{ code: string; asset_class: string }>(
    `SELECT g.code, g.asset_class FROM peer_groups g WHERE g.active AND ($1::text[] IS NULL OR g.code = ANY($1))`, [groups], ctx.db))
    .map((g) => {
      const alpha = alphaBenchmarkCode(g.code, g.asset_class, { published: s.alphaPublishedBenchmarks === true });
      const moved = s.alphaPublishedBenchmarks === true && alpha !== alphaBenchmarkCode(g.code, g.asset_class);
      return { ...g, alpha_benchmark: alpha, alpha_alternative: moved, benchmark_class: alpha ? benchClass.get(alpha) ?? null : null };
    });
  for (const g of groupRows) if (g.alpha_benchmark && !g.benchmark_class) ctx.log(`${asOf}: no stand-in fund is resolved for the alpha benchmark ${g.alpha_benchmark} of group ${g.code}; alpha cannot be calculated there`);
  const benchSeries = await loadMonthlySeries(ctx.db, groupRows.map((g) => g.benchmark_class).filter((c): c is string => !!c), asOf, 62, policy);

  // all classes with their fund facts
  const classes = await query<{
    class_id: string; series_id: string; group_code: string; net_expense_ratio: number | null; history_months: number | null; net_assets: number | null; is_registered: boolean;
    equity_pct: number | null; bond_pct: number | null; cash_pct: number | null; size_percentile: number | null; style_score: number | null;
    foreign_pct: number | null; emerging_pct: number | null; is_manual: boolean;
    us_equity_pct: number | null; foreign_equity_pct: number | null; foreign_bond_pct: number | null;
    long_value: number | null; other_pct: number | null; fund_of_funds_pct: number | null; us_pct: number | null; lending_collateral: unknown; us_index_equity_pct: number | null; us_index_emerging_pct: number | null; us_index_territory_pct: number | null;
    class_inception: string | null; has_own: boolean; fund_name: string | null; narrow_index: string | null;
  }>(
    `SELECT sc.class_id, sc.series_id, f.peer_group_code AS group_code, sc.net_expense_ratio, f.history_months, na.net_assets,
            (f.is_manual OR r.company_type IS NULL OR r.company_type <> 'N/A') AS is_registered,
            p.equity_pct, p.bond_pct, p.cash_pct, p.size_percentile, p.style_score, p.foreign_pct, p.emerging_pct, COALESCE(f.is_manual, false) AS is_manual,
            p.us_equity_pct, p.foreign_equity_pct, p.foreign_bond_pct,
            p.long_value, p.other_pct, p.fund_of_funds_pct, p.us_pct, p.lending_collateral, p.us_index_equity_pct, p.us_index_emerging_pct, p.us_index_territory_pct,
            CASE WHEN ${recordContradicts('sc.first_return_month', 'sc.inception_date')} THEN NULL ELSE sc.inception_date::text END AS class_inception, f.name AS fund_name, f.narrow_index,
            EXISTS (SELECT 1 FROM class_monthly_returns o WHERE o.class_id = sc.class_id AND o.month <= $1::date AND o.source IN ('nport','corrected','tiingo','manual','nmfp') AND NOT ${noFigureSql('o')}) AS has_own
     FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id
     LEFT JOIN registrants r ON r.cik = f.cik
     LEFT JOIN fund_profile p ON p.series_id = f.series_id
     LEFT JOIN LATERAL (SELECT net_assets FROM series_net_assets n WHERE n.series_id = f.series_id AND n.as_of <= ($1::date + interval '1 month' - interval '1 day') ORDER BY n.as_of DESC LIMIT 1) na ON true
     WHERE f.peer_group_code IS NOT NULL AND ($2::text[] IS NULL OR f.peer_group_code = ANY($2))`,
    [asOf, groups], ctx.db,
  );
  const managers = await query<{ series_id: string; name: string; start_year: number | null; start_month: number | null; confidence: number; accession: string | null; filed: string | null }>(LATEST_MANAGERS_SQL, [], ctx.db);
  const mgrBySeries = new Map<string, typeof managers>();
  for (const m of managers) { if (!mgrBySeries.has(m.series_id)) mgrBySeries.set(m.series_id, []); mgrBySeries.get(m.series_id)!.push(m); }

  const peersMeasured = await withSizeScale(ctx.db, ctx.settings.peers);
  const runInEffect = (await query<{ settings: Record<string, unknown> | null }>('SELECT settings FROM peer_runs WHERE id = (SELECT MAX(id) FROM peer_runs WHERE finished_at IS NOT NULL)', [], ctx.db))[0]?.settings ?? null;
  const peersScaled = styleLinesFor(peersMeasured, runInEffect);
  const styleRule: StyleRule = { sizeCutoffsPct: peersScaled.sizeCutoffsPct, neutralBand: peersScaled.valueGrowthNeutralBand, styleCentres: peersScaled.styleBlendCentres, lookbackMonths: s.styleLookbackMonths, maxAgeMonths: s.styleMaxAgeMonths, minReports: s.styleMinReports, minCoveragePct: s.styleMinCoveragePct, sizeTolerancePct: s.styleSizeTolerancePct, styleTolerance: s.styleScoreTolerance };
  // (the table fund_style_history; each fund is compared with its own earlier reports relative to its group's middle in
  // the same quarter)
  const styleBySeries: Map<string, StylePoint[]> = s.styleScored ? await loadStyleHistories(ctx.db, asOf, s.styleLookbackMonths) : new Map();
  const styleTrends: Map<string, GroupTrend> = s.styleScored ? await loadGroupTrends(ctx.db, asOf, s.styleLookbackMonths, s.styleMinCoveragePct) : new Map();
  const pooledStyle = s.styleScored ? await loadPooledTrend(ctx.db, s.styleMinCoveragePct) : { pooled: new Map() as PooledDist, nowKey: null, byGroup: new Map<string, PooledDist>() };
  const styleGroup = new RegExp(US_STYLE_GROUPS);
  const intlReadings: Map<string, IntlReading> = s.styleScored && s.internationalStyleScored ? await loadIntlStyleReadings(ctx.db) : new Map();
  const intlRule = intlStyleRuleOf(styleLinesFor(ctx.settings.peers, runInEffect), s);
  const trackedIndex: Map<string, string> = s.styleScored && (s.internationalStyleScored || s.styleNameReadsTrackedIndex) ? await loadTrackedIndexes(ctx.db) : new Map();
  const compRun = (await query<{ settings: unknown }>(`SELECT r.settings FROM peer_runs r WHERE r.id = (SELECT MAX(id) FROM peer_runs WHERE finished_at IS NOT NULL)`, [], ctx.db))[0];
  const compRules = compositionRulesOf(compRun?.settings ?? null);
  let compUnread = 0;

  const published = await publishedYears(ctx.db, Number(asOf.slice(0, 4)));
  // a fund's months on file count up to the scoring month
  const later = new Map((await query<{ series_id: string; n: number }>(`SELECT sc.series_id, COUNT(DISTINCT r.month)::int AS n FROM class_monthly_returns r JOIN share_classes sc ON sc.class_id = r.class_id WHERE r.month > $1::date GROUP BY 1`, [asOf], ctx.db)).map((r) => [r.series_id, r.n]));
  // the zeros funds reported inside the 36 months that are not returns: the reason of a class without a score names them
  const zeros = await zerosNotCounted(ctx.db, addMonths(asOf, -35), asOf);
  const byGroup = new Map<string, typeof classes>();
  for (const c of classes) { if (!byGroup.has(c.group_code)) byGroup.set(c.group_code, []); byGroup.get(c.group_code)!.push(c); }
  const rows: Record<string, unknown>[] = [];
  const all: ScoreResult[] = [];
  let scoredCount = 0;
  let unscored = 0;
  const groupMeta = new Map(groupRows.map((g) => [g.code, g]));
  const rfMissing = new Set<string>();
  const constructedBy = new Map<string, Record<string, number>>();
  for (const [code, list] of byGroup) {
    const meta = groupMeta.get(code);
    if (!meta) continue;
    const series = await loadMonthlySeries(ctx.db, list.map((c) => c.class_id), asOf, 62, policy);
    const bench = meta.benchmark_class ? benchSeries.get(meta.benchmark_class) ?? [] : [];
    const benchMap = new Map(bench.map((p) => [p.month, p.ret]));
    const inputs: ScoreInput[] = [];
    for (const c of list) {
      const own = consecutiveTail(series.get(c.class_id) ?? [], asOf, 60);
      const months = own.map((p) => p.month);
      const cm = constructedMonths(own);
      if (cm) constructedBy.set(c.class_id, cm);
      const b = months.map((m) => benchMap.get(m));
      const benchmark = unbrokenEnd(b);
      const riskFree = months.map((m) => rf.get(m) ?? 0);
      for (const m of monthsWithoutRate(months, rf, s.lookbackMonths)) rfMissing.add(m);
      const num = (v: number | null) => (v === null || v === undefined ? null : Number(v));
      const compReadings = { lending: lendingCollateralOf(c.lending_collateral), usIndexEquityPct: num(c.us_index_equity_pct), usIndexEmergingPct: num(c.us_index_emerging_pct), usIndexTerritoryPct: num(c.us_index_territory_pct) };
      if ((compRules.lendingCollateralLeftOut && !compReadings.lending?.read) || (compRules.usByIndexFunds && compReadings.usIndexEquityPct === null)) compUnread += 1;
      const comp = compositionWithRules(meta.asset_class, code, { longValue: num(c.long_value), equityPct: num(c.equity_pct), bondPct: num(c.bond_pct), cashPct: num(c.cash_pct), otherPct: num(c.other_pct), fundOfFundsPct: num(c.fund_of_funds_pct), usPct: num(c.us_pct), foreignPct: num(c.foreign_pct), emergingPct: num(c.emerging_pct), usEquityPct: num(c.us_equity_pct), foreignEquityPct: num(c.foreign_equity_pct), foreignBondPct: num(c.foreign_bond_pct) }, compReadings, compRules);
      const outside = comp ? comp.pct : null;
      const tenure = tenureFromManagers(mgrBySeries.get(c.series_id) ?? [], asOf, s.managerChange2yYears);
      let styleConsistent: boolean | null = null; let styleNote: string | null = null; let styleBorderline = false; let styleFrame: StyleFrame | undefined;
      if (s.styleScored && styleGroup.test(code)) {
        const pts = styleBySeries.get(c.series_id) ?? [];
        const v = styleAgainstGroup(pts, asOf, code, styleRule, pooledStyle.byGroup.get(code) ?? pooledStyle.pooled, pooledStyle.nowKey, namedStyleOf(c.fund_name, c.narrow_index, s.styleNameReadsTrackedIndex ? trackedIndex.get(c.series_id) ?? null : null));
        const h = styleConsistency(pts, asOf, styleRule, styleTrends.get(code) ?? new Map());
        styleConsistent = v.consistent; styleBorderline = v.borderline === true;
        styleNote = usStyleNoteOf(v, h);
      }
      ({ styleConsistent, styleNote, styleBorderline, styleFrame } = styleWithInternational({ styleConsistent, styleNote, styleBorderline, styleFrame }, s, code, c.series_id, intlReadings, asOf, intlRule, namedStyleOf(c.fund_name, c.narrow_index, s.internationalStyleScored ? trackedIndex.get(c.series_id) ?? null : null)));
      const all = series.get(c.class_id) ?? [];
      const doubtful = doubtfulReturns(own, published.get(c.class_id) ?? new Map(), /^ALT_(LEVERAGED|INVERSE)/.test(code));
      const fiveYearGap = own.length > 0 && own.length < 60 && all.some((p) => p.month < own[0]!.month && p.month >= addMonths(asOf, -59));
      const lastMonth = all.length ? all[all.length - 1]!.month : null;
      const expensePeer = doubtful !== null || own.length === 0 && c.has_own !== false && lastMonth !== null && lastMonth >= addMonths(asOf, -((s.expensePeerRecentMonths ?? 6) - 1));
      const inceptionAfterMonth = c.class_inception && c.class_inception >= addMonths(asOf, 1) ? c.class_inception : null;
      const missingMonths = missingInWindow(all, asOf, 36);
      const zeroOf = zeros.get(c.class_id);
      const missingZeros = Object.fromEntries(missingMonths.filter((m) => zeroOf?.has(m)).map((m) => [m, zeroOf!.get(m)!]));
      const zeroWhy = own.length === 0 ? zeroOf?.get(asOf) : undefined;
      inputs.push({
        classId: c.class_id, seriesId: c.series_id, groupCode: code, isRegistered: c.is_registered !== false, expensePeer, hasOwnReturns: c.has_own !== false, doubtfulReturns: doubtful, fiveYearGap, inceptionAfterMonth, missingMonths, missingZeros,
        ...(zeroWhy ? { zeroNow: { month: asOf, why: zeroWhy } } : {}),
        compositionApplies: groupListed(s.compositionGroups ?? [], code),
        historyMonths: Math.max((c.history_months ?? 0) - (later.get(c.series_id) ?? 0), own.length), returns: own.map((p) => p.ret), benchmark, riskFree,
        netExpenseRatio: c.net_expense_ratio === null ? null : Number(c.net_expense_ratio), netAssets: c.net_assets === null ? null : Number(c.net_assets),
        managerTenureYears: tenure.years, managerTenureUnclear: tenure.unclear, outsideAssetClassPct: outside, compositionNote: comp?.note ?? null, styleConsistent, styleNote, styleBorderline, ...(styleFrame ? { styleFrame } : {}),
        alphaBenchmark: meta.alpha_benchmark ? benchLabel.get(meta.alpha_benchmark) ?? null : null, ...(meta.alpha_alternative ? { alphaAlternative: true } : {}),
      });
    }
    // hand-entered funds (collective trusts) are scored as an overlay: they never move another fund's rank
    const results = scoreGroupWithOverlay(inputs, new Set(list.filter((c) => c.is_manual).map((c) => c.class_id)), s);
    if (!write) all.push(...results);
    for (const r of results) {
      if (r.scored) scoredCount += 1; else unscored += 1;
      rows.push({ class_id: r.classId, as_of: asOf, run_id: runId, series_id: r.seriesId, group_code: r.groupCode, scored: r.scored, unscored_reason: r.unscoredReason, points: r.points, score: r.score, score_exact: r.scoreExact ?? null, criteria: JSON.stringify(r.criteria), measures: JSON.stringify(constructedBy.has(r.classId) ? { ...r.measures, constructed: constructedBy.get(r.classId) } : r.measures) });
    }
  }
  const rfWarning = riskFreeGapWarning(asOf, [...rfMissing]);
  if (rfWarning) ctx.log(rfWarning);
  if (compRules.lendingCollateralLeftOut || compRules.usByIndexFunds) ctx.log(`${asOf}: composition with the current peer run's rules: ${[compRules.lendingCollateralLeftOut ? 'securities-lending collateral left out as each filing marks it' : '', compRules.usByIndexFunds ? 'companies the broad U.S. index funds hold counted as U.S.' : ''].filter(Boolean).join('; ')}; ${compUnread} share classes had no reading for a rule (their holdings report's lending marks not read, or the index funds not read at the universe run) and are scored without it`);
  const summary = { classes: classes.length, scored: scoredCount, unscored, groups: byGroup.size, rules: SCORE_RULES };
  let written = 0;
  if (write) {
    await withTransaction(async (tx) => {
      written = await bulkInsert('fund_scores', { class_id: 'text', as_of: 'date', run_id: 'bigint', series_id: 'text', group_code: 'text', scored: 'boolean', unscored_reason: 'text', points: 'numeric', score: 'int', score_exact: 'numeric', criteria: 'jsonb', measures: 'jsonb' }, rows,
    '(class_id, as_of) DO UPDATE SET run_id = EXCLUDED.run_id, series_id = EXCLUDED.series_id, group_code = EXCLUDED.group_code, scored = EXCLUDED.scored, unscored_reason = EXCLUDED.unscored_reason, points = EXCLUDED.points, score = EXCLUDED.score, score_exact = EXCLUDED.score_exact, criteria = EXCLUDED.criteria, measures = EXCLUDED.measures', tx);
      // a whole-month run leaves nothing behind from earlier runs (share classes that left a peer group, for example)
      if (!groups) await query('DELETE FROM fund_scores WHERE as_of = $1::date AND run_id IS DISTINCT FROM $2', [asOf, runId], tx);
      await query('UPDATE score_runs SET finished_at = now(), summary = $2 WHERE id = $1', [runId, JSON.stringify(summary)], tx);
    });
  }
  return { run_id: runId, fund_scores: written, scored: scoredCount, unscored, groups: byGroup.size, ...(write ? {} : { results: all }) };
}

export async function rollups(ctx: JobContext, asOf: string): Promise<number> {
  const windows = ctx.settings.scoring.rollingWindowsMonths;
  const maxW = Math.max(...windows, 12);
  const from = addMonths(asOf, -(maxW - 1));
  const rows = await query<{ class_id: string; months: string[]; scores: Array<number | null> }>(
    `SELECT class_id, array_agg(as_of::text ORDER BY as_of) AS months, array_agg(score ORDER BY as_of) AS scores
     FROM fund_scores WHERE scored AND as_of >= $1::date AND as_of <= $2::date GROUP BY class_id`, [from, asOf], ctx.db);
  const out: Record<string, unknown>[] = [];
  for (const r of rows) {
    const byMonth = new Map(r.months.map((m, i) => [m, r.scores[i] ?? null]));
    const seq: Array<number | null> = [];
    for (let m = from; m <= asOf; m = addMonths(m, 1)) seq.push(byMonth.has(m) ? byMonth.get(m)! : null);
    const present = (w: number) => seq.slice(-w).filter((x) => x !== null).length;
    out.push({ class_id: r.class_id, as_of: asOf, avg_12: rollingAverage(seq, 12), avg_36: rollingAverage(seq, 36), avg_60: rollingAverage(seq, 60), months_12: present(12), months_36: present(36), months_60: present(60) });
  }
  return bulkInsert('score_rollups', { class_id: 'text', as_of: 'date', avg_12: 'numeric', avg_36: 'numeric', avg_60: 'numeric', months_12: 'int', months_36: 'int', months_60: 'int' }, out,
    '(class_id, as_of) DO UPDATE SET avg_12 = EXCLUDED.avg_12, avg_36 = EXCLUDED.avg_36, avg_60 = EXCLUDED.avg_60, months_12 = EXCLUDED.months_12, months_36 = EXCLUDED.months_36, months_60 = EXCLUDED.months_60', ctx.db);
}

export const scoreJob: Job = {
  name: 'score',
  description: 'Works out the monthly Fund Score of every share class in every peer group. Params: asOf=YYYY-MM-01 (default: the latest month with enough returns) months=N (N months ending there) groups=CODE,CODE',
  async run(ctx: JobContext, params: JobParams) {
    const asOf = params.asOf ? `${params.asOf.slice(0, 7)}-01` : await defaultAsOfMonth(ctx);
    const n = Math.max(1, intParam(params, 'months', 1));
    const groups = listParam(params, 'groups');
    const totals: Record<string, number> = {};
    const asked = Array.from({ length: n }, (_, i) => addMonths(asOf, -(n - 1 - i)));
    // a run over whole months also brings older stored months up to the present rules
    const again = groups.length ? [] : await monthsUnderOlderRules(ctx.db, asked[0]!);
    if (again.length) ctx.log(`${again.length} stored month${again.length === 1 ? ' was' : 's were'} scored under earlier rules and ${again.length === 1 ? 'is' : 'are'} scored again: ${again.map((m) => m.slice(0, 7)).join(', ')}`);
    totals.months_scored_again = again.length;
    const months = [...again, ...asked];
    const from = addMonths(months[0]!, -62);
    ctx.log(filedReturnsLine(await readFiledReturns()));
    const fixed = await correctSecReturns(from, asOf);
    ctx.log(correctionsLine(fixed));
    totals.sec_returns_corrected = fixed.corrected;
    const line = ctx.settings.data.returnCrossCheckTolerancePct;
    const chosen = await decideReturnSources(ctx.db, from, asOf, line);
    ctx.log(choicesLine(chosen, line));
    totals.return_months_flagged = chosen.flagged;
    totals.return_months_vendor_used = chosen.vendor_used;
    for (const [done, m] of months.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(done, months.length, 'months');
      ctx.log(`scoring ${m}`);
      const c = await scoreMonth(ctx, m, groups.length ? groups : null);
      for (const [k, v] of Object.entries(c)) if (typeof v === 'number' && k !== 'run_id') totals[k] = (totals[k] ?? 0) + v;
      totals.run_id = c.run_id;
      ctx.log(`${m}: ${JSON.stringify(c)}`);
    }
    ctx.progress?.(months.length, months.length, 'months');
    totals.rollups = await rollups(ctx, asOf);
    // the two lists built from the scores follow them
    if (flag(params, 'bestFunds', true)) {
      try { const { rebuildBestFunds } = await import('../lists/best-funds.js'); totals.best_funds_picked = (await rebuildBestFunds(ctx)).picked ?? 0; } catch (e) { totals.best_funds_failed = 1; ctx.log(`The best funds list could not be built: ${(e as Error).message}`); }
    }
    if (flag(params, 'popularIndex', true)) {
      try { const { rebuildPopularIndex } = await import('../lists/popular-index.js'); totals.popular_index_picked = (await rebuildPopularIndex(ctx)).picked ?? 0; } catch (e) { totals.popular_index_failed = 1; ctx.log(`The popular index funds list could not be built: ${(e as Error).message}`); }
    }
    return totals;
  },
};
