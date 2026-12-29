import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv } from '../src/config/settings.js';
import { buildFundProfiles, profileReadings, type ProfileReading } from '../src/ingest/universe.js';
import { resetSettingIn, saveSettingIn } from '../src/config/settings-store.js';
import type { JobContext } from '../src/jobs/types.js';

const connect = async (): Promise<pg.Client | null> => {
  try { const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 }); await c.connect(); return c; } catch { return null; }
};
const client = await connect();
afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the database cases', () => {
  const db = () => client as unknown as pg.PoolClient;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });


  it('a reading that fails and one that overruns leave the profile\'s own columns exactly as a build with no new reading, and the rest stored', async () => {
    const others = Number((await db().query(`SELECT COUNT(*) AS n FROM holdings WHERE series_id NOT LIKE 'S\\_TEST\\_%'`)).rows[0].n);
    expect(others, 'the whole profile build is checked only on a database holding no other holdings (the cloud\'s empty one); this one holds some, so the test did not run its cases').toBe(0);
    const AS_OF = '2026-09-30';
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_TEST_STOCK', 'Acme Stock Fund (made up)', 'active'), ('S_TEST_BOND', 'Acme Bond Fund (made up)', 'active'), ('S_TEST_FOF', 'Acme Fund of Funds (made up)', 'active') ON CONFLICT (series_id) DO NOTHING`);
    await db().query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C_TEST_BOND', 'S_TEST_BOND', 'ZZR1B') ON CONFLICT (class_id) DO NOTHING`);
    let n = 0;
    const h = async (series: string, cat: string, v: number, country: string, o: { maturity?: string; coupon?: number; couponType?: string; issuerCat?: string; ticker?: string; currency?: string } = {}) =>
      db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, asset_cat, issuer_cat, issuer_country, currency, maturity_date, coupon_rate, coupon_type, issuer_name, ticker)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`, [`A_${series}`, series, AS_OF, `H${++n}`, v, cat, o.issuerCat ?? 'CORP', country, o.currency ?? 'USD', o.maturity ?? null, o.coupon ?? null, o.couponType ?? null, `Made-up issuer ${n}`, o.ticker ?? null]);
    await h('S_TEST_STOCK', 'EC', 600, 'US'); await h('S_TEST_STOCK', 'EC', 300, 'GB', { currency: 'GBP' }); await h('S_TEST_STOCK', 'STIV', 100, 'US');
    await h('S_TEST_BOND', 'DBT', 500, 'US', { maturity: '2036-09-30', coupon: 5, couponType: 'Fixed' }); await h('S_TEST_BOND', 'DBT', 300, 'US', { maturity: '2031-09-30', coupon: 6, couponType: 'Floating' });
    await h('S_TEST_BOND', 'ABS-MBS', 200, 'US', { maturity: '2056-09-30', coupon: 4, couponType: 'Fixed' });
    await h('S_TEST_FOF', 'RF', 700, 'US', { issuerCat: 'RF', ticker: 'ZZR1B' }); await h('S_TEST_FOF', 'EC', 300, 'US');
    const logs: string[] = [];
    const ctx = { db: db(), settings: defaultSettings(), log: (m: string) => logs.push(m) } as unknown as JobContext;
    const NEW = ['duration_from_filing_years', 'floating_pct', 'foreign_pct_by_currency', 'rate_deriv_count', 'full_mix', 'option_reading', 'lending_collateral', 'us_index_equity_pct', 'us_index_emerging_pct', 'us_index_territory_pct', 'intl_size_percentile_3y', 'intl_style_tilt_3y', 'intl_reports_3y', 'intl_style_reports_3y'];
    const snapshot = async () => (await db().query(`SELECT series_id, (to_jsonb(fp) - $1::text[] - 'direct') AS own, (fp.direct - 'fgn_v_ccy') AS direct, to_jsonb(fp) AS whole FROM fund_profile fp WHERE series_id LIKE 'S\\_TEST\\_%' ORDER BY series_id`, [NEW])).rows;
    const limitBefore = (await db().query(`SHOW statement_timeout`)).rows[0].statement_timeout;

    await buildFundProfiles(ctx, { readings: () => [] });
    const own = await snapshot();
    expect(own.map((r) => r.series_id)).toEqual(['S_TEST_BOND', 'S_TEST_FOF', 'S_TEST_STOCK']);
    for (const r of own) for (const c of NEW) expect(r.whole[c], `${r.series_id} ${c}`).toBeNull();

    const failing: ProfileReading[] = [
      { name: 'a made-up reading that fails', run: async (c) => { await c.db.query(`UPDATE fund_profile SET sector_top = 'BROKEN', equity_pct = -1`); throw new Error('made-up failure'); } },
      { name: 'a made-up reading that overruns', limitMs: 200, run: async (c) => { await c.db.query('UPDATE fund_profile SET size_percentile = -1, bond_pct = -1'); await c.db.query('SELECT pg_sleep(2)'); } },
    ];
    await buildFundProfiles(ctx, { readings: (prev) => [...failing, ...profileReadings(prev)] });
    const broken = await snapshot();
    expect(broken.map((r) => [r.series_id, r.own, r.direct])).toEqual(own.map((r) => [r.series_id, r.own, r.direct]));
    expect(logs.filter((l) => /^WARNING: not stored by this profile build: a made-up reading that fails \(made-up failure\)/.test(l))).toHaveLength(1);
    expect(logs.filter((l) => /^WARNING: not stored by this profile build: a made-up reading that overruns \(canceling statement due to statement timeout\)/.test(l))).toHaveLength(1);
    expect(Number(broken.find((r) => r.series_id === 'S_TEST_BOND')!.whole.floating_pct)).toBeCloseTo(30, 6);
    expect((await db().query(`SHOW statement_timeout`)).rows[0].statement_timeout).toBe(limitBefore);

    await buildFundProfiles(ctx);
    const clean = await snapshot();
    expect(clean.map((r) => [r.series_id, r.whole])).toEqual(broken.map((r) => [r.series_id, r.whole]));

    const kept = `SELECT series_id, lending_collateral, duration_from_filing_years, floating_pct, foreign_pct_by_currency, rate_deriv_count, direct->'fgn_v_ccy' AS fgn_v_ccy FROM fund_profile WHERE series_id LIKE 'S\\_TEST\\_%' ORDER BY series_id`;
    const beforeKept = (await db().query(kept)).rows;
    expect(beforeKept.some((r) => r.lending_collateral !== null)).toBe(true);
    const s = defaultSettings();
    const on = { ...ctx, settings: { ...s, peers: { ...s.peers, lendingCollateralLeftOut: true, bondDurationFromFiling: true } } } as unknown as JobContext;
    let partial: string | null = null;
    await buildFundProfiles(on, {
      readings: (prev, o) => profileReadings(prev, o).map((r) => (/securities-lending|bond readings/.test(r.name) ? { ...r, run: async () => { throw new Error('made-up failure'); } } : r)),
      report: (r) => { partial = r.partial; },
    });
    expect((await db().query(kept)).rows).toEqual(beforeKept);
    expect(partial).toMatch(/^The profile build did not store the bond readings .*peers\.bondDurationFromFiling.*; and the securities-lending collateral .*peers\.lendingCollateralLeftOut/);

    const ccy = `SELECT (direct->>'fgn_v_ccy')::float AS c, ((direct->>'us_v')::numeric + (direct->>'fgn_v')::numeric)::float AS sb FROM fund_profile WHERE series_id = 'S_TEST_STOCK'`;
    const before3 = (await db().query(ccy)).rows[0];
    expect(before3.c).toBeGreaterThan(0);
    await h('S_TEST_STOCK', 'EC', before3.sb / 4, 'US');
    let partial3: string | null = null;
    await buildFundProfiles(on, {
      readings: (prev, o) => profileReadings(prev, o).map((r) => (/bond readings/.test(r.name) ? { ...r, run: async () => { throw new Error('made-up failure'); } } : r)),
      report: (r) => { partial3 = r.partial; },
    });
    const after3 = (await db().query(ccy)).rows[0];
    expect(after3.sb).toBeCloseTo(before3.sb * 1.25, 6);
    expect(after3.c / after3.sb).toBeCloseTo(before3.c / before3.sb, 9);
    expect(partial3).toMatch(/^The profile build did not store the bond readings /);
    expect(partial3).toContain('The profile build stored the securities-lending collateral empty for every fund: no fund\'s latest report carries the filings\' lending marks (0 of 3 funds). The rule that uses it (peers.lendingCollateralLeftOut) starts to count with this data: the lending marks');
  }, 60_000);

});

describe.skipIf(!client)('the settings lock and the migrations\' lock limit, on connections of their own', () => {
  it('saveSettingIn and resetSettingIn run on PostgreSQL, and a second save waits until the first one\'s transaction ends', async () => {
    const a = (await connect())!; const b = (await connect())!;
    try {
      await a.query('BEGIN'); await b.query('BEGIN');
      const s = await saveSettingIn(a as unknown as pg.PoolClient, 'peers.sectorMinPct', 71, 'made up, rolled back');
      expect(s.peers.sectorMinPct).toBe(71);
      expect((await a.query(`SELECT value FROM settings WHERE key = 'peers.sectorMinPct'`)).rows[0].value).toBe(71);
      let second = false;
      const p = saveSettingIn(b as unknown as pg.PoolClient, 'peers.sectorMinPct', 72, 'made up, rolled back').then(() => { second = true; });
      await new Promise((r) => setTimeout(r, 1000));
      expect(second, 'the second save went ahead while the first held the settings lock').toBe(false);
      const waiting = Number((await a.query(`SELECT COUNT(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`)).rows[0].n);
      expect(waiting).toBeGreaterThanOrEqual(1);
      await a.query('ROLLBACK');
      await p;
      expect(second).toBe(true);
      await resetSettingIn(b as unknown as pg.PoolClient, 'peers.sectorMinPct');
      expect(Number((await b.query(`SELECT COUNT(*) AS n FROM settings WHERE key = 'peers.sectorMinPct'`)).rows[0].n)).toBe(0);
      await b.query('ROLLBACK');
    } finally {
      await a.query('ROLLBACK').catch(() => undefined); await b.query('ROLLBACK').catch(() => undefined);
      await a.end(); await b.end();
    }
  }, 60_000);

});

