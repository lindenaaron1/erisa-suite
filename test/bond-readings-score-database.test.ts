import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv, type Settings } from '../src/config/settings.js';
import { loadTrackedIndexes } from '../src/scoring/style-data.js';
import { scoreMonth } from '../src/scoring/score-job.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the bond readings, the tracked indexes and the score run (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  const fund = async (sid: string, code: string, o: { name?: string; isIndex?: boolean; tracked?: string | null; narrow?: string | null; broad?: string | null } = {}) =>
    db().query(`INSERT INTO funds (series_id, name, peer_group_code, is_index, index_tracked, narrow_index, broad_index) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (series_id) DO UPDATE SET peer_group_code = EXCLUDED.peer_group_code, name = EXCLUDED.name, is_index = EXCLUDED.is_index, index_tracked = EXCLUDED.index_tracked, narrow_index = EXCLUDED.narrow_index, broad_index = EXCLUDED.broad_index`,
      [sid, o.name ?? 'Example fund (made up)', code, o.isIndex ?? false, o.tracked ?? null, o.narrow ?? null, o.broad ?? null]);




  it('the tracked index through the score run: the U.S. setting off and on, and under the international switch', async () => {
    const ASOF = '2026-10-01';
    await db().query(`UPDATE funds SET peer_group_code = NULL WHERE peer_group_code IN ('US_LARGE_VALUE', 'INTL_LARGE_VALUE')`);
    for (const code of ['US_LARGE_VALUE', 'INTL_LARGE_VALUE'])
      await db().query(`INSERT INTO peer_groups (code, name, asset_class, active) VALUES ($1, $1, 'equity', true) ON CONFLICT (code) DO UPDATE SET active = true`, [code]);
    await fund('S_2B_USX', 'US_LARGE_VALUE', { name: 'Test Large Cap Index Fund (made up)', isIndex: true, tracked: 'Russell 1000 Value Index' });
    await db().query(`INSERT INTO fund_style_history (series_id, as_of, size_percentile, style_score, cap_coverage_pct, equity_value) VALUES ('S_2B_USX', '2026-06-30', 30, -0.02, 90, 1000000)`);
    for (const [sid, tracked] of [['S_2B_IX', 'MSCI EAFE Value Index'], ['S_2B_IN', null]] as const) {
      await fund(sid, 'INTL_LARGE_VALUE', { name: 'Test International Index Fund (made up)', isIndex: tracked !== null, tracked });
      await db().query(`INSERT INTO fund_profile (series_id, as_of, intl_size_percentile, intl_size_coverage_pct, intl_style_tilt, intl_style_coverage_pct) VALUES ($1, '2026-06-30', 30, 85, 0.05, 80)`, [sid]);
    }
    for (const [cls, sid] of [['C_2B_USX', 'S_2B_USX'], ['C_2B_IX', 'S_2B_IX'], ['C_2B_IN', 'S_2B_IN']]) {
      await db().query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio) VALUES ($1, $2, 0.005)`, [cls, sid]);
      await db().query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) SELECT $1, (DATE '2026-10-01' - make_interval(months => i))::date, 'nport', 0.01 + i / 10000.0 FROM generate_series(0, 39) AS i`, [cls]);
    }
    const ctx = (scoring: Partial<Settings['scoring']>): JobContext => {
      const settings = defaultSettings();
      return { db: db(), settings: { ...settings, scoring: { ...settings.scoring, ...scoring } as Settings['scoring'] }, log: () => undefined } as unknown as JobContext;
    };
    const run = async (c: JobContext) => ((await scoreMonth(c, ASOF, ['US_LARGE_VALUE', 'INTL_LARGE_VALUE'], false)).results ?? []);
    const style = (rs: Awaited<ReturnType<typeof run>>, id: string) => rs.find((x) => x.classId === id)!.criteria.find((k) => k.key === 'style')!;
    const off = await run(ctx({})); const usOn = await run(ctx({ styleNameReadsTrackedIndex: true })); const intlOn = await run(ctx({ internationalStyleScored: true }));
    expect(style(off, 'C_2B_USX')).toMatchObject({ points: 10, pass: false });
    expect(style(usOn, 'C_2B_USX')).toMatchObject({ points: 0, pass: true });
    expect(style(usOn, 'C_2B_USX').note).toContain('value by its own name or index');
    expect(style(usOn, 'C_2B_IX').note).toBe(style(off, 'C_2B_IX').note);
    expect(style(intlOn, 'C_2B_IX')).toMatchObject({ points: 0, pass: true });
    expect(style(intlOn, 'C_2B_IX').note).toContain('value by its own name or index');
    expect(style(intlOn, 'C_2B_IN')).toMatchObject({ points: 10, pass: false });
    expect(JSON.stringify(style(intlOn, 'C_2B_USX'))).toBe(JSON.stringify(style(off, 'C_2B_USX')));
  });

  it('the tracked indexes of index funds only', async () => {
    await fund('S_2B_IDXV', 'US_LARGE_VALUE', { isIndex: true, tracked: 'Russell 1000 Value Index' });
    await fund('S_2B_ACTV', 'US_LARGE_VALUE', { isIndex: false, tracked: 'Russell 1000 Value Index' });
    const t = await loadTrackedIndexes(db());
    expect(t.get('S_2B_IDXV')).toBe('Russell 1000 Value Index');
    expect(t.has('S_2B_ACTV')).toBe(false);
  });

});
