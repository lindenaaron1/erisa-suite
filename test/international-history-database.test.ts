import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { readEnv } from '../src/config/settings.js';
import { loadIntlStyleHistory } from '../src/ingest/intl-style-history.js';
import { intlLongerTermPositions } from '../src/ingest/universe.js';
import { loadIntlStyleReadings } from '../src/scoring/style-data.js';
import type { JobContext } from '../src/jobs/types.js';
import type { DatasetZip } from '../src/ingest/sec-datasets.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

const tsv = (head: string[], rows: string[][]) => Buffer.from([head.join('\t'), ...rows.map((r) => r.join('\t'))].join('\n') + '\n');
const A = 'GB0000000001', B = 'JP0000000002', C = 'DE0000000003';
const zip = {
  async *stream(name: string) {
    if (name === 'FUND_REPORTED_HOLDING.tsv') yield tsv(['ACCESSION_NUMBER', 'HOLDING_ID', 'ASSET_CAT', 'ISSUER_TYPE', 'INVESTMENT_COUNTRY', 'CURRENCY_VALUE'], [
      ['TEST-R1', 'zh1', 'EC', 'CORP', 'GB', '600'], ['TEST-R1', 'zh2', 'EC', 'CORP', 'JP', '300'], ['TEST-R1', 'zh3', 'EC', 'CORP', 'DE', '100'],
      ['TEST-R3', 'zh4', 'EC', 'CORP', 'GB', '200'], ['TEST-R3', 'zh5', 'EC', 'CORP', 'JP', '100'], ['TEST-R4', 'zh6', 'EC', 'CORP', 'GB', '100'], ['TEST-R4', 'zh7', 'EC', 'CORP', 'DE', '300'],
      ['TEST-F1', 'zh8', 'EC', 'CORP', 'GB', '60'], ['TEST-F1', 'zh9', 'EC', 'CORP', 'JP', '50']]);
    else if (name === 'IDENTIFIERS.tsv') yield tsv(['HOLDING_ID', 'IDENTIFIER_ISIN'], [['zh1', A], ['zh2', B], ['zh3', C], ['zh4', A], ['zh5', B], ['zh6', A], ['zh7', C], ['zh8', A], ['zh9', B]]);
    else throw new Error(`no ${name}`);
  },
};
const DS: DatasetZip = { url: 'https://www.sec.gov/files/zz_made_up_nport.zip', label: '2099q3_nport', year: 2099, month: 9 };

