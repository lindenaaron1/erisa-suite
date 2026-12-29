// The plan's funds judged on the newest scores: what the Home and Plan pages, the report and the Excel file show.
import { fundName, fundNameSql } from '../funds/fund-name.js';
import { query, type Queryable } from '../db/pool.js';
import { NOT_EVALUATED_FLAG, NOT_LOWEST_COST_FLAG, SCORE_REVIEW_FLAG, scoreLimitNoteOf, scoreReviewOf, reviewScoreWords, type TestResult } from '../engine/screen.js';
import type { JobContext } from '../jobs/types.js';
import { scoringMonth } from '../universe/universe.js';
import { isChoiceForPlan } from '../lists/best-funds.js';
import { evaluatePlan, type PlanFundEvaluation } from './screen-job.js';
import { inPlanSql } from './plan.js';
import { localDate } from '../engine/business-days.js';
import { monthWords } from '../engine/date-words.js';

export type ResultWord = 'pass' | 'fail' | 'look' | 'none';
export interface BetterFund { classId: string; ticker: string | null; name: string; score: number; expense: number | null }
export interface PlanScreenRow {
  classId: string; ticker: string | null; name: string; peerGroup: string | null; score: number | null;
  /** its place among the scored share classes of its peer group, how many share that place (itself counted), and how many there are */
  rank: number | null; sharing: number | null; peers: number | null;
  result: ResultWord; reasons: string[];
  /** a pass that needs a word: no Fund Score, a series that passes as a whole, or a score limit that does not count for the fund */
  note: string | null;
  /** what the screen noticed beside the tests, such as a cheaper share class of the same fund */
  remarks: string[]; points: Array<{ label: string; points: number; percentile: number | null }>; better: BetterFund[];
}
export interface PlanScreen {
  asOf: string | null;
  /** the day whose plan was screened */
  planDate: string;
  /** the last day of the data the screen used, or null before the first scores */
  dataThrough: string | null;
  /** one sentence that says both, for the page and the report */
  basis: string;
  rows: PlanScreenRow[];
}

const longDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** Pure: which plan and which data a screen is of, in one sentence. */
export function basisOf(planDate: string, dataThrough: string | null): string {
  return dataThrough ? `Your plan's funds on ${longDay(planDate)}, with data up to ${longDay(dataThrough)}.` : `Your plan's funds on ${longDay(planDate)}. The first Fund Scores are not there yet.`;
}

const BETTER_FUNDS = 5;

const sentence = (t: Pick<TestResult, 'label' | 'note' | 'dataMissing'>) => { const s = `${t.dataMissing ? 'Not known' : 'Not met'}: ${t.label}: ${t.note}`.trim(); return /[.!?]$/.test(s) ? s : `${s}.`; };

/** Pure: what a passing fund above the score limit needs said beside it: the limit does not count for a popular index fund. */
export function limitNote(tests: TestResult[]): string | null {
  const t = tests.find((x) => x.key === 'score');
  if (!scoreLimitNoteOf(tests) || !t || t.limit === null || t.value === null || Number(t.value) <= t.limit) return null;
  return `The score limit of ${t.limit} does not count for this fund, because it follows a well-known index.`;
}

/** Pure: what a target-date fund that passes with its series fails by itself. */
export function ownTestsNote(tests: TestResult[]): string | null {
  const own = tests.filter((t) => !t.pass && !t.informational && !t.key.startsWith('suite_'));
  if (!own.length) return null;
  const names = (missing: boolean) => own.filter((t) => (t.dataMissing === true) === missing).map((t) => t.label).join('; ');
  return ['Judged with its whole series, which passes.', names(false) && `By itself this fund does not meet: ${names(false)}.`, names(true) && `Not known for this fund itself: ${names(true)}.`].filter(Boolean).join(' ');
}

/** Pure: the remarks of the screen that its reasons and notes don't say already. */
export const remarksOf = (flags: readonly string[]): string[] => flags.filter((f) => !f.startsWith(`${NOT_EVALUATED_FLAG}:`) && !f.startsWith(`${SCORE_REVIEW_FLAG}:`) && !/^\d+ of \d+ vintages fail on their own/.test(f));

/** Pure: a passing fund in one sentence or two, for the report and the Excel file. */
export const passWords = (r: { note: string | null }): string => (r.note ? `Passed. ${r.note}` : 'Passed every test.');

