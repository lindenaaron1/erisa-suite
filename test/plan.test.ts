import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query } from '../src/db/pool.js';
import { localDate, localTimeZone } from '../src/engine/business-days.js';
import type { Plan } from '../src/plans/plan.js';
import { basisOf, closedWords, passWords, remarksOf, resultOf, type PlanScreen } from '../src/plans/plan-screen.js';
import { planReportHtml } from '../src/plans/report.js';
import { replacementCandidates, screenQuarter } from '../src/plans/screen-job.js';
import { dataChanged } from '../src/universe/universe.js';
import { hasDatabase, ownDatabase } from './helpers/database.js';
import { testServer, type TestServer } from './helpers/server.js';
import { BOND_FUNDS, INDEX_FUND, madeUpWorld, quarterEnd, quarterMonth, STOCK_FUNDS, worldContext } from './helpers/world.js';

const BEST = STOCK_FUNDS[0]!, SECOND = STOCK_FUNDS[1]!, WORST = STOCK_FUNDS[7]!;

/** The text of every file in a ZIP file, by name. */
function unzip(file: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  const end = file.lastIndexOf(Buffer.from('504b0506', 'hex'));
  let at = file.readUInt32LE(end + 16);
  for (let n = file.readUInt16LE(end + 10); n > 0; n--) {
    const [method, packed, name, extra, comment, start] = [file.readUInt16LE(at + 10), file.readUInt32LE(at + 20), file.readUInt16LE(at + 28), file.readUInt16LE(at + 30), file.readUInt16LE(at + 32), file.readUInt32LE(at + 42)];
    const from = start + 30 + file.readUInt16LE(start + 26) + file.readUInt16LE(start + 28);
    const raw = file.subarray(from, from + packed);
    out.set(file.toString('utf8', at + 46, at + 46 + name), (method === 8 ? inflateRawSync(raw) : raw).toString('utf8'));
    at += 46 + name + extra + comment;
  }
  return out;
}

/** The rows of a sheet by their headings, read from the file itself. */
function sheetRows(files: Map<string, string>, sheet: string): Array<Record<string, string | number>> {
  const text = (x: string) => [...x.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]).join('').replace(/&amp;/g, '&');
  const id = new RegExp(`name="${sheet}"[^>]*r:id="(\\w+)"`).exec(files.get('xl/workbook.xml')!)![1];
  const target = new RegExp(`<Relationship [^>]*Id="${id}"[^>]*>`).exec(files.get('xl/_rels/workbook.xml.rels')!)![0].replace(/^.*Target="\/?(?:xl\/)?([^"]+)".*$/, '$1');
  const shared = [...(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>(.*?)<\/si>/gs)].map((m) => text(m[1]!));
  const rows = [...files.get(`xl/${target}`)!.matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map((m) => new Map([...m[1]!.matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)].flatMap(([, column, about, inside]) => {
    const v = /<v>([^<]*)<\/v>/.exec(inside ?? '')?.[1];
    const value = /t="s"/.test(about!) ? shared[Number(v)] : /t="(inlineStr|str)"/.test(about!) ? (v ?? text(inside ?? '')) : v === undefined ? undefined : Number(v);
    return value === undefined ? [] : [[column!, value] as const];
  })));
  const head = rows.findIndex((r) => [...r.values()].includes('Ticker'));
  return rows.slice(head + 1).map((r) => Object.fromEntries([...rows[head]!].map(([c, h]) => [h, r.get(c)!])));
}

