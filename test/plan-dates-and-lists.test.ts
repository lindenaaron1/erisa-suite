// Which funds a screening reads: the plan of today for the last completed quarter, the plan as it stood at the quarter's
// end for an earlier quarter. And a list, where an index fund above the score limit fails.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { localDate } from '../src/engine/business-days.js';
import { basisOf, planScreen } from '../src/plans/plan-screen.js';
import { planReportHtml } from '../src/plans/report.js';
import { evaluatePlan, planDateFor, screenQuarter } from '../src/plans/screen-job.js';
import { dataChanged } from '../src/universe/universe.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { BOND_FUNDS, INDEX_FUND, madeUpWorld, quarterEnd, quarterMonth, STOCK_FUNDS, worldContext } from './helpers/world.js';

describe('the day whose plan a screening reads', () => {
  it('today for the last completed quarter, the quarter\'s own end for an earlier one', () => {
    expect(planDateFor('2026-09-30', '2026-12-27')).toBe('2026-12-27');
    expect(planDateFor('2026-06-30', '2026-12-27')).toBe('2026-06-30');
    expect(planDateFor('2025-12-31', '2026-12-27')).toBe('2025-12-31');
    // the first day after a quarter: that quarter is the last completed one
    expect(planDateFor('2026-12-31', '2027-01-01')).toBe('2027-01-01');
    expect(planDateFor('2026-09-30', '2027-01-01')).toBe('2026-09-30');
  });
  it('one sentence says which plan and which data', () => {
    expect(basisOf('2026-12-27', '2026-09-30')).toBe('Your plan\'s funds on December 27, 2026, with data up to September 30, 2026.');
    expect(basisOf('2026-12-27', null)).toBe('Your plan\'s funds on December 27, 2026. The first Fund Scores are not there yet.');
  });
});