/** Pure: one word for a fund's result, and why. A fund without a Fund Score is judged by its other tests; only when none of them could be worked out does it have no result. */
export function resultOf(e: { passed: boolean | null; tests: TestResult[]; score: number | null; unscoredReason: string | null; closed?: string | null }): { result: ResultWord; reasons: string[]; note: string | null } {
  const why = e.unscoredReason?.trim();
  const unscored = e.score !== null ? [] : [e.closed ?? (why ? `No Fund Score: ${why.replace(/[.\s]+$/, '')}.` : 'There is no Fund Score for this fund.')];
  if (unscored.length && !e.tests.some((t) => t.key.replace(/^suite_/, '') !== 'score' && !t.informational && t.value !== null)) return { result: 'none', reasons: unscored, note: null };
  const failed = e.tests.filter((t) => !t.pass && !t.informational);
  // that a fund has closed is the cause of what is not known, so it stands first
  const inOrder = (why: string[]): string[] => (e.closed ? [...unscored, ...why] : [...why, ...unscored]);
  const real = failed.filter((t) => !t.dataMissing);
  if (e.passed === false && real.length) return { result: 'fail', reasons: inOrder(failed.map(sentence)), note: null };
  if (e.passed !== true) return { result: 'look', reasons: inOrder(failed.length ? failed.map(sentence) : ['Not every test could be worked out.']), note: null };
  const review = scoreReviewOf(e.tests);
  if (review) return { result: 'look', reasons: [`This is an index fund with a ${reviewScoreWords(review.score, review.limit)}, above the limit of ${review.limit}. Decide whether to keep it, and write down why.`], note: null };
  return { result: 'pass', reasons: [], note: [...unscored, ownTestsNote(e.tests), limitNote(e.tests)].filter(Boolean).join(' ') || null };
}

const percent = (v: number): string => `${(v * 100).toFixed(2)}%`;
/** Pure: why a fund that closed has no Fund Score. */
export const closedWords = (lastScore: string | null): string => `This fund has closed or no longer reports to the SEC.${lastScore ? ` Its last Fund Score is of ${monthWords(lastScore)}.` : ''}`;

