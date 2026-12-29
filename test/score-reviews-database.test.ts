import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { MANUAL_PIN_UPSERT_SQL } from '../src/manual/manual-funds.js';
import { withdrawEarlierScoreReviews, withdrawForLeveraged } from '../src/plans/screen-job.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';

describe.skipIf(!hasDatabase())('entries the program itself changes', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); });
  afterAll(async () => { await database?.drop(); });
  const one = async (sql: string, params: unknown[] = []) => (await query(sql, params))[0] as Record<string, unknown>;

  it('withdraws an open score review with its note; a decided one is untouched', async () => {
    await query(`INSERT INTO funds (series_id, name) VALUES ('S800000001', 'Cedar Daily Double Fund')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C800000001', 'S800000001', 'CEDDX')`);
    const fund = Number((await one(`INSERT INTO plan_funds (class_id, series_id, fund_type) VALUES ('C800000001', 'S800000001', 'index') RETURNING id`)).id);
    const review = async (quarter: string) => Number((await one(`INSERT INTO score_reviews (plan_fund_id, quarter_end, score, score_limit) VALUES ($1, $2, 30, 25) RETURNING id`, [fund, quarter])).id);
    const open = await review('2025-03-31');
    const decided = await review('2024-12-31');
    await query(`UPDATE score_reviews SET status = 'decided', decision = 'retain', decision_note = 'A made-up decision', decided_by = 'test', decided_at = now() WHERE id = $1`, [decided]);
    expect(await withdrawEarlierScoreReviews(getPool(), { planFundId: fund, quarterEnd: '2025-06-30', runId: -1 })).toBe(1);
    const row = await one('SELECT status, decision, decided_by, decision_note FROM score_reviews WHERE id = $1', [open]);
    expect(row).toMatchObject({ status: 'withdrawn', decision: 'withdrawn', decided_by: 'ERISA Suite' });
    expect(row.decision_note).toContain('failed this fund on its score as a leveraged or inverse index fund');
    expect(await one('SELECT status, decision FROM score_reviews WHERE id = $1', [decided])).toMatchObject({ status: 'decided', decision: 'retain' });
    // the next quarter's review goes only when the fund is on the watch list
    const second = await review('2025-06-30');
    const args = { rows: [{ plan_fund_id: fund, passed: false }], leveraged: new Set([fund]), gone: new Set<number>(), quarterEnd: '2025-09-30', runId: -1 };
    expect(await withdrawForLeveraged(getPool(), args)).toBe(0);
    await query(`INSERT INTO watchlist (plan_fund_id, opened_quarter, reason_opened) VALUES ($1, '2025-09-30', 'A made-up entry')`, [fund]);
    expect(await withdrawForLeveraged(getPool(), args)).toBe(1);
    expect(await one('SELECT status FROM score_reviews WHERE id = $1', [second])).toMatchObject({ status: 'withdrawn' });
  });

  it('gives the peer group chosen by hand a new date only when the group changes', async () => {
    await query(`INSERT INTO funds (series_id, name) VALUES ('S800000002', 'Maple Trust')`);
    await query(`INSERT INTO peer_overrides (series_id, group_code, reason, created_at, active) VALUES ('S800000002', 'SECTOR', 'made up', '2020-01-01T00:00:00Z', true)`);
    const at = async () => (await one(`SELECT created_at FROM peer_overrides WHERE series_id = 'S800000002'`)).created_at;
    const before = String(await at());
    await query(MANUAL_PIN_UPSERT_SQL, ['S800000002', 'SECTOR', 'Manual fund']);
    expect(String(await at())).toBe(before);
    await query(MANUAL_PIN_UPSERT_SQL, ['S800000002', 'SECTOR_HEALTH', 'Manual fund']);
    expect(String(await at())).not.toBe(before);
  });
});
