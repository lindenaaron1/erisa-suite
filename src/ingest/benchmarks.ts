// Resolve each benchmark ETF to its share class in the universe and report how many months of returns it has. Benchmark
// returns come from the same sources as every other fund.
import { query } from '../db/pool.js';
import { tickerClassOrder } from '../data/ticker-class.js';
import type { Job, JobContext } from '../jobs/types.js';

export const benchmarksJob: Job = {
  name: 'benchmarks',
  description: 'Resolve benchmark ETF proxies to universe share classes and report return coverage.',
  async run(ctx: JobContext) {
    await query(
      `UPDATE benchmarks b SET class_id = x.class_id FROM (
         SELECT DISTINCT ON (sc.ticker) sc.ticker, sc.class_id FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id
         WHERE sc.ticker IS NOT NULL ORDER BY sc.ticker, ${tickerClassOrder()}
       ) x WHERE x.ticker = b.etf_ticker`,
      [], ctx.db,
    );
    const rows = await query<{ code: string; etf_ticker: string; class_id: string | null; months: number; first_month: string | null; last_month: string | null }>(
      `SELECT b.code, b.etf_ticker, b.class_id, COUNT(r.month)::int AS months, MIN(r.month)::text AS first_month, MAX(r.month)::text AS last_month
       FROM benchmarks b LEFT JOIN class_monthly_returns r ON r.class_id = b.class_id
       GROUP BY b.code, b.etf_ticker, b.class_id ORDER BY b.code`,
      [], ctx.db,
    );
    let resolved = 0;
    for (const r of rows) {
      if (r.class_id) resolved += 1;
      ctx.log(`${r.code.padEnd(18)} ${r.etf_ticker.padEnd(6)} ${r.class_id ?? 'UNRESOLVED'} ${r.months} months ${r.first_month ?? ''}..${r.last_month ?? ''}`);
    }
    return { benchmarks: rows.length, resolved, unresolved: rows.length - resolved };
  },
};
