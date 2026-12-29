import { loadOverrides, loadSettings, resetSetting, saveSetting } from '../../config/settings-store.js';
import { defaultSettings, listSettingPaths } from '../../config/settings.js';
import { query } from '../../db/pool.js';
import { b, p, type RouteDeps } from '../deps.js';

/** Pure: a value deep inside an object by its dotted path. */
export function at(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);
}

export function registerSettingRoutes({ app, db }: RouteDeps): void {
  app.get('/api/settings', async () => {
    const [own, now, history] = [await loadOverrides(db), await loadSettings(db), await query('SELECT key, old_value, new_value, note, changed_at FROM settings_history ORDER BY changed_at DESC, id DESC LIMIT 100', [], db)];
    const dflt = defaultSettings();
    return { settings: listSettingPaths().map(({ path }) => ({ path, value: at(now, path) ?? null, default: at(dflt, path) ?? null, overridden: at(own, path) !== undefined })), history };
  });
  app.put('/api/settings/:key', async (req) => {
    const o = b<{ value?: unknown; note?: unknown }>(req);
    await saveSetting(p(req).key!, o.value, typeof o.note === 'string' ? o.note.trim().slice(0, 2000) || null : null);
    return { ok: true };
  });
  app.delete('/api/settings/:key', async (req) => { await resetSetting(p(req).key!); return { ok: true }; });
}
