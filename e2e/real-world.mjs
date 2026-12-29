// The real server with the invented funds of made-up-data.mjs in its database. The program itself works out the scores,
// the screens and the two lists; only what the internet would bring is written in here.
//   /__play?scenario=<name>&open=<address> starts over with a fresh copy of a prepared database:
//   setup    first start: nothing is filled in; the first load runs with pretended jobs
//   load     the first load is running; only names and tickers are there
//   filling  the first scores are there, older history still loads
//   failed   the first load stopped; it goes on when asked
//   limit    the first scores are there, and Tiingo's limit was reached
//   empty    everything is loaded, the plan has no funds
//   full     everything is loaded, the plan has 13 funds
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/api/app.ts';
import { BackgroundTasks } from '../src/api/tasks.ts';
import { readEnv } from '../src/config/settings.ts';
import { migrate } from '../src/db/migrate.ts';
import { bulkInsert, closePool, getPool, query } from '../src/db/pool.ts';
import { localDate } from '../src/engine/business-days.ts';
import { addMonths } from '../src/ingest/tsv.ts';
import { createContext } from '../src/jobs/context.ts';
import { rebuildBestFunds } from '../src/lists/best-funds.ts';
import { rebuildPopularIndex } from '../src/lists/popular-index.ts';
import { FirstLoad } from '../src/load/first-load.ts';
import { LOAD_STEPS } from '../src/load/steps.ts';
import { pdfPrinter } from '../src/pdf/print.ts';
import { ensurePlan } from '../src/plans/plan.ts';
import { lastCompletedQuarterEnd } from '../src/plans/screen-job.ts';
import { rollups, scoreMonth } from '../src/scoring/score-job.ts';
import { readTiingoKey, writeTiingoKey } from '../src/setup/secrets.ts';
import { saveContact, setupDone, tiingoPlanOf } from '../src/setup/store.ts';
import { dataChanged } from '../src/universe/universe.ts';
import { PretendRunner } from '../test/helpers/server.ts';
import { makeWorld, wave } from './made-up-data.mjs';

const { funds, groups } = makeWorld();
const QUARTER = lastCompletedQuarterEnd();
const NEWEST = `${QUARTER.slice(0, 7)}-01`;
/** Months with scores: the newest and those before it. */
const SCORED = 6;
const NAMES = { setup: 'erisa_pages_setup', empty: 'erisa_pages_empty', full: 'erisa_pages_full', now: 'erisa_pages_now' };
/** The database each scenario starts from, and for a load that is not done the number of steps behind it. */
const SCENARIOS = { setup: { from: 'setup' }, load: { from: 'empty', at: 5 }, filling: { from: 'empty', at: 20 }, failed: { from: 'empty', at: 8, failed: 'The SEC did not answer three times in a row. Check your internet connection.' }, limit: { from: 'empty', at: 16, limit: "The Tiingo plan's limit for this hour is reached. 17 funds are left; the program goes on by itself at about 2:50 PM." }, empty: { from: 'empty' }, full: { from: 'full' } };
const quiet = () => undefined;
const daysAgo = (n) => localDate(new Date(Date.now() - n * 86_400_000));
const pick = (group, i) => funds.filter((f) => f.peer_group_code === group && f.is_lowest_cost)[i];

// ---- databases ----
let server = '';
const urlOf = (name) => { const u = new URL(server); u.pathname = `/${name}`; return u.toString(); };
async function onServer(...lines) {
  const c = new pg.Client({ connectionString: server });
  await c.connect();
  try { for (const l of lines) await c.query(l); } finally { await c.end(); }
}
/** The program's connections, whichever database is in use: parts of the program keep the object they first got. */
const db = new Proxy({}, { get: (_, key) => { const pool = getPool(); const v = pool[key]; return typeof v === 'function' ? v.bind(pool) : v; } });
const context = async () => ({ ...(await createContext(quiet)), db });
async function use(name) { await closePool(); process.env.DATABASE_URL = urlOf(name); dataChanged(); }
const copyOf = (from, to) => onServer(`DROP DATABASE IF EXISTS ${to} WITH (FORCE)`, `CREATE DATABASE ${to} TEMPLATE ${from}`);

