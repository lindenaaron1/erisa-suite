import { Refusal } from '../../config/refusal.js';
import { query } from '../../db/pool.js';
import { holdersOf } from '../../plans/fund-refs.js';
import { b, p, type RouteDeps } from '../deps.js';

export function registerMonitoringRoutes({ app, db }: RouteDeps): void {
  const classOf = async (classId: string) => {
    const c = (await query<{ series_id: string; is_manual: boolean }>('SELECT sc.series_id, f.is_manual FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.class_id = $1', [classId], db))[0];
    if (!c) throw new Refusal('This fund was not found.', 404);
    return c;
  };

  /** Whether a share class is watched daily, by what, and what came of it. */
  app.get('/api/funds/:classId/monitoring', async (req) => {
    const classId = p(req).classId!;
    const c = await classOf(classId);
    const [mon, siblings, watch, holders, screening, alerts] = await Promise.all([
      query<{ sources: string[] }>('SELECT sources FROM monitored_classes WHERE class_id = $1', [classId], db),
      query('SELECT class_id, ticker FROM monitored_classes WHERE series_id = $1 AND class_id <> $2 ORDER BY ticker', [c.series_id, classId], db),
      query('SELECT enabled, note FROM fund_watch WHERE class_id = $1', [classId], db),
      holdersOf(db, [c.series_id], [classId]),
      query(
        // a quarter that was screened again counts once, with its newest screen
        `SELECT * FROM (SELECT DISTINCT ON (r.quarter_end, r.plan_fund_id IS NOT NULL, r.list_id) r.quarter_end::text, r.passed, r.flags, r.tests, r.fund_type, r.run_id, CASE WHEN r.plan_fund_id IS NOT NULL THEN (SELECT name FROM plan) END AS plan_name, fl.name AS list_name, fl.id AS list_id
         FROM screening_results r LEFT JOIN fund_lists fl ON fl.id = r.list_id WHERE r.class_id = $1
           ORDER BY r.quarter_end DESC, r.plan_fund_id IS NOT NULL, r.list_id, r.run_id DESC) x ORDER BY quarter_end DESC, run_id DESC LIMIT 10`, [classId], db),
      query('SELECT id, alert_date::text, kind, severity, title, status FROM alerts WHERE class_id = $1 OR (series_id = $2 AND class_id IS NULL) ORDER BY alert_date DESC, id DESC LIMIT 10', [classId, c.series_id], db),
    ]);
    return { class_id: classId, series_id: c.series_id, is_manual: c.is_manual, monitored: mon.length > 0, sources: mon[0]?.sources ?? [], sibling_classes_monitored: siblings, watch: watch[0] ?? null, holders, screening, alerts };
  });

  app.put('/api/funds/:classId/watch', async (req) => {
    const classId = p(req).classId!;
    const { enabled } = b<{ enabled?: unknown }>(req);
    if (typeof enabled !== 'boolean') throw new Refusal('Say whether to watch this fund.');
    const c = await classOf(classId);
    await query('INSERT INTO fund_watch (class_id, series_id, enabled) VALUES ($1, $2, $3) ON CONFLICT (class_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()', [classId, c.series_id, enabled], db);
    return { ok: true, enabled };
  });
}