describe('one word for a fund', () => {
  const t = (o: object) => ({ key: 'x', label: 'Cost', pass: false, note: 'too high', ...o }) as never;
  it('fails for a real failed test, asks for a look when data is missing, and passes otherwise', () => {
    expect(resultOf({ passed: false, tests: [t({})], score: 60, unscoredReason: null })).toEqual({ result: 'fail', reasons: ['Not met: Cost: too high.'], note: null });
    expect(resultOf({ passed: null, tests: [t({ dataMissing: true, note: 'no figure yet' })], score: 10, unscoredReason: null })).toEqual({ result: 'look', reasons: ['Not known: Cost: no figure yet.'], note: null });
    expect(resultOf({ passed: true, tests: [t({ pass: true })], score: 10, unscoredReason: null })).toEqual({ result: 'pass', reasons: [], note: null });
    expect(resultOf({ passed: null, tests: [], score: null, unscoredReason: 'less than three years of returns' })).toEqual({ result: 'none', reasons: ['No Fund Score: less than three years of returns.'], note: null });
  });
  it('judges a fund without a Fund Score by its other tests, and gives no result only when none of them could be worked out', () => {
    const unscored = { score: null, unscoredReason: 'less than three years of returns' };
    const byRule = t({ key: 'score', pass: true, value: null, byRule: true });
    const said = 'No Fund Score: less than three years of returns.';
    expect(resultOf({ ...unscored, passed: false, tests: [byRule, t({ value: 1.2 })] })).toEqual({ result: 'fail', reasons: ['Not met: Cost: too high.', said], note: null });
    expect(resultOf({ ...unscored, passed: false, tests: [byRule, t({ key: 'history', pass: true, value: 9 }), t({ value: null, dataMissing: true, note: 'no figure' })] })).toEqual({ result: 'look', reasons: ['Not known: Cost: no figure.', said], note: null });
    expect(resultOf({ ...unscored, passed: true, tests: [byRule, t({ pass: true, value: 0.2 })] })).toEqual({ result: 'pass', reasons: [], note: said });
    expect(resultOf({ ...unscored, passed: false, tests: [byRule, t({ value: null, dataMissing: true })] })).toEqual({ result: 'none', reasons: [said], note: null });
    expect(resultOf({ ...unscored, passed: false, tests: [], closed: closedWords('2026-03-01') }).reasons).toEqual(['This fund has closed or no longer reports to the SEC. Its last Fund Score is of March 2026.']);
  });
  it('leaves out the remarks that the reasons and notes say already', () => {
    expect(remarksOf(['Not evaluated: Cost. The data is missing, so the test counts as failed', 'Score review: the score of 40 is above the limit of 25', '1 of 4 vintages fail on their own; see details', 'Carries a 12b-1 or other distribution fee'])).toEqual(['Carries a 12b-1 or other distribution fee']);
  });
  it('says beside a pass above the score limit why the limit does not count', () => {
    const score = (value: number) => t({ key: 'score', pass: true, exempt: true, limit: 25, value });
    expect(resultOf({ passed: true, tests: [score(44)], score: 44, unscoredReason: null })).toEqual({ result: 'pass', reasons: [], note: 'The score limit of 25 does not count for this fund, because it follows a well-known index.' });
    expect(resultOf({ passed: true, tests: [score(20)], score: 20, unscoredReason: null }).note).toBeNull();
    expect([passWords({ note: 'Why.' }), passWords({ note: null })]).toEqual(['Passed. Why.', 'Passed every test.']);
  });
});