// ---- rows ----
/** What a series says once, taken from its share classes. */
function seriesOf() {
  const out = new Map();
  for (const f of funds) {
    const s = out.get(f.series_id) ?? { ...f, classes: [], assets: null };
    s.classes.push(f);
    if (f.latest_net_assets !== null) s.assets = (s.assets ?? 0) + f.latest_net_assets;
    out.set(f.series_id, s);
  }
  return [...out.values()];
}
const isStock = (f) => ['equity', 'real_assets'].includes(f.group[8]);
const mixOf = (f) => (f.fund_type === 'cash' ? [0, 0, 97] : f.fund_type === 'target_date' ? [68, 29, 3] : isStock(f) ? [97, 0, 3] : [0, 97, 3]);

async function fillMarket() {
  await bulkInsert('peer_groups', { code: 'text', name: 'text', asset_class: 'text', benchmark_code: 'text', active: 'boolean' }, groups.map((g) => ({ code: g[0], name: g[1], asset_class: g[8], benchmark_code: g[3][0], active: true })), '(code) DO UPDATE SET active = true, name = EXCLUDED.name', db);
  const months = Array.from({ length: 130 }, (_, i) => addMonths(NEWEST, -i));
  await bulkInsert('tbill_rates', { rate_date: 'date', bill_4w: 'numeric', bill_13w: 'numeric' }, months.map((m) => ({ rate_date: `${m.slice(0, 8)}20`, bill_4w: 3, bill_13w: 3.1 })), 'DO NOTHING', db);
  const series = seriesOf();
  const own = (s) => ({
    series_id: s.series_id, name: s.unnamed ? null : s.name, adviser_name: s.family, is_etf: s.is_etf ?? false, is_index: s.is_index, is_money_market: s.fund_type === 'cash', is_target_date: s.fund_type === 'target_date', index_tracked: s.index_tracked, vehicle: s.is_etf ? 'etf' : 'mutual_fund',
    peer_group_code: s.peer_group_code, peer_rule: s.peer_group_code ? 'holdings' : null, peer_reason: s.peer_group_code ? 'Its newest holdings are of this kind.' : null, history_months: s.months, latest_net_assets: s.is_index && s.assets ? Math.max(s.assets, 1.4e9) : s.assets, latest_net_assets_date: s.assets ? QUARTER : null,
    inception_date: s.inception_date, first_nport_month: addMonths(NEWEST, 1 - s.months), lowest_cost_class_id: s.classes.find((c) => c.is_lowest_cost)?.class_id ?? null,
  });
  // a fund for each benchmark: the scores measure the others against it
  const marks = (await query('SELECT code, name, etf_ticker, asset_class FROM benchmarks ORDER BY code', [], db)).map((b, i) => {
    const g = groups.find((x) => x[3][0] === b.code);
    const cls = { class_id: `C92${String(i).padStart(7, '0')}`.slice(0, 10), ticker: b.etf_ticker, class_name: 'Stand-in Shares', net_expense_ratio: 0.0004, gross_expense_ratio: 0.0004, fee_12b1: null, is_lowest_cost: true, monthly: months.slice(0, 74).map((_, k) => Number(((g?.[4] ?? 0.05) / 12 + wave(k, i, b.asset_class === 'cash' ? 0.0002 : b.asset_class === 'fixed_income' ? 0.006 : 0.02)).toFixed(6))) };
    return { code: b.code, series_id: `S92${String(i).padStart(7, '0')}`.slice(0, 10), name: `Example Stand-in for ${b.name}`, family: 'Example Index Company', is_etf: true, is_index: true, index_tracked: b.name, peer_group_code: null, months: 74, assets: 5e9, inception_date: '2010-01-04', fund_type: 'index', group: [], classes: [cls], bond: b.asset_class !== 'equity' };
  });
  const all = [...series, ...marks];
  await bulkInsert('funds', { series_id: 'text', name: 'text', adviser_name: 'text', is_etf: 'boolean', is_index: 'boolean', is_money_market: 'boolean', is_target_date: 'boolean', index_tracked: 'text', vehicle: 'text', peer_group_code: 'text', peer_rule: 'text', peer_reason: 'text', history_months: 'int', latest_net_assets: 'numeric', latest_net_assets_date: 'date', inception_date: 'date', first_nport_month: 'date', lowest_cost_class_id: 'text' }, all.map(own), 'DO NOTHING', db);
  const classes = all.flatMap((s) => s.classes.map((c) => ({ ...c, series_id: s.series_id, cash: s.fund_type === 'cash', inception_date: c.inception_date ?? s.inception_date, first_return_month: addMonths(NEWEST, 1 - c.monthly.length) })));
  await bulkInsert('share_classes', { class_id: 'text', series_id: 'text', ticker: 'text', class_name: 'text', inception_date: 'date', first_return_month: 'date', net_expense_ratio: 'numeric', gross_expense_ratio: 'numeric', fee_12b1: 'numeric', is_lowest_cost: 'boolean' }, classes, 'DO NOTHING', db);
  await bulkInsert('class_monthly_returns', { class_id: 'text', month: 'date', source: 'text', ret: 'numeric' }, classes.flatMap((c) => c.monthly.map((ret, i) => ({ class_id: c.class_id, month: months[i], source: c.cash ? 'nmfp' : 'nport', ret }))), 'DO NOTHING', db);
  for (const m of marks) await query('UPDATE benchmarks SET class_id = $2 WHERE code = $1', [m.code, m.classes[0].class_id], db);
  await bulkInsert('fund_profile', { series_id: 'text', as_of: 'date', holdings_count: 'int', long_value: 'numeric', equity_pct: 'numeric', bond_pct: 'numeric', cash_pct: 'numeric', other_pct: 'numeric', fund_of_funds_pct: 'numeric', us_pct: 'numeric', foreign_pct: 'numeric', emerging_pct: 'numeric', us_equity_pct: 'numeric', foreign_equity_pct: 'numeric', foreign_bond_pct: 'numeric', size_percentile: 'numeric', style_score: 'numeric', cap_coverage_pct: 'numeric', avg_years_to_maturity: 'numeric' },
    series.map((s) => { const [e, b, c] = mixOf(s); const abroad = /^INTL|^EMERGING/.test(s.peer_group_code) ? 95 : s.fund_type === 'target_date' ? 27 : 4; return { series_id: s.series_id, as_of: QUARTER, holdings_count: 214, long_value: 1e9, equity_pct: e, bond_pct: b, cash_pct: c, other_pct: 0, fund_of_funds_pct: 0, us_pct: 100 - abroad, foreign_pct: abroad, emerging_pct: s.peer_group_code === 'EMERGING' ? 90 : 2, us_equity_pct: e * (1 - abroad / 100), foreign_equity_pct: (e * abroad) / 100, foreign_bond_pct: 0, size_percentile: e ? 14 : null, style_score: e ? 0.1 : null, cap_coverage_pct: e ? 95 : null, avg_years_to_maturity: b > 90 ? 7.8 : null }; }), 'DO NOTHING', db);
  await bulkInsert('manager_parses', { series_id: 'text', accession: 'text', filed: 'date', status: 'text', managers: 'int', dated: 'int' }, series.map((s) => ({ series_id: s.series_id, accession: 'made-up', filed: daysAgo(200), status: 'ok', managers: 1, dated: 1 })), 'DO NOTHING', db);
  await bulkInsert('managers', { series_id: 'text', name: 'text', start_year: 'int', start_month: 'int', accession: 'text', filed: 'date', confidence: 'numeric' }, series.map((s, i) => ({ series_id: s.series_id, name: s.manager[0], start_year: s.manager[1], start_month: 1, accession: 'made-up', filed: daysAgo(200), confidence: i % 9 === 3 ? 0.6 : 0.95 })), 'DO NOTHING', db);
  await bulkInsert('ncen_facts', { series_id: 'text', accession: 'text', period_end: 'date', is_index: 'boolean', index_return_diff_before: 'numeric', index_return_diff_after: 'numeric', index_stddev_before: 'numeric', index_stddev_after: 'numeric' },
    series.filter((s) => s.is_index).flatMap((s) => [0, 1, 2].map((y) => { const cost = (s.classes.find((c) => c.is_lowest_cost).net_expense_ratio ?? 0) * 100; return { series_id: s.series_id, accession: `made-up-${y}`, period_end: `${Number(QUARTER.slice(0, 4)) - y}-06-30`, is_index: true, index_return_diff_before: s.trails, index_return_diff_after: Number((s.trails - cost).toFixed(4)), index_stddev_before: 0.08, index_stddev_after: 0.08 }; })), 'DO NOTHING', db);
  await query("INSERT INTO index_names (series_id, accession, period_end, index_kind, index_name) SELECT series_id, 'made-up', $1, 'broad', index_tracked FROM funds WHERE is_index AND peer_group_code IS NOT NULL", [QUARTER], db);
  await query('INSERT INTO peer_runs (as_of, finished_at, settings, summary) VALUES ($1, now(), $2, $3)', [QUARTER, '{}', JSON.stringify({ groups: groups.length, funds: series.length, unassigned: 0, overrides: 0, merged: 0, flagged: 0 })], db);

  const ctx = await context();
  for (let i = SCORED - 1; i >= 0; i -= 1) await scoreMonth(ctx, addMonths(NEWEST, -i), null, true);
  await rollups(ctx, NEWEST);
  await rebuildBestFunds(ctx);
  await rebuildPopularIndex(ctx);

  await query("INSERT INTO first_load (id, state, started_at, usable_at, finished_at, seconds) VALUES (true, 'done', now() - interval '20 days', now() - interval '20 days', now() - interval '19 days', 10400)", [], db);
  for (const s of LOAD_STEPS) await query("INSERT INTO first_load_steps (id, state, done, total, unit, started_at, seconds) VALUES ($1, 'done', 240, 240, 'files', now() - interval '20 days', 400)", [s.id], db);
  for (const [bundle, days] of [['quarterly', 21], ['monthly', 24], ['daily', 0]]) await query("INSERT INTO scheduled_runs (bundle, started_at, finished_at, status) VALUES ($1, now() - make_interval(days => $2), now() - make_interval(days => $2), 'ok')", [bundle, days], db);
  for (const [job, days, status, counts, message] of [['score', 20, 'ok', { fund_scores: 224, scored: 196 }, null], ['vendor-returns', 1, 'partial', { loaded: 23, waiting: 1 }, 'the hourly limit was reached, one fund waits'], ['alerts', 1, 'ok', { funds: 17, alerts: 2 }, null]]) {
    await query('INSERT INTO ingest_runs (job, params, started_at, finished_at, status, row_counts, message) VALUES ($1, $2, now() - make_interval(days => $3), now() - make_interval(days => $3), $4, $5, $6)', [job, '{}', days, status, JSON.stringify(counts), message], db);
  }
  const fresh = [['scores', 'Fund scores', 'June', 'pass', 'Scored through the newest month'], ['ncen', 'Fund facts (Form N-CEN)', null, 'warning', 'The next file of the SEC is late.']];
  await query("INSERT INTO freshness_checks (overall, items) VALUES ('warning', $1)", [JSON.stringify(fresh.map(([key, label, value, status, detail]) => ({ key, label, value, status, detail })))], db);
}

