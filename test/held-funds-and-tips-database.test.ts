import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv } from '../src/config/settings.js';
import { buildFundProfiles } from '../src/ingest/universe.js';
import type { JobContext } from '../src/jobs/types.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('the funds a report holds, and inflation-protected Treasuries (database, the whole profile build)', () => {
  const db = () => client as unknown as pg.PoolClient;
  const AS_OF = '2026-09-30';
  type Holding = { name: string; title?: string; ticker?: string; lei?: string; country?: string; v?: number; asset?: string; cat?: string; cusip?: string };
  let hid = 0;
  const holds = async (series: string, list: Holding[]) => {
    for (const h of list) await db().query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, value_usd, asset_cat, issuer_cat, issuer_country, currency, issuer_name, issuer_title, ticker, issuer_lei, cusip, maturity_date, coupon_rate)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'USD', $9, $10, $11, $12, $13, $14, $15)`,
    [`A_${series}`, series, AS_OF, `H${++hid}`, h.v ?? 100, h.asset ?? 'EC', h.cat ?? 'CORP', h.country ?? 'US', h.name, h.title ?? h.name, h.ticker ?? null, h.lei ?? null, h.cusip ?? null, h.asset === 'DBT' ? '2034-09-30' : null, h.asset === 'DBT' ? 2 : null]);
  };
  const fund = (id: string, name: string, o: { ticker?: string; lei?: string; status?: string; classId?: string } = {}) => db().query(`INSERT INTO funds (series_id, name, lei, status) VALUES ($1, $2, $3, $4)`, [id, name, o.lei ?? null, o.status ?? 'active'])
    .then(() => (o.ticker ? db().query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, $2, $3)`, [o.classId ?? `C_${id}`, id, o.ticker]) : null));
  const under = async (series: string) => (await db().query(`SELECT h.issuer_title AS title, hf.under_series_id AS under, hf.matched_by AS how FROM holdings h LEFT JOIN holding_funds hf ON hf.holding_id = h.id WHERE h.series_id = $1 ORDER BY h.id`, [series])).rows.map((r) => [r.title, r.how, r.under]);
  const profile = async (series: string) => (await db().query(`SELECT equity_pct::float AS eq, bond_pct::float AS bd, tips_pct::float AS tips, full_mix FROM fund_profile WHERE series_id = $1`, [series])).rows[0];

  beforeAll(async () => {
    await db().query('BEGIN');
    const others = Number((await db().query(`SELECT COUNT(*) AS n FROM holdings`)).rows[0].n);
    expect(others, 'the whole profile build is checked only on a database holding no other holdings; this one holds some, so the test did not run its cases').toBe(0);
    await fund('S_T_BOND', 'Acme Star Core-Plus Aggregate Bond Fund', { lei: '5493000ACMEBOND00001' });
    await fund('S_T_ETF', 'Acme Rated High Yield Corporate Bond ETF', { ticker: 'ZZHY' });
    await fund('S_T_LEI', 'Acme Total Bond Market Index Portfolio', { lei: '5493000ACMETBMI00001' });
    await fund('S_T_CLASS', 'Acme Core Fixed Income Fund');
    await fund('S_T_OLD', 'Bygone Bond ETF', { ticker: 'ZZOLD', status: 'inactive', classId: 'C_1' });
    await fund('S_T_NEW', 'Acme Successor Bond ETF', { ticker: 'ZZOLD', classId: 'C_2' });
    for (const id of ['S_T_BOND', 'S_T_ETF', 'S_T_LEI', 'S_T_CLASS', 'S_T_NEW']) await holds(id, [{ name: 'Made-up Borrower', asset: 'DBT' }]);
    await holds('S_T_OLD', [{ name: 'Made-up Borrower', asset: 'DBT' }]);
    await holds('S_T_LINKED', [
      { name: 'Acme Star Core-Plus Aggregate', title: 'ACME-CORE+-INS' },
      { name: 'ACME-RATED USD HY CB', title: 'ACME HIGH YIELD ETF CL USD INC 0.00000000', ticker: 'ZZHY' },
      { name: 'Acme VIF Total Bond Market Index Portfolio', title: 'AVIF-TTL BND MRK', lei: '5493000ACMETBMI00001' },
      { name: 'N/A', title: 'ACME CORE FIXED INCOME-Y MUTUAL FUND' },
      { name: 'Successor', title: 'SUCCESSOR ETF', ticker: 'ZZOLD' },
    ]);
    await holds('S_T_UNREAD', [
      { name: 'ZETA OPPORTUNISTIC BOND FUND', title: 'ZETA OPPORTUNISTIC BOND FUND SECURITY FOR FOF PRICING' },
      { name: 'Zeta Physical', title: 'ZETA GOLD TRUST MUTUAL FUND' },
      { name: 'ZETA EQUITY INDEX FUND' },
      { name: 'Zeta Building Fund Inc' }, { name: 'Zeta Building Fund', country: 'JP' }, { name: 'Zeta Portfolio Services' }, { name: 'Zeta Bond Holdings Inc' },
      { name: 'Zeta Treasury Lending Fund', ticker: 'ZZBDC' }, { name: 'Zeta Machines' },
    ]);
    const tips = (cusip: string, name: string, title: string): Holding => ({ asset: 'DBT', cat: 'UST', cusip, name, title });
    await holds('S_T_TIPS1', [tips('91282CZZ1', 'United States Treasury Inflation Indexed Bonds', 'US TREASURY')]);
    await holds('S_T_TIPS2', [tips('91282CZZ1', 'US Treasury', 'TIPS 0.125 01/15/34'), tips('91282CZZ2', 'US Treasury', 'TIPS 1 01/15/35')]);
    await holds('S_T_TIPS3', [tips('91282CZZ1', 'Treasury, United States Department of', 'Government bond'), tips('91282CZZ2', 'Treasury, United States Department of', 'Government bond'), tips('91282CZZ3', 'US Treasury', 'TII 0.125 01/15/30'), tips('91282CZZ4', 'US Treasury', 'TSY INFL IX N/B')]);
    // two funds whose earlier reports count everything as stocks: one held other funds, the other stocks
    await fund('S_T_FOF', 'Acme Path Fund'); await fund('S_T_OWN', 'Acme Own Stocks Fund');
    await holds('S_T_FOF', [{ name: 'N/A', title: 'ACME CORE FIXED INCOME-Y MUTUAL FUND', v: 60 }, { name: 'Zeta Machines', v: 40 }]);
    await holds('S_T_OWN', [{ name: 'Zeta Machines', v: 100 }]);
    await db().query(`INSERT INTO funds (series_id, name, status, peer_group_code) SELECT 'S_T_US' || i, 'Made-up stock fund ' || i, 'active', 'US_LARGE_BLEND' FROM generate_series(1, 300) i`);
    await db().query(`INSERT INTO fund_style_history (series_id, as_of, size_percentile, style_score, cap_coverage_pct, long_value, equity_pct, bond_pct, cash_pct, fund_pct, foreign_pct)
      SELECT s.id, q.d, 40, 0, 90, 100, 95, 0, 5, 0, 0 FROM (SELECT 'S_T_US' || i AS id FROM generate_series(1, 300) i UNION ALL VALUES ('S_T_FOF'), ('S_T_OWN')) s,
        (VALUES ('2025-09-30'::date), ('2025-12-31'), ('2026-03-31'), ('2026-06-30'), ('2026-09-30')) AS q(d)`);
    await buildFundProfiles({ db: db(), settings: defaultSettings(), log: () => undefined } as unknown as JobContext);
  });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  it('finds a held fund by a name cut off at 30 characters, by a ticker beside a shortened name, by its class title, by its LEI, and never takes a closed fund for the one that carries its ticker now', async () => {
    expect(await under('S_T_LINKED')).toEqual([
      ['ACME-CORE+-INS', 'name', 'S_T_BOND'],
      ['ACME HIGH YIELD ETF CL USD INC 0.00000000', 'ticker', 'S_T_ETF'],
      ['AVIF-TTL BND MRK', 'tag', null],
      ['ACME CORE FIXED INCOME-Y MUTUAL FUND', 'name', 'S_T_CLASS'],
      ['SUCCESSOR ETF', 'ticker', 'S_T_NEW'],
    ]);
    const p = await profile('S_T_LINKED');
    expect(p.eq).toBeCloseTo(0, 6);
    expect(p.full_mix.bondPct).toBeCloseTo(100, 6);
    expect(p.full_mix.leiPct).toBeCloseTo(20, 6);
  });

  it('leaves a fund it cannot find unread when its words say bonds or metals, and companies and stock funds as they are filed', async () => {
    expect((await under('S_T_UNREAD')).map((r) => r[1])).toEqual(['tag', 'tag', null, null, null, null, null, null, null]);
    const p = await profile('S_T_UNREAD');
    expect(p.eq).toBeCloseTo(700 / 9, 6);
    expect(p.bd).toBeCloseTo(0, 6);
  });

  it('gives a fund of funds no three-year average from reports that count the funds it held as stocks', async () => {
    const three = async (id: string) => (await db().query(`SELECT equity_share_3y::float AS eq, mix_reports_3y AS n FROM fund_profile WHERE series_id = $1`, [id])).rows[0];
    expect(await three('S_T_FOF')).toEqual({ eq: null, n: null });
    expect(await three('S_T_OWN')).toEqual({ eq: 95, n: 5 });
  });

  it('reads a Treasury as inflation-protected by its short names, and by its CUSIP where two other reports name it so', async () => {
    expect((await profile('S_T_TIPS1')).tips).toBeCloseTo(100, 6);
    expect((await profile('S_T_TIPS3')).tips).toBeCloseTo(75, 6);
  });
});
