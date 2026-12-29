import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv } from '../src/config/settings.js';
import { storeDerivExposure } from '../src/ingest/deriv-exposure.js';
import { storeStrategyTexts } from '../src/ingest/riskreturn.js';
import { factsOfRow, loadFundRows } from '../src/ingest/universe.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the loaders\' statements on a real database', () => {
  const db = () => client as unknown as pg.PoolClient;
  const logs: string[] = [];
  const ctx = () => ({ db: db(), settings: defaultSettings(), log: (m: string) => logs.push(m) }) as unknown as JobContext;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });


  it('one filing per fund at its latest date (the amendment, whose net assets are on file), never both; zeros for a fund with none', async () => {
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_TEST_LEV', 'Acme 2X Fund (made up)', 'active'), ('S_TEST_PLAIN', 'Acme Stock Fund (made up)', 'active')`);
    await db().query(`INSERT INTO share_classes (class_id, series_id) VALUES ('C_TEST_LEV', 'S_TEST_LEV'), ('C_TEST_PLAIN', 'S_TEST_PLAIN')`);
    await db().query(`INSERT INTO nport_filings (accession, series_id, report_date, filing_date, dataset) VALUES
      ('A_TEST_ORIG', 'S_TEST_LEV', '2026-06-30', '2026-07-01', 'zz'), ('A_TEST_AMND', 'S_TEST_LEV', '2026-06-30', '2026-07-15', 'zz'),
      ('A_TEST_OLD', 'S_TEST_LEV', '2026-03-31', '2026-04-20', 'zz'), ('A_TEST_PLAIN', 'S_TEST_PLAIN', '2026-06-30', '2026-07-10', 'zz')`);
    await db().query(`INSERT INTO series_net_assets (series_id, as_of, net_assets, accession) VALUES ('S_TEST_LEV', '2026-06-30', 1000000, 'A_TEST_AMND'), ('S_TEST_PLAIN', '2026-06-30', 5000000, 'A_TEST_PLAIN')`);
    for (const acc of ['A_TEST_ORIG', 'A_TEST_AMND']) {
      await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, asset_cat, value_usd, pct_value, payoff_profile, deriv_notional_usd) VALUES
        ($1, 'S_TEST_LEV', '2026-06-30', $1 || '_F', 'DE', 5000, 0.5, 'Long', 2000000),
        ($1, 'S_TEST_LEV', '2026-06-30', $1 || '_S', 'EC', -100000, -10, 'Short', NULL),
        ($1, 'S_TEST_LEV', '2026-06-30', $1 || '_E', 'EC', 900000, 90, 'Long', NULL)`, [acc]);
    }
    await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, asset_cat, value_usd, pct_value, payoff_profile, deriv_notional_usd) VALUES ('A_TEST_OLD', 'S_TEST_LEV', '2026-03-31', 'H_OLD', 'DE', 1, 1, 'Long', 9000000)`);
    await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, asset_cat, value_usd, pct_value, payoff_profile) VALUES ('A_TEST_PLAIN', 'S_TEST_PLAIN', '2026-06-30', 'H_P', 'EC', 5000000, 100, 'Long')`);
    await db().query(`INSERT INTO fund_profile (series_id, as_of, long_value) VALUES ('S_TEST_LEV', '2026-06-30', 900000), ('S_TEST_PLAIN', '2026-06-30', 5000000)`);
    await storeDerivExposure(ctx());
    const r = new Map((await db().query(`SELECT series_id, deriv_exposure FROM fund_profile WHERE series_id LIKE 'S_TEST_%'`)).rows.map((x) => [x.series_id, x.deriv_exposure]));
    expect(r.get('S_TEST_LEV')).toMatchObject({ eqNet: 200, eqGross: 200, shortEq: 10, rows: 1, unreadEq: 0 });
    expect(r.get('S_TEST_PLAIN')).toEqual({ eqNet: 0, eqGross: 0, commNet: 0, commGross: 0, rateNet: 0, creditNet: 0, fxGross: 0, shortEq: 0, shortDebt: 0, rows: 0, unreadEq: 0 });
    expect(logs.join('\n')).toMatch(/seconds/);
  });

  it('the newest filing\'s text kept, an older one never replacing it, a series not on file left out', async () => {
    const t = (adsh: string, filed: string, text: string, series = 'S_TEST_LEV') => ({ series_id: series, adsh, filed, text });
    expect(await storeStrategyTexts(ctx(), [t('A_B2_OLD', '2025-03-01', 'Older text.')])).toBe(1);
    await storeStrategyTexts(ctx(), [t('A_B2_NEW', '2026-03-01', 'Invests in equity and fixed income ETFs.'), t('A_B2_X', '2026-03-01', 'Nobody.', 'S_TEST_NOT_ON_FILE')]);
    await storeStrategyTexts(ctx(), [t('A_B2_OLDER', '2024-03-01', 'Oldest text.')]);
    const rows = (await db().query(`SELECT series_id, adsh, filed::text AS filed, text FROM fund_strategy_text WHERE series_id LIKE 'S_TEST_%'`)).rows;
    expect(rows).toEqual([{ series_id: 'S_TEST_LEV', adsh: 'A_B2_NEW', filed: '2026-03-01', text: 'Invests in equity and fixed income ETFs.' }]);
  });

  it('loadFundRows: one row per fund, the exposure always, the text only when asked for', async () => {
    const ids = ['S_TEST_LEV', 'S_TEST_PLAIN'];
    const withText = await loadFundRows(db(), ids, { strategyText: true });
    expect(withText.map((x) => x.series_id).sort()).toEqual(ids);
    const lev = factsOfRow(withText.find((x) => x.series_id === 'S_TEST_LEV')!);
    expect(lev.derivExposure).toMatchObject({ eqNet: 200 });
    expect(lev.strategyText).toBe('Invests in equity and fixed income ETFs.');
    expect(factsOfRow(withText.find((x) => x.series_id === 'S_TEST_PLAIN')!).strategyText).toBeNull();
    const without = await loadFundRows(db(), ids);
    expect(without).toHaveLength(2);
    expect(factsOfRow(without.find((x) => x.series_id === 'S_TEST_LEV')!).strategyText).toBeNull();
  });



});
