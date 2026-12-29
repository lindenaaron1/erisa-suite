// Which recordkeepers offer a fund on their platform, typed in by the person.
import { Refusal } from '../../config/refusal.js';
import { query, withTransaction } from '../../db/pool.js';
import { b, p, type RouteDeps } from '../deps.js';

interface Entry { platform: string; available: boolean | null; class_id: string | null; note: string | null }

const words = (v: unknown, most: number): string | null => (typeof v === 'string' ? v.trim().slice(0, most) || null : null);

/** Pure: the entries of a request, or a refusal in plain words. `classes`: the share classes of the fund. */
export function platformEntries(given: unknown, classes: readonly string[]): Entry[] {
  if (!Array.isArray(given) || given.length > 100) throw new Refusal('Send the list of recordkeepers, at most 100.');
  const seen = new Set<string>();
  return given.map((raw) => {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const platform = words(o.platform, 1_000);
    if (!platform) throw new Refusal('Enter the name of the recordkeeper.');
    if (platform.length > 120) throw new Refusal('The name of the recordkeeper is too long: at most 120 letters.');
    if (seen.has(platform.toLowerCase())) throw new Refusal(`${platform} is already in the list.`);
    seen.add(platform.toLowerCase());
    const available = o.available ?? null;
    if (available !== null && typeof available !== 'boolean') throw new Refusal('Say yes, no or not checked yet.');
    const classId = words(o.class_id, 40);
    if (classId && !classes.includes(classId)) throw new Refusal('This share class does not belong to the fund.');
    return { platform, available, class_id: classId, note: words(o.note, 2_000) };
  });
}

export function registerPlatformRoutes({ app, db }: RouteDeps): void {
  async function fundOf(classId: string): Promise<{ seriesId: string; classes: string[] }> {
    const rows = await query<{ series_id: string; class_id: string }>('SELECT series_id, class_id FROM share_classes WHERE series_id = (SELECT series_id FROM share_classes WHERE class_id = $1)', [classId], db);
    if (!rows[0]) throw new Refusal('This fund was not found.', 404);
    return { seriesId: rows[0].series_id, classes: rows.map((r) => r.class_id) };
  }
  const listOf = async (seriesId: string) => ({ series_id: seriesId, platforms: await query('SELECT platform, available, class_id, note, updated_at::text FROM platform_availability WHERE series_id = $1 ORDER BY lower(platform)', [seriesId], db) });

  app.get('/api/platforms', async () => (await query<{ platform: string }>('SELECT DISTINCT platform FROM platform_availability ORDER BY platform', [], db)).map((r) => r.platform));
  app.get('/api/funds/:classId/platforms', async (req) => listOf((await fundOf(p(req).classId!)).seriesId));
  app.put('/api/funds/:classId/platforms', async (req) => {
    const { seriesId, classes } = await fundOf(p(req).classId!);
    const old = await query<{ class_id: string | null }>('SELECT class_id FROM platform_availability WHERE series_id = $1', [seriesId], db);
    // a class typed in earlier may stay after the filings stopped naming it
    const entries = platformEntries(b<{ platforms?: unknown }>(req).platforms, [...classes, ...old.flatMap((o) => o.class_id ?? [])]);
    await withTransaction(async (tx) => {
      await tx.query('DELETE FROM platform_availability WHERE series_id = $1', [seriesId]);
      for (const e of entries) await tx.query('INSERT INTO platform_availability (series_id, platform, available, class_id, note) VALUES ($1, $2, $3, $4, $5)', [seriesId, e.platform, e.available, e.class_id, e.note]);
    });
    return listOf(seriesId);
  });
}
