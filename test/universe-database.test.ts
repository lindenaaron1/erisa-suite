import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { applyPeerRunIn } from '../src/peers/in-effect.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the peer run in the database', () => {
  const db = () => client as unknown as pg.PoolClient;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });


  it('putting a run in effect keeps an active override, even one set after the run was made', async () => {
    const run = (await db().query('SELECT MAX(id) AS id FROM peer_runs WHERE finished_at IS NOT NULL')).rows[0];
    if (!run?.id) return;
    const b = Number(run.id);
    const a = (await db().query(`SELECT a.series_id, a.group_code FROM peer_assignments a JOIN funds f ON f.series_id = a.series_id WHERE a.run_id = $1 AND a.group_code <> 'OTHER'
        AND NOT EXISTS (SELECT 1 FROM peer_overrides o WHERE o.series_id = a.series_id) LIMIT 1`, [b])).rows[0];
    if (!a) return;
    const other = a.group_code === 'US_LARGE_BLEND' ? 'US_LARGE_VALUE' : 'US_LARGE_BLEND';
    await db().query('UPDATE peer_runs SET finished_at = now() WHERE id = $1', [b]);
    await db().query(`INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ($1, $2, 'Test override, rolled back', true)`, [a.series_id, other]);
    const r = await applyPeerRunIn(db(), b);
    expect(r.overrides).toBeGreaterThanOrEqual(1);
    const f = (await db().query('SELECT peer_group_code, peer_rule, peer_reason FROM funds WHERE series_id = $1', [a.series_id])).rows[0];
    expect(f).toEqual({ peer_group_code: other, peer_rule: 'override', peer_reason: 'Override: Test override, rolled back' });
  }, 600_000);





});