/** The plan and all a person does with it, through the program's own addresses. */
async function fillPlan(ask) {
  const send = async (method, url, payload) => {
    const r = await ask({ method, url, payload });
    if (r.statusCode >= 400) throw new Error(`${method} ${url} answered ${r.statusCode}: ${r.body}`);
    const body = r.json();
    if (r.statusCode !== 202) return body;
    for (;;) {
      const t = (await ask({ url: `/api/tasks/${body.task_id}` })).json();
      if (t.status === 'done') return t.result;
      if (t.status === 'failed') throw new Error(`${url}: ${t.error}`);
      await new Promise((r) => { setTimeout(r, 50); });
    }
  };
  await send('PUT', '/api/settings/screening.scoreLimit', { value: 30, note: 'Agreed by the committee.' });
  await send('PUT', '/api/plan', { name: 'Example Company 401(k) Plan', notes: 'The committee meets each February, May, August and November.' });
  const rows = [['US_LARGE_BLEND', 0], ['US_LARGE_GROWTH', 4], ['US_LARGE_VALUE', 5], ['US_MID_BLEND', 1], ['US_SMALL_BLEND', 3], ['INTL_LARGE_BLEND', 6], ['BOND_CORE', 2], ['BOND_TIPS', 4], ['MONEY_MARKET', 1], ['TDF_2035', 2], ['TDF_2050', 2], ['REAL_ESTATE', 7]];
  for (const [g, i] of rows) await send('POST', '/api/plan/funds', { classId: pick(g, i).class_id, from: '2022-01-03', note: g === 'US_LARGE_GROWTH' ? 'Look again in May.' : null });
  const old = pick('EMERGING', 5).class_id;
  await send('POST', '/api/plan/funds', { classId: old, from: '2019-06-03' });
  await send('PATCH', `/api/plan/funds/${old}`, { to: '2024-12-31', note: 'Replaced after three weak years.' });
  await send('POST', '/api/plan/screen/run');
  const open = await send('GET', '/api/watchlist?status=watch');
  if (!open.length) throw new Error('No fund of the made-up plan is on the watch list.');
  await send('POST', `/api/watchlist/${open[0].id}/notes`, { decision: 'monitor', note: 'The manager changed last year. We wait for two more quarters.' });
  await send('GET', `/api/watchlist/${open[0].id}/replacements?limit=5`);
  const look = await send('POST', '/api/lists', { name: 'Funds to look at', description: 'Possible funds for the next committee meeting', text: [['US_LARGE_GROWTH', 3], ['US_LARGE_GROWTH', 6], ['US_LARGE_VALUE', 3], ['REAL_ESTATE', 4], ['US_LARGE_BLEND', 7]].map(([g, i]) => pick(g, i).ticker).join(' ') });
  await send('POST', `/api/lists/${look.id}/screen`);
  await send('POST', '/api/lists', { name: 'Low-cost bond funds', text: `${pick('BOND_CORE', 0).ticker} ${pick('BOND_CORE', 1).ticker}` });
  await send('POST', '/api/screens', { name: 'Low-cost index funds', filters: { management: 'index', expenseMax: '0.001' }, sort_key: 'net_expense_ratio', sort_dir: 'asc' });
  await send('POST', '/api/manual-funds', {
    vehicle: 'stable_value', name: 'Copper Lantern Stable Value Account', identifier: 'CLSVA', trustee: 'Example Trust Company', manager_firm: 'Copper Lantern Funds', peer_group_code: 'MONEY_MARKET', fund_type: 'cash', inception_date: '2012-04-02', net_expense_ratio: 0.0034, gross_expense_ratio: 0.0034, management_fee: 0.0022, net_assets: 412000000, net_assets_date: QUARTER, fact_sheet_date: QUARTER,
    fact_sheet_source: 'Quarterly fact sheet of the trustee', trailing_returns: { ret1y: 0.0311, ret3y: 0.0287, ret5y: 0.0254, ret10y: 0.0231, since_inception: 0.0229 }, calendar_returns: { 2023: 0.0262, 2024: 0.0288, 2025: 0.0301 }, holdings_mix: { equity_pct: 0, bond_pct: 94, cash_pct: 6, other_pct: 0, us_pct: 96, foreign_pct: 4, emerging_pct: 0 }, managers: [{ name: 'Robin Sample', since_year: 2017 }],
  });
  const alert = (days, kind, i, title, detail, more = {}) => { const f = pick(...rows[i]); return { alert_date: daysAgo(days), kind, severity: more.severity ?? 'review', series_id: f.series_id, class_id: f.class_id, ticker: f.ticker, fund_name: f.name, title: more.title ?? `${f.ticker}: ${title}`, detail, likely_event: more.likely ?? null, evidence: JSON.stringify(more.evidence ?? {}), dedupe_key: `${kind} ${i}` }; };
  await bulkInsert('alerts', { alert_date: 'date', kind: 'text', severity: 'text', series_id: 'text', class_id: 'text', ticker: 'text', fund_name: 'text', title: 'text', detail: 'text', likely_event: 'text', evidence: 'jsonb', dedupe_key: 'text' }, [
    alert(1, 'filing', 1, '', 'Ember Valley Growth Fund is named in the filing. It says: "plan of reorganization"', { title: 'New filing by Ember Valley Funds (form 497), likely about a merger', severity: 'urgent', likely: 'merger', evidence: { url: 'https://www.sec.gov/', form: '497' } }),
    alert(2, 'price_trail_1m', 5, 'trailed its benchmark by 2.40% over one month', 'Fund -1.10% versus benchmark 1.30%'), alert(4, 'price_trail_1d', 2, 'trailed its benchmark by 1.20% in one day', 'Fund -0.90% versus benchmark 0.30%'),
    alert(9, 'price_stale', 11, 'price is 6 business days old', 'Tiingo has sent no newer price.'), alert(40, 'tracking_error_rising', 3, 'tracking error rising (0.41 to 1.02 percentage points)', 'Annualized tracking error over the last 20 trading days versus the prior 60'),
  ], 'DO NOTHING', db);
  const closed = (await query("SELECT id FROM alerts WHERE kind = 'tracking_error_rising'", [], db))[0];
  await send('POST', `/api/alerts/${closed.id}/close`, { outcome: 'note only', note: 'The fund changed its index in May. This is expected.' });
}

