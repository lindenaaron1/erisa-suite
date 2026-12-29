// What the program reads from its tables to know how far the data reaches: prices, sources, money market months.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { evaluateFreshness, gatherFreshness } from '../src/health/freshness.js';
import { moneyMarketWindowEnd } from '../src/engine/business-days.js';
import { addMonths } from '../src/ingest/tsv.js';
import { PRICE_COVERAGE_SQL, priceCoverage, trackedPriceCoverage, VENDOR_TARGETS_SQL } from '../src/ingest/vendor-universe.js';
import { moneyMarketMonthFlag, moneyMarketScoringMonth, scoresFor } from '../src/plans/screen-job.js';
import { newFilingsSinceScored, recentMonths, scoredAfterWindow, UNIVERSE_SCORED_MIN, universeScored, updateMoneyMarketMonths } from '../src/scoring/money-market.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { FUNDS, madeUpWorld, quarterMonth, STOCK_FUNDS, worldContext } from './helpers/world.js';

describe.skipIf(!hasDatabase())('how far the data reaches', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  const cash = 'C800000009';
  const next = addMonths(quarterMonth, 1);
  /** a day in the month after `next`, when `next` is the last completed month */
  const today = `${addMonths(quarterMonth, 2).slice(0, 7)}-13`;
  beforeAll(async () => {
    database = await ownDatabase();
    await madeUpWorld();
    await query(`INSERT INTO funds (series_id, name, is_money_market, peer_group_code) VALUES ('S800000009', 'Willow Money Market Fund', true, 'MONEY_MARKET')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, 'S800000009', 'WLOXX')`, [cash]);
    await query(`INSERT INTO nmfp_class_months (class_id, month, series_id, accession, report_date) VALUES ($1, $2, 'S800000009', 'made-up', $2)`, [cash, quarterMonth]);
    const run = (await query<{ id: string }>('SELECT MAX(id) AS id FROM score_runs'))[0]!.id;
    await query(`INSERT INTO fund_scores (class_id, as_of, run_id, series_id, group_code, scored, score) VALUES ($1, $2, $3, 'S800000009', 'MONEY_MARKET', true, 40)`, [cash, quarterMonth, run]);
  });
  afterAll(async () => { await database?.drop(); });

  it('asks Tiingo only for the funds whose prices do not reach the month', async () => {
    const targets = async (month: string) => (await query<{ ticker: string }>(VENDOR_TARGETS_SQL, [[], false, '25', 1000, month])).map((r) => r.ticker);
    const all = await targets(next);
    // both benchmark funds count, the money market fund does not
    expect(all).toHaveLength(FUNDS.length + 2);
    expect(all).not.toContain('WLOXX');
    const load = (ticker: string, status: string, month: string | null, days = 1) => query(`INSERT INTO vendor_loads (ticker, class_id, last_loaded, status, latest_month, updated_at) VALUES ($1, 'x', CURRENT_DATE - $4::int, $2, $3, now() - $4 * interval '1 day')`, [ticker, status, month, days]);
    await load(STOCK_FUNDS[0]!.ticker, 'ok', next);
    await load(STOCK_FUNDS[1]!.ticker, 'ok', quarterMonth);
    await load(STOCK_FUNDS[2]!.ticker, 'none', null);
    await load(STOCK_FUNDS[3]!.ticker, 'none', null, 30);
    await load(STOCK_FUNDS[4]!.ticker, 'error', null);
    const left = await targets(next);
    expect(all.filter((t) => !left.includes(t))).toEqual([STOCK_FUNDS[0]!.ticker, STOCK_FUNDS[2]!.ticker]);
    expect(await targets(quarterMonth)).not.toContain(STOCK_FUNDS[1]!.ticker);
    expect((await query(PRICE_COVERAGE_SQL, [next]))[0]).toEqual({ expected: all.length, loaded: 1, no_data: 2, errors: 1, never_loaded: all.length - 5 });
    expect(await priceCoverage(getPool(), today)).toMatchObject({ month: next, loaded: 1 });
    expect(await trackedPriceCoverage(getPool(), today, STOCK_FUNDS.slice(0, 2).map((f) => f.ticker))).toEqual({ month: next, expected: 2, loaded: 1, no_data: 0, errors: 0, never_loaded: 0 });
  });

  it('gathers every source for the check of the data', async () => {
    const without = await gatherFreshness(getPool(), today, { key: false, business: false });
    expect(without).toMatchObject({ scoringMonth: quarterMonth, prices: null, nportLatest: quarterMonth, moneyMarketLatest: quarterMonth });
    expect(evaluateFreshness(without).map((i) => i.key)).toEqual(['scores', 'tbill', 'moneymarket', 'nport', 'ncen', 'peers', 'best_funds', 'popular_index']);
    const withKey = await gatherFreshness(getPool(), today, { key: true, business: true });
    expect(withKey.prices).toMatchObject({ month: next, loaded: 1 });
    expect(evaluateFreshness(withKey).map((i) => i.key)).toContain('prices');
  });

  it('judges a money market fund on its latest scored month when the month has none, and says so', async () => {
    const row = (await scoresFor(worldContext(), [cash], next)).get(cash);
    expect(row?.as_of?.slice(0, 10)).toBe(quarterMonth);
    expect(moneyMarketMonthFlag(row, next)).toMatch(/^Money market fund judged on its latest filed month/);
    const same = (await scoresFor(worldContext(), [cash], quarterMonth)).get(cash);
    expect(moneyMarketMonthFlag(same, quarterMonth)).toBeNull();
    expect(await moneyMarketScoringMonth(worldContext(), next)).toBe(quarterMonth);
    // four months later the score is too old
    expect((await scoresFor(worldContext(), [cash], addMonths(quarterMonth, 4))).size).toBe(0);
  });

  it('gives another fund no earlier month', async () => {
    expect((await scoresFor(worldContext(), [STOCK_FUNDS[0]!.class], next)).size).toBe(0);
  });

  it('reads the money market months, the filings since the last scoring, and whether the other funds are scored', async () => {
    expect(await recentMonths(worldContext(), today)).toEqual([quarterMonth]);
    // the filing arrived after the group was last scored
    expect(await newFilingsSinceScored(worldContext(), quarterMonth)).toBe(1);
    await query(`UPDATE nmfp_class_months SET loaded_at = now() - interval '1 day'`);
    expect(await newFilingsSinceScored(worldContext(), quarterMonth)).toBe(0);
    expect(await newFilingsSinceScored(worldContext(), next)).toBe(0);
    // a dozen funds are not the whole universe
    expect(await universeScored(worldContext(), quarterMonth)).toBe(false);
  });
});