describe('the report', () => {
  it('writes names and notes as text, never as HTML, and loads nothing', () => {
    const html = planReportHtml({ planName: '<b>Plan</b>', madeOn: '2026-06-15', screen: { asOf: null, planDate: '2026-06-15', dataThrough: null, basis: basisOf('2026-06-15', null), rows: [] }, notes: '<script src="https://example.com/x.js"></script>' });
    expect(html).toContain('&lt;b&gt;Plan&lt;/b&gt;');
    expect(html).not.toMatch(/<script|<img|<link|<iframe/i);
    expect(html).toContain('This is a research tool, not investment advice. The employer who chooses the funds stays responsible as a fiduciary.');
    expect(html).toContain('A pass is not a decision. Write down what else you looked at, and why you decided.');
    expect(html).toContain('The plan holds no funds yet.');
  });
  it('talks about the funds that fail and those that need a look, and about no others; a shared place is said', () => {
    const row = (name: string, result: PlanScreen['rows'][number]['result'], more: object = {}) => ({ classId: name, ticker: name, name, peerGroup: 'Core bonds', score: 20, rank: 1, sharing: 438, peers: 1973, result, reasons: [`Why ${name}.`], note: null, remarks: [`Remark on ${name}`], points: [], better: [], ...more });
    const html = planReportHtml({ planName: 'Plan', madeOn: '2026-06-15', notes: null, screen: { asOf: '2026-05-01', planDate: '2026-06-15', dataThrough: '2026-05-31', basis: '', rows: [row('PASSX', 'pass', { reasons: [], note: 'A word.' }), row('FAILX', 'fail'), row('LOOKX', 'look')] } });
    const [table, talk] = html.split('2 funds to talk about') as [string, string];
    expect(table).toContain('Passed. A word.');
    expect(table).toContain('1 of 1,973<div class="quiet">shared by 438</div>');
    expect(talk).toContain('Why FAILX.'); expect(talk).toContain('Why LOOKX.'); expect(talk).not.toContain('PASSX');
    // each remark once: beside a fund that passes in the table, beside the reasons of the others
    expect(table).toContain('Remark on PASSX.'); expect(table).not.toContain('Remark on FAILX'); expect(talk.split('Remark on FAILX.')).toHaveLength(2);
  });
});

