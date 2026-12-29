// The names statement on a new installation: the census job has just written the names, and the statistics are from
// the moment before (every name still missing). All funds are made up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query, type Queryable } from '../src/db/pool.js';
import { FUND_NAMES_SQL, FUND_NAMES_STATISTICS_SQL, refreshFundNames } from '../src/ingest/fund-names.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

const FUNDS = 3000;

/** Every node of a plan, the plans of sub-statements included. */
function* nodes(plan: Record<string, unknown>): Generator<Record<string, unknown>> {
  yield plan;
  for (const child of (plan.Plans as Array<Record<string, unknown>> | undefined) ?? []) yield* nodes(child);
}

/** The rows every node of the statement's plan handed on or threw away, measured in a transaction that is undone. */
async function planWork(before: string[]): Promise<number> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    for (const sql of before) await client.query(sql);
    const res = await client.query(`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${FUND_NAMES_SQL}`);
    const plan = (res.rows[0] as Record<string, Array<{ Plan: Record<string, unknown> }>>)['QUERY PLAN']![0]!.Plan;
    let rows = 0;
    for (const n of nodes(plan)) rows += (Number(n['Actual Rows'] ?? 0) + Number(n['Rows Removed by Filter'] ?? 0) + Number(n['Rows Removed by Join Filter'] ?? 0)) * Number(n['Actual Loops'] ?? 1);
    return rows;
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

describe.skipIf(!hasDatabase())('fund names right after the census data sets (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => {
    database = await ownDatabase();
    // the background analysis must not pass by chance in the middle of this test
    for (const t of ['funds', 'ncen_facts', 'nport_filings']) await query(`ALTER TABLE ${t} SET (autovacuum_enabled = false)`);
    // after the ticker list: every fund is known, none has a name; the load refreshes all statistics between steps
    await query(`INSERT INTO funds (series_id, cik, status) SELECT 'S' || lpad(i::text, 9, '0'), (1000 + i / 7)::text, 'active' FROM generate_series(1, $1::int) i`, [FUNDS]);
    await query('ANALYZE');
    // the census data sets: a row for every fund, and the fund takes its name from it
    await query(`INSERT INTO ncen_facts (series_id, accession, period_end, cik, fund_name)
                 SELECT 'S' || lpad(i::text, 9, '0'), '0000000000-26-' || lpad(i::text, 6, '0'), DATE '2026-06-30', (1000 + i / 7)::text, 'Made-up Fund ' || i || ' (R)' FROM generate_series(1, $1::int) i`, [FUNDS]);
    await query(`UPDATE funds f SET name = n.fund_name FROM ncen_facts n WHERE n.series_id = f.series_id`);
  }, 120_000);
  afterAll(async () => { await database?.drop(); });

  it('with the statistics of the moment before, the statement reads the census table again for every fund; with fresh ones it reads it once', async () => {
    const stale = await planWork([]);
    const fresh = await planWork([FUND_NAMES_STATISTICS_SQL]);
    expect(fresh).toBeLessThan(FUNDS * 20);
    // the reason the statistics are refreshed first: without them the work grows with the square of the funds
    expect(stale).toBeGreaterThan(fresh * 50);
  }, 120_000);

  it('refreshFundNames refreshes the statistics, then sets the names', async () => {
    const sent: string[] = [];
    const pool = getPool();
    const recording = { query: (sql: string, params?: unknown[]) => { sent.push(sql); return pool.query(sql, params); } } as unknown as Queryable;
    expect(await refreshFundNames(recording)).toBe(FUNDS);
    expect(sent).toEqual([FUND_NAMES_STATISTICS_SQL, FUND_NAMES_SQL]);
    expect(await query(`SELECT name FROM funds WHERE series_id = 'S000000007'`)).toEqual([{ name: 'Made-up Fund 7' }]);
    // a second time nothing is left to change
    expect(await refreshFundNames(pool)).toBe(0);
  }, 120_000);
});