describe.skipIf(!hasDatabase())('screenings of the plan and of a list (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); await madeUpWorld(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => { await query('TRUNCATE plan_funds, fund_list_items, fund_lists, screening_results, screening_runs, watchlist, watchlist_notes, score_reviews RESTART IDENTITY CASCADE'); });

  const BEST = STOCK_FUNDS[0]!, WORST = STOCK_FUNDS[7]!, NEW = BOND_FUNDS[0]!;
  const hold = (f: { class: string; series: string }, type: string, from: string, to: string | null = null) =>
    query(`INSERT INTO plan_funds (class_id, series_id, fund_type, from_date, to_date) VALUES ($1, $2, $3, $4::date, $5::date)`, [f.class, f.series, type, from, to]);
  const screened = async (quarter: string) => (await query<{ class_id: string; passed: boolean | null }>(
    `SELECT r.class_id, r.passed FROM screening_results r WHERE r.quarter_end = $1 AND r.run_id = (SELECT MAX(id) FROM screening_runs WHERE quarter_end = $1) ORDER BY r.class_id`, [quarter]));
  const dayFrom = (days: number) => { const d = new Date(`${localDate()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
  /** The end of the quarter before the last completed one. */
  const earlier = (() => { const d = new Date(`${quarterEnd}T00:00:00Z`); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 2, 0)).toISOString().slice(0, 10); })();

  it('the last completed quarter: the plan of today, also a fund added today, and not a fund that has left', async () => {
    await hold(BEST, 'active', '2015-01-02');
    await hold(WORST, 'active', '2015-01-02', dayFrom(-1));
    await hold(NEW, 'active', localDate());
    await screenQuarter(worldContext(), quarterEnd, { plan: true, listIds: 'none' });
    expect((await screened(quarterEnd)).map((r) => r.class_id)).toEqual([BEST.class, NEW.class].sort());
    // the page says which plan and which data, and so does the report
    const screen = await planScreen(worldContext());
    expect(screen.planDate).toBe(localDate());
    expect(screen.dataThrough).toBe(quarterEnd);
    expect(screen.basis).toBe(basisOf(localDate(), quarterEnd));
    expect(screen.rows.map((r) => r.classId).sort()).toEqual([BEST.class, NEW.class].sort());
    expect(planReportHtml({ planName: 'My plan', madeOn: localDate(), screen, notes: null }).replaceAll('&#39;', '\'')).toContain(screen.basis);
  });

  it('an earlier quarter: the plan as it stood at that quarter\'s end; nothing is opened for a fund that has left since', async () => {
    await hold(BEST, 'active', '2015-01-02');
    await hold(WORST, 'active', '2015-01-02', dayFrom(-1));
    await hold(NEW, 'active', localDate());
    const counts = await screenQuarter(worldContext(), earlier, { plan: true, listIds: 'none' });
    const rows = await screened(earlier);
    expect(rows.map((r) => r.class_id)).toEqual([BEST.class, WORST.class].sort());
    expect(rows.find((r) => r.class_id === WORST.class)!.passed).toBe(false);
    expect(counts.watchlist_opened).toBe(0);
    expect(await query('SELECT 1 FROM watchlist')).toEqual([]);
    // the same fund still in the plan: its failure opens an entry
    await query('UPDATE plan_funds SET to_date = NULL WHERE class_id = $1', [WORST.class]);
    expect((await screenQuarter(worldContext(), earlier, { plan: true, listIds: 'none' })).watchlist_opened).toBe(1);
    expect(await query('SELECT class_id FROM watchlist')).toEqual([{ class_id: WORST.class }]);
  });

  it('the plan on a date: a fund is in from its first day and out from its last, also when those days are still to come', async () => {
    const A = STOCK_FUNDS[0]!, B = STOCK_FUNDS[1]!, C = STOCK_FUNDS[2]!, D = STOCK_FUNDS[3]!;
    await hold(A, 'active', '2015-01-02');
    // B leaves in 30 days; C left yesterday; D joins tomorrow
    await hold(B, 'active', '2015-01-02', dayFrom(30));
    await hold(C, 'active', '2015-01-02', dayFrom(-1));
    await hold(D, 'active', dayFrom(1));
    const held = async (day: string) => (await evaluatePlan(worldContext(), quarterEnd, quarterMonth, day)).map((e) => e.fund.class_id).sort();
    expect(await held(dayFrom(-10))).toEqual([A.class, B.class, C.class].sort());
    expect(await held(dayFrom(-1))).toEqual([A.class, B.class].sort());
    expect(await held(localDate())).toEqual([A.class, B.class].sort());
    expect(await held(dayFrom(1))).toEqual([A.class, B.class, D.class].sort());
    expect(await held(dayFrom(30))).toEqual([A.class, D.class].sort());
    // with no day given, today counts
    expect((await evaluatePlan(worldContext(), quarterEnd, quarterMonth)).map((e) => e.fund.class_id).sort()).toEqual([A.class, B.class].sort());
  });

  it('a fund stays under the daily checks until the day it leaves the plan has come', async () => {
    const A = STOCK_FUNDS[0]!, B = STOCK_FUNDS[1]!, C = STOCK_FUNDS[2]!;
    await hold(A, 'active', '2015-01-02');
    await hold(B, 'active', '2015-01-02', dayFrom(30));
    await hold(C, 'active', '2015-01-02', dayFrom(-1));
    const watched = (await query<{ class_id: string; sources: string[] }>('SELECT class_id, sources FROM monitored_classes ORDER BY class_id'));
    expect(watched.map((w) => w.class_id)).toEqual([A.class, B.class].sort());
    expect(watched[0]!.sources).toEqual(['plan']);
  });

  it('an index fund above the score limit fails on a list; in the plan it is for a written decision', async () => {
    await query('UPDATE fund_scores SET score = 60, score_exact = 60 WHERE class_id = $1 AND as_of = $2', [INDEX_FUND.class, quarterMonth]);
    dataChanged();
    try {
      await hold(INDEX_FUND, 'index', '2015-01-02');
      const list = Number((await query<{ id: string }>(`INSERT INTO fund_lists (name, monitored) VALUES ('Made-up list', true) RETURNING id`))[0]!.id);
      await query('INSERT INTO fund_list_items (list_id, class_id, series_id) VALUES ($1, $2, $3)', [list, INDEX_FUND.class, INDEX_FUND.series]);
      const counts = await screenQuarter(worldContext(), quarterEnd, { plan: true, listIds: [list] });
      type Row = { list_id: string | null; passed: boolean | null; flags: string[]; tests: Array<{ key: string; pass: boolean; review?: boolean }> };
      const rows = await query<Row>('SELECT list_id, passed, flags, tests FROM screening_results WHERE class_id = $1', [INDEX_FUND.class]);
      const onList = rows.find((r) => r.list_id !== null)!, inPlan = rows.find((r) => r.list_id === null)!;
      const scoreTest = (r: Row) => r.tests.find((t) => t.key === 'score')!;
      expect(onList.passed).toBe(false);
      expect(scoreTest(onList)).toMatchObject({ pass: false });
      expect(scoreTest(onList).review).toBeUndefined();
      expect(onList.flags.some((f) => f.startsWith('Score review'))).toBe(false);
      expect(scoreTest(inPlan)).toMatchObject({ pass: false, review: true });
      expect(inPlan.flags.some((f) => f.startsWith('Score review'))).toBe(true);
      // one decision to write: the plan's
      expect(counts.score_reviews_opened).toBe(1);
      expect(await query('SELECT class_id FROM score_reviews')).toEqual([{ class_id: INDEX_FUND.class }]);
      // a review that the program closed is opened again in the same quarter; one that a person decided is not
      const again = async () => { const n = await screenQuarter(worldContext(), quarterEnd, { plan: true, listIds: 'none' }); return [n.score_reviews_opened, (await query<{ status: string; decision: string | null }>('SELECT status, decision FROM score_reviews'))[0]]; };
      await query("UPDATE score_reviews SET status = 'withdrawn', decision = 'withdrawn', decided_by = 'ERISA Suite', decided_at = now()");
      expect(await again()).toEqual([1, { status: 'open', decision: null }]);
      await query("UPDATE score_reviews SET status = 'decided', decision = 'retain', decided_by = 'test', decided_at = now()");
      expect(await again()).toEqual([0, { status: 'decided', decision: 'retain' }]);
    } finally {
      await query('DELETE FROM fund_scores WHERE as_of = $1', [quarterMonth]);
      await query('DELETE FROM score_rollups WHERE as_of = $1', [quarterMonth]).catch(() => undefined);
      dataChanged();
    }
  });
});