/** Sets the first load back to a step, and takes away what the steps after it bring. */
async function setBack({ at, failed, limit }) {
  const usable = LOAD_STEPS[at].stage === 2;
  await query("UPDATE first_load SET state = $1, message = $2, started_at = now() - interval '47 minutes', usable_at = CASE WHEN $3 THEN now() - interval '5 minutes' END, finished_at = NULL, seconds = $4", [failed ? 'failed' : 'running', failed ? `"${LOAD_STEPS[at].label}" did not finish: ${failed}` : null, usable, at * 130], db);
  await query('DELETE FROM first_load_steps WHERE id = ANY($1)', [LOAD_STEPS.slice(failed ? at + 1 : at).map((x) => x.id)], db);
  if (failed) await query("UPDATE first_load_steps SET state = 'failed', done = 84, message = $2 WHERE id = $1", [LOAD_STEPS[at].id, failed], db);
  await query("UPDATE first_load_steps SET state = 'skipped', message = 'Needs Tiingo''s business plan.' WHERE id = 'vendor-universe'", [], db);
  if (limit) await query("UPDATE first_load_steps SET message = $1 WHERE id = 'vendor-returns'", [limit], db);
  await query("TRUNCATE scheduled_runs, freshness_checks", [], db);
  if (usable) return;
  await query('TRUNCATE fund_scores, score_rollups, peer_runs, peer_assignments, fund_list_items, fund_lists, fund_profile, managers, class_monthly_returns CASCADE', [], db);
  await query('UPDATE funds SET peer_group_code = NULL, peer_reason = NULL, peer_rule = NULL, latest_net_assets = NULL, latest_net_assets_date = NULL, lowest_cost_class_id = NULL', [], db);
  await query('UPDATE share_classes SET net_expense_ratio = NULL, gross_expense_ratio = NULL, fee_12b1 = NULL, is_lowest_cost = NULL', [], db);
}

