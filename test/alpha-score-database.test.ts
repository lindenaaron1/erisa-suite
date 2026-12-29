import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv, type Settings } from '../src/config/settings.js';
import { scoreMonth } from '../src/scoring/score-job.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the score run with the alpha and tenure switches (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  const logs: string[] = [];
  const ctx = (scoring: Partial<Settings['scoring']> = {}): JobContext => {
    const s = defaultSettings();
    return { db: db(), settings: { ...s, scoring: { ...s.scoring, ...scoring } as Settings['scoring'] }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  };
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });
  const ASOF = '2026-10-01';
  const returns = (cid: string, f: (i: number) => number) => db().query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) SELECT $1, (DATE '2026-10-01' - make_interval(months => i))::date, 'nport', ($2::numeric[])[i + 1] FROM generate_series(0, 39) AS i`, [cid, Array.from({ length: 40 }, (_, i) => f(i))]);
  const fund = async (sid: string, group: string, k: number) => {
    await db().query(`INSERT INTO funds (series_id, name, status, peer_group_code, history_months) VALUES ($1, $2, 'active', $3, 60) ON CONFLICT (series_id) DO UPDATE SET peer_group_code = EXCLUDED.peer_group_code`, [sid, `Steps 6 and 7 test fund ${sid} (made up)`, group]);
    await db().query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio) VALUES ($1, $2, 0.009)`, [`C${sid.slice(1)}`, sid]);
    await returns(`C${sid.slice(1)}`, (i) => Math.sin(i * 0.7) * 0.08 + 0.004 * Math.cos(i + k) + 0.0003 * k);
  };

  it('a leveraged stock group\'s alpha against the S&P 500 stand-in off, MSCI ACWI on', async () => {
    await db().query(`INSERT INTO peer_groups (code, name, asset_class, active) VALUES ('ALT_LEVERAGED_EQUITY', 'Alternatives, leveraged stock funds', 'equity', true) ON CONFLICT (code) DO UPDATE SET active = true`);
    await db().query(`UPDATE funds SET peer_group_code = NULL WHERE peer_group_code = 'ALT_LEVERAGED_EQUITY'`);
    for (const [code, cid] of [['US_LARGE_BLEND', 'C_67_DB_IVV'], ['GLOBAL', 'C_67_DB_ACWI']] as const) {
      await db().query(`INSERT INTO funds (series_id, name, status) VALUES ($1, $2, 'active') ON CONFLICT DO NOTHING`, [`S${cid.slice(1)}`, `Stand-in ${code} (made up)`]);
      await db().query(`INSERT INTO share_classes (class_id, series_id) VALUES ($1, $2)`, [cid, `S${cid.slice(1)}`]);
      await db().query(`UPDATE benchmarks SET class_id = $2 WHERE code = $1`, [code, cid]);
    }
    await returns('C_67_DB_IVV', (i) => Math.sin(i * 0.7) * 0.04 + 0.006);
    await returns('C_67_DB_ACWI', (i) => Math.sin(i * 0.7 + 1.3) * 0.04 + 0.005);
    for (let k = 0; k < 5; k++) await fund(`S_67_DB_LEV${k}`, 'ALT_LEVERAGED_EQUITY', k);
    const alpha = async (scoring: Partial<Settings['scoring']>) => ((await scoreMonth(ctx(scoring), ASOF, ['ALT_LEVERAGED_EQUITY'], false)).results ?? []).map((r) => r.criteria.find((c) => c.key === 'alpha')!);
    const off = await alpha({});
    expect(off.length).toBe(5);
    for (const a of off) expect(a.note).toMatch(/measured against S&P 500, through IVV$/);
    const on = await alpha({ alphaPublishedBenchmarks: true });
    for (const a of on) expect(a.note).toMatch(/measured against MSCI ACWI, through ACWI$/);
    expect(on.map((a) => a.value)).not.toEqual(off.map((a) => a.value));
  });

});
