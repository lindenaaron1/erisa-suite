// Which month counts as covered by returns: with prices for every fund the setting's share is enough, from the funds'
// own reports alone a month waits until all three lots of reports are in. All funds and figures are made up.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { coverageNeeded, REPORTS_ONLY_MIN_COVERAGE } from '../src/scoring/coverage.js';
import { asOfMonthForQuarter, defaultAsOfMonth } from '../src/scoring/score-job.js';
import { scoringMonth } from '../src/universe/universe.js';
import { saveTiingoPlan } from '../src/setup/store.js';
import type { JobContext } from '../src/jobs/types.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

describe('the share of share classes a month needs', () => {
  it('is the setting with Tiingo\'s business plan, and at least nine tenths from the funds\' reports alone', () => {
    expect(REPORTS_ONLY_MIN_COVERAGE).toBe(0.9);
    expect(coverageNeeded(0.8, 'business')).toBe(0.8);
    expect(coverageNeeded(0.8, 'free')).toBe(0.9);
    expect(coverageNeeded(0.8, undefined)).toBe(0.9);
    expect(coverageNeeded(0.95, 'free')).toBe(0.95);
    expect(coverageNeeded(0.95, 'business')).toBe(0.95);
  });
});

describe.skipIf(!hasDatabase())('the month that is scored and shown (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  // April with every fund's report, May with two of the three lots (81 of 100 classes), June with one (31)
  const [FULL, TWO_LOTS, ONE_LOT] = ['2026-04-01', '2026-05-01', '2026-06-01'];
  beforeAll(async () => {
    database = await ownDatabase();
    await query(`INSERT INTO funds (series_id, name) VALUES ('S000000001', 'Made-up Fund')`);
    await query(`INSERT INTO share_classes (class_id, series_id) SELECT 'C' || lpad(i::text, 9, '0'), 'S000000001' FROM generate_series(1, 100) i`);
    await query(`INSERT INTO class_monthly_returns (class_id, month, source, ret)
                 SELECT 'C' || lpad(i::text, 9, '0'), m.month::date, 'nport', 0.01
                 FROM generate_series(1, 100) i, (VALUES ('2026-01-01', 100), ('2026-02-01', 100), ('2026-03-01', 100), ($1, 100), ($2, 81), ($3, 31)) m(month, classes) WHERE i <= m.classes`, [FULL, TWO_LOTS, ONE_LOT]);
    const run = (await query<{ id: string }>(`INSERT INTO score_runs (as_of) VALUES ($1::date) RETURNING id`, [TWO_LOTS]))[0]!.id;
    await query(`INSERT INTO fund_scores (class_id, as_of, run_id, series_id, group_code, scored, score)
                 SELECT 'C' || lpad(i::text, 9, '0'), m.month::date, $3, 'S000000001', 'US_LARGE_BLEND', i <= m.classes, CASE WHEN i <= m.classes THEN 20 END
                 FROM generate_series(1, 100) i, (VALUES ($1, 100), ($2, 81)) m(month, classes)`, [FULL, TWO_LOTS, run]);
  }, 120_000);
  afterAll(async () => { await database?.drop(); });

  const context = (plan?: 'free' | 'business'): JobContext => ({ ...worldContext(), tiingoPlan: plan } as unknown as JobContext);

  it('from the funds\' reports alone the scoring job takes the newest month with every lot of reports', async () => {
    expect(await defaultAsOfMonth(context('free'))).toBe(FULL);
    expect(await defaultAsOfMonth(context())).toBe(FULL);
    expect(await asOfMonthForQuarter(context('free'), '2026-06-30')).toBe(FULL);
  });

  it('with prices for every fund the setting\'s 80% lets the newer month in', async () => {
    expect(await defaultAsOfMonth(context('business'))).toBe(TWO_LOTS);
    expect(await asOfMonthForQuarter(context('business'), '2026-06-30')).toBe(TWO_LOTS);
    expect(await asOfMonthForQuarter(context('business'), '2026-03-31')).toBe('2026-03-01');
  });

  it('the pages show the same month as the scoring job takes, under either plan', async () => {
    expect(await scoringMonth(getPool(), 0.8, { fresh: true })).toBe(FULL);
    await saveTiingoPlan(getPool(), 'business');
    expect(await scoringMonth(getPool(), 0.8, { fresh: true })).toBe(TWO_LOTS);
    await saveTiingoPlan(getPool(), 'free');
    expect(await scoringMonth(getPool(), 0.8, { fresh: true })).toBe(FULL);
  });
});
