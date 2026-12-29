// The fund list's managers as the database gives them: the names of a fund's latest prospectus only, and the work the
// database does for them when a filter leaves a few thousand funds. All funds, people and filing numbers are made up.
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query, type Queryable } from '../src/db/pool.js';
import { runUniverse } from '../src/universe/universe.js';
import { parseFilters } from '../src/engine/universe-filters.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

const MONTH = '2026-06-01';
const FUNDS = 1200;
const series = (i: number) => `S${String(i).padStart(9, '0')}`;

/** Every node of a plan, the plans of sub-statements included. */
function* nodes(plan: Record<string, unknown>): Generator<Record<string, unknown>> {
  yield plan;
  for (const child of (plan.Plans as Array<Record<string, unknown>> | undefined) ?? []) yield* nodes(child);
}

describe.skipIf(!hasDatabase())('the fund list\'s managers (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => {
    database = await ownDatabase();
    await query(`INSERT INTO funds (series_id, name, status) SELECT 'S' || lpad(i::text, 9, '0'), 'Made-up Fund ' || lpad(i::text, 4, '0'), 'active' FROM generate_series(1, $1::int) i`, [FUNDS]);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker, net_expense_ratio)
                 SELECT 'C' || lpad((i * 10 + k)::text, 9, '0'), 'S' || lpad(i::text, 9, '0'), 'T' || i || CASE k WHEN 1 THEN 'A' ELSE 'I' END, 0.004 FROM generate_series(1, $1::int) i, generate_series(1, 2) k`, [FUNDS]);
    const run = await query<{ id: string }>(`INSERT INTO score_runs (as_of) VALUES ($1::date) RETURNING id`, [MONTH]);
    await query(`INSERT INTO fund_scores (class_id, as_of, run_id, series_id, group_code, scored, score, score_exact, criteria, measures)
                 SELECT class_id, $1::date, $2, series_id, 'US_LARGE_BLEND', true, 20, 20, '[]'::jsonb, '{}'::jsonb FROM share_classes`, [MONTH, run[0]!.id]);
    // every fund: an earlier prospectus with one manager, and a latest one with two
    await query(`INSERT INTO manager_parses (series_id, accession, filed, status, managers, dated)
                 SELECT 'S' || lpad(i::text, 9, '0'), '0000000000-' || y || '-' || lpad(i::text, 6, '0'), make_date(2000 + y, 3, 1), 'ok', 2, 2 FROM generate_series(1, $1::int) i, (VALUES (25), (26)) v(y)`, [FUNDS]);
    await query(`INSERT INTO managers (series_id, name, start_year, accession, filed, confidence)
                 SELECT 'S' || lpad(i::text, 9, '0'), 'Earlier Manager ' || i, 2001, '0000000000-25-' || lpad(i::text, 6, '0'), DATE '2025-03-01', 0.9 FROM generate_series(1, $1::int) i`, [FUNDS]);
    await query(`INSERT INTO managers (series_id, name, start_year, accession, filed, confidence)
                 SELECT 'S' || lpad(i::text, 9, '0'), n.name || ' ' || i, n.start_year, '0000000000-26-' || lpad(i::text, 6, '0'), DATE '2026-03-01', n.confidence
                 FROM generate_series(1, $1::int) i, (VALUES ('Ada Lind', 2015, 0.9), ('Ben Stone', 2019, 0.5)) n(name, start_year, confidence)`, [FUNDS]);

    // fund 1: the latest prospectus was read and named nobody; the names of the earlier one are not shown
    await query(`DELETE FROM managers WHERE series_id = $1 AND filed = DATE '2026-03-01'`, [series(1)]);
    await query(`UPDATE manager_parses SET status = 'no_section', managers = 0, dated = 0 WHERE series_id = $1 AND filed = DATE '2026-03-01'`, [series(1)]);
    // fund 2: the only name of the latest prospectus is too uncertain to show
    await query(`DELETE FROM managers WHERE series_id = $1 AND filed = DATE '2026-03-01' AND name LIKE 'Ben%'`, [series(2)]);
    await query(`UPDATE managers SET confidence = 0.3 WHERE series_id = $1 AND filed = DATE '2026-03-01'`, [series(2)]);
    // fund 3: names sure enough to show, none sure enough to count the years from
    await query(`UPDATE managers SET confidence = 0.5 WHERE series_id = $1 AND filed = DATE '2026-03-01'`, [series(3)]);
    // fund 4: no prospectus read at all
    await query(`DELETE FROM managers WHERE series_id = $1`, [series(4)]);
    await query(`DELETE FROM manager_parses WHERE series_id = $1`, [series(4)]);
    // fund 5: a manager with no first year stands last
    await query(`INSERT INTO managers (series_id, name, start_year, accession, filed, confidence) VALUES ($1, 'Cy Undated', NULL, '0000000000-26-000005', DATE '2026-03-01', 0.8)`, [series(5)]);
    // fund 7: two more managers of one first year stand as the prospectus names them
    await query(`INSERT INTO managers (series_id, name, start_year, accession, filed, confidence) VALUES ($1, 'Zoe Named First', 2017, '0000000000-26-000007', DATE '2026-03-01', 0.8), ($1, 'Abe Named Second', 2017, '0000000000-26-000007', DATE '2026-03-01', 0.8)`, [series(7)]);
    await query('ANALYZE');
  }, 180_000);
  afterAll(async () => { await database?.drop(); });

  it('names the managers of the latest prospectus only, the earliest sure first year, and nobody when that prospectus named nobody', async () => {
    const res = await runUniverse(getPool(), parseFilters({}), 'name', 'asc', 60_000, 60_000, MONTH);
    expect(res.total).toBe(FUNDS * 2);
    const of = (i: number) => res.rows.filter((r) => r.series_id === series(i)).map((r) => [r.manager_names, r.manager_since_year]);
    expect(of(6)).toEqual([['Ada Lind 6; Ben Stone 6', 2015], ['Ada Lind 6; Ben Stone 6', 2015]]);
    expect(of(1)).toEqual([[null, null], [null, null]]);
    expect(of(2)).toEqual([[null, null], [null, null]]);
    expect(of(3)).toEqual([['Ada Lind 3; Ben Stone 3', null], ['Ada Lind 3; Ben Stone 3', null]]);
    expect(of(4)).toEqual([[null, null], [null, null]]);
    expect(of(5)).toEqual([['Ada Lind 5; Ben Stone 5; Cy Undated', 2015], ['Ada Lind 5; Ben Stone 5; Cy Undated', 2015]]);
    expect(of(7)[0]).toEqual(['Ada Lind 7; Zoe Named First; Abe Named Second; Ben Stone 7', 2015]);
    expect(res.rows.filter((r) => r.manager_names !== null)).toHaveLength((FUNDS - 3) * 2);
  }, 120_000);

  it('works through each fund\'s own manager rows, and not through every fund\'s rows again for each fund of the list', async () => {
    // the list the Best Funds job asks for: the database expects one fund behind these filters and finds thousands
    const sent: Array<{ text: string; values: unknown[] }> = [];
    const pool = getPool();
    const db = { query: (text: string, values: unknown[] = []) => { sent.push({ text, values }); return pool.query(text, values); } } as unknown as Queryable;
    const res = await runUniverse(db, parseFilters({ status: 'active', manual: 'exclude', includeUnscored: 'false', fee12b1: 'no', shareClass: 'with_ticker' }), 'score', 'asc', 200_000, 200_000, MONTH);
    expect(res.total).toBe(FUNDS * 2);
    const list = sent.find((s) => s.text.includes('AS manager_names'))!;
    const explained = await pool.query(`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${list.text}`, list.values);
    const plan = (explained.rows[0] as { 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> })['QUERY PLAN'][0]!.Plan;
    // every row a step of the plan handed on or threw away, over all the times the step ran
    let rows = 0;
    for (const n of nodes(plan)) rows += (Number(n['Actual Rows'] ?? 0) + Number(n['Rows Removed by Filter'] ?? 0) + Number(n['Rows Removed by Join Filter'] ?? 0)) * Number(n['Actual Loops'] ?? 1);
    if (process.env.PLAN_WORK_FILE) writeFileSync(process.env.PLAN_WORK_FILE, `${rows} rows for ${res.total} share classes\n`);
    // a few dozen rows for each share class of the list; the whole managers list for each of them is thousands
    expect(rows).toBeGreaterThan(res.total);
    expect(rows).toBeLessThan(res.total * 150);
  }, 120_000);

  it('starts from the funds of the plan, or of a list, and does not work through every share class to find them', async () => {
    const classOf = (i: number) => `C${String(i * 10 + 1).padStart(9, '0')}`;
    const inPlan = Array.from({ length: 12 }, (_, k) => classOf(900 + k * 20));
    const onList = Array.from({ length: 30 }, (_, k) => classOf(15 + k * 37));
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type, from_date) SELECT sc.class_id, sc.series_id, 'active', DATE '2026-01-02' FROM share_classes sc WHERE sc.class_id = ANY($1)`, [inPlan]);
    // one more fund that has left the plan
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type, from_date, to_date) SELECT sc.class_id, sc.series_id, 'active', DATE '2025-01-02', DATE '2026-01-02' FROM share_classes sc WHERE sc.class_id = $1`, [classOf(5)]);
    const list = (await query<{ id: string }>(`INSERT INTO fund_lists (name) VALUES ('Made-up list') RETURNING id`))[0]!.id;
    await query(`INSERT INTO fund_list_items (list_id, class_id, series_id) SELECT $1, sc.class_id, sc.series_id FROM share_classes sc WHERE sc.class_id = ANY($2)`, [list, onList]);
    await query('ANALYZE plan_funds, fund_lists, fund_list_items');
    const pool = getPool();
    for (const [filters, wanted] of [[{ inPlan: 'true' }, inPlan], [{ listId: String(list) }, onList]] as const) {
      const sent: Array<{ text: string; values: unknown[] }> = [];
      const db = { query: (text: string, values: unknown[] = []) => { sent.push({ text, values }); return pool.query(text, values); } } as unknown as Queryable;
      const res = await runUniverse(db, parseFilters(filters), 'name', 'asc', 60_000, 60_000, MONTH);
      expect(res.rows.map((r) => r.class_id).sort()).toEqual([...wanted].sort());
      const asked = sent.find((x) => x.text.includes('AS manager_names'))!;
      const explained = await pool.query(`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${asked.text}`, asked.values);
      const plan = (explained.rows[0] as { 'QUERY PLAN': Array<{ Plan: Record<string, unknown> }> })['QUERY PLAN'][0]!.Plan;
      // the share classes the database took up: those asked for, not the ${FUNDS * 2} on file
      const read = [...nodes(plan)].filter((n) => n['Relation Name'] === 'share_classes').reduce((sum, n) => sum + (Number(n['Actual Rows'] ?? 0) + Number(n['Rows Removed by Filter'] ?? 0)) * Number(n['Actual Loops'] ?? 1), 0);
      expect(read).toBe(wanted.length);
    }
  }, 120_000);
});
