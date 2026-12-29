// Whether the daily price checks still look at the plan's and the lists' funds. Without prices they find nothing, and
// "no open alerts" would then say too much.
import { query, type Queryable } from '../db/pool.js';
import { dayWords } from '../engine/date-words.js';
import { plainReason } from '../jobs/plain-reason.js';

/** Pure: one sentence or two when no price was asked for in the last two days, else null. `last`: the day of the newest price check. */
export function priceNoteOf(o: { funds: number; fresh: boolean; last: string | null; failure: string | null }): string | null {
  if (o.funds === 0 || o.fresh) return null;
  const when = o.last ? `The prices of your funds were last checked on ${dayWords(o.last)}.` : 'The prices of your funds have not been checked yet.';
  return `${when} ${o.failure ? plainReason(o.failure) : 'The next daily run checks them.'} Alerts about prices are missing until then.`;
}

export async function priceNote(db: Queryable): Promise<string | null> {
  const r = (await query<{ funds: number; fresh: boolean | null; last: string | null }>(
    `SELECT COUNT(*)::int AS funds, bool_or(v.updated_at > now() - interval '2 days') AS fresh, MAX(v.updated_at)::date::text AS last
     FROM (SELECT DISTINCT mc.ticker FROM monitored_classes mc JOIN funds f ON f.series_id = mc.series_id WHERE mc.ticker IS NOT NULL AND f.is_manual = false) t
     LEFT JOIN vendor_loads v ON v.ticker = t.ticker AND v.status IN ('ok', 'none')`, [], db))[0]!;
  const run = (await query<{ status: string; message: string | null }>(`SELECT status, split_part(COALESCE(message, ''), E'\\n', 1) AS message FROM ingest_runs WHERE job = 'vendor-returns' AND status <> 'running' ORDER BY started_at DESC, id DESC LIMIT 1`, [], db))[0];
  return priceNoteOf({ funds: r.funds, fresh: r.fresh === true, last: r.last, failure: run?.status === 'failed' ? run.message || null : null });
}