describe.skipIf(!client)('the international history, its positions and the loader (database)', () => {
  const db = () => client as unknown as pg.PoolClient;
  const settings = defaultSettings();
  const ctx = () => ({ db: db(), settings: { ...settings, peers: { ...settings.peers, intlReferenceFunds: { standard: ['ZZSTD'], small: ['ZZSML'], value: ['ZZVAL'], growth: ['ZZGRO'] } } }, log: () => undefined } as unknown as JobContext);
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });

  it('the history table and fund_profile\'s four columns', async () => {
    const cols = async (t: string) => new Map((await db().query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t])).rows.map((r) => [r.column_name, r.data_type]));
    const h = await cols('fund_intl_style_history');
    for (const c of ['series_id', 'as_of', 'accession', 'dataset', 'filing_date', 'size_percentile', 'size_coverage_pct', 'style_tilt', 'style_coverage_pct', 'foreign_equity_value', 'computed_at']) expect(h.has(c)).toBe(true);
    const a = await cols('peer_assignments');
    expect(a.get('intl_reports_3y')).toBe('integer');
    expect(a.get('intl_style_reports_3y')).toBe('integer');
    const p = await cols('fund_profile');
    expect(p.get('intl_size_percentile_3y')).toBe('numeric');
    expect(p.get('intl_style_tilt_3y')).toBe('numeric');
    expect(p.get('intl_reports_3y')).toBe('integer');
    expect(p.get('intl_style_reports_3y')).toBe('integer');
  });

  it('the job writes one row per fund and report for a data set, and a second write replaces them', async () => {
    for (const [sid, t] of [['S_TEST_STD', 'ZZSTD'], ['S_TEST_SML', 'ZZSML'], ['S_TEST_VAL', 'ZZVAL'], ['S_TEST_GRO', 'ZZGRO']]) {
      await db().query(`INSERT INTO funds (series_id, name, is_etf) VALUES ($1, 'Example fund (made up)', true)`, [sid]);
      await db().query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, $2, $3)`, [`C_${sid}`, sid, t]);
    }
    for (const [acc, sid] of [['TEST-R1', 'S_TEST_STD'], ['TEST-R2', 'S_TEST_SML'], ['TEST-R3', 'S_TEST_VAL'], ['TEST-R4', 'S_TEST_GRO'], ['TEST-F1', 'S_TEST_F']])
      await db().query(`INSERT INTO nport_filings (accession, series_id, report_date, filing_date, dataset) VALUES ($1, $2, '2099-07-31', '2099-09-25', $3)`, [acc, sid, DS.label]);
    const c1 = await loadIntlStyleHistory(ctx(), zip, DS);
    expect(c1.reports).toBe(4);
    const rows = async () => (await db().query(`SELECT series_id, as_of::text AS as_of, accession, dataset, size_percentile::float AS size, size_coverage_pct::float AS sc, style_tilt::float AS tilt, style_coverage_pct::float AS tc, foreign_equity_value::float AS v FROM fund_intl_style_history WHERE series_id LIKE 'S_TEST_%' ORDER BY series_id`)).rows;
    const first = await rows();
    expect(first.map((r) => r.series_id)).toEqual(['S_TEST_F', 'S_TEST_GRO', 'S_TEST_STD', 'S_TEST_VAL']);
    const f = first[0]!;
    expect(f).toMatchObject({ as_of: '2099-07-31', accession: 'TEST-F1', dataset: '2099q3_nport', v: 110 });
    expect(f.size).toBeCloseTo(25.5, 6);
    expect(f.sc).toBeCloseTo(100, 6);
    expect(f.tilt).toBeCloseTo((60 * (-5 / 11) + 50 * -1) / 110, 6);
    await loadIntlStyleHistory(ctx(), zip, DS);
    expect(await rows()).toHaveLength(4);
    await db().query(`UPDATE fund_intl_style_history SET filing_date = '2099-12-31', size_percentile = 1 WHERE series_id = 'S_TEST_F'`);
    await loadIntlStyleHistory(ctx(), zip, DS);
    expect((await rows()).find((r) => r.series_id === 'S_TEST_F')!.size).toBe(1);
    await db().query(`UPDATE fund_intl_style_history SET filing_date = '2099-01-01' WHERE series_id = 'S_TEST_F'`);
    await loadIntlStyleHistory(ctx(), zip, DS);
    expect((await rows()).find((r) => r.series_id === 'S_TEST_F')!.size).toBeCloseTo(25.5, 6);
  });

  it('the profile build\'s step writes the three-year position of each fund the profile reads, from the history and its latest reading', async () => {
    await db().query(`INSERT INTO fund_profile (series_id, as_of, intl_size_percentile, intl_size_coverage_pct, intl_style_tilt, intl_style_coverage_pct) VALUES ('S_TEST_P1', '2099-06-30', 58, 88, 0.15, 82), ('S_TEST_P2', '2099-06-30', 30, 90, 0, 90)`);
    for (const [d, s] of [['2097-12-31', 52], ['2098-06-30', 55], ['2098-12-31', 60], ['2099-03-31', 62], ['2099-06-30', 10], ['2099-09-30', 99]] as const)
      await db().query(`INSERT INTO fund_intl_style_history (series_id, as_of, size_percentile, size_coverage_pct, style_tilt, style_coverage_pct) VALUES ('S_TEST_P1', $1, $2, 90, 0.1, 90)`, [d, s]);
    await intlLongerTermPositions(ctx());
    const r = (await db().query(`SELECT series_id, intl_size_percentile_3y::float AS s, intl_style_tilt_3y::float AS t, intl_reports_3y AS n, intl_style_reports_3y AS m FROM fund_profile WHERE series_id LIKE 'S_TEST_P%' ORDER BY series_id`)).rows;
    expect(r).toEqual([{ series_id: 'S_TEST_P1', s: 58, t: 0.1, n: 5, m: 5 }, { series_id: 'S_TEST_P2', s: null, t: null, n: null, m: null }]);
  });

  it('the loader carries the position and how the run in effect placed the fund, only where each is on file', async () => {
    await db().query(`INSERT INTO funds (series_id, name, peer_group_code) VALUES ('S_TEST_P1', 'Example fund (made up)', 'INTL_LARGE_BLEND'), ('S_TEST_P2', 'Example fund (made up)', 'INTL_LARGE_BLEND')`);
    const run = Number((await db().query(`INSERT INTO peer_runs (as_of, finished_at, settings) VALUES ('2099-07-31', now(), '{"intlLongerTermPlacement": true}'::jsonb) RETURNING id`)).rows[0].id);
    await db().query(`INSERT INTO peer_assignments (run_id, series_id, as_of, group_code, original_code, rule, reason, is_override, intl_reports_3y, intl_style_reports_3y) VALUES ($1, 'S_TEST_P1', '2099-07-31', 'INTL_LARGE_BLEND', 'INTL_LARGE_BLEND', 'holdings', 'made up', false, 7, 6), ($1, 'S_TEST_P2', '2099-07-31', 'INTL_LARGE_GROWTH', 'INTL_LARGE_GROWTH', 'holdings', 'made up', false, 7, 6)`, [run]);
    await db().query('UPDATE peer_runs SET finished_at = now() WHERE id = $1', [run]);
    const m = await loadIntlStyleReadings(db());
    const p1 = m.get('S_TEST_P1')!;
    expect(p1.reports_3y).toBe(5);
    expect(p1.style_reports_3y).toBe(5);
    expect(p1.size_3y).toBe(58);
    expect(p1.tilt_3y).toBeCloseTo(0.1, 6);
    expect([p1.placed_reports_3y, p1.placed_style_reports_3y]).toEqual([7, 6]);
    expect([p1.run_placement_on, p1.placed_by_hand]).toEqual([true, false]);
    const p2 = m.get('S_TEST_P2')!;
    for (const k of ['reports_3y', 'style_reports_3y', 'size_3y', 'tilt_3y', 'placed_reports_3y', 'placed_style_reports_3y']) expect(k in p2).toBe(false);
    expect([p2.run_placement_on, p2.placed_by_hand]).toEqual([true, true]);
    await db().query(`UPDATE funds SET peer_rule = 'override' WHERE series_id = 'S_TEST_P1'`);
    expect((await loadIntlStyleReadings(db())).get('S_TEST_P1')!.placed_by_hand).toBe(true);
  });
});
