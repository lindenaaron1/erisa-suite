import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv, type Settings } from '../src/config/settings.js';
import { loadIntlStyleReadings } from '../src/scoring/style-data.js';
import { scoreMonth } from '../src/scoring/score-job.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the international style readings and the score run (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  const fund = async (sid: string, code: string, profile: [string | null, number | null, number | null, number | null, number | null] | null) => {
    await db().query(`INSERT INTO funds (series_id, name, peer_group_code) VALUES ($1, 'Example fund (made up)', $2) ON CONFLICT (series_id) DO UPDATE SET peer_group_code = EXCLUDED.peer_group_code`, [sid, code]);
    if (profile) await db().query(`INSERT INTO fund_profile (series_id, as_of, intl_size_percentile, intl_size_coverage_pct, intl_style_tilt, intl_style_coverage_pct) VALUES ($1, $2, $3, $4, $5, $6)`, [sid, ...profile]);
  };

  it('reads the readings of the large-company international funds as numbers, and nothing for other groups', async () => {
    await fund('S_INTL_TEST_V', 'INTL_LARGE_VALUE', ['2026-06-30', 37.25, 85.5, -0.38, 80]);
    await fund('S_INTL_TEST_G', 'INTL_LARGE_GROWTH', ['2026-05-31', 40, 90, null, 10]);
    await fund('S_INTL_TEST_N', 'INTL_LARGE_BLEND', null);
    await fund('S_INTL_TEST_S', 'INTL_SMALL_MID_VALUE', ['2026-06-30', 92, 70, 0.1, 30]);
    await fund('S_INTL_TEST_U', 'US_LARGE_BLEND', ['2026-06-30', 20, 90, 0.5, 90]);
    const r = await loadIntlStyleReadings(db());
    expect(r.get('S_INTL_TEST_V')).toEqual({ as_of: '2026-06-30', size_percentile: 37.25, size_coverage_pct: 85.5, style_tilt: -0.38, style_coverage_pct: 80, merged_from: null });
    expect(r.get('S_INTL_TEST_G')).toEqual({ as_of: '2026-05-31', size_percentile: 40, size_coverage_pct: 90, style_tilt: null, style_coverage_pct: 10, merged_from: null });
    expect(r.has('S_INTL_TEST_N')).toBe(false);
    expect(r.has('S_INTL_TEST_S')).toBe(false);
    expect(r.has('S_INTL_TEST_U')).toBe(false);
  });

  it('names the own group of a fund the peer run in effect merged into a large-company group, and of no other', async () => {
    await fund('S_INTL_TEST_M', 'INTL_LARGE_BLEND', ['2026-06-30', 50, 85, 0, 80]);
    await fund('S_INTL_TEST_O', 'INTL_LARGE_BLEND', ['2026-06-30', 50, 85, 0, 80]);
    await fund('S_INTL_TEST_L', 'INTL_LARGE_GROWTH', ['2026-06-30', 50, 85, 0, 80]);
    const run = Number((await db().query(`INSERT INTO peer_runs (as_of, finished_at) VALUES ('2026-11-28', now()) RETURNING id`)).rows[0].id);
    for (const [sid, group, original, override] of [['S_INTL_TEST_M', 'INTL_LARGE_BLEND', 'INTL_REGION', false], ['S_INTL_TEST_O', 'INTL_LARGE_BLEND', 'INTL_LARGE_GROWTH', true], ['S_INTL_TEST_L', 'INTL_LARGE_BLEND', 'EMERGING', false], ['S_INTL_TEST_V', 'INTL_LARGE_VALUE', 'INTL_LARGE_VALUE', false]] as const)
      await db().query(`INSERT INTO peer_assignments (run_id, series_id, as_of, group_code, original_code, rule, reason, is_override) VALUES ($1, $2, '2026-11-28', $3, $4, 'holdings', 'made up', $5)`, [run, sid, group, original, override]);
    await db().query('UPDATE peer_runs SET finished_at = now() WHERE id = $1', [run]);
    const r = await loadIntlStyleReadings(db());
    expect(r.get('S_INTL_TEST_M')?.merged_from).toBe('INTL_REGION');
    expect(r.get('S_INTL_TEST_O')?.merged_from).toBeNull();
    expect(r.get('S_INTL_TEST_L')?.merged_from).toBeNull();
    expect(r.get('S_INTL_TEST_V')?.merged_from).toBeNull();
  });

  it('the score run, with the setting absent, off and on', async () => {
    const ASOF = '2026-10-01';
    await db().query(`UPDATE funds SET peer_group_code = NULL WHERE peer_group_code IN ('INTL_LARGE_VALUE', 'US_LARGE_BLEND')`);
    for (const [code, cls] of [['INTL_LARGE_VALUE', 'equity'], ['US_LARGE_BLEND', 'equity']])
      await db().query(`INSERT INTO peer_groups (code, name, asset_class, active) VALUES ($1, $1, $2, true) ON CONFLICT (code) DO UPDATE SET active = true`, [code, cls]);
    await fund('S_INTL_SM_I', 'INTL_LARGE_VALUE', ['2026-06-30', 30, 85, 0.3, 80]);
    await fund('S_INTL_SM_U', 'US_LARGE_BLEND', null);
    await db().query(`INSERT INTO fund_style_history (series_id, as_of, size_percentile, style_score, cap_coverage_pct, equity_value) VALUES ('S_INTL_SM_U', '2026-06-30', 30, 0.2, 90, 1000000)`);
    for (const [cls, sid] of [['C_SM_I', 'S_INTL_SM_I'], ['C_SM_U', 'S_INTL_SM_U']]) {
      await db().query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio) VALUES ($1, $2, 0.005)`, [cls, sid]);
      await db().query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) SELECT $1, (DATE '2026-10-01' - make_interval(months => i))::date, 'nport', 0.01 + i / 10000.0 FROM generate_series(0, 39) AS i`, [cls]);
    }
    const ctx = (scoring: Partial<Settings['scoring']>, drop = false): JobContext => {
      const settings = defaultSettings();
      const sc = { ...settings.scoring, ...scoring } as Record<string, unknown>;
      if (drop) delete sc.internationalStyleScored;
      return { db: db(), settings: { ...settings, scoring: sc as Settings['scoring'] }, log: () => undefined } as unknown as JobContext;
    };
    const run = async (c: JobContext) => ((await scoreMonth(c, ASOF, ['INTL_LARGE_VALUE', 'US_LARGE_BLEND'], false)).results ?? []).slice().sort((a, b) => (a.classId < b.classId ? -1 : 1));
    const absent = await run(ctx({}, true)); const off = await run(ctx({ internationalStyleScored: false })); const on = await run(ctx({ internationalStyleScored: true }));
    const style = (rs: typeof on, id: string) => rs.find((r) => r.classId === id)!.criteria.find((c) => c.key === 'style')!;
    expect(off.map((r) => r.classId)).toEqual(['C_SM_I', 'C_SM_U']);
    expect(off.every((r) => r.scored)).toBe(true);
    expect(JSON.stringify(absent)).toBe(JSON.stringify(off));
    expect(style(off, 'C_SM_I')).toMatchObject({ points: 0, pass: null, note: 'Style not measured for this group' });
    expect(style(off, 'C_SM_U')).toMatchObject({ points: 10, pass: false });
    expect(JSON.stringify(on.find((r) => r.classId === 'C_SM_U'))).toBe(JSON.stringify(off.find((r) => r.classId === 'C_SM_U')));
    expect(style(on, 'C_SM_I')).toMatchObject({ points: 10, pass: false });
    expect(style(on, 'C_SM_I').note).toMatch(/^Holdings for June 2026 read international large-company growth; the fund's peer group is international large-company value: size 30\.0 \(0 is the largest company; large companies run up to 70, on a scale made from the stocks of the index funds ACWX, SCZ and VSS\) and style tilt 0\.30/);
    expect(on.find((r) => r.classId === 'C_SM_I')!.points - off.find((r) => r.classId === 'C_SM_I')!.points).toBe(10);
  });
});
