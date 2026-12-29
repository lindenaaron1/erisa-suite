// The daily alerts as the job makes them: one for each monitored fund a filing concerns, and price checks against the
// right ETF for funds whose prices were asked for lately. All funds, filings and prices here are made up; the SEC
// answers come from this file.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { alertsJob, filingAlerts, priceAlerts } from '../src/alerts/alert-job.js';
import type { JobContext } from '../src/jobs/types.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

const TRUST = '0000123456';
const FOLDER = (accession: string) => `https://www.sec.gov/Archives/edgar/data/123456/${accession.replace(/-/g, '')}`;

describe.skipIf(!hasDatabase())('the daily alerts (database)', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => {
    await query('TRUNCATE funds, share_classes, plan_funds, fund_watch, filings_daily, alerts, alert_runs, daily_prices, vendor_loads, peer_groups RESTART IDENTITY CASCADE');
    await query(`INSERT INTO peer_groups (code, name, asset_class, benchmark_code) VALUES ('US_LARGE_BLEND', 'U.S. large company, blend', 'equity', 'US_LARGE_BLEND')`);
  });

  const fund = (series: string, name: string, cik: string, more: { index?: boolean; proxy?: string; manual?: boolean } = {}) =>
    query(`INSERT INTO funds (series_id, name, cik, peer_group_code, is_index, index_proxy_ticker, index_tracked, is_manual) VALUES ($1, $2, $3, 'US_LARGE_BLEND', $4, $5, $6, $7)`,
      [series, name, cik, more.index ?? false, more.proxy ?? null, more.index ? 'Acme 500 Index' : null, more.manual ?? false]);
  const held = async (classId: string, series: string, ticker: string) => {
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ($1, $2, $3)`, [classId, series, ticker]);
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type, from_date) VALUES ($1, $2, 'active', '2015-01-02')`, [classId, series]);
  };
  const filing = (accession: string, form: string, filed: string, cik = TRUST) =>
    query(`INSERT INTO filings_daily (accession, cik, company_name, form_type, filed) VALUES ($1, $2, 'Acme Funds Trust', $3, $4::date)`, [accession, cik, form, filed]);
  const alerts = () => query<{ kind: string; severity: string; series_id: string; ticker: string | null; title: string; detail: string; likely_event: string | null; evidence: Record<string, unknown>; alert_date: string }>(
    `SELECT kind, severity, series_id, ticker, title, detail, likely_event, evidence, alert_date::text AS alert_date FROM alerts ORDER BY alert_date, kind, series_id`);

  /** A context whose SEC client answers with these documents, and whose price vendor has a key or not. */
  const context = (documents: Record<string, string>, o: { key?: boolean; log?: string[] } = {}): JobContext => {
    const asked: string[] = [];
    const sec = {
      getJson: async (url: string) => {
        asked.push(url);
        const accession = Object.keys(documents).find((a) => url === `${FOLDER(a)}/index.json`);
        if (!accession) throw new Error('404 Not Found');
        return { directory: { item: [{ name: 'cover.htm', size: '12' }, { name: `${accession}-index.htm`, size: '900000' }, { name: 'main.htm', size: String(documents[accession]!.length) }, { name: 'picture.jpg', size: '5000000' }] } };
      },
      getBuffer: async (url: string) => {
        asked.push(url);
        const accession = Object.keys(documents).find((a) => url === `${FOLDER(a)}/main.htm`);
        if (!accession) throw new Error('404 Not Found');
        return Buffer.from(documents[accession]!, 'utf8');
      },
    };
    const saved: string[] = [];
    return { ...worldContext(), sec, raw: { save: async (_source: string, url: string) => { saved.push(url); } }, prices: { name: 'made up', configured: () => o.key === true }, log: (m: string) => { o.log?.push(m); }, asked, saved } as unknown as JobContext;
  };

  describe('filings', () => {
    const world = async () => {
      await fund('S000000001', 'Acme Growth Fund', TRUST); await held('C000000011', 'S000000001', 'ACGRX');
      await fund('S000000002', 'Acme Value Fund', TRUST); await held('C000000021', 'S000000002', 'ACVLX');
      // in the same trust, but in nobody's plan or list
      await fund('S000000003', 'Acme Income Fund', TRUST);
      await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C000000031', 'S000000003', 'ACINX')`);
      // another company's fund, in nobody's plan or list
      await fund('S000000004', 'Other Fund', '0000999999');
    };

    it('a supplement concerns the funds it names; a filing of the whole trust concerns every monitored fund of the trust', async () => {
      await world();
      await filing('0000123456-26-000010', '497', '2026-06-24');
      await filing('0000123456-26-000011', '485BPOS', '2026-06-25');
      await filing('0000123456-26-000012', 'N-PX', '2026-06-25');                 // not a form the alerts read
      await filing('0000123456-26-000013', '497', '2026-06-10');                  // before the days asked for
      await filing('0000999999-26-000014', '497', '2026-06-25', '0000999999');    // no monitored fund
      const ctx = context({
        '0000123456-26-000010': '<html><body><p>Supplement to the prospectus of the <b>Acme   Growth Fund</b>.</p><p>The Board has approved a plan to liquidate the fund on or about August 28.</p></body></html>',
        '0000123456-26-000011': '<html><body><p>Annual update of the registration statement. Acme Value Fund: Jane Example was appointed a portfolio manager of the fund.</p></body></html>',
      });

      expect(await filingAlerts(ctx, '2026-06-20', '2026-06-27')).toEqual({ filings: 2, alerts: 3, blocked: null });
      const rows = await alerts();
      expect(rows.map((r) => [r.alert_date, r.series_id, r.severity, r.likely_event])).toEqual([
        ['2026-06-24', 'S000000001', 'urgent', 'liquidation'],
        ['2026-06-25', 'S000000001', 'review', 'manager change'],
        ['2026-06-25', 'S000000002', 'review', 'manager change'],
      ]);
      expect(rows[0]).toMatchObject({ kind: 'filing', ticker: 'ACGRX', title: 'New filing by Acme Funds Trust (form 497), likely about the closing of a fund' });
      expect(rows[0]!.detail).toContain('Acme Growth Fund is named in the filing. It says: "');
      expect(rows[0]!.evidence).toMatchObject({ form: '497', accession: '0000123456-26-000010', url: `${FOLDER('0000123456-26-000010')}/main.htm`, fund_named: true });
      // the trust's filing names one fund; the other gets the alert as a filing of its trust
      expect(rows[1]!.detail).toContain('The filing is for the whole fund family and does not name Acme Growth Fund.');
      expect(rows[2]!.detail).toContain('Acme Value Fund is named in the filing');
      // the document read is the largest page of the filing that is not its index, and it is kept
      expect((ctx as unknown as { saved: string[] }).saved.sort()).toEqual([`${FOLDER('0000123456-26-000010')}/main.htm`, `${FOLDER('0000123456-26-000011')}/main.htm`]);
    });

    it('the same filing gives no second alert, and a filing that cannot be read still gives one to look at', async () => {
      await world();
      await filing('0000123456-26-000020', '497K', '2026-06-25');
      const log: string[] = [];
      const ctx = context({}, { log });
      expect(await filingAlerts(ctx, '2026-06-20', '2026-06-27')).toEqual({ filings: 1, alerts: 2, blocked: null });
      expect(log.join('\n')).toContain('0000123456-26-000020: could not read the filing');
      const rows = await alerts();
      expect(rows.map((r) => [r.series_id, r.likely_event, r.severity])).toEqual([['S000000001', 'other', 'review'], ['S000000002', 'other', 'review']]);
      expect(rows[0]).toMatchObject({ title: 'New filing by Acme Funds Trust (form 497K)', detail: 'The program could not read this filing, so it does not know whether it is about Acme Growth Fund. Please read it yourself.' });
      const before = (ctx as unknown as { asked: string[] }).asked.length;
      expect(rows[0]!.evidence).toMatchObject({ url: `${FOLDER('0000123456-26-000020')}/` });
      expect(await filingAlerts(ctx, '2026-06-20', '2026-06-27')).toEqual({ filings: 1, alerts: 0, blocked: null });
      // and it is asked for again, because it could not be read
      expect((ctx as unknown as { asked: string[] }).asked).toHaveLength(before * 2);
      expect(await alerts()).toHaveLength(2);
    });

    it('an alert about a filing that could not be read gives way to what the filing says once it can be read', async () => {
      await world();
      await filing('0000123456-26-000021', '497', '2026-06-25');
      await filingAlerts(context({}), '2026-06-20', '2026-06-27');
      expect((await alerts()).map((r) => [r.series_id, r.evidence.unread])).toEqual([['S000000001', true], ['S000000002', true]]);
      const readable = context({ '0000123456-26-000021': '<html><body><p>Acme Growth Fund: the Board has approved a plan to liquidate the fund.</p></body></html>' });
      await filingAlerts(readable, '2026-06-20', '2026-06-27');
      // the filing is about one of the two funds, and urgent
      const rows = await alerts();
      expect(rows.map((r) => [r.series_id, r.severity, r.likely_event, r.evidence.unread])).toEqual([['S000000001', 'urgent', 'liquidation', undefined]]);
      expect(rows[0]!.detail).toContain('Acme Growth Fund is named in the filing');
      const wholeTrust = '0000123456-26-000023';
      await query('DELETE FROM filings_daily');
      await filing(wholeTrust, 'N-CSR', '2026-06-25');
      const read = context({ [wholeTrust]: '<html><body>Annual report of the trust.</body></html>' });
      expect((await filingAlerts(read, '2026-06-20', '2026-06-27')).alerts).toBe(2);
      const asked = (read as unknown as { asked: string[] }).asked;
      const before = asked.length;
      expect((await filingAlerts(read, '2026-06-20', '2026-06-27')).alerts).toBe(0);
      // a filing that was read is not fetched a second time
      expect(asked).toHaveLength(before);
    });

    it('when the SEC takes no requests, asks once and not for every filing, and still gives the alerts', async () => {
      await world();
      for (const n of [24, 25, 26]) await filing(`0000123456-26-0000${n}`, 'N-CSR', '2026-06-25');
      let asked = 0;
      const ctx = { ...context({}), sec: { getJson: async (url: string) => { asked += 1; throw new Error(`GET ${url} -> 403 Forbidden`); } } } as unknown as JobContext;
      expect(await filingAlerts(ctx, '2026-06-20', '2026-06-27')).toEqual({ filings: 3, alerts: 6, blocked: expect.stringContaining('403') });
      expect(asked).toBe(1);
      // the run is not a good one, so the next daily run looks back to the last good one
      await expect(alertsJob.run(ctx, { date: '2026-06-27', days: '7' })).rejects.toThrow('403');
    });

    it('an alert the person closed stays as they closed it, also when its filing can be read later', async () => {
      await world();
      await filing('0000123456-26-000022', '497', '2026-06-25');
      await filingAlerts(context({}), '2026-06-20', '2026-06-27');
      await query(`UPDATE alerts SET status = 'closed', closed_at = now()`);
      const before = await alerts();
      await filingAlerts(context({ '0000123456-26-000022': '<html><body>Acme Growth Fund: a plan to liquidate the fund.</body></html>' }), '2026-06-20', '2026-06-27');
      expect(await alerts()).toEqual(before);
    });

    it('a fund that has left the plan gets no alert; a fund somebody watches does', async () => {
      await world();
      await query(`UPDATE plan_funds SET to_date = CURRENT_DATE - 1 WHERE class_id = 'C000000021'`);
      await query(`INSERT INTO fund_watch (class_id, series_id) VALUES ('C000000031', 'S000000003')`);
      await filing('0000123456-26-000030', 'N-CSR', '2026-06-25');
      await filingAlerts(context({ '0000123456-26-000030': '<html><body>Annual report of the trust.</body></html>' }), '2026-06-20', '2026-06-27');
      const rows = await alerts();
      expect(rows.map((r) => r.series_id)).toEqual(['S000000001', 'S000000003']);
      expect(rows[0]).toMatchObject({ title: 'New filing by Acme Funds Trust (form N-CSR)', detail: 'The filing is for the whole fund family and does not name Acme Growth Fund. The program could not tell what it is about. Please read it.' });
    });
  });

  describe('prices', () => {
    const DAY = '2026-06-30';
    const dayBefore = (n: number) => { const d = new Date(`${DAY}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    /** Prices for every day of the last `days` days up to `last` days before the day checked: flat, and `lastChangePct` on the last day. */
    const prices = async (ticker: string, o: { days?: number; last?: number; lastChangePct?: number } = {}) => {
      for (let n = (o.days ?? 45); n >= (o.last ?? 0); n--)
        await query(`INSERT INTO daily_prices (ticker, price_date, close, adj_close) VALUES ($1, $2::date, $3, $3)`, [ticker, dayBefore(n), n === (o.last ?? 0) ? 100 * (1 + (o.lastChangePct ?? 0) / 100) : 100]);
    };
    const askedFor = (ticker: string, status = 'ok') => query(`INSERT INTO vendor_loads (ticker, status) VALUES ($1, $2)`, [ticker, status]);

    it('without a Tiingo key nothing is checked', async () => {
      await fund('S000000001', 'Acme Growth Fund', TRUST); await held('C000000011', 'S000000001', 'ACGRX');
      expect(await priceAlerts(context({}), DAY)).toEqual({ checked: 0, alerts: 0, configured: false });
      expect(await alerts()).toEqual([]);
    });

    it('a fund is compared with its peer group\'s ETF, an index fund with the ETF of its own index, and only funds whose prices were asked for lately', async () => {
      // falls 3% on the last day while the group's ETF stands still
      await fund('S000000001', 'Acme Growth Fund', TRUST); await held('C000000011', 'S000000001', 'ACGRX');
      await prices('ACGRX', { lastChangePct: -3 }); await askedFor('ACGRX');
      await prices('IVV');
      // an index fund with an ETF for its own index, which fell with it
      await fund('S000000002', 'Acme 500 Index Fund', TRUST, { index: true, proxy: 'ACIX' }); await held('C000000021', 'S000000002', 'ACIDX');
      await prices('ACIDX', { lastChangePct: -3 }); await prices('ACIX', { lastChangePct: -3 }); await askedFor('ACIDX');
      // an index fund with no ETF for its own index: not compared with the group's ETF
      await fund('S000000003', 'Acme Other Index Fund', TRUST, { index: true }); await held('C000000031', 'S000000003', 'ACOIX');
      await prices('ACOIX', { lastChangePct: -3 }); await askedFor('ACOIX');
      // its last price is ten days old
      await fund('S000000004', 'Acme Value Fund', TRUST); await held('C000000041', 'S000000004', 'ACVLX');
      await prices('ACVLX', { last: 10 }); await askedFor('ACVLX');
      // the vendor has no prices for it
      await fund('S000000005', 'Acme Income Fund', TRUST); await held('C000000051', 'S000000005', 'ACINX');
      await askedFor('ACINX', 'none');
      // not asked for lately: not judged, though it has no prices
      await fund('S000000006', 'Acme Small Company Fund', TRUST); await held('C000000061', 'S000000006', 'ACSMX');
      await fund('S000000007', 'Acme Old Request Fund', TRUST); await held('C000000071', 'S000000007', 'ACOLX');
      await askedFor('ACOLX'); await query(`UPDATE vendor_loads SET updated_at = now() - interval '3 days' WHERE ticker = 'ACOLX'`);
      // a fund entered by hand has no vendor prices to check
      await fund('S000000008', 'Acme Stable Value Fund', TRUST, { manual: true }); await held('C000000081', 'S000000008', 'ACSVX');
      await askedFor('ACSVX');

      const log: string[] = [];
      expect(await priceAlerts(context({}, { key: true, log }), DAY)).toEqual({ checked: 5, alerts: 4, configured: true });
      const rows = await alerts();
      expect(rows.map((r) => [r.ticker, r.kind])).toEqual([['ACINX', 'price_missing'], ['ACVLX', 'price_stale'], ['ACGRX', 'price_trail_1d'], ['ACGRX', 'price_trail_1m']]);
      expect(rows.find((r) => r.kind === 'price_trail_1d')).toMatchObject({ alert_date: DAY, series_id: 'S000000001', severity: 'review', evidence: { benchmark: 'IVV', benchmark_basis: 'peer-group benchmark', value: -3 } });
      expect(rows.find((r) => r.kind === 'price_stale')!.title).toBe('ACVLX: price is 7 business days old');
      expect(log.join('\n')).toContain('1 index funds have no stand-in ETF for their own index');
    });

    it('the same condition on the same fund is one alert while it is open, not one a day', async () => {
      await fund('S000000004', 'Acme Value Fund', TRUST); await held('C000000041', 'S000000004', 'ACVLX');
      await prices('ACVLX', { last: 10 }); await askedFor('ACVLX');
      const ctx = context({}, { key: true });
      expect((await priceAlerts(ctx, dayBefore(1))).alerts).toBe(1);
      expect((await priceAlerts(ctx, DAY)).alerts).toBe(0);
      await query(`UPDATE alerts SET status = 'closed', closed_at = now()`);
      expect((await priceAlerts(ctx, DAY)).alerts).toBe(1);
      expect((await alerts()).map((r) => [r.alert_date, r.kind])).toEqual([[dayBefore(1), 'price_stale'], [DAY, 'price_stale']]);
    });
  });

  it('the job records its run with what it found, and says when the price checks were left out', async () => {
    await fund('S000000001', 'Acme Growth Fund', TRUST); await held('C000000011', 'S000000001', 'ACGRX');
    await filing('0000123456-26-000040', '497', '2026-06-25');
    const log: string[] = [];
    const ctx = context({ '0000123456-26-000040': '<html><body>Acme Growth Fund will be known as Acme Growth Opportunities Fund.</body></html>' }, { log });
    const summary = await alertsJob.run(ctx, { date: '2026-06-27', days: '7' });
    expect(summary).toEqual({ filings: 1, filing_alerts: 1, price_checked: 0, price_alerts: 0, prices_configured: 0 });
    expect(log).toContain('filings: 1 by registrants of monitored funds since 2026-06-20, 1 new alerts');
    expect(log).toContain('prices: no Tiingo key; price checks skipped');
    expect(await query(`SELECT run_date::text AS run_date, finished_at IS NOT NULL AS finished, summary FROM alert_runs`)).toEqual([{ run_date: '2026-06-27', finished: true, summary }]);
    expect((await alerts()).map((r) => r.likely_event)).toEqual(['name change']);
  });
});