/** The last day of a month given by its first day. */
function monthEnd(month: string): string {
  const d = new Date(`${month}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}

export async function planScreen(ctx: JobContext): Promise<PlanScreen> {
  const { db } = ctx;
  const asOf = await scoringMonth(db, ctx.settings.scoring.minCoverage);
  // the plan as it is today, on the newest data: a person who changes the plan today sees the answer today
  const planDate = localDate();
  if (!asOf) {
    const funds = await query<{ class_id: string; ticker: string | null; name: string | null; peer_group: string | null }>(
      `SELECT pf.class_id, sc.ticker, f.name, g.name AS peer_group FROM plan_funds pf LEFT JOIN share_classes sc ON sc.class_id = pf.class_id LEFT JOIN funds f ON f.series_id = pf.series_id LEFT JOIN peer_groups g ON g.code = f.peer_group_code
       WHERE ${inPlanSql('pf', '$1')} ORDER BY pf.id`, [planDate], db);
    return { asOf: null, planDate, dataThrough: null, basis: basisOf(planDate, null), rows: funds.map((f) => ({ classId: f.class_id, ticker: f.ticker, name: fundName(f.name, f.ticker, f.class_id), peerGroup: f.peer_group, score: null, rank: null, sharing: null, peers: null, result: 'none', reasons: ['The first Fund Scores are not there yet.'], note: null, remarks: [], points: [], better: [] })) };
  }
  const evaluated = await evaluatePlan(ctx, monthEnd(asOf), asOf, planDate);
  const rows = await rowsOf(db, evaluated, asOf);
  return { asOf, planDate, dataThrough: monthEnd(asOf), basis: basisOf(planDate, monthEnd(asOf)), rows };
}

async function rowsOf(db: Queryable, evaluated: PlanFundEvaluation[], asOf: string): Promise<PlanScreenRow[]> {
  const ids = evaluated.map((e) => e.fund.class_id);
  const facts = new Map((await query<{ class_id: string; name: string | null; group_code: string | null; group_name: string | null; unscored_reason: string | null; status: string; last_score: string | null; expense: number | null; cheapest: string | null; cheapest_expense: number | null }>(
    `SELECT sc.class_id, f.name, g.code AS group_code, g.name AS group_name, (SELECT x.unscored_reason FROM fund_scores x WHERE x.class_id = sc.class_id AND x.as_of <= $2 ORDER BY x.as_of DESC LIMIT 1) AS unscored_reason,
       f.status, (SELECT MAX(x.as_of)::text FROM fund_scores x WHERE x.class_id = sc.class_id AND x.scored) AS last_score, sc.net_expense_ratio AS expense, low.ticker AS cheapest, low.net_expense_ratio AS cheapest_expense
     FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id LEFT JOIN peer_groups g ON g.code = f.peer_group_code
       LEFT JOIN LATERAL (SELECT l.ticker, l.net_expense_ratio FROM share_classes l WHERE l.series_id = sc.series_id AND l.is_lowest_cost IS TRUE AND l.class_id <> sc.class_id AND l.net_expense_ratio < sc.net_expense_ratio ORDER BY l.net_expense_ratio, l.class_id LIMIT 1) low ON true
     WHERE sc.class_id = ANY($1)`, [ids, asOf], db)).map((r) => [r.class_id, r]));
  const mine = [...new Set(evaluated.map((e) => e.fund.series_id).filter((s): s is string => !!s))];
  const out: PlanScreenRow[] = [];
  for (const e of evaluated) {
    const f = facts.get(e.fund.class_id);
    const score = e.score?.scored ? e.score.score : null;
    const { result, reasons, note } = resultOf({ passed: e.result.passed, tests: e.result.tests, score, unscoredReason: f?.unscored_reason ?? null, closed: f && f.status !== 'active' ? closedWords(f.last_score) : null });
    const month = e.score?.as_of?.slice(0, 10) ?? asOf;
    const place = score === null ? null : await placeOf(db, e.fund.class_id, e.score!.group_code, month);
    out.push({
      classId: e.fund.class_id, ticker: e.fund.ticker, name: fundName(f?.name, e.fund.ticker, e.fund.class_id), peerGroup: f?.group_name ?? null, score, rank: place?.rank ?? null, sharing: place?.sharing ?? null, peers: place?.peers ?? null, result, reasons, note,
      remarks: remarksOf(e.flags).map((x) => (x === NOT_LOWEST_COST_FLAG && f?.cheapest ? `${x}: ${f.cheapest} costs ${percent(f.cheapest_expense!)} a year, this one ${percent(f.expense!)}` : x)),
      points: score === null ? [] : ((e.score!.criteria ?? []) as Array<{ label?: string; key: string; points?: number; rank: number | null }>).filter((c) => (c.points ?? 0) > 0).map((c) => ({ label: c.label ?? c.key, points: c.points!, percentile: c.rank })).sort((x, y) => y.points - x.points),
      better: score === null ? [] : await betterThan(db, { classId: e.fund.class_id, held: mine, group: e.score!.group_code, asOf: month }),
    });
  }
  return out;
}

/** A share class's place among all the scored share classes of its peer group. */
async function placeOf(db: Queryable, classId: string, group: string, asOf: string): Promise<{ rank: number; sharing: number; peers: number } | null> {
  return (await query<{ rank: number; sharing: number; peers: number }>(
    `SELECT (COUNT(*) FILTER (WHERE x.points < me.points) + 1)::int AS rank, (COUNT(*) FILTER (WHERE x.points = me.points))::int AS sharing, COUNT(*)::int AS peers FROM fund_scores x, (SELECT points FROM fund_scores WHERE class_id = $1 AND as_of = $3) me
     WHERE x.as_of = $3 AND x.group_code = $2 AND x.scored`, [classId, group, asOf], db))[0] ?? null;
}

/** The best funds of the same peer group with a better score that a plan can buy and does not hold already, one share class for each fund. */
async function betterThan(db: Queryable, me: { classId: string; held: string[]; group: string; asOf: string }): Promise<BetterFund[]> {
  const rows = await query<BetterFund & Parameters<typeof isChoiceForPlan>[0] & { series_id: string }>(
    `SELECT x.class_id AS "classId", sc.ticker, ${fundNameSql({ id: 'sc.class_id' })} AS name, x.score, sc.net_expense_ratio AS expense,
            x.series_id, sc.class_name, f.adviser_name, sc.net_expense_ratio, sc.fee_12b1, sc.other_distribution_fee, f.is_manual
     FROM fund_scores x JOIN share_classes sc ON sc.class_id = x.class_id JOIN funds f ON f.series_id = x.series_id
     WHERE x.as_of = $3 AND x.group_code = $2 AND x.scored AND x.series_id <> ALL($4) AND f.status = 'active' AND (sc.ticker IS NOT NULL OR f.is_manual) AND x.score < (SELECT score FROM fund_scores WHERE class_id = $1 AND as_of = $3)
     ORDER BY x.score, sc.net_expense_ratio NULLS LAST, name, x.class_id`, [me.classId, me.group, me.asOf, me.held], db);
  const best = new Map<string, BetterFund>();
  for (const r of rows) {
    if (best.size === BETTER_FUNDS) break;
    if (!best.has(r.series_id) && isChoiceForPlan(r)) best.set(r.series_id, { classId: r.classId, ticker: r.ticker, name: r.name, score: r.score, expense: r.expense });
  }
  return [...best.values()];
}
