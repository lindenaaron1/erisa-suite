// The list of new filings and the alerts together, after the program was closed for some time. The SEC is made up here:
// it has a list for every working day but one holiday, and one filing that closes a fund of the plan.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { alertsJob } from '../src/alerts/alert-job.js';
import { dailyIndexJob, dailyIndexUrl } from '../src/ingest/daily-index.js';
import { reachDays, stepParams } from '../src/scheduler/bundles.js';
import type { JobContext } from '../src/jobs/types.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { worldContext } from './helpers/world.js';

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const LIST = (day: string, accession: string) => `Form Type   Company Name                  CIK         Date Filed  File Name
---------------------------------------------------------------------------------------------
497         Acme Funds Trust              123456      ${day.replaceAll('-', '')}    edgar/data/123456/${accession}.txt
10-K        Other Company Inc             999999      ${day.replaceAll('-', '')}    edgar/data/999999/0000999999-26-000001.txt
`;

describe.skipIf(!hasDatabase())('filings made while the program was closed', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  beforeAll(async () => { database = await ownDatabase(); }, 120_000);
  afterAll(async () => { await database?.drop(); });
  beforeEach(async () => {
    await query('TRUNCATE funds, share_classes, plan_funds, filings_daily, alerts, alert_runs RESTART IDENTITY CASCADE');
    await query(`INSERT INTO funds (series_id, name, cik) VALUES ('S000000001', 'Acme Growth Fund', '123456')`);
    await query(`INSERT INTO share_classes (class_id, series_id, ticker) VALUES ('C000000011', 'S000000001', 'ACGRX')`);
    await query(`INSERT INTO plan_funds (class_id, series_id, fund_type, from_date) VALUES ('C000000011', 'S000000001', 'active', '2015-01-02')`);
  });

  /** The SEC with these answers for a day's list: none at all is a day without one (404). */
  const world = (lists: Record<string, { status: number; text?: string }>) => {
    const asked: string[] = [];
    const sec = {
      request: async (url: string) => {
        asked.push(url);
        const day = Object.keys(lists).find((d) => dailyIndexUrl(d) === url);
        const a = day ? lists[day]! : { status: 404 };
        return new Response(a.text ?? '', { status: a.status });
      },
      getJson: async () => ({ directory: { item: [{ name: 'main.htm', size: '100' }] } }),
      getBuffer: async () => Buffer.from('<html><body>The Acme Growth Fund will be liquidated.</body></html>'),
    };
    return { asked, ctx: { ...worldContext(), sec, raw: { save: async () => undefined }, prices: { name: 'made up', configured: () => false }, log: () => undefined } as unknown as JobContext };
  };
  /** the two steps, one after the other, with the words the daily work gives them */
  const daily = async (ctx: JobContext, now: Date, lastGood: Date | null) => {
    const days = reachDays(now, lastGood);
    let index: string | null = null;
    try { await dailyIndexJob.run(ctx, stepParams({ job: 'daily-index', reach: 'from' }, now, days)); } catch (e) { index = (e as Error).message; }
    return { index, alerts: (await alertsJob.run(ctx, stepParams({ job: 'alerts', reach: 'days' }, now, days))).filing_alerts };
  };
  const now = new Date();
  /** a working day about this many days ago */
  const workday = (ago: number) => { let t = now.getTime() - ago * DAY; while ([0, 6].includes(new Date(`${iso(t)}T00:00:00Z`).getUTCDay())) t += DAY; return iso(t); };

  it.each([[3, 5], [10, 15], [200, 80]])('closed for %i days: a filing of %i days ago gives its alert, once', async (closed, filed) => {
    const day = workday(filed);
    const { ctx } = world({ [day]: { status: 200, text: LIST(day, '0000123456-26-000010') } });
    expect(await daily(ctx, now, new Date(now.getTime() - closed * DAY))).toEqual({ index: null, alerts: 1 });
    expect(await query('SELECT severity, likely_event, alert_date::text AS day FROM alerts')).toEqual([{ severity: 'urgent', likely_event: 'liquidation', day }]);
    // the next day looks back over the same days again: no second alert
    expect((await daily(ctx, now, new Date(now.getTime() - closed * DAY))).alerts).toBe(0);
    // nor when the person has closed the alert meanwhile
    await query(`UPDATE alerts SET status = 'closed', closed_at = now()`);
    expect((await daily(ctx, now, new Date(now.getTime() - closed * DAY))).alerts).toBe(0);
  });

  it('at the very first start only the last week is read, however much was filed before', async () => {
    const lists = Object.fromEntries(Array.from({ length: 60 }, (_, i) => iso(now.getTime() - i * DAY)).map((d, i) => [d, { status: 200, text: LIST(d, `0000123456-26-${String(i).padStart(6, '0')}`) }]));
    const { ctx, asked } = world(lists);
    const r = await daily(ctx, now, null);
    expect(asked.length).toBeLessThanOrEqual(6);
    expect(r.alerts).toBe(asked.length);
  });

  it('weekends are not asked for, and a holiday without a list is no fault', async () => {
    const { ctx, asked } = world({});
    expect(await daily(ctx, now, null)).toEqual({ index: null, alerts: 0 });
    for (const url of asked) {
      const d = /form\.(\d{4})(\d\d)(\d\d)\.idx$/.exec(url)!;
      expect([0, 6]).not.toContain(new Date(`${d[1]}-${d[2]}-${d[3]}T00:00:00Z`).getUTCDay());
    }
  });

  it('a day the SEC could not give is a fault, so that the next work asks for it again; the other days are kept', async () => {
    const [bad, good] = [workday(6), workday(3)];
    const { ctx } = world({ [bad]: { status: 503 }, [good]: { status: 200, text: LIST(good, '0000123456-26-000011') } });
    expect(await daily(ctx, now, null)).toEqual({ index: `The SEC did not give the list of filings of ${bad}. The next daily work asks again.`, alerts: 1 });
  });
});