// ---- the program ----
/** Tiingo's answer to a key, by what the made-up key says. */
async function pretendTiingo(_url, o) {
  const key = String(o?.headers?.Authorization ?? '');
  if (/offline/.test(key)) throw new TypeError('fetch failed');
  return Response.json(/limit|wrong/.test(key) ? { detail: 'Invalid token.' } : { ticker: 'SPY' }, { status: /limit/.test(key) ? 429 : /wrong/.test(key) ? 403 : 200 });
}
/** A job that takes a moment and says how far it is. */
const pretend = async (_name, _params, opts) => {
  for (let done = 1; done <= 6; done += 1) {
    if (opts.signal?.aborted) return { status: 'stopped' };
    opts.onProgress?.({ done, total: 6, unit: 'files' });
    await new Promise((r) => { setTimeout(r, 60); });
  }
  return { counts: { funds: 12 } };
};

/** A job that never ends by itself, so that a page of a running load stands still. */
const hold = async (_name, _params, { signal, onProgress } = {}) => {
  onProgress?.({ done: 91, total: 240, unit: 'files' });
  if (!signal?.aborted) await new Promise((r) => { signal?.addEventListener('abort', r, { once: true }); });
  return { status: 'stopped' };
};

async function program(root, folder, work = pretend) {
  process.env.DATA_FOLDER = folder;
  const env = readEnv();
  const failed = (e, where) => console.error(where, e);
  const runner = new PretendRunner(work);
  const tasks = new BackgroundTasks(db, failed);
  const load = new FirstLoad({ db, runner, sources: async () => ({ key: readTiingoKey(folder) !== null, business: (await tiingoPlanOf(db)) === 'business' }), log: quiet });
  const app = await buildApp({
    db, env, load, runner, tasks, printPdf: pdfPrinter(env), fetch: pretendTiingo, webFolder: path.join(root, 'dist', 'web'), licencesFile: path.join(root, 'dist', 'server', 'licences.txt'), log: (event, facts) => { if (event === 'error') console.error(event, facts); },
    ctxOf: context, scheduledWork: () => null, ready: async () => true, busyText: async () => null, stop: quiet,
  });
  await app.ready();
  return { app, load, close: async () => { await load.shutdown(); await tasks.shutdown(); await app.close(); } };
}

