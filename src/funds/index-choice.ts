// The index of a fund, set by hand. It is kept in a table of its own, so it stays when the filings are read again and
// can come back from a backup before the funds are loaded.
import { atomically, query, type Queryable } from '../db/pool.js';
import { indexProxyOfFund } from '../engine/index-proxies.js';
import { REAL_INDEX_NAME } from '../ingest/tsr.js';
import { namesToFollow, trackedIndexOf } from './index-names.js';

export interface IndexChoice { series_id: string; index_name: string; proxy_ticker: string | null; note: string | null }

/** Writes every choice onto its fund, where the rest of the program reads it. */
export async function applyIndexChoices(db: Queryable, seriesId: string | null = null): Promise<number> {
  const r = await db.query(
    `UPDATE funds f SET index_tracked = c.index_name, index_tracked_source = 'manual', index_note = c.note, index_set_at = c.set_at, index_proxy_ticker = c.proxy_ticker, updated_at = now()
     FROM fund_index_choices c WHERE c.series_id = f.series_id AND ($1::text IS NULL OR f.series_id = $1)
       AND (f.index_tracked, f.index_tracked_source, f.index_note, f.index_set_at, f.index_proxy_ticker) IS DISTINCT FROM (c.index_name, 'manual', c.note, c.set_at, c.proxy_ticker)`, [seriesId]);
  return r.rowCount ?? 0;
}

export async function saveIndexChoice(db: Queryable, c: IndexChoice): Promise<void> {
  await atomically(db, async (tx) => {
    await query(
      `INSERT INTO fund_index_choices (series_id, index_name, proxy_ticker, note) VALUES ($1, $2, $3, $4)
       ON CONFLICT (series_id) DO UPDATE SET index_name = EXCLUDED.index_name, proxy_ticker = EXCLUDED.proxy_ticker, note = EXCLUDED.note, set_at = now()`, [c.series_id, c.index_name, c.proxy_ticker, c.note], tx);
    await applyIndexChoices(tx, c.series_id);
  });
}

/** Back to the name the filings give, chosen as the loading does it. */
export async function deleteIndexChoice(db: Queryable, seriesId: string): Promise<void> {
  await atomically(db, async (tx) => {
    await query('DELETE FROM fund_index_choices WHERE series_id = $1', [seriesId], tx);
    const names = await namesToFollow(tx, seriesId, REAL_INDEX_NAME);
    const best = names.length ? trackedIndexOf(names, names[0]!.fund) : null;
    const name = (await query<{ name: string | null }>('SELECT name FROM funds WHERE series_id = $1', [seriesId], tx))[0]?.name ?? null;
    await query(
      `UPDATE funds SET index_tracked = $2, index_tracked_source = CASE WHEN $2::text IS NULL THEN NULL ELSE 'filing' END, index_note = NULL, index_set_at = NULL, index_proxy_ticker = $3, updated_at = now() WHERE series_id = $1`,
      [seriesId, best, indexProxyOfFund({ index: best, name })?.ticker ?? null], tx);
  });
}