describe.skipIf(!hasDatabase())('the plan', () => {
  let database: Awaited<ReturnType<typeof ownDatabase>>;
  let s: TestServer;
  beforeAll(async () => { database = await ownDatabase(); await madeUpWorld(); s = await testServer(); }, 120_000);
  afterAll(async () => { await s?.close(); await database?.drop(); });
  beforeEach(async () => { await query('DELETE FROM plan_funds'); await s.ask({ method: 'PUT', url: '/api/plan', payload: { name: 'My plan', notes: null } }); });

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => { const r = await s.ask({ method, url, payload }); return { status: r.statusCode, body: r.json() }; };
  const add = (payload: object) => call('POST', '/api/plan/funds', payload);
  const long = '2015-01-02';

  it('says which day it counts as today, with the plan', async () => {
    // the page judges "in the plan", "joins later" and "has left" by this day, as the screen does, and not by the browser's clock
    for (const answer of [await call('GET', '/api/plan'), await call('PUT', '/api/plan', { notes: 'Made-up notes' }), await add({ classId: BEST.class, from: long })]) expect(answer.body.today).toBe(localDate());
    expect(localDate(new Date('2026-07-01T03:30:00Z'))).toBe(new Date('2026-07-01T03:30:00Z').toLocaleDateString('en-CA', { timeZone: localTimeZone() }));
  });

  it('gets a name and notes', async () => {
    expect((await call('GET', '/api/home')).body.plan).toBeNull();
    expect((await call('PUT', '/api/plan', { name: ' Example Company 401(k) ', notes: 'Made-up notes' })).body).toMatchObject({ name: 'Example Company 401(k)', notes: 'Made-up notes', funds: [] });
    expect((await call('PUT', '/api/plan', { notes: '' })).body).toMatchObject({ name: 'Example Company 401(k)', notes: null });
    for (const bad of [{ name: '  ' }, { name: 5 }, { name: 'x'.repeat(121) }, { notes: 'x'.repeat(10_001) }]) expect((await call('PUT', '/api/plan', bad)).status).toBe(400);
  });

  it('takes funds by ticker or class, changes their dates and notes, and lets them go', async () => {
    const one = await add({ ticker: BEST.ticker.toLowerCase(), from: long, note: 'The big one' });
    expect(one.status).toBe(200);
    expect((one.body as Plan).funds).toEqual([{ classId: BEST.class, ticker: BEST.ticker, name: BEST.name, peerGroup: 'U.S. large company, blend', from: long, to: null, role: 'core', note: 'The big one', earlier: [], decisions: 0 }]);
    expect(((await add({ classId: BOND_FUNDS[0]!.class })).body as Plan).funds).toHaveLength(2);

    expect((await add({ ticker: BEST.ticker })).status).toBe(409);
    expect(await add({ ticker: 'NOPEX' })).toMatchObject({ status: 404, body: { error: expect.stringContaining('No fund with the ticker NOPEX was found') } });
    expect((await add({})).status).toBe(400);
    expect((await add({ ticker: SECOND.ticker, from: '2026-02-30' })).status).toBe(400);

    const url = `/api/plan/funds/${BEST.class}`;
    expect((await call('PATCH', url, { to: '2014-01-01' })).body.error).toBe('The fund cannot leave the plan before it joined.');
    const left = (await call('PATCH', url, { to: '2020-03-31', note: null })).body as Plan;
    expect(left.funds.find((f) => f.classId === BEST.class)).toMatchObject({ from: long, to: '2020-03-31', note: null });
    // a fund that left can come back
    expect(((await add({ ticker: BEST.ticker, from: '2021-01-04' })).body as Plan).funds.find((f) => f.classId === BEST.class)).toMatchObject({ from: '2021-01-04', to: null });
    expect(((await call('DELETE', url)).body as Plan).funds.map((f) => f.classId)).toEqual([BOND_FUNDS[0]!.class]);
    expect([(await call('DELETE', url)).status, (await call('PATCH', url, {})).status]).toEqual([404, 404]);
  });

  it('shows how each fund stands, why, and which funds of its group are better', async () => {
    for (const f of [BEST, WORST, INDEX_FUND, BOND_FUNDS[0]!]) await add({ classId: f.class, from: long });
    const { asOf, rows } = (await call('GET', '/api/plan/screen')).body as PlanScreen;
    expect(asOf).toBe(quarterMonth);
    const of = (id: string) => rows.find((r) => r.classId === id)!;
    expect(of(BEST.class)).toMatchObject({ result: 'pass', reasons: [], score: 0, rank: 1, peers: 9, better: [] });
    const worst = of(WORST.class);
    expect(worst).toMatchObject({ result: 'fail', rank: 9, peers: 9 });
    expect(worst.score).toBeGreaterThan(25);
    expect(worst.reasons.join(' ')).toContain('25');
    expect(worst.points.length).toBeGreaterThan(0);
    expect(worst.points.map((p) => p.points)).toEqual([...worst.points.map((p) => p.points)].sort((a, b) => b - a));
    expect(worst.better).toHaveLength(5);
    expect(worst.better.every((b) => b.score < worst.score!)).toBe(true);
    // the plan holds the best fund already, so it is no other choice
    expect(worst.better.map((b) => b.classId)).toEqual(STOCK_FUNDS.slice(1, 6).map((f) => f.class));

    // classes a plan can't buy are never named: a zero cost, a class for other funds, a sales fee, a leveraged fund
    const named = async () => { dataChanged(); return ((await call('GET', '/api/plan/screen')).body as PlanScreen).rows.find((r) => r.classId === WORST.class)!.better.map((b) => b.classId); };
    const other = STOCK_FUNDS.slice(1, 5);
    const set = (column: string, value: unknown, id: string) => query(`UPDATE share_classes SET ${column} = $2 WHERE class_id = $1`, [id, value]);
    try {
      await set('net_expense_ratio', 0, other[0]!.class); await set('class_name', 'Class Z', other[1]!.class); await set('fee_12b1', 0.0025, other[2]!.class);
      await query("UPDATE funds SET name = 'Cedar 2x Leveraged Fund' WHERE series_id = $1", [other[3]!.series]);
      const now = await named();
      for (const f of other) expect(now, f.name).not.toContain(f.class);
      expect(now).toEqual([STOCK_FUNDS[5]!.class, STOCK_FUNDS[6]!.class]);
      const found = (await replacementCandidates(worldContext({ screening: { scoreLimit: 100 } }), 'US_LARGE_BLEND', quarterEnd, WORST.series)).map((r) => r.class_id);
      expect(found).toContain(BEST.class);
      for (const f of other) expect(found, f.name).not.toContain(f.class);
    } finally {
      await set('net_expense_ratio', other[0]!.expense, other[0]!.class); await set('class_name', 'Class I', other[1]!.class); await set('fee_12b1', null, other[2]!.class);
      await query('UPDATE funds SET name = $2 WHERE series_id = $1', [other[3]!.series, other[3]!.name]);
    }
    expect((await named()).length).toBe(5);

    const home = (await call('GET', '/api/home')).body;
    expect(home.plan).toEqual({ name: 'My plan' });
    expect(home.counts.pass + home.counts.fail + home.counts.look + home.counts.noScore).toBe(4);
    expect(home.funds.map((f: { classId: string }) => f.classId)).toEqual(rows.map((r) => r.classId));
    expect(home).toMatchObject({ dataDate: quarterMonth, openAlerts: 0, alerts: [], load: { state: 'not-started', usable: false } });
    expect(home.load).not.toHaveProperty('steps');
  });

  it('leaves a fund out of the screen once it has left the plan', async () => {
    await add({ classId: BEST.class, from: long });
    await add({ classId: WORST.class, from: long });
    await call('PATCH', `/api/plan/funds/${WORST.class}`, { to: '2020-03-31' });
    expect(((await call('GET', '/api/plan/screen')).body as PlanScreen).rows.map((r) => r.classId)).toEqual([BEST.class]);
  });

  it('records a screening in the background', async () => {
    await add({ classId: WORST.class, from: long });
    const started = await call('POST', '/api/plan/screen/run');
    expect(started.status).toBe(202);
    const done = await s.task(started.body.task_id);
    expect(done).toMatchObject({ status: 'done', error: null });
    expect((done.result as PlanScreen).rows).toHaveLength(1);
    expect(await query('SELECT quarter_end::text, class_id, passed FROM screening_results')).toEqual([{ quarter_end: quarterEnd, class_id: WORST.class, passed: false }]);
  });

  it('prints the report with the funds, the reasons and the notes', async () => {
    await call('PUT', '/api/plan', { name: 'Example Company 401(k)' });
    for (const f of [BEST, WORST]) await add({ classId: f.class, from: long });
    const r = await s.ask({ method: 'POST', url: '/api/plan/report', payload: { notes: 'Talk about costs' } });
    expect([r.statusCode, r.headers['content-type']]).toEqual([200, 'application/pdf']);
    expect(r.headers['content-disposition']).toMatch(/erisa-suite-report-\d{4}-\d{2}-\d{2}\.pdf/);
    for (const words of ['Example Company 401(k)', BEST.name, WORST.name, 'Pass', 'Fail', '1 fund to talk about', 'Talk about costs', 'lower is better']) expect(r.body).toContain(words);
    const day = /report-(\d{4})-(\d{2})-(\d{2})\.pdf/.exec(String(r.headers['content-disposition']))!.slice(1).map(Number);
    expect(r.body).toContain(`Screening report of ${new Date(Date.UTC(day[0]!, day[1]! - 1, day[2])).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' })}.`);
    expect((await s.ask({ method: 'POST', url: '/api/plan/report', payload: { notes: 5 } })).statusCode).toBe(400);
  });

  it('gives the results as an Excel file', async () => {
    for (const f of [BEST, WORST]) await add({ classId: f.class, from: long });
    await query('UPDATE share_classes SET fee_12b1 = 0.0025 WHERE class_id = $1', [WORST.class]);
    dataChanged();
    const r = await s.ask({ url: '/api/plan/results.xlsx' });
    await query('UPDATE share_classes SET fee_12b1 = NULL WHERE class_id = $1', [WORST.class]);
    expect([r.statusCode, r.headers['content-type']]).toEqual([200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
    const files = unzip(r.rawPayload);
    for (const sheet of ['Results', 'Better funds', 'Points']) expect(files.get('xl/workbook.xml')).toContain(`name="${sheet}"`);
    const all = [...files.values()].join('\n');
    for (const words of [BEST.ticker, WORST.name, 'Pass', 'Fail']) expect(all).toContain(words);

    // every figure stands under its own heading
    const { rows } = (await call('GET', '/api/plan/screen')).body as PlanScreen;
    const table = sheetRows(files, 'Results');
    for (const [i, f] of [BEST, WORST].entries()) {
      const r = rows[i]!;
      expect(table[i], f.name).toMatchObject({ Ticker: f.ticker, Fund: f.name, 'Peer group': 'U.S. large company, blend', 'Fund Score': r.score, 'Place in group': r.rank, 'Share classes in group': r.peers, Result: i === 0 ? 'Pass' : 'Fail', 'Net expense': f.expense });
    }
    expect([table[0]!['Place in group'], table[1]!['Place in group'], table[1]!['Share classes in group']]).toEqual([1, 9, 9]);
    expect(table[1]!.Remarks).toBe('Carries a 12b-1 or other distribution fee.');
    // the last of nine shares its place with nobody better
    expect(table[1]!['Share classes with the same place']).toBe(1);
    expect(sheetRows(files, 'Better funds').map((x) => [x.Ticker, x['Net expense']])).toEqual(rows[1]!.better.map((x) => [x.ticker, x.expense]));
  });

  describe('the watch list', () => {
    const screen = () => screenQuarter(worldContext(), quarterEnd, { plan: true, listIds: 'none' }, { supersede: true });
    const entries = async () => (await call('GET', '/api/watchlist')).body as Array<{ id: number; class_id: string; status: string; reason_opened: string; notes: Array<{ decision: string; note: string }> | null }>;

    it('gets a fund that fails, takes notes, and closes with a decision that changes the plan', async () => {
      await add({ classId: WORST.class, from: long });
      await add({ classId: BEST.class, from: long });
      await screen();
      const [w, ...others] = await entries();
      expect([w!.class_id, w!.status, others]).toEqual([WORST.class, 'watch', []]);
      const url = `/api/watchlist/${w!.id}/notes`;
      for (const bad of [{ decision: 'sell', note: 'A reason long enough' }, { decision: 'note', note: 'short' }, { decision: 'replace', note: 'A reason long enough' }]) expect((await call('POST', url, bad)).status).toBe(400);
      expect((await call('POST', url, { decision: 'monitor', note: 'We look again next quarter' })).body).toMatchObject({ ok: true, closed: false });
      expect((await call('POST', url, { decision: 'monitor', note: 'We look again next quarter' })).status).toBe(409);

      const { candidates } = (await call('GET', `/api/watchlist/${w!.id}/replacements`)).body as { candidates: Array<{ class_id: string }> };
      expect(candidates.length).toBeGreaterThan(0);
      expect(candidates.map((c) => c.class_id)).not.toContain(WORST.class);

      expect((await call('POST', url, { decision: 'replace', note: 'A cheaper fund with a better score', replacement_class_id: SECOND.class, effective_date: '2026-01-02' })).body).toMatchObject({ closed: true });
      const plan = (await call('GET', '/api/plan')).body as Plan;
      expect(plan.funds.find((f) => f.classId === WORST.class)!.to).toBe('2026-01-02');
      expect(plan.funds.find((f) => f.classId === SECOND.class)).toMatchObject({ from: '2026-01-02', to: null });
      const after = (await entries())[0]!;
      expect([after.status, after.notes!.map((n) => n.decision)]).toEqual(['replaced', ['monitor', 'replace']]);
      expect((await call('POST', url, { decision: 'retain', note: 'We changed our mind here' })).status).toBe(409);
    });

    it('changes nothing when the fund that takes its place is unknown', async () => {
      await add({ classId: WORST.class, from: long });
      await screen();
      const w = (await entries())[0]!;
      expect((await call('POST', `/api/watchlist/${w.id}/notes`, { decision: 'replace', note: 'A cheaper fund with a better score', replacement_class_id: 'C999999999' })).status).toBe(404);
      expect((await entries())[0]).toMatchObject({ status: 'watch', notes: null });
      expect(((await call('GET', '/api/plan')).body as Plan).funds).toMatchObject([{ classId: WORST.class, to: null }]);
    });
  });

  it('keeps a decision about an index fund above the score limit as it was written', async () => {
    await add({ classId: INDEX_FUND.class, from: long });
    const [r] = await query<{ id: number }>(`INSERT INTO score_reviews (plan_fund_id, class_id, series_id, quarter_end, score, score_limit) SELECT id, class_id, series_id, $1, 40, 25 FROM plan_funds RETURNING id`, [quarterEnd]);
    expect((await call('GET', '/api/score-reviews')).body).toMatchObject([{ class_id: INDEX_FUND.class, score: 40, status: 'open', ticker: INDEX_FUND.ticker }]);
    const url = `/api/score-reviews/${r!.id}/decision`;
    for (const bad of [{ decision: 'sell', note: 'A reason long enough' }, { decision: 'retain', note: 'short' }]) expect((await call('POST', url, bad)).status).toBe(400);
    expect((await call('POST', url, { decision: 'watchlist', note: 'It follows its index badly' })).body).toMatchObject({ ok: true, recorded: { decision: 'watchlist' } });
    expect((await call('POST', url, { decision: 'retain', note: 'We changed our mind here' })).status).toBe(409);
    expect((await call('GET', '/api/watchlist?status=watch')).body).toMatchObject([{ class_id: INDEX_FUND.class, reason_opened: expect.stringContaining('It follows its index badly') }]);
  });

  it('says on the report and in the Excel file that older history is still loading, only as long as it is', async () => {
    await add({ classId: BEST.class, from: long });
    const words = 'Older history was still loading when this was made. Peer groups, scores and results can still change.';
    const both = async () => {
      const report = (await s.ask({ method: 'POST', url: '/api/plan/report', payload: {} })).body;
      const excel = [...unzip((await s.ask({ url: '/api/plan/results.xlsx' })).rawPayload).values()].join('\n');
      return [report.includes(words), excel.includes(words)];
    };
    await query("INSERT INTO first_load (state, usable_at, started_at) VALUES ('running', now(), now())");
    try {
      expect(await both()).toEqual([true, true]);
      await query("UPDATE first_load SET state = 'done'");
      expect(await both()).toEqual([false, false]);
    } finally { await query('DELETE FROM first_load'); }
  });

  it('while the list of funds is loading, an unknown ticker is not called wrong', async () => {
    const unknown = () => call('POST', '/api/plan/funds', { ticker: 'NOPEX' });
    expect((await unknown()).status).toBe(404);
    await query("INSERT INTO first_load (state, started_at) VALUES ('running', now())");
    try {
      const r = await unknown();
      expect([r.status, JSON.stringify(r.body)]).toEqual([409, expect.stringContaining('The list of funds is still loading.')]);
      await query("INSERT INTO first_load_steps (id, state) VALUES ('tickers', 'done')");
      expect((await unknown()).status).toBe(404);
    } finally { await query('DELETE FROM first_load'); await query('DELETE FROM first_load_steps'); }
  });

  it('says that scores are missing before the first load is through', async () => {
    await add({ classId: BEST.class, from: long });
    await query('CREATE TABLE scores_away AS SELECT * FROM fund_scores');
    await query('DELETE FROM fund_scores');
    dataChanged();
    try {
      expect((await call('GET', '/api/plan/screen')).body).toMatchObject({ asOf: null, rows: [{ classId: BEST.class, result: 'none', reasons: ['The first Fund Scores are not there yet.'] }] });
      expect((await call('POST', '/api/plan/screen/run')).status).toBe(409);
    } finally {
      await query('INSERT INTO fund_scores SELECT * FROM scores_away');
      await query('DROP TABLE scores_away');
      dataChanged();
    }
  });
});
