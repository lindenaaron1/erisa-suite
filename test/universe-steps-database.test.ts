// Three steps of the universe job as the database carries them out: a young share class's history from its oldest
// sibling, tickers for holdings that came without one, and the size lines measured from the anchor index funds. All
// funds, figures and security numbers here are made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { defaultSettings } from '../src/config/settings.js';
import { extendYoungClasses, fillHoldingTickers } from '../src/ingest/universe.js';
import { latestSizeScale, measureSizeScale, withSizeScale } from '../src/scoring/size-scale.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

describe.skipIf(!hasDatabase())('steps of the universe job (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => {
    await query('TRUNCATE funds, share_classes, class_monthly_returns, return_source_choices, return_disagreements, holdings, cusip_ticker_map, fund_style_history, size_scales, peer_runs RESTART IDENTITY CASCADE');
  });

  const fund = (series: string, name: string) => query(`INSERT INTO funds (series_id, name) VALUES ($1, $2)`, [series, name]);
  const shareClass = (id: string, series: string, expenseRatio: number | null, more: { ticker?: string; lowest?: boolean } = {}) =>
    query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio, ticker, is_lowest_cost) VALUES ($1, $2, $3, $4, $5)`, [id, series, expenseRatio, more.ticker ?? null, more.lowest ?? false]);
  const ret = (id: string, month: string, source: string, value: number) =>
    query(`INSERT INTO class_monthly_returns (class_id, month, source, ret) VALUES ($1, $2::date, $3, $4)`, [id, month, source, value.toFixed(10)]);

  describe('a young share class takes the months before its own first return from the fund\'s oldest class', () => {
    const OLD = [['2024-01-01', 0.02], ['2024-02-01', -0.07], ['2024-03-01', 0.015], ['2024-04-01', 0.01], ['2024-05-01', -0.004], ['2024-06-01', 0.012]] as const;
    const extended = () => query<{ class_id: string; month: string; ret: string; extended_from: string }>(
      `SELECT class_id, month::text AS month, ret, extended_from FROM class_monthly_returns WHERE source = 'extended' ORDER BY class_id, month`);
    const world = async () => {
      await fund('S000000001', 'Acme Growth Fund');
      await shareClass('C000000011', 'S000000001', 0.0015, { lowest: true });
      for (const [m, r] of OLD) await ret('C000000011', m, 'nport', r);
      // February as filed is out of line; a corrected figure is on file beside it
      await ret('C000000011', '2024-02-01', 'corrected', 0.01);
      // the young class: its own returns from April, and an SEC zero in February, which is a missing month
      await shareClass('C000000012', 'S000000001', 0.0075);
      await ret('C000000012', '2024-02-01', 'nport', 0);
      for (const [m, r] of OLD.slice(3)) await ret('C000000012', m, 'nport', r - 0.0005);
      // a class with no return of its own
      await shareClass('C000000013', 'S000000001', 0.01);
    };

    it('less the difference in expenses, with the corrected figure where one is on file, and never a month the class has itself', async () => {
      await world();
      expect(await extendYoungClasses(worldContext())).toEqual({ classes: 1, months: 3 });
      const rows = await extended();
      expect(rows.map((r) => [r.class_id, r.month, r.extended_from])).toEqual([
        ['C000000012', '2024-01-01', 'C000000011'], ['C000000012', '2024-02-01', 'C000000011'], ['C000000012', '2024-03-01', 'C000000011'],
      ]);
      // the young class costs 0.60 points a year more: 0.05 points a month
      expect(Number(rows[0]!.ret)).toBeCloseTo(0.02 - 0.0005, 9);
      expect(Number(rows[1]!.ret)).toBeCloseTo(0.01 - 0.0005, 9);
      expect(Number(rows[2]!.ret)).toBeCloseTo(0.015 - 0.0005, 9);
    });

    it('records each class\'s first own month, the fund\'s oldest and lowest-cost class and the length of its history', async () => {
      await world();
      await extendYoungClasses(worldContext());
      expect(await query(`SELECT class_id, first_return_month::text AS m FROM share_classes ORDER BY class_id`)).toEqual([
        { class_id: 'C000000011', m: '2024-01-01' }, { class_id: 'C000000012', m: '2024-04-01' }, { class_id: 'C000000013', m: null },
      ]);
      expect(await query(`SELECT oldest_class_id, lowest_cost_class_id, history_months, first_nport_month::text AS first FROM funds`)).toEqual([
        { oldest_class_id: 'C000000011', lowest_cost_class_id: 'C000000011', history_months: 6, first: '2024-01-01' },
      ]);
    });

    it('doing it again gives the same months, and a month the class reports later is its own from then on', async () => {
      await world();
      await extendYoungClasses(worldContext());
      const first = await extended();
      expect(await extendYoungClasses(worldContext())).toEqual({ classes: 1, months: 3 });
      expect(await extended()).toEqual(first);
      await ret('C000000012', '2024-03-01', 'nport', 0.0146);
      expect(await extendYoungClasses(worldContext())).toEqual({ classes: 1, months: 2 });
      expect((await extended()).map((r) => r.month)).toEqual(['2024-01-01', '2024-02-01']);
    });

    it('of the oldest class\'s reported zeros only those that are returns are taken', async () => {
      await fund('S000000003', 'Acme Short Bond Fund');
      await shareClass('C000000031', 'S000000003', 0.002);
      // January, February 0.00%, March 0.00%, April to June; a third class made 2% in February, so that zero is no figure
      for (const [i, [m, r]] of OLD.entries()) await ret('C000000031', m, 'nport', i === 1 || i === 2 ? 0 : r);
      await shareClass('C000000032', 'S000000003', 0.002);
      await ret('C000000032', '2024-02-01', 'nport', 0.02);
      await ret('C000000032', '2024-06-01', 'nport', 0.012);
      await shareClass('C000000033', 'S000000003', 0.002);
      await ret('C000000033', '2024-05-01', 'nport', -0.004);
      await extendYoungClasses(worldContext());
      expect((await extended()).filter((r) => r.class_id === 'C000000033').map((r) => [r.month, Number(r.ret)])).toEqual([['2024-01-01', 0.02], ['2024-03-01', 0], ['2024-04-01', 0.01]]);
    });

    it('of several classes that begin in the same month it is the one with the longest record, not one that has closed', async () => {
      await fund('S000000004', 'Acme Income Fund');
      for (const id of ['C000000041', 'C000000042', 'C000000043']) await shareClass(id, 'S000000004', 0.002);
      // the first closed after two months, and the second has reported ever since
      for (const [m, r] of OLD.slice(0, 2)) await ret('C000000041', m, 'nport', r + 0.001);
      for (const [m, r] of OLD) await ret('C000000042', m, 'nport', r);
      await ret('C000000043', '2024-06-01', 'nport', 0.012);
      expect(await extendYoungClasses(worldContext())).toEqual({ classes: 1, months: 5 });
      expect((await extended()).map((r) => [r.class_id, r.extended_from, Number(r.ret)])).toEqual(OLD.slice(0, 5).map(([, r]) => ['C000000043', 'C000000042', r]));
      expect(await query('SELECT oldest_class_id FROM funds')).toEqual([{ oldest_class_id: 'C000000042' }]);
      // a class whose last figure was no return after all has no first month any more
      await query(`DELETE FROM class_monthly_returns WHERE class_id = 'C000000041'`);
      await extendYoungClasses(worldContext());
      expect(await query(`SELECT first_return_month AS m FROM share_classes WHERE class_id = 'C000000041'`)).toEqual([{ m: null }]);
    });

    it('the earliest month goes before the longest record, and of two equal ones it is always the same', async () => {
      await fund('S000000005', 'Acme Bond Index Fund');
      for (const id of ['C000000053', 'C000000052', 'C000000051', 'C000000054']) await shareClass(id, 'S000000005', 0.002);
      // 51 begins a month later and has the most months; 52 and 53 begin first and are alike
      for (const [m, r] of OLD.slice(1)) await ret('C000000051', m, 'nport', r);
      for (const id of ['C000000053', 'C000000052']) for (const [m, r] of OLD.slice(0, 3)) await ret(id, m, 'nport', r);
      await ret('C000000054', '2024-04-01', 'nport', 0.012);
      await extendYoungClasses(worldContext());
      expect([...new Set((await extended()).map((r) => `${r.class_id} from ${r.extended_from}`))].sort()).toEqual(['C000000051 from C000000052', 'C000000054 from C000000052']);
    });

    it('with an unknown expense ratio the oldest class\'s figures are taken as they are', async () => {
      await fund('S000000002', 'Acme Value Fund');
      await shareClass('C000000021', 'S000000002', 0.002);
      for (const [m, r] of OLD) await ret('C000000021', m, 'nport', r);
      await shareClass('C000000022', 'S000000002', null);
      await ret('C000000022', '2024-06-01', 'nport', 0.011);
      expect(await extendYoungClasses(worldContext())).toEqual({ classes: 1, months: 5 });
      expect((await extended()).map((r) => Number(r.ret))).toEqual(OLD.slice(0, 5).map(([, r]) => r));
    });
  });

  describe('tickers for stock holdings that came without one', () => {
    let n = 0;
    const holding = (o: { issuer: string; cusip?: string | null; isin?: string | null; ticker?: string | null; cat?: string }) =>
      query(`INSERT INTO holdings (accession, series_id, as_of, holding_id, issuer_name, cusip, isin, ticker, asset_cat) VALUES ('0000000000-26-000001', 'S000000001', '2026-06-30', $1, $2, $3, $4, $5, $6)`,
        [`h${++n}`, o.issuer, o.cusip ?? null, o.isin ?? null, o.ticker ?? null, o.cat ?? 'EC']);
    const tickerOf = async (issuer: string) => (await query<{ ticker: string | null }>(`SELECT ticker FROM holdings WHERE issuer_name = $1`, [issuer]))[0]!.ticker;

    it('from another holding of the same security number, or from a U.S. international number; stocks only', async () => {
      await holding({ issuer: 'Acme Widgets Inc', cusip: '12345A108', ticker: 'ACMW' });
      await holding({ issuer: 'Acme Widgets Inc (no ticker)', cusip: '12345A108' });
      await holding({ issuer: 'Acme Widgets Inc (international number)', isin: 'US12345A1088' });
      await holding({ issuer: 'Acme Widgets Inc 5% notes', cusip: '12345A108', cat: 'DBT' });
      await holding({ issuer: 'Foreign Widgets plc', isin: 'GB0001234567' });
      // the ticker most holders give counts, whatever its case
      for (const t of ['BOLT', 'bolt', 'BOLT', 'BOLX']) await holding({ issuer: `Acme Bolts Corp as ${t}`, cusip: '54321B209', ticker: t });
      await holding({ issuer: 'Acme Bolts Corp (preferred, no ticker)', cusip: '54321B209', cat: 'EP' });
      // a number of letters only is not a security number
      await holding({ issuer: 'Letters One', cusip: 'ABCDEFGHI', ticker: 'LTRS' });
      await holding({ issuer: 'Letters Two', cusip: 'ABCDEFGHI' });

      expect(await fillHoldingTickers(worldContext())).toEqual({ from_isin: 1, from_cusip: 3 });
      expect(await tickerOf('Acme Widgets Inc (no ticker)')).toBe('ACMW');
      expect(await tickerOf('Acme Widgets Inc (international number)')).toBe('ACMW');
      expect(await tickerOf('Acme Widgets Inc 5% notes')).toBeNull();
      expect(await tickerOf('Foreign Widgets plc')).toBeNull();
      expect(await tickerOf('Acme Bolts Corp (preferred, no ticker)')).toBe('BOLT');
      expect(await tickerOf('Letters Two')).toBeNull();
      expect(await query(`SELECT cusip, ticker FROM cusip_ticker_map ORDER BY cusip`)).toEqual([{ cusip: '12345A108', ticker: 'ACMW' }, { cusip: '54321B209', ticker: 'BOLT' }]);
    });

    it('a ticker spread over more than 50 different companies with no real security number is taken off, except where the name carries it', async () => {
      for (let i = 1; i <= 51; i++) await holding({ issuer: `Private Company ${i}`, cusip: '000000000', ticker: 'NQA' });
      await holding({ issuer: 'NQA Holdings Ltd', cusip: '000000000', ticker: 'NQA' });
      await holding({ issuer: 'Listed Company', cusip: '98765C303', ticker: 'NQA' });
      // 50 companies are not enough
      for (let i = 1; i <= 50; i++) await holding({ issuer: `Other Company ${i}`, cusip: 'N/A', ticker: 'XQB' });

      await fillHoldingTickers(worldContext());
      expect((await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM holdings WHERE issuer_name LIKE 'Private Company %' AND ticker IS NULL`))[0]!.n).toBe(51);
      expect(await tickerOf('NQA Holdings Ltd')).toBe('NQA');
      expect(await tickerOf('Listed Company')).toBe('NQA');
      expect((await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM holdings WHERE issuer_name LIKE 'Other Company %' AND ticker = 'XQB'`))[0]!.n).toBe(50);
    });
  });

  describe('the size lines measured from the anchor index funds', () => {
    const peers = () => defaultSettings().peers;
    const anchor = async (ticker: string, n: number, readings: Array<[string, number, number | null, number?]>) => {
      const series = `S00000010${n}`;
      await fund(series, `Acme ${ticker} Index Fund`);
      await shareClass(`C00000010${n}`, series, 0.0005, { ticker });
      for (const [asOf, size, style, coverage] of readings)
        await query(`INSERT INTO fund_style_history (series_id, as_of, size_percentile, style_score, cap_coverage_pct) VALUES ($1, $2::date, $3, $4, $5)`, [series, asOf, size, style, coverage ?? 96]);
    };
    const anchors = async () => {
      await anchor('IVV', 1, [['2026-03-31', 21, 0.01], ['2026-06-30', 20, 0.02]]);
      await anchor('IJH', 2, [['2026-06-30', 78, 0.04]]);
      await anchor('IJR', 3, [['2026-05-31', 93, -0.02]]);
      await anchor('IWM', 4, [['2026-06-30', 91, 0.06]]);
      // too few of this fund's holdings could be read: its reading does not count
      await anchor('VOO', 5, [['2026-06-30', 60, 0.5, 70]]);
    };

    it('reads every anchor in one calendar quarter, sets the lines halfway between them and records the scale', async () => {
      await anchors();
      const sc = await measureSizeScale(worldContext().db, peers(), 'measured for a test');
      expect(sc).toMatchObject({ quarter: '2026Q2', large: 20, mid: 78, small: 92, largeMax: 49, midMax: 85, centres: { large: 0.02, mid: 0.04, small: 0.02 } });
      expect(sc!.readings.large).toEqual([{ ticker: 'IVV', size: 20, style: 0.02, as_of: '2026-06-30' }]);
      expect(await query(`SELECT large_max::float AS large_max, mid_max::float AS mid_max, common_quarter, note FROM size_scales`)).toEqual([{ large_max: 49, mid_max: 85, common_quarter: '2026Q2', note: 'measured for a test' }]);
      // the peer settings with the lines in force: 49% large, the next 36% mid, the rest small
      const withLines = await withSizeScale(worldContext().db, peers());
      expect(withLines.sizeCutoffsPct).toEqual([49, 36, 15]);
      expect(withLines.styleBlendCentres).toEqual({ large: 0.02, mid: 0.04, small: 0.02 });
      // with fixed lines chosen in the settings, nothing is taken from the scale
      const fixed = { ...peers(), sizeScale: 'fixed' as const };
      expect((await withSizeScale(worldContext().db, fixed)).sizeCutoffsPct).toEqual(fixed.sizeCutoffsPct);
    });

    it('records nothing when asked only to measure, and nothing when a set of anchors has no reading', async () => {
      await anchors();
      expect(await measureSizeScale(worldContext().db, peers(), 'only measured', { record: false })).toMatchObject({ largeMax: 49, midMax: 85 });
      expect(await query('SELECT id FROM size_scales')).toEqual([]);
      await query(`DELETE FROM fund_style_history WHERE series_id = 'S000000102'`);
      expect(await measureSizeScale(worldContext().db, peers(), 'no mid-size anchor')).toBeNull();
      expect(await query('SELECT id FROM size_scales')).toEqual([]);
      expect(await latestSizeScale(worldContext().db)).toBeNull();
      expect((await withSizeScale(worldContext().db, peers())).sizeCutoffsPct).toEqual(peers().sizeCutoffsPct);
    });

    it('a scale measured after the last placement of the funds is in force only from the next placement on', async () => {
      await anchors();
      await measureSizeScale(worldContext().db, peers(), 'first');
      await query(`INSERT INTO peer_runs (as_of, finished_at) VALUES ('2026-06-30', now())`);
      // a later measurement, with the small-company funds reading smaller
      await query(`UPDATE fund_style_history SET size_percentile = size_percentile + 4 WHERE series_id IN ('S000000103', 'S000000104')`);
      await query(`UPDATE size_scales SET computed_at = now() - interval '1 hour'`);
      await query(`UPDATE peer_runs SET finished_at = now() - interval '30 minutes'`);
      expect(await measureSizeScale(worldContext().db, peers(), 'second')).toMatchObject({ midMax: 87 });
      expect(await latestSizeScale(worldContext().db)).toMatchObject({ largeMax: 49, midMax: 85 });
      expect(await latestSizeScale(worldContext().db, { latestRecorded: true })).toMatchObject({ largeMax: 49, midMax: 87 });
      // a placement that is under way does not count as the last one
      await query(`INSERT INTO peer_runs (as_of) VALUES ('2026-06-30')`);
      expect(await latestSizeScale(worldContext().db)).toMatchObject({ midMax: 85 });
      await query(`UPDATE peer_runs SET finished_at = now() WHERE finished_at IS NULL`);
      expect(await latestSizeScale(worldContext().db)).toMatchObject({ midMax: 87 });
    });
  });
});