describe.skipIf(!hasDatabase())('the money market group while a month\'s filings arrive (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  const cash = 'C800000009';
  const windowEnd = moneyMarketWindowEnd(quarterMonth, worldContext().settings.scoring.moneyMarketRescoreBusinessDays);
  const dayAfterWindow = (days: number) => { const d = new Date(`${windowEnd}T12:00:00`); d.setDate(d.getDate() + days); return d; };
  const runOfCash = async () => (await query<{ run_id: string }>(`SELECT run_id FROM fund_scores WHERE class_id = $1 AND as_of = $2`, [cash, quarterMonth]))[0]!.run_id;
  beforeAll(async () => {
    database = await ownDatabase();
    await madeUpWorld();
    await query(`INSERT INTO peer_groups (code, name, asset_class) VALUES ('MONEY_MARKET', 'Money market', 'cash') ON CONFLICT (code) DO UPDATE SET active = true`);
    await query(`INSERT INTO funds (series_id, name, is_money_market, peer_group_code) VALUES ('S800000009', 'Willow Money Market Fund', true, 'MONEY_MARKET')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, 'S800000009', 'WLOXX')`, [cash]);
    await query(`INSERT INTO nmfp_class_months (class_id, month, series_id, accession, report_date) VALUES ($1, $2, 'S800000009', 'made-up', $2)`, [cash, quarterMonth]);
    const run = (await query<{ id: string }>('SELECT MAX(id) AS id FROM score_runs'))[0]!.id;
    await query(`INSERT INTO fund_scores (class_id, as_of, run_id, series_id, group_code, scored, score) VALUES ($1, $2, $3, 'S800000009', 'MONEY_MARKET', true, 40)`, [cash, quarterMonth, run]);
  }, 120_000);
  afterAll(async () => { await database?.drop(); });

  it('inside the filing window the group is scored again when filings arrived, and not when none did', async () => {
    await query(`UPDATE score_runs SET finished_at = now() - interval '2 hours'`);
    await query(`UPDATE nmfp_class_months SET loaded_at = now() - interval '1 hour'`);
    const before = await runOfCash();
    const log: string[] = [];
    const r = await updateMoneyMarketMonths({ ...worldContext(), log: (m: string) => { log.push(m); } } as ReturnType<typeof worldContext>, dayAfterWindow(0));
    expect(r.months).toEqual([quarterMonth]);
    expect(Number(await runOfCash())).toBeGreaterThan(Number(before));
    expect(log.join('\n')).toContain(`money market group scored again for ${quarterMonth.slice(0, 7)}: 1 new filing rows`);
    // only the money market group was scored again: the other funds keep the run they had
    expect((await query<{ n: number }>(`SELECT COUNT(DISTINCT run_id)::int AS n FROM fund_scores WHERE as_of = $1 AND group_code <> 'MONEY_MARKET'`, [quarterMonth]))[0]!.n).toBe(1);
    expect((await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM fund_scores WHERE as_of = $1 AND group_code <> 'MONEY_MARKET' AND run_id = $2`, [quarterMonth, await runOfCash()]))[0]!.n).toBe(0);
    expect((await updateMoneyMarketMonths(worldContext(), dayAfterWindow(0))).months).toEqual([]);
  });

  it('after the window: once more for filings not yet scored, only with the other funds scored, and then the month is final', async () => {
    // the group was last scored on the last day of the window; a filing came the day after
    await query(`UPDATE score_runs SET finished_at = $1::timestamp`, [`${windowEnd} 12:00:00`]);
    await query(`UPDATE nmfp_class_months SET loaded_at = $1::timestamp + interval '1 day'`, [`${windowEnd} 12:00:00`]);
    expect(await scoredAfterWindow(worldContext(), quarterMonth, windowEnd)).toBe(false);
    expect(await newFilingsSinceScored(worldContext(), quarterMonth)).toBe(1);
    // a dozen funds are not the whole universe: the month waits
    expect((await updateMoneyMarketMonths(worldContext(), dayAfterWindow(10))).months).toEqual([]);
    const run = (await query<{ id: string }>(`SELECT MAX(run_id) AS id FROM fund_scores WHERE as_of = $1 AND group_code <> 'MONEY_MARKET'`, [quarterMonth]))[0]!.id;
    await query(`INSERT INTO fund_scores (class_id, as_of, run_id, series_id, group_code, scored, score)
      SELECT 'C7' || lpad(g::text, 8, '0'), $1, $2, 'S7' || lpad(g::text, 8, '0'), 'US_LARGE_BLEND', true, 50 FROM generate_series(1, $3::int) g`, [quarterMonth, run, UNIVERSE_SCORED_MIN]);
    expect(await universeScored(worldContext(), quarterMonth)).toBe(true);
    expect((await updateMoneyMarketMonths(worldContext(), dayAfterWindow(10))).months).toEqual([quarterMonth]);
    expect(await scoredAfterWindow(worldContext(), quarterMonth, windowEnd)).toBe(true);
    // a filing that comes still later changes nothing
    await query(`UPDATE nmfp_class_months SET loaded_at = now() + interval '1 minute'`);
    expect(await newFilingsSinceScored(worldContext(), quarterMonth)).toBe(1);
    const final = await runOfCash();
    expect((await updateMoneyMarketMonths(worldContext(), dayAfterWindow(11))).months).toEqual([]);
    expect(await runOfCash()).toBe(final);
  });
});
