import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { addMonths } from '../src/ingest/tsv.js';
import { BEST_FUNDS_LIST_NAME, latestBestFunds, rebuildBestFunds } from '../src/lists/best-funds.js';
import { INDEX_CATEGORIES, latestPopularIndex, POPULAR_INDEX_LIST_NAME, rebuildPopularIndex } from '../src/lists/popular-index.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { BOND_FUNDS, INDEX_FUND, madeUpWorld, quarterEnd, STOCK_FUNDS, worldContext } from './helpers/world.js';

describe.skipIf(!hasDatabase())('the lists in the database', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); await madeUpWorld(); });
  afterAll(async () => { await database?.drop(); });
  const itemsOf = async (name: string) => (await query<{ class_id: string }>('SELECT i.class_id FROM fund_list_items i JOIN fund_lists l ON l.id = i.list_id WHERE l.name = $1 AND l.archived_at IS NULL ORDER BY 1', [name])).map((r) => r.class_id);
  const watched = async () => (await query<{ class_id: string }>('SELECT class_id FROM monitored_classes ORDER BY 1')).map((r) => r.class_id);

  it('watches a plan fund every day until the day it leaves the plan', async () => {
    const [a, b, c] = STOCK_FUNDS;
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type, from_date, to_date) VALUES ($1, $2, 'active', CURRENT_DATE - 90, NULL), ($3, $4, 'active', CURRENT_DATE - 90, CURRENT_DATE + 30), ($5, $6, 'active', CURRENT_DATE - 90, CURRENT_DATE - 1)`, [a!.class, a!.series, b!.class, b!.series, c!.class, c!.series]);
    expect(await watched()).toEqual([a!.class, b!.class]);
    await query('DELETE FROM plan_funds');
    expect(await watched()).toEqual([]);
  });

  it('watches the funds of a list only while the list is watched and in use', async () => {
    const f = BOND_FUNDS[0]!;
    const id = (await query<{ id: string }>(`INSERT INTO fund_lists (name, monitored) VALUES ('Made-up list', true) RETURNING id`))[0]!.id;
    await query('INSERT INTO fund_list_items (list_id, class_id, series_id) VALUES ($1, $2, $3)', [id, f.class, f.series]);
    expect(await watched()).toEqual([f.class]);
    await query('UPDATE fund_lists SET monitored = false WHERE id = $1', [id]);
    expect(await watched()).toEqual([]);
    await query('UPDATE fund_lists SET monitored = true, archived_at = now() WHERE id = $1', [id]);
    expect(await watched()).toEqual([]);
  });

  it('builds the Best Funds list: one fund for each group, the list of the same name holding just those', async () => {
    await rebuildBestFunds(worldContext());
    const { picks } = await latestBestFunds(getPool());
    const listed = picks.filter((p) => p.class_id);
    expect(listed.map((p) => p.group_code).sort()).toEqual(['BOND_CORE', 'US_LARGE_BLEND']);
    expect(await itemsOf(BEST_FUNDS_LIST_NAME)).toEqual(listed.map((p) => p.class_id as string).sort());
  });

  it('builds the Popular Index Funds list from the funds\' own yearly reports', async () => {
    const small = { series: 'S900000012', class: 'C900000012' };
    await query(`INSERT INTO funds (series_id, name, is_index, is_etf, index_tracked, latest_net_assets) VALUES ($1, 'Aspen 500 Index Fund', true, false, 'S&P 500 Index', 900000000)`, [small.series]);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker, class_name, net_expense_ratio) VALUES ($1, $2, 'ASPEN', 'Class I', 0.0001)`, [small.class, small.series]);
    for (const [series, i] of [[INDEX_FUND.series, 1], [small.series, 2]] as const) for (const year of [0, 1, 2]) {
      await query(`INSERT INTO ncen_facts (series_id, accession, period_end, fund_name, is_index, index_return_diff_before, index_return_diff_after, index_stddev_before, index_stddev_after) VALUES ($1, $2, $3, 'made up', true, 0.01, -0.01, 0.02, 0.02)`, [series, `0000000000-00-00000${i}${year}`, addMonths(quarterEnd, -12 * year)]);
    }
    const n = await rebuildPopularIndex(worldContext());
    expect(n).toMatchObject({ indexes: INDEX_CATEGORIES.length, picked: 1 });
    const view = await latestPopularIndex(getPool());
    expect(view.indexes.map((i) => i.index_key)).toEqual(INDEX_CATEGORIES.map((c) => c.key));
    for (const i of view.indexes) expect(i.reason, i.index_key).toBeTruthy();
    const picked = view.indexes.filter((i) => i.pick);
    expect(picked).toHaveLength(1);
    // the smaller fund is under a billion dollars
    expect(picked[0]).toMatchObject({ measured: 1, runners_up: [], pick: { class_id: INDEX_FUND.class, ticker: INDEX_FUND.ticker } });
    expect(picked[0]!.pick!.tracking_diff!).toBeCloseTo(picked[0]!.pick!.gross_diff! - INDEX_FUND.expense * 100, 3);
    expect(await itemsOf(POPULAR_INDEX_LIST_NAME)).toEqual([INDEX_FUND.class]);
    // the next build keeps it
    expect(await rebuildPopularIndex(worldContext())).toMatchObject({ kept: 1, added: 0 });
  });
});
