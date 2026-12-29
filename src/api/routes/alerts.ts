import { Refusal } from '../../config/refusal.js';
import { query, type Queryable } from '../../db/pool.js';
import { b, idOf, p, q, type RouteDeps } from '../deps.js';
import { OUTCOMES } from '../../alerts/outcomes.js';
import { priceNote } from '../../alerts/price-note.js';
import { readTiingoKey } from '../../setup/secrets.js';
import { listLimit, writtenNote } from '../limits.js';

const COLUMNS = 'id, alert_date::text AS alert_date, kind, severity, class_id, series_id, ticker, fund_name, title, detail, likely_event, evidence, status, outcome, note, closed_at, created_at';

export async function openAlerts(db: Queryable, first: number): Promise<{ count: number; first: unknown[] }> {
  const [n, rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM alerts WHERE status = 'open'`, [], db),
    query(`SELECT ${COLUMNS} FROM alerts WHERE status = 'open' ORDER BY (severity = 'urgent') DESC, alert_date DESC, id DESC LIMIT $1`, [first], db),
  ]);
  return { count: n[0]!.n, first: rows };
}

export function registerAlertRoutes({ app, db, env, load }: RouteDeps): void {
  app.get('/api/alerts/prices', async () => ({ note: readTiingoKey(env.dataFolder) !== null && (await load.done()) ? await priceNote(db) : null }));

  app.get('/api/alerts', (req) => query(`SELECT ${COLUMNS} FROM alerts WHERE ($1 = '' OR status = $1) ORDER BY (status = 'open' AND severity = 'urgent') DESC, alert_date DESC, id DESC LIMIT $2`, [q(req).status ?? 'open', listLimit(q(req).limit, 200, 1000)], db));

  app.post('/api/alerts/:id/close', async (req) => {
    const o = b<{ outcome?: unknown; note?: unknown }>(req);
    if (typeof o.outcome !== 'string' || !(OUTCOMES as readonly string[]).includes(o.outcome)) throw new Refusal('Choose what you did about it.');
    const note = writtenNote(o.note, 5);
    const id = idOf(p(req).id);
    const closed = await query(`UPDATE alerts SET status = 'closed', closed_at = now(), outcome = $2, note = $3 WHERE id = $1 AND status = 'open' RETURNING id`, [id, o.outcome, note], db);
    if (closed.length) return { ok: true };
    if ((await query('SELECT 1 FROM alerts WHERE id = $1', [id], db)).length) throw new Refusal('This alert is closed already. Its note stays as it was written.', 409);
    throw new Refusal('This alert was not found.', 404);
  });
}