export async function start({ root, port, database }) {
  server = database;
  const folders = path.join(root, 'test-results', 'real-data');
  rmSync(folders, { recursive: true, force: true });
  mkdirSync(folders, { recursive: true });
  const folder = () => mkdtempSync(path.join(folders, 'run-'));
  const began = Date.now();
  const saidSo = (what) => console.log(`${((Date.now() - began) / 1000).toFixed(1)} s: ${what}`);
  await onServer(...Object.values(NAMES).flatMap((n) => [`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`]), `CREATE DATABASE ${NAMES.setup}`);
  await use(NAMES.setup);
  await migrate(path.join(root, 'db', 'migrations'));
  await ensurePlan(db);
  await closePool();
  await copyOf(NAMES.setup, NAMES.empty);
  await use(NAMES.empty);
  await saveContact(db, { name: 'Pat Example', email: 'pat@example.com' }, true);
  await fillMarket();
  saidSo('the market is scored');
  await closePool();
  await copyOf(NAMES.empty, NAMES.full);
  await use(NAMES.full);
  const first = await program(root, folder());
  await fillPlan((o) => first.app.inject({ ...o, headers: { host: `127.0.0.1:${port}` } }));
  await first.close();
  await closePool();
  saidSo('the plan is screened');

  let now = null;
  // A page that is being left may still ask questions while the scene changes. In real use the database never goes away
  // under an open page, so here such a question is never answered by a database that is closing or by the next scene:
  // questions on the way are answered first, and later ones get no answer; the browser drops them when the next page opens.
  const onTheWay = new Set();
  let changes = 0;
  let turn = Promise.resolve();
  async function play(scenario) {
    for (const until = Date.now() + 5000; onTheWay.size > 0 && Date.now() < until;) await new Promise((done) => setTimeout(done, 5));
    if (now) await now.close();
    // work for a question whose page has gone still reads the database: it ends first
    const reading = () => { const pool = getPool(); return pool.totalCount > pool.idleCount || pool.waitingCount > 0; };
    for (const until = Date.now() + 5000; reading() && Date.now() < until;) await new Promise((done) => setTimeout(done, 5));
    await closePool();
    const part = SCENARIOS[scenario];
    await copyOf(NAMES[part.from], NAMES.now);
    await use(NAMES.now);
    if (part.at) await setBack(part);
    const data = folder();
    if (await setupDone(db)) writeTiingoKey(data, 'made-up-key-that-works-7f3c');
    now = await program(root, data, part.at ? hold : pretend);
    if (part.at) await now.load.resume();
  }
  await play('full');
  createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname !== '/__play') {
      if (changes > 0) return;
      onTheWay.add(res);
      res.once('close', () => onTheWay.delete(res));
      now.app.routing(req, res);
      return;
    }
    const scenario = url.searchParams.get('scenario') ?? 'full';
    if (!(scenario in SCENARIOS)) { res.writeHead(400).end(`Scenarios: ${Object.keys(SCENARIOS).join(', ')}`); return; }
    changes += 1;
    const played = turn.then(() => play(scenario));
    turn = played.then(quiet, quiet).then(() => { changes -= 1; });
    turn.then(() => played).then(() => res.writeHead(302, { location: url.searchParams.get('open') ?? '/' }).end(), (e) => { console.error(e); res.writeHead(500).end(String(e)); });
  }).listen(port, '127.0.0.1', () => saidSo(`the real server with made-up rows is on http://127.0.0.1:${port}  (/__play?scenario=${Object.keys(SCENARIOS).join('|')})`));
}
