import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { scoringMonthOf } from '../src/universe/universe.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

const BEFORE = `SELECT as_of::text AS as_of FROM (SELECT as_of, COUNT(*) FILTER (WHERE scored) AS n FROM fund_scores GROUP BY as_of) m WHERE n >= $1::numeric * (SELECT MAX(c) FROM (SELECT COUNT(*) FILTER (WHERE scored) AS c FROM fund_scores GROUP BY as_of) z) ORDER BY as_of DESC LIMIT 1`;
const NOW = `SELECT as_of::text AS as_of, COUNT(*) FILTER (WHERE scored)::int AS n FROM fund_scores GROUP BY as_of`;

describe.skipIf(!client)('the warm-up statements (database)', () => {
  const db = () => client as pg.Client;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  it('the scoring month counted once is the month the statement before gave, at 80% and at 60% coverage', async () => {
    const run = Number((await db().query(`INSERT INTO score_runs (as_of, settings) VALUES ('2098-03-01', '{}'::jsonb) RETURNING id`)).rows[0].id);
    const months: Array<[string, number, number]> = [['2098-01-01', 10, 0], ['2098-02-01', 9, 1], ['2098-03-01', 7, 3]];
    for (const [m, yes, no] of months) {
      for (let i = 0; i < yes + no; i += 1) {
        await db().query(`INSERT INTO fund_scores (class_id, as_of, run_id, series_id, group_code, scored, points, score, criteria, measures) VALUES ($1, $2, $3, 'S_TEST_WARM', 'US_LARGE_BLEND', $4, 0, 0, '[]'::jsonb, '{}'::jsonb)`, [`C_TEST_WARM_${i}`, m, run, i < yes]);
      }
    }
    for (const cov of [0.8, 0.6]) {
      const before = (await db().query(BEFORE, [cov])).rows[0]?.as_of ?? null;
      const rows = (await db().query(NOW)).rows.map((r: { as_of: string; n: number }) => ({ as_of: r.as_of, n: Number(r.n) }));
      expect(scoringMonthOf(rows, cov)).toBe(before);
    }
    expect(scoringMonthOf((await db().query(NOW)).rows.map((r: { as_of: string; n: number }) => ({ as_of: r.as_of, n: Number(r.n) })), 0.8)).toBe('2098-02-01');
  });

});
