// A ticker that a closed fund still carries: whoever stores something under it and whoever reads it mean the active class.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPool, query } from '../src/db/pool.js';
import { benchmarksJob } from '../src/ingest/benchmarks.js';
import { INTL_REFERENCE_SERIES_SQL } from '../src/ingest/intl-style-history.js';
import { US_INDEX_SERIES_SQL } from '../src/ingest/universe.js';
import { priceTargets } from '../src/ingest/vendor-returns.js';
import { resolveClass } from '../src/plans/fund-refs.js';
import { indexProxyClassFor } from '../src/plans/screen-job.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

describe.skipIf(!hasDatabase())('a ticker that a closed fund still carries', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => {
    database = await ownDatabase();
    await query('DELETE FROM benchmarks');
    await query(`INSERT INTO funds (series_id, name, status, is_etf, is_index, index_proxy_ticker) VALUES ('S800000010', 'Made-up index fund', 'active', false, true, 'INDXX'), ('S800000011', 'Made-up watched index fund', 'active', false, true, 'WINDX'),
      ('S800000020', 'Closed ETF', 'inactive', true, null, null), ('S800000021', 'ETF', 'active', true, null, null), ('S800000030', 'Closed ETF two', 'inactive', true, null, null), ('S800000031', 'ETF two', 'active', true, null, null)`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C800000010', 'S800000010', 'PLANX'), ('C800000011', 'S800000011', 'WATCX'), ('C800000020', 'S800000020', 'INDXX'), ('C800000021', 'S800000021', 'INDXX'), ('C800000030', 'S800000030', 'WINDX'), ('C800000031', 'S800000031', 'WINDX')`);
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type) VALUES ('C800000010', 'S800000010', 'index')`);
    await query(`INSERT INTO fund_watch (class_id, series_id, enabled) VALUES ('C800000011', 'S800000011', true)`);
  }, 120_000);
  afterAll(async () => { await database?.drop(); });

  const active = { INDXX: 'C800000021', WINDX: 'C800000031' };
  const stored = async () => (await priceTargets(getPool())).filter((t) => t.ticker in active).map((t) => [t.ticker, t.class_id]);

  it('has its prices stored where the screen and the groups read them', async () => {
    expect(new Map(await stored() as Array<[string, string]>)).toEqual(new Map(Object.entries(active)));
    for (const [ticker, cls] of Object.entries(active)) {
      expect((await indexProxyClassFor(worldContext(), { fund_proxy: ticker, index_tracked: null })).classId).toBe(cls);
      expect((await resolveClass(getPool(), { ticker }))?.class_id).toBe(cls);
      for (const sql of [INTL_REFERENCE_SERIES_SQL, US_INDEX_SERIES_SQL]) expect((await query(sql, [[ticker]]))[0]!.series_id).toBe(cls.replace('C', 'S'));
    }
  });

  it('is the active class for the group\'s benchmark too, and the prices go there', async () => {
    await query(`INSERT INTO benchmarks (code, name, etf_ticker, asset_class) VALUES ('B1', 'Made-up index', 'INDXX', 'equity'), ('B2', 'Made-up two', 'WINDX', 'equity')`);
    await benchmarksJob.run(worldContext(), {});
    expect(await query('SELECT etf_ticker, class_id FROM benchmarks ORDER BY code')).toEqual([{ etf_ticker: 'INDXX', class_id: active.INDXX }, { etf_ticker: 'WINDX', class_id: active.WINDX }]);
    for (const [ticker, cls] of await stored()) expect(cls).toBe(active[ticker as keyof typeof active]);
  });
});
