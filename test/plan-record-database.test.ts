import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { gatherBackup, restoreBackup } from '../src/backup/backup.js';
import { getPool, query } from '../src/db/pool.js';
import { dayWords } from '../src/engine/date-words.js';
import type { Plan } from '../src/plans/plan.js';
import type { PlanScreen } from '../src/plans/plan-screen.js';
import { evaluatePlan, screenQuarter } from '../src/plans/screen-job.js';
import { dataChanged } from '../src/universe/universe.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';
import { BOND_FUNDS, INDEX_FUND, madeUpWorld, quarterEnd, quarterMonth, STOCK_FUNDS, worldContext } from './helpers/world.js';

const [BEST, SECOND, THIRD, , , , , WORST] = STOCK_FUNDS as [typeof INDEX_FUND, typeof INDEX_FUND, typeof INDEX_FUND, unknown, unknown, unknown, unknown, typeof INDEX_FUND];
const long = '2015-01-02';

describe.skipIf(!hasDatabase())('the record of the plan', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => {
    database = await ownDatabase(); await madeUpWorld(); s = await testServer();
    for (const t of ['funds', 'share_classes', 'fund_scores']) await query(`CREATE TABLE as_made_${t} AS SELECT * FROM ${t}`);
  }, 120_000);
  afterAll(async () => { await s?.close(); await database?.drop(); });
  // each trial begins with the made-up world as it was made
  beforeEach(async () => {
    for (const t of ['plan_funds', 'fund_scores', 'manual_funds']) await query(`DELETE FROM ${t}`);
    await query('UPDATE funds f SET name = a.name, status = a.status, is_index = a.is_index, is_target_date = a.is_target_date, is_money_market = a.is_money_market, index_tracked = a.index_tracked, index_proxy_ticker = a.index_proxy_ticker FROM as_made_funds a WHERE a.series_id = f.series_id');
    await query('UPDATE share_classes c SET is_lowest_cost = a.is_lowest_cost, fee_12b1 = a.fee_12b1 FROM as_made_share_classes a WHERE a.class_id = c.class_id');
    await query('INSERT INTO fund_scores SELECT * FROM as_made_fund_scores');
    dataChanged();
  });

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => { const r = await s.ask({ method, url, payload }); let body; try { body = r.json(); } catch { body = r.body; } return { status: r.statusCode, body }; };
  const add = (classId: string, from = long) => call('POST', '/api/plan/funds', { classId, from });
  const plan = async () => (await call('GET', '/api/plan')).body as Plan;
  const rows = async () => { dataChanged(); return ((await call('GET', '/api/plan/screen')).body as PlanScreen).rows; };
  const report = async () => String((await call('POST', '/api/plan/report', { notes: '' })).body);
  const screen = () => screenQuarter(worldContext(), quarterEnd, { plan: true, listIds: 'none' }, { supersede: true });
  const entries = async () => (await call('GET', '/api/watchlist')).body as Array<{ id: number; class_id: string; status: string; reason_opened: string; fund_type: string }>;
  const decide = (id: number, decision: string, more: object = {}) => call('POST', `/api/watchlist/${id}/notes`, { decision, note: 'A made-up reason, long enough', ...more });
  const types = () => query('SELECT class_id, fund_type, suite, vintage FROM plan_funds ORDER BY class_id');

  describe('the kind of a fund', () => {
    const ids = [BEST, SECOND, STOCK_FUNDS[6]!, BOND_FUNDS[0]!];
    /** The first step of the load brings tickers; names and marks come later. */
    const beforeTheFacts = () => query('UPDATE funds SET name = NULL, is_index = NULL, is_target_date = NULL, is_money_market = NULL WHERE series_id = ANY($1)', [ids.map((f) => f.series)]);
    const theFacts = async () => {
      await query(`UPDATE funds SET is_index = true, name = 'Cedar 500 Index Fund', index_tracked = 'S&P 500 Index', index_proxy_ticker = 'BMKS' WHERE series_id = $1`, [ids[0]!.series]);
      for (const [i, f] of [ids[1]!, ids[2]!].entries()) await query('UPDATE funds SET is_target_date = true, name = $2 WHERE series_id = $1', [f.series, `Cedar Target Retirement ${2030 + i * 10} Fund`]);
      await query(`UPDATE funds SET is_money_market = true, name = 'Oak Money Market Fund' WHERE series_id = $1`, [ids[3]!.series]);
      await query('UPDATE fund_scores SET score = 40, score_exact = 40 WHERE class_id = $1', [ids[0]!.class]);
    };

    it('follows its facts: a fund added before they are loaded is judged like one added after', async () => {
      await beforeTheFacts();
      for (const f of ids) expect((await call('POST', '/api/plan/funds', { ticker: f.ticker, from: long })).status).toBe(200);
      expect((await types()).map((t) => t.fund_type)).toEqual(['active', 'active', 'active', 'active']);
      await theFacts();
      const early = await rows();
      expect(await types()).toEqual([
        { class_id: ids[0]!.class, fund_type: 'index', suite: null, vintage: null }, { class_id: ids[1]!.class, fund_type: 'target_date', suite: 'Cedar Target Retirement', vintage: 2030 },
        { class_id: ids[2]!.class, fund_type: 'target_date', suite: 'Cedar Target Retirement', vintage: 2040 }, { class_id: ids[3]!.class, fund_type: 'cash', suite: null, vintage: null }]);
      expect(early.find((r) => r.classId === ids[0]!.class)!.reasons.join(' ')).toContain('This is an index fund');
      expect(early.find((r) => r.classId === ids[1]!.class)!.reasons.join(' ')).toContain('Series as a whole');

      await query('DELETE FROM plan_funds');
      for (const f of ids) await add(f.class);
      const byId = (r: PlanScreen['rows']) => [...r].sort((a, b) => a.classId.localeCompare(b.classId));
      expect(byId(early)).toEqual(byId(await rows()));
    });

    it('stands on the plan page as soon as the facts are there', async () => {
      await beforeTheFacts();
      for (const f of ids) await add(f.class);
      await theFacts();
      expect((await plan()).funds.map((f) => [f.classId, f.role])).toEqual([[ids[0]!.class, 'core'], [ids[1]!.class, 'target-date'], [ids[2]!.class, 'target-date'], [ids[3]!.class, 'other']]);
    });

    it('is right on the watch list too, and an entry opened under the wrong kind is opened again under the right one', async () => {
      await add(WORST.class);
      await screen();
      expect((await entries()).map((w) => [w.status, w.fund_type])).toEqual([['watch', 'active']]);
      await query('UPDATE funds SET is_target_date = true, name = $2 WHERE series_id = $1', [WORST.series, 'Cedar Target Retirement 2050 Fund']);
      await screen();
      const now = (await entries()).find((w) => w.status === 'watch')!;
      expect(now.fund_type).toBe('target_date');
      expect(now.reason_opened).toContain('Series as a whole');
      expect((await entries()).map((w) => w.status).sort()).toEqual(['watch', 'withdrawn']);
    });

    it('changes in the plan when a person corrects a fund entered by hand', async () => {
      const m = { name: 'Oak Collective Trust', peer_group_code: 'BOND_CORE', fund_type: 'cash', net_expense_ratio: 0.002 };
      const made = (await call('POST', '/api/manual-funds', m)).body as { id: number; class_id: string };
      await add(made.class_id);
      expect((await types())[0]!.fund_type).toBe('cash');
      expect((await call('PUT', `/api/manual-funds/${made.id}`, { ...m, fund_type: 'active' })).status).toBe(200);
      expect((await types())[0]!.fund_type).toBe('active');
    });
  });

  describe('a decision', () => {
    it('to keep a fund holds until the next quarter, unless the fund fails for other reasons', async () => {
      await add(WORST.class);
      await screen();
      const w = (await entries())[0]!;
      expect((await decide(w.id, 'retain')).body).toMatchObject({ closed: true });
      await screen(); await screen();
      expect((await entries()).map((x) => x.status)).toEqual(['retained']);
      // also when an earlier quarter's screen had opened the entry
      await query('UPDATE watchlist SET reason_opened = replace(reason_opened, $2, $3) WHERE id = $1', [w.id, dayWords(quarterEnd), 'June 30, 2019']);
      await screen();
      expect((await entries()).map((x) => [x.status, x.reason_opened.includes('June 30, 2019')])).toEqual([['retained', true]]);
      // the same reasons in another quarter ask again
      await query(`UPDATE watchlist SET closed_quarter = closed_quarter - interval '3 months' WHERE id = $1`, [w.id]);
      await screen();
      expect((await entries()).map((x) => x.status).sort()).toEqual(['retained', 'watch']);
      await query(`DELETE FROM watchlist WHERE status = 'watch'`);
      await query('UPDATE watchlist SET closed_quarter = $2, reason_opened = $3 WHERE id = $1', [w.id, quarterEnd, 'It failed another test']);
      await screen();
      expect((await entries()).map((x) => x.status).sort()).toEqual(['retained', 'watch']);
    });

    it('keeps the fund from being erased: it can only leave', async () => {
      await add(WORST.class); await add(BEST.class); await add(INDEX_FUND.class);
      await screen();
      expect((await plan()).funds.map((f) => f.decisions)).toEqual([0, 0, 0]);
      await decide((await entries())[0]!.id, 'monitor');
      await query(`INSERT INTO score_reviews (plan_fund_id, class_id, series_id, quarter_end, score, score_limit, status, decision, decision_note, decided_at) SELECT id, class_id, series_id, $1, 40, 25, 'decided', 'retain', 'A made-up reason', now() FROM plan_funds WHERE class_id = $2`, [quarterEnd, INDEX_FUND.class]);
      for (const f of [WORST, INDEX_FUND]) {
        const refused = await call('DELETE', `/api/plan/funds/${f.class}`);
        expect([refused.status, (refused.body as { error: string }).error]).toEqual([409, expect.stringContaining('Set the day it left the plan instead')]);
      }
      expect((await query('SELECT count(*)::int AS n FROM watchlist_notes'))[0]!.n).toBe(1);
      expect((await plan()).funds.find((f) => f.classId === WORST.class)!.decisions).toBe(1);
      expect((await call('PATCH', `/api/plan/funds/${WORST.class}`, { to: '2026-01-02' })).status).toBe(200);
      expect((await call('DELETE', `/api/plan/funds/${BEST.class}`)).status).toBe(200);
    });

    it('is not what the program wrote itself: such a fund can be taken out', async () => {
      await add(WORST.class);
      await screen();
      await query(`UPDATE watchlist SET reason_opened = 'An older reason'`);
      await screen(); // withdraws it with a note of the program
      expect((await query('SELECT count(*)::int AS n FROM watchlist_notes'))[0]!.n).toBe(1);
      expect((await call('DELETE', `/api/plan/funds/${WORST.class}`)).status).toBe(200);
    });

    it('to replace a fund by one the plan holds already ends the old one and leaves the other as it is', async () => {
      await add(WORST.class); await add(SECOND.class);
      await screen();
      const w = (await entries())[0]!;
      expect((await decide(w.id, 'replace', { replacement_class_id: WORST.class })).status).toBe(400);
      expect(await decide(w.id, 'replace', { replacement_class_id: SECOND.class, effective_date: '2026-01-02' })).toMatchObject({ status: 200, body: { closed: true } });
      const now = await plan();
      expect(now.funds.find((f) => f.classId === WORST.class)!.to).toBe('2026-01-02');
      expect(now.funds.find((f) => f.classId === SECOND.class)).toMatchObject({ from: long, to: null, earlier: [] });
    });
  });

  describe('a fund that comes back', () => {
    const url = `/api/plan/funds/${BEST.class}`;
    it('keeps the time it was in the plan before, on the page, in the screen of that time and in the backup', async () => {
      await add(BEST.class); await add(THIRD.class, '2026-01-04');
      await call('PATCH', url, { to: '2020-03-31' });
      await add(BEST.class, '2026-01-04');
      const f = (await plan()).funds.find((x) => x.classId === BEST.class)!;
      expect(f).toMatchObject({ from: '2026-01-04', to: null, earlier: [{ from: long, to: '2020-03-31' }] });
      const inPlan = async (day: string) => (await evaluatePlan(worldContext(), quarterEnd, quarterMonth, day)).map((e) => e.fund.class_id).sort();
      expect(await inPlan('2019-12-31')).toEqual([BEST.class]);
      expect(await inPlan('2020-03-31')).toEqual([]);
      expect(await inPlan('2026-01-04')).toEqual([BEST.class, THIRD.class]);

      const backup = await gatherBackup(getPool());
      await query('DELETE FROM plan_funds');
      await restoreBackup(JSON.parse(JSON.stringify(backup)) as typeof backup);
      expect((await plan()).funds.find((x) => x.classId === BEST.class)!.earlier).toEqual([{ from: long, to: '2020-03-31' }]);
    });
    it('cannot be moved into the time it was in the plan before', async () => {
      await add(BEST.class);
      await call('PATCH', url, { to: '2020-03-31' });
      await add(BEST.class, '2026-01-04');
      for (const from of ['2018-01-01', '2020-03-31', null]) expect(await call('PATCH', url, { from })).toMatchObject({ status: 400, body: { error: 'This fund was in your plan before, until March 31, 2020. Its new first day must be after that.' } });
      expect((await call('PATCH', url, { from: '2020-04-01' })).status).toBe(200);
    });
    it('added again with a day inside the time before keeps its first day, and can still be changed', async () => {
      await add(BEST.class);
      await call('PATCH', url, { to: '2020-03-31' });
      await add(BEST.class, '2025-01-01');
      await call('PATCH', url, { to: '2026-01-02' });
      await add(BEST.class, '2019-01-01');
      expect((await plan()).funds).toMatchObject([{ from: '2025-01-01', to: null, earlier: [{ from: long, to: '2020-03-31' }] }]);
      expect((await call('PATCH', url, { note: 'Back for good' })).status).toBe(200);
    });
    it('on the day it left was never away', async () => {
      await add(BEST.class);
      await call('PATCH', url, { to: '2026-01-02' });
      await add(BEST.class, '2026-01-02');
      expect((await plan()).funds).toMatchObject([{ from: long, to: null, earlier: [] }]);
    });
  });

  describe('what the screen says', () => {
    it('names the remarks of the screen, with the cheaper share class, on the page and in the report', async () => {
      await query('UPDATE share_classes SET is_lowest_cost = false, fee_12b1 = 0.0025 WHERE class_id = $1', [BEST.class]);
      await query(`INSERT INTO share_classes (class_id, series_id, ticker, class_name, net_expense_ratio, is_lowest_cost) VALUES ('C900000099', $1, 'CEDZZ', 'Class R6', 0.0012, true)`, [BEST.series]);
      try {
        await add(BEST.class);
        const [r] = await rows();
        expect(r!.result).toBe('pass');
        expect(r!.remarks).toEqual(['Carries a 12b-1 or other distribution fee', 'Not the lowest-cost share class of this fund: CEDZZ costs 0.12% a year, this one 0.30%']);
        const html = await report();
        for (const x of r!.remarks) expect(html).toContain(x);
      } finally { await query(`DELETE FROM share_classes WHERE class_id = 'C900000099'`); }
    });

    it('does not call every test passed for a target-date fund that passes only with its series', async () => {
      const suite = [BEST, SECOND, THIRD, STOCK_FUNDS[6]!];
      for (const [i, f] of suite.entries()) { await query('UPDATE funds SET is_target_date = true, name = $2 WHERE series_id = $1', [f.series, `Cedar Target Retirement ${2030 + i * 10} Fund`]); await add(f.class); }
      const all = await rows();
      expect(all.map((r) => r.result)).toEqual(['pass', 'pass', 'pass', 'pass']);
      const weak = all.find((r) => r.classId === suite[3]!.class)!;
      expect(weak.note).toMatch(/^Judged with its whole series, which passes\. By itself this fund does not meet: .*Net expense ratio at or below the peer median; Fund Score \d+ or better\.$/);
      expect(all.find((r) => r.classId === BEST.class)!.note).toBeNull();
      expect(await report()).toContain('By itself this fund does not meet');
    });

    it('gives a fund without a Fund Score the result the watch list gives it', async () => {
      const figures = (up: number, cost: number) => ({ vehicle: 'cit', name: 'Oak Collective Trust', peer_group_code: 'BOND_CORE', fund_type: 'active', inception_date: '2010-01-04', net_expense_ratio: cost, trailing_returns: { ret1y: up, ret3y: up, ret5y: up }, fact_sheet_date: quarterEnd, fact_sheet_source: 'Made-up fact sheet' });
      const made = (await call('POST', '/api/manual-funds', figures(-0.4, 0.03))).body as { id: number; class_id: string };
      await add(made.class_id);
      const [bad] = await rows();
      expect([bad!.score, bad!.result]).toEqual([null, 'fail']);
      expect(bad!.reasons.at(-1)).toMatch(/^(There is no Fund Score|No Fund Score)/);
      await screen();
      expect((await entries()).map((w) => w.class_id)).toEqual([made.class_id]);
      await call('PUT', `/api/manual-funds/${made.id}`, figures(0.4, 0.0001));
      const [good] = await rows();
      expect(good).toMatchObject({ score: null, result: 'pass', reasons: [], note: expect.stringMatching(/no Fund Score|No Fund Score/) });
    });

    it('says of a fund that closed that it closed', async () => {
      await add(SECOND.class);
      await query(`UPDATE funds SET status = 'inactive' WHERE series_id = $1`, [SECOND.series]);
      await query(`UPDATE fund_scores SET as_of = (as_of - interval '5 months')::date WHERE class_id = $1`, [SECOND.class]);
      const [r] = await rows();
      expect(r!.reasons.join(' ')).toMatch(/This fund has closed or no longer reports to the SEC\. Its last Fund Score is of [A-Z][a-z]+ \d{4}\./);
      expect(r!.reasons[0]).toContain('has closed');
      expect(r!.reasons.join(' ')).not.toContain('yet');
    });

    it('never hands out the screen of yesterday', async () => {
      await add(BEST.class); await add(SECOND.class);
      const next = new Date(Date.now() + 86_400_000);
      await call('PATCH', `/api/plan/funds/${BEST.class}`, { to: next.toLocaleDateString('en-CA') });
      expect(await rows()).toHaveLength(2);
      vi.useFakeTimers({ toFake: ['Date'], now: next });
      try { const html = await report(); expect(html).not.toContain(BEST.name); expect(html).toContain(SECOND.name); } finally { vi.useRealTimers(); }
    });

    it('finds under "in my plan" only the funds that are in it today', async () => {
      await add(BEST.class); await add(SECOND.class, '2099-01-02');
      dataChanged();
      const found = (await call('GET', '/api/universe?inPlan=true')).body as { rows: Array<{ class_id: string }> };
      expect(found.rows.map((r) => r.class_id)).toEqual([BEST.class]);
    });
  });
});
