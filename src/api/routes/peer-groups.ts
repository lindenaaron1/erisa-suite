import { fundNameSql } from '../../funds/fund-name.js';
import { Refusal } from '../../config/refusal.js';
import { query } from '../../db/pool.js';
import { saveOverride } from '../../peers/in-effect.js';
import { b, p, type RouteDeps } from '../deps.js';
import { writtenNote } from '../limits.js';

export function registerPeerGroupRoutes({ app, db }: RouteDeps): void {
  app.get('/api/peer-groups', () => query(
    `SELECT g.code, g.name, g.asset_class, g.benchmark_code, MAX(bm.name) AS benchmark_name, MAX(bm.etf_ticker) AS benchmark_ticker, g.parent_code, COUNT(f.series_id)::int AS funds, COUNT(f.series_id) FILTER (WHERE f.history_months >= 36)::int AS with_history
     FROM peer_groups g LEFT JOIN benchmarks bm ON bm.code = g.benchmark_code LEFT JOIN funds f ON f.peer_group_code = g.code AND f.status = 'active' WHERE g.active AND EXISTS (SELECT 1 FROM peer_runs WHERE finished_at IS NOT NULL) GROUP BY g.code ORDER BY g.asset_class, g.code`, [], db));

  app.get('/api/peer-groups/coverage', async () => (await query('SELECT id, as_of::text, finished_at, summary FROM peer_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1', [], db))[0] ?? null);

  app.get('/api/peer-groups/:code/members', (req) => query(
    `SELECT f.series_id, ${fundNameSql({ sc: 'lc', id: 'f.series_id' })} AS name, f.peer_rule, f.peer_reason, f.history_months, f.is_index, f.is_manual, f.latest_net_assets, lc.class_id, lc.ticker, lc.net_expense_ratio
     FROM funds f LEFT JOIN share_classes lc ON lc.class_id = f.lowest_cost_class_id WHERE f.peer_group_code = $1 AND f.status = 'active' ORDER BY f.name LIMIT 3000`, [p(req).code], db));

  // the funds a person moved; the group a person gave a fund typed in by hand is kept in the same table and is not a move
  app.get('/api/peer-groups/overrides', () => query(
    `SELECT o.series_id, COALESCE(f.name, 'Unnamed fund (' || o.series_id || ')') AS name, o.group_code, g.name AS group_name, o.reason, o.active, o.created_at FROM peer_overrides o LEFT JOIN funds f ON f.series_id = o.series_id LEFT JOIN peer_groups g ON g.code = o.group_code WHERE o.active AND NOT COALESCE(f.is_manual, false) ORDER BY o.created_at DESC`, [], db));

  app.post('/api/peer-groups/overrides', async (req) => {
    const o = b<{ series_id?: unknown; group_code?: unknown; reason?: unknown }>(req);
    const reason = writtenNote(o.reason, 10, 'The reason');
    if (typeof o.series_id !== 'string' || !(await query('SELECT 1 FROM funds WHERE series_id = $1', [o.series_id], db)).length) throw new Refusal('This fund was not found.', 404);
    if (typeof o.group_code !== 'string') throw new Refusal('Choose a peer group.');
    const r = await saveOverride(db, { series_id: o.series_id, group_code: o.group_code, reason });
    if ('error' in r) throw new Refusal(r.error);
    return { ok: true };
  });
  // the fund goes back to its own group at the next run of the peer groups
  app.delete('/api/peer-groups/overrides/:seriesId', async (req) => {
    if ((await query('SELECT 1 FROM funds WHERE series_id = $1 AND is_manual', [p(req).seriesId], db)).length) throw new Refusal('A fund typed in by hand has only the peer group you gave it. Change the group in the fund\'s own form.');
    await query('UPDATE peer_overrides SET active = false WHERE series_id = $1', [p(req).seriesId], db);
    return { ok: true };
  });
}
