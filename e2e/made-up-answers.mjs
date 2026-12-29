// The answers of the made-up server: invented funds in memory, one state for each browser. The scores, the tests, the
// words and the limits are worked out by the program's own functions; what the program reads from its database is put
// together here. answers.spec.ts holds every answer against the real server.
//   /__play?scenario=<name>&open=<address> starts a scenario for this browser. Scenarios:
//   setup    first start: nothing is filled in; after saving, the first load runs for some seconds
//   load     the first load is running and there are no funds yet
//   filling  the first scores are there, older history still loads
//   failed   the first load stopped
//   limit    the first scores are there, and Tiingo's limit was reached
//   empty    everything is loaded, the plan has no funds
//   full     everything is loaded, the plan has 13 funds
//   prices   the same, and the prices of the funds were not checked lately
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { OUTCOMES } from '../src/alerts/outcomes.ts';
import { at as valueAt } from '../src/api/routes/settings.ts';
import { priceNoteOf } from '../src/alerts/price-note.ts';
import { CLOSING } from '../src/api/routes/watchlist.ts';
import { platformEntries } from '../src/api/routes/platforms.ts';
import { localStamp, PAGE_JOBS } from '../src/api/routes/work.ts';
import { dateProblem, listLimit, writtenNote } from '../src/api/limits.ts';
import { zipOne } from '../src/backup/zip.ts';
import { PROGRAM_ID, PROGRAM_VERSION } from '../src/config/names.ts';
import { Refusal } from '../src/config/refusal.ts';
import { settingRangeProblem } from '../src/config/setting-ranges.ts';
import { resetRefusal, setPath, unsetPath } from '../src/config/settings-store.ts';
import { buildSettings, defaultSettings, listSettingPaths } from '../src/config/settings.ts';
import { isRealDate, localDate } from '../src/engine/business-days.ts';
import { compositionOf, rollingAverage, scoreGroup } from '../src/engine/score.ts';
import { defaultTerms, reviewScoreWords, screenFund, screeningFor, screenTargetDateSeries, scoreReviewOf } from '../src/engine/screen.ts';
import { median, percentileRank } from '../src/engine/stats.ts';
import { basisOf } from '../src/plans/plan-screen.ts';
import { inferFundType, readTickerList, suiteNameOf } from '../src/engine/tickers.ts';
import { describeFilters, isSortKey, parseFilters, sortRows } from '../src/engine/universe-filters.ts';
import { buildWorkbook } from '../src/export/xlsx.ts';
import { BEST_FUNDS_DESCRIPTION, BEST_FUNDS_LIST_NAME, BEST_FUNDS_PURPOSE, chooseForGroup } from '../src/lists/best-funds.ts';
import { buildIndex, categoryOf, describeChange, INDEX_CATEGORIES, POPULAR_INDEX_LIST_NAME, POPULAR_INDEX_PURPOSE, popularIndexOf } from '../src/lists/popular-index.ts';
import { INTL_US_FIGURES_NOTE, usFiguresHiddenFor } from '../src/funds/fund-sheet.ts';
import { popularIndexNoteOf } from '../src/lists/rule-notes.ts';
import { LOAD_STEPS } from '../src/load/steps.ts';
import { suggestPeerGroup, validateManualFund, VEHICLE_LABEL } from '../src/manual/manual-funds.ts';
import { remarksOf, resultOf } from '../src/plans/plan-screen.ts';
import { roleOf } from '../src/plans/plan.ts';
import { failureReason, indexLimitKindOfGroup, lastCompletedQuarterEnd, yearsBetween } from '../src/plans/screen-job.ts';
import { BUNDLES, isOverdue, nextDue } from '../src/scheduler/bundles.ts';
import { keyHint } from '../src/setup/secrets.ts';
import { contactProblem } from '../src/setup/store.ts';
import { keyProblem, testTiingoKey } from '../src/vendors/tiingo.ts';
import { makeWorld, wave } from './made-up-data.mjs';

const SCENARIOS = ['setup', 'load', 'filling', 'failed', 'limit', 'empty', 'full', 'prices'];
const { funds, groups } = makeWorld();
const QUARTER = lastCompletedQuarterEnd();
const NEWEST = `${QUARTER.slice(0, 7)}-01`;
/** Months with scores: the newest and those before it. */
const SCORED = 6;
const monthsBack = (n) => new Date(Date.UTC(Number(NEWEST.slice(0, 4)), Number(NEWEST.slice(5, 7)) - 1 - n, 1)).toISOString().slice(0, 10);
const now = () => new Date().toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const today = () => localDate();
const refuse = (status, words) => { throw new Refusal(words, status); };
const groupOf = (code) => groups.find((g) => g[0] === code);
const words = (v) => (typeof v === 'string' ? v.trim() : '') || null;
const number = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

// ---- facts of a fund, and its scores ----
const mixOf = (f) => (f.fund_type === 'cash' ? [0, 0, 97] : f.fund_type === 'target_date' ? [68, 29, 3] : ['equity', 'real_assets'].includes(f.group[8]) ? [97, 0, 3] : [0, 97, 3]);
const abroadOf = (f) => (/^INTL|^EMERGING/.test(f.peer_group_code) ? 95 : f.fund_type === 'target_date' ? 27 : 4);
const profileOf = (f) => {
  const [e, b, c] = mixOf(f); const abroad = abroadOf(f);
  return { equity_pct: e, bond_pct: b, cash_pct: c, other_pct: 0, us_pct: 100 - abroad, foreign_pct: abroad, emerging_pct: f.peer_group_code === 'EMERGING' ? 90 : 2, size_percentile: e ? 14 : null, style_score: e ? 0.1 : null, avg_years_to_maturity: b > 90 ? 7.8 : null, holdings_count: 214, cap_coverage_pct: e ? 95 : null };
};
for (const [i, f] of funds.entries()) {
  const both = funds.filter((x) => x.series_id === f.series_id);
  const assets = both.every((x) => x.latest_net_assets === null) ? null : both.reduce((n, x) => n + (x.latest_net_assets ?? 0), 0);
  Object.assign(f, { is_manual: false, is_etf: false, is_money_market: f.fund_type === 'cash', is_target_date: f.fund_type === 'target_date', vehicle: 'mutual_fund', net_assets: assets, sure: Math.floor(i / 2) % 9 !== 3 });
}
for (const f of funds) f.series_assets = f.is_index && f.net_assets !== null ? Math.max(f.net_assets, 1.4e9) : f.net_assets;
/** The scores of one group in one month, by the program's own rules. */
function scoreMonthOf(g, back) {
  const place = groups.indexOf(g);
  const benchmark = Array.from({ length: 74 }, (_, k) => g[4] / 12 + wave(k, place, g[8] === 'cash' ? 0.0002 : g[8] === 'fixed_income' ? 0.006 : 0.02)).slice(back, back + 60).reverse();
  const inputs = funds.filter((f) => f.peer_group_code === g[0]).map((f) => {
    const p = profileOf(f);
    const comp = compositionOf(g[8], g[0], { equityPct: p.equity_pct, bondPct: p.bond_pct, cashPct: p.cash_pct, foreignPct: p.foreign_pct, emergingPct: p.emerging_pct });
    const returns = f.monthly.slice(back, back + 60).reverse();
    return { classId: f.class_id, seriesId: f.series_id, groupCode: g[0], isRegistered: true, historyMonths: f.monthly.length - back, returns, benchmark: benchmark.slice(-returns.length), alphaBenchmark: `${g[3][1]}, through ${g[3][2]}`, riskFree: returns.map(() => 0.0025833), netExpenseRatio: f.net_expense_ratio, netAssets: f.series_assets, managerTenureYears: f.sure ? Number(NEWEST.slice(0, 4)) + 0.2 - f.manager[1] : null, managerTenureUnclear: !f.sure, outsideAssetClassPct: comp?.pct ?? null, compositionNote: comp?.note ?? null, styleConsistent: null };
  });
  return scoreGroup(inputs, defaultSettings().scoring);
}
const scores = new Map(funds.map((f) => [f.class_id, []]));
for (const g of groups) for (let back = 0; back < SCORED; back += 1) for (const r of scoreMonthOf(g, back)) {
  scores.get(r.classId).push({ as_of: monthsBack(back), score: r.score, points: r.points, scored: r.scored, unscored_reason: r.unscoredReason, group_code: g[0], criteria: r.criteria, measures: r.measures, exact: r.scoreExact ?? r.score });
}
const scoreOf = (f) => scores.get(f.class_id)?.[0] ?? null;
const rankOf = (f, key) => scoreOf(f)?.criteria.find((c) => c.key === key)?.rank ?? null;
const peersOf = (code) => funds.filter((f) => f.peer_group_code === code && scoreOf(f).scored);

// ---- one state for each browser ----
const TYPED = {
  vehicle: 'stable_value', name: 'Copper Lantern Stable Value Account', identifier: 'CLSVA', trustee: 'Example Trust Company', manager_firm: 'Copper Lantern Funds', peer_group_code: 'MONEY_MARKET', fund_type: 'cash', inception_date: '2012-04-02', net_expense_ratio: 0.0034, gross_expense_ratio: 0.0034, management_fee: 0.0022, net_assets: 412000000, net_assets_date: QUARTER, fact_sheet_date: QUARTER,
  fact_sheet_source: 'Quarterly fact sheet of the trustee', trailing_returns: { ret1y: 0.0311, ret3y: 0.0287, ret5y: 0.0254, ret10y: 0.0231, since_inception: 0.0229 }, calendar_returns: { 2023: 0.0262, 2024: 0.0288, 2025: 0.0301 }, holdings_mix: { equity_pct: 0, bond_pct: 94, cash_pct: 6, other_pct: 0, us_pct: 96, foreign_pct: 4, emerging_pct: 0 }, managers: [{ name: 'Robin Sample', since_year: 2017 }],
};
const pick = (group, i) => funds.filter((f) => f.peer_group_code === group && f.is_lowest_cost)[i];
function fresh(scenario) {
  const first = scenario === 'setup';
  const s = {
    scenario, since: Date.now(), ids: {}, tasks: new Map(), watch: new Map(), index: new Map(), platforms: new Map(), screens: [], history: [], own: {}, lists: [], alerts: [], watchlist: [], reviews: [], typed: [], moved: [], screened: null, paused: false, retried: false,
    setup: { done: !first, tiingo: first ? 'none' : 'set', keyHint: first ? null : '7f3c', tiingoPlan: 'free', contactName: first ? '' : 'Pat Example', contactEmail: first ? '' : 'pat@example.com', agreed: !first }, key: first ? null : 'made-up-key-that-works-7f3c',
    plan: { id: 1, name: 'My plan', notes: null, funds: [] },
  };
  if (['filling', 'limit', 'empty', 'full', 'prices'].includes(scenario)) for (const [name, purpose, description] of [[BEST_FUNDS_LIST_NAME, BEST_FUNDS_PURPOSE, BEST_FUNDS_DESCRIPTION], [POPULAR_INDEX_LIST_NAME, POPULAR_INDEX_PURPOSE, POPULAR_LIST]]) {
    const list = makeList(s, name, { purpose, description, monitored: false });
    for (const p of purpose === BEST_FUNDS_PURPOSE ? bestFunds(s).picks : popularIndex(s).indexes.map((x) => x.pick)) if (p?.class_id) list.items.push({ ...itemOf(s, list, anyFund(s, p.class_id)), note: p.group_name ? `${p.group_name}: ${p.reason}` : p.reason });
  }
  if (scenario !== 'full' && scenario !== 'prices') return s;
  saveSetting(s, 'screening.scoreLimit', 30, 'Agreed by the committee.');
  Object.assign(s.plan, { name: 'Example Company 401(k) Plan', notes: 'The committee meets each February, May, August and November.' });
  const rows = [['US_LARGE_BLEND', 0], ['US_LARGE_GROWTH', 4], ['US_LARGE_VALUE', 5], ['US_MID_BLEND', 1], ['US_SMALL_BLEND', 3], ['INTL_LARGE_BLEND', 6], ['BOND_CORE', 2], ['BOND_TIPS', 4], ['MONEY_MARKET', 1], ['TDF_2035', 2], ['TDF_2050', 2], ['REAL_ESTATE', 7]];
  for (const [g, i] of rows) addToPlan(s, { classId: pick(g, i).class_id, from: '2022-01-03', note: g === 'US_LARGE_GROWTH' ? 'Look again in May.' : null });
  const old = pick('EMERGING', 5).class_id;
  addToPlan(s, { classId: old, from: '2019-06-03' });
  changePlanFund(s, old, { to: '2024-12-31', note: 'Replaced after three weak years.' });
  screenPlan(s);
  decide(s, s.watchlist[0].id, { decision: 'monitor', note: 'The manager changed last year. We wait for two more quarters.' });
  s.watchlist[0].replacements = others(s, s.watchlist[0], 5);
  const list = makeList(s, 'Funds to look at', { description: 'Possible funds for the next committee meeting' });
  addItems(s, list, { text: [['US_LARGE_GROWTH', 3], ['US_LARGE_GROWTH', 6], ['US_LARGE_VALUE', 3], ['REAL_ESTATE', 4], ['US_LARGE_BLEND', 7]].map(([g, i]) => pick(g, i).ticker).join(' ') });
  screenList(s, list);
  addItems(s, makeList(s, 'Low-cost bond funds', {}), { text: `${pick('BOND_CORE', 0).ticker} ${pick('BOND_CORE', 1).ticker}` });
  saveScreen(s, { name: 'Low-cost index funds', filters: { management: 'index', expenseMax: '0.001' }, sort_key: 'net_expense_ratio', sort_dir: 'asc' });
  typeIn(s, TYPED);
  const alert = (days, kind, i, title, detail, more = {}) => { const f = pick(...rows[i]); s.alerts.push({ id: next(s, 'alert'), alert_date: daysAgo(days).slice(0, 10), kind, severity: 'review', class_id: f.class_id, series_id: f.series_id, ticker: f.ticker, fund_name: f.name, title: `${f.ticker}: ${title}`, detail, likely_event: null, evidence: {}, status: 'open', outcome: null, note: null, closed_at: null, created_at: now(), ...more }); };
  alert(1, 'filing', 1, '', 'Ember Valley Growth Fund is named in the filing. It says: "plan of reorganization"', { title: 'New filing by Ember Valley Funds (form 497), likely about a merger', severity: 'urgent', likely_event: 'merger', evidence: { url: 'https://www.sec.gov/', form: '497' } });
  alert(2, 'price_trail_1m', 5, 'trailed its benchmark by 2.40% over one month', 'Fund -1.10% versus benchmark 1.30%');
  alert(4, 'price_trail_1d', 2, 'trailed its benchmark by 1.20% in one day', 'Fund -0.90% versus benchmark 0.30%');
  alert(9, 'price_stale', 11, 'price is 6 business days old', 'Tiingo has sent no newer price.');
  alert(40, 'tracking_error_rising', 3, 'tracking error rising (0.41 to 1.02 percentage points)', 'Annualized tracking error over the last 20 trading days versus the prior 60', { status: 'closed', outcome: 'note only', note: 'The fund changed its index in May. This is expected.', closed_at: daysAgo(35) });
  return s;
}
const POPULAR_LIST = 'Rebuilt after every scoring run: for each widely used index, the fund that tracked its own index best over three fiscal years, then the lowest net expense ratio, then the largest fund, among share classes a plan can buy with no 12b-1 fee.';
const next = (s, what) => { s.ids[what] = (s.ids[what] ?? 0) + 1; return s.ids[what]; };
const settingsOf = (s) => buildSettings(s.own);
const limitsOf = (s) => { const l = settingsOf(s).screening; return screeningFor(l, defaultTerms(l)); };

// ---- the first load ----
const FIRST_LOAD = 8; // seconds for each part after the first page
const LIMIT_NOTE = "The Tiingo plan's limit for this hour is reached. 17 funds are left; the program goes on by itself at about 2:50 PM.";
const FAILED_BECAUSE = 'The SEC did not answer three times in a row. Check your internet connection.';
function loadOf(s) {
  const at = { load: 0.38, filling: 1.45, failed: 0.55, limit: 1.1, empty: 2, full: 2, prices: 2 }[s.scenario] ?? Math.min(2, (Date.now() - s.since) / 1000 / FIRST_LOAD);
  const state = !s.setup.done ? 'not-started' : at >= 2 ? 'done' : s.scenario === 'failed' && !s.retried && !s.paused ? 'failed' : s.paused ? 'paused' : 'running';
  const steps = LOAD_STEPS.map((d) => {
    const mine = LOAD_STEPS.filter((x) => x.stage === d.stage);
    const share = !s.setup.done ? 0 : Math.max(0, Math.min(1, (at - (d.stage - 1)) * mine.length - mine.indexOf(d)));
    const left = d.needs === 'tiingo' ? s.setup.tiingo === 'none' : d.needs === 'business' && (s.setup.tiingo === 'none' || s.setup.tiingoPlan !== 'business');
    const mark = share >= 1 ? (left ? 'skipped' : 'done') : share > 0 ? (state === 'running' ? 'running' : state === 'failed' ? 'failed' : 'waiting') : 'waiting';
    const message = mark === 'skipped' ? (d.needs === 'business' ? "Needs Tiingo's business plan." : 'Needs a Tiingo key.') : mark === 'failed' ? FAILED_BECAUSE : d.id === 'vendor-returns' && mark === 'done' && s.scenario === 'limit' ? LIMIT_NOTE : null;
    const worked = share > 0 && mark !== 'skipped';
    return { id: d.id, stage: d.stage, label: d.label, state: mark, done: worked ? Math.floor(240 * share) : 0, total: worked ? 240 : 0, unit: worked ? 'files' : '', startedAt: worked ? new Date(s.since).toISOString() : null, seconds: worked ? Math.round(400 * share) : null, message };
  });
  const here = steps.find((x) => x.state === 'running' || x.state === 'failed') ?? steps.find((x) => x.state === 'waiting');
  return {
    state, stage: state === 'done' || state === 'not-started' ? null : here?.stage ?? 2, usable: s.setup.done && at >= 1, startedAt: s.setup.done ? new Date(s.since - 47 * 60_000).toISOString() : null, elapsedSeconds: s.scenario === 'setup' ? Math.round((Date.now() - s.since) / 1000) : Math.round(at * 5200),
    message: state === 'failed' ? `"${here.label}" did not finish: ${FAILED_BECAUSE} The program tries again by itself at 2:50 PM.` : null, retryAt: state === 'failed' ? new Date(Date.now() + 20 * 60_000).toISOString() : null, steps,
  };
}
const usable = (s) => loadOf(s).usable;
const priceNote = (s) => (s.scenario === 'prices' ? priceNoteOf({ funds: 13, fresh: false, last: monthsBack(1), failure: 'Tiingo does not accept the key. Check it in Settings.' }) : null);
/** Names and tickers are there after the first step, before any group, cost or score. */
const onFile = (s) => (usable(s) ? funds : loadOf(s).steps[0].state === 'done' ? funds.map((f) => ({ ...f, early: true, group_name: null, peer_group_code: null, net_expense_ratio: null, gross_expense_ratio: null, fee_12b1: null, is_lowest_cost: null, manager: null, latest_net_assets: null, series_assets: null })) : []);
const anyFund = (s, id) => onFile(s).find((f) => f.class_id === id) ?? s.typed.map(typedFund).find((f) => f.class_id === id) ?? null;
const everyFund = (s) => [...onFile(s), ...s.typed.map(typedFund)];
const newest = (s, f) => (f.early || f.is_manual || !usable(s) ? null : scoreOf(f));
const scoredOf = (s, f) => { const n = newest(s, f); return n?.scored ? n : null; };

// ---- funds typed in by hand ----
function typedFund(m) {
  const g = groupOf(m.peer_group_code);
  return {
    class_id: m.class_id, series_id: m.series_id, name: m.name, class_name: `${VEHICLE_LABEL[m.vehicle] ?? m.vehicle} (manual entry)`, ticker: /^[A-Z0-9.-]{2,12}$/.test((m.identifier ?? '').toUpperCase()) ? m.identifier.toUpperCase() : null, family: m.manager_firm ?? m.trustee, is_index: m.fund_type === 'index', is_manual: true, is_etf: false, is_money_market: m.fund_type === 'cash' && m.peer_group_code === 'MONEY_MARKET' && m.vehicle !== 'stable_value', is_target_date: m.fund_type === 'target_date',
    peer_group_code: m.peer_group_code, group_name: g?.[1] ?? null, group: g, vehicle: m.vehicle, net_expense_ratio: m.net_expense_ratio, gross_expense_ratio: m.gross_expense_ratio ?? m.net_expense_ratio, fee_12b1: 0, is_lowest_cost: true, inception_date: m.inception_date, series_assets: m.net_assets, monthly: m.monthly_returns.map((r) => r.ret).reverse(), fund_type: m.fund_type, index_tracked: m.index_name, manager: m.managers?.[0]?.name ? [m.managers[0].name, m.managers[0].since_year ?? null] : null, sure: true, typed: m,
  };
}
function factsOf(f) {
  const m = f.typed; const peers = peersOf(m.peer_group_code);
  const among = (v, key) => { const all = peers.map((p) => scoreOf(p).measures[key]).filter((x) => x !== null); return v === null || v === undefined || !all.length ? null : percentileRank(Number(v), all, true); };
  const t = m.trailing_returns ?? {};
  return { rank1y: among(t.ret1y, 'ret1y'), rank3y: among(t.ret3y, 'ret3y'), rank5y: among(t.ret5y, 'ret5y'), expensePercentile: m.net_expense_ratio !== null && peers.length ? percentileRank(m.net_expense_ratio, peers.map((p) => p.net_expense_ratio), false) : null, peers: peers.length, note: `Manually entered: ranks computed from the fact sheet${m.fact_sheet_date ? ` dated ${m.fact_sheet_date}` : ''} against ${peers.length} peers measured through ${NEWEST.slice(0, 7)}`, source: 'fact-sheet' };
}
function typeIn(s, given, id = null) {
  const wrong = validateManualFund(given);
  if (wrong) refuse(400, wrong);
  const old = id === null ? null : s.typed.find((m) => m.id === id) ?? refuse(404, 'This fund was not found.');
  const own = old?.id ?? next(s, 'typed'); const pad = String(own).padStart(6, '0');
  const m = {
    id: own, series_id: `MS${pad}`, class_id: `MC${pad}`, vehicle: given.vehicle ?? 'cit', name: given.name.trim(), identifier: words(given.identifier), cusip: words(given.cusip), trustee: words(given.trustee), manager_firm: words(given.manager_firm), peer_group_code: given.peer_group_code, fund_type: given.fund_type, inception_date: given.inception_date || null,
    net_expense_ratio: number(given.net_expense_ratio), gross_expense_ratio: number(given.gross_expense_ratio), management_fee: number(given.management_fee), other_fee: number(given.other_fee), net_assets: number(given.net_assets), net_assets_date: given.net_assets_date || null, fact_sheet_date: given.fact_sheet_date || null, fact_sheet_source: words(given.fact_sheet_source),
    trailing_returns: given.trailing_returns ?? null, calendar_returns: given.calendar_returns ?? null, holdings_mix: given.holdings_mix ?? null, managers: given.managers ?? null, index_name: words(given.index_name), index_proxy_ticker: words(given.index_proxy_ticker), notes: words(given.notes), updated_at: now(), archived_at: null, monthly_returns: given.monthly_returns ?? [],
  };
  s.typed = [...s.typed.filter((x) => x.id !== own), m].sort((a, b) => a.name.localeCompare(b.name));
  return { id: own, series_id: m.series_id, class_id: m.class_id };
}
const shownTyped = ({ monthly_returns: _, ...m }) => ({ ...m, group_name: groupOf(m.peer_group_code)?.[1] ?? null });

// ---- the tests ----
const costly = (f) => Number(f.fee_12b1 ?? 0) > 0;
/** What the program judges a fund by; `brief` as in the search, where an index fund's tracking is not measured. */
function inputOf(s, f, type = f.fund_type, brief = false) {
  const n = scoredOf(s, f); const hand = f.is_manual ? factsOf(f) : null; const index = type === 'index';
  const cost = f.net_expense_ratio === null ? null : f.net_expense_ratio * 100;
  return {
    classId: f.class_id, fundType: type, yearsSinceInception: yearsBetween(f.inception_date ?? (f.monthly.length ? monthsBack(f.monthly.length - 1) : null), QUARTER), rank3y: hand ? hand.rank3y : f.early ? null : rankOf(f, 'ret3y'), rank5y: hand ? hand.rank5y : n?.measures.ret5y == null ? null : rankOf(f, 'ret5y'), expensePercentile: hand ? hand.expensePercentile : f.early ? null : rankOf(f, 'expense'),
    expenseRatio: n ? f.net_expense_ratio : null, expensePeerMedian: n?.criteria.find((c) => c.key === 'expense')?.peerMedian ?? null, indexShortfallPerYear: null, trackingError3y: null, ...(index && !brief && f.trails !== null && f.trails !== undefined ? { indexShortfallPerYear: Number((f.trails - cost).toFixed(4)), indexShortfallSource: 'ncen3', indexShortfallYears: 3, indexShortfallThrough: `${QUARTER.slice(0, 4)}-06-30` } : {}),
    ...(index && !brief && f.index_tracked ? { noIndexFund: `No other fund on file follows the same index (${f.index_tracked})` } : {}),
    ...(index && brief ? { indexTestsNotRun: true } : {}), popularIndex: index ? popularIndexOf(f.name) : null, indexLimitKind: index ? indexLimitKindOfGroup(f.peer_group_code) : null, score: n?.score ?? null, scoreExact: n?.exact ?? null, hasDistributionFee: costly(f), isLowestCostClass: f.is_lowest_cost,
  };
}
const HAND = 'Entered by hand (not in the SEC data)';
function judged(s, f, type = f.fund_type) {
  const input = inputOf(s, f, type); const r = screenFund(input, limitsOf(s));
  return { input, passed: r.passed, tests: r.tests, flags: [...r.flags, ...(f.is_manual ? [factsOf(f).note] : [])], type };
}
/** The funds in the plan with their results; the target-date funds of one series are judged together too. */
function judgedPlan(s) {
  const rows = planNow(s).map((p) => anyFund(s, p.classId)).filter(Boolean).map((f) => ({ f, ...judged(s, f) }));
  const suites = new Map();
  for (const r of rows) if (r.type === 'target_date' && suiteNameOf(r.f.name)) suites.set(suiteNameOf(r.f.name), [...(suites.get(suiteNameOf(r.f.name)) ?? []), r]);
  for (const all of suites.values()) {
    const { suite, vintages } = screenTargetDateSeries(all.map((r) => r.input), limitsOf(s));
    all.forEach((r, i) => Object.assign(r, { passed: suite.passed, tests: [...vintages[i].tests, ...suite.tests.map((t) => ({ ...t, key: `suite_${t.key}`, label: `Series as a whole: ${t.label}` }))], flags: [...vintages[i].flags, ...suite.flags.filter((x) => !vintages[i].flags.includes(x)), `Target-date series "${suiteNameOf(r.f.name)}" reviewed as a whole`] }));
  }
  return [...suites.values()].flat().concat(rows.filter((r) => r.type !== 'target_date'));
}

// ---- the plan ----
const inPlan = (p) => (!p.from || p.from <= today()) && (!p.to || p.to > today());
const stillOpen = (p) => !p.to || p.to > today();
/** How many decisions and notes the person wrote about a fund. */
const writtenAbout = (s, id) => s.watchlist.filter((w) => w.class_id === id).flatMap((w) => (w.notes ?? []).filter((n) => n.author === null)).length + s.reviews.filter((r) => r.class_id === id && r.status === 'decided').length;
const planNow = (s) => s.plan.funds.filter(inPlan);
const ORDER = { core: 0, 'target-date': 1, other: 2 };
const planOf = (s) => ({ ...s.plan, today: today(), funds: s.plan.funds.map((p) => ({ earlier: [], ...p, decisions: writtenAbout(s, p.classId) })).sort((a, b) => Number(!stillOpen(a)) - Number(!stillOpen(b)) || ORDER[a.role] - ORDER[b.role] || a.name.localeCompare(b.name)) });
const dayOf = (v, what) => { if (v === null || v === undefined || v === '') return null; if (typeof v !== 'string' || !isRealDate(v)) refuse(400, `${what} is not a date.`); return v; };
function addToPlan(s, o) {
  if (!words(o.classId) && !words(o.ticker)) refuse(400, 'Say which fund to add: its ticker, or pick it from the search.');
  const from = dayOf(o.from, 'The date') ?? today();
  const ticker = words(o.ticker)?.toUpperCase();
  const f = words(o.classId) ? anyFund(s, o.classId.trim()) : everyFund(s).find((x) => x.ticker === ticker);
  if (!f) refuse(404, words(o.classId) ? 'This fund was not found.' : `No fund with the ticker ${ticker} was found. Check it, or add the fund by hand on the page Manual funds.`);
  const old = s.plan.funds.find((p) => p.classId === f.class_id);
  if (old && stillOpen(old)) refuse(409, `${f.ticker ?? f.name} is already in your plan.`);
  if (old) Object.assign(old, { ...(old.to < from ? { from, earlier: [...(old.earlier ?? []), { from: old.from, to: old.to }] } : { from: old.from && old.from < from ? old.from : old.from && from }), to: null, note: words(o.note) ?? old.note });
  else s.plan.funds.push({ classId: f.class_id, ticker: f.ticker, name: f.name, peerGroup: f.group_name, from, to: null, role: roleOf(inferFundType({ ...f, manual_fund_type: f.typed?.fund_type })), note: words(o.note) });
  return planOf(s);
}
function changePlanFund(s, id, o) {
  const p = s.plan.funds.find((x) => x.classId === id) ?? refuse(404, 'This fund is not in your plan.');
  const from = o.from === undefined ? p.from : dayOf(o.from, 'The first date'); const to = o.to === undefined ? p.to : dayOf(o.to, 'The last date');
  if (from && to && to < from) refuse(400, 'The fund cannot leave the plan before it joined.');
  Object.assign(p, { from, to, ...(o.note === undefined ? {} : { note: words(o.note) }) });
  return planOf(s);
}
function planScreen(s) {
  if (!usable(s)) return { asOf: null, planDate: today(), dataThrough: null, basis: basisOf(today(), null), rows: planNow(s).map((p) => ({ classId: p.classId, ticker: p.ticker, name: p.name, peerGroup: p.peerGroup, score: null, rank: null, sharing: null, peers: null, result: 'none', reasons: ['The first Fund Scores are not there yet.'], note: null, remarks: [], points: [], better: [] })) };
  return { asOf: NEWEST, planDate: today(), dataThrough: QUARTER, basis: basisOf(today(), QUARTER), rows: judgedPlan(s).map(({ f, passed, tests, flags }) => {
    const n = scoredOf(s, f); const all = f.is_manual ? [] : peersOf(f.peer_group_code);
    const better = new Map();
    for (const x of [...all].sort((a, b) => scoreOf(a).score - scoreOf(b).score || a.net_expense_ratio - b.net_expense_ratio)) if (n && x.series_id !== f.series_id && scoreOf(x).score < n.score && !better.has(x.series_id)) better.set(x.series_id, { classId: x.class_id, ticker: x.ticker, name: x.name, score: scoreOf(x).score, expense: x.net_expense_ratio });
    return {
      classId: f.class_id, ticker: f.ticker, name: f.name, peerGroup: f.group_name, score: n?.score ?? null, rank: n ? all.filter((x) => scoreOf(x).points < n.points).length + 1 : null, sharing: n ? all.filter((x) => scoreOf(x).points === n.points).length : null, peers: n ? all.length : null, ...resultOf({ passed, tests, score: n?.score ?? null, unscoredReason: newest(s, f)?.unscored_reason ?? null }), remarks: remarksOf(flags),
      points: n ? n.criteria.filter((c) => c.points > 0).map((c) => ({ label: c.label, points: c.points, percentile: c.rank })).sort((a, b) => b.points - a.points) : [], better: [...better.values()].slice(0, 5),
    };
  }) };
}
/** A screening of the plan: it opens an entry of the watch list for each fund that failed, and reviews of index funds. */
function screenPlan(s) {
  s.screened = { quarter: QUARTER, run: next(s, 'run'), rows: judgedPlan(s) };
  for (const { f, passed, tests, type } of s.screened.rows) {
    const open = s.watchlist.find((w) => w.class_id === f.class_id && (w.status === 'watch' || (w.status === 'retained' && w.reason_opened === failureReason(QUARTER, tests))));
    if (passed === false && !open) s.watchlist.push({ id: next(s, 'watch'), class_id: f.class_id, series_id: f.series_id, ticker: f.ticker, fund_type: type, fund_name: f.name, peer_group_code: f.peer_group_code, is_manual: f.is_manual, opened_quarter: QUARTER, opened_at: now(), reason_opened: failureReason(QUARTER, tests), status: 'watch', closed_at: null, closed_quarter: null, closed_reason: null, notes: null, replacements: null, latest_tests: null });
    const review = scoreReviewOf(tests);
    if (review && !s.reviews.some((r) => r.class_id === f.class_id)) s.reviews.push({ id: next(s, 'review'), class_id: f.class_id, quarter_end: QUARTER, score: review.score, score_limit: review.limit, status: 'open', decision: null, decision_note: null, decided_at: null, watchlist_id: null, ticker: f.ticker, fund_name: f.name, peer_group_code: f.peer_group_code });
    for (const w of s.watchlist) if (w.class_id === f.class_id) w.latest_tests = tests;
  }
}
const others = (s, w, limit = 25) => {
  const own = new Map();
  for (const f of peersOf(w.peer_group_code)) if (f.series_id !== w.series_id && f.is_lowest_cost) own.set(f.series_id, f);
  const candidates = [...own.values()].map((f) => ({ f, ...judged(s, f) })).filter((r) => r.passed).map(({ f, input, tests, flags, type }) => ({ fund_type: type, index_proxy: null, class_id: f.class_id, series_id: f.series_id, name: f.name, ticker: f.ticker, net_expense_ratio: f.net_expense_ratio, is_manual: false, score: scoreOf(f).score, rank3y: input.rank3y, rank5y: input.rank5y, expense_percentile: input.expensePercentile, years: input.yearsSinceInception, flags, tests }));
  return { id: next(s, 'search'), created_at: now(), quarter_end: QUARTER, candidates: candidates.sort((a, b) => a.score - b.score || a.expense_percentile - b.expense_percentile).slice(0, limit) };
};
function decide(s, id, o) {
  if (!['monitor', 'note', ...Object.keys(CLOSING)].includes(String(o.decision ?? ''))) refuse(400, 'Choose what you decided.');
  const note = writtenNote(o.note, 10); const wrong = dateProblem(o.effective_date, 'The date');
  if (wrong) refuse(400, wrong);
  const w = s.watchlist.find((x) => x.id === id) ?? refuse(404, 'This entry was not found.');
  const closes = CLOSING[o.decision] ?? null; const instead = words(o.replacement_class_id); const day = words(o.effective_date) ?? today();
  if (closes && w.status !== 'watch') refuse(409, 'This entry is closed already. Its decision stays as it was written; you can still add a note.');
  if (o.decision === 'replace' && !instead) refuse(400, 'Choose the fund that takes its place.');
  if ((w.notes ?? []).some((n) => n.decision === o.decision && n.note === note && n.replacement_class_id === instead)) refuse(409, 'This is saved already.');
  if (o.decision === 'replace' || o.decision === 'remove') changePlanFund(s, w.class_id, { to: day });
  if (o.decision === 'replace' && !s.plan.funds.some((p) => p.classId === instead && !p.to && (!p.from || p.from <= day))) addToPlan(s, { classId: instead, from: day });
  const recorded = { id: next(s, 'note'), created_at: now(), decision: o.decision, note, author: null, replacement_class_id: instead };
  w.notes = [...(w.notes ?? []), recorded];
  if (closes) Object.assign(w, { status: closes, closed_at: now(), closed_quarter: QUARTER, closed_reason: note });
  return { ok: true, recorded, closed: closes !== null };
}

// ---- lists ----
const makeList = (s, name, { purpose = null, description = null, monitored = true }) => { const l = { id: next(s, 'list'), name, purpose, description, monitored, created_at: now(), updated_at: now(), items: [], screened: null }; s.lists.push(l); return l; };
const listOf = (s, id) => s.lists.find((l) => String(l.id) === id) ?? refuse(404, 'This list was not found.');
const itemOf = (s, l, f) => ({ id: next(s, 'item'), list_id: l.id, class_id: f.class_id, series_id: f.series_id, ticker: f.ticker, fund_type_override: null, note: null, added_at: now() });
const nameFree = (s, name, except) => { if (s.lists.some((l) => l !== except && l.name.toLowerCase() === name.toLowerCase())) refuse(409, `There is a list named "${name}" already.`); };
function addItems(s, l, o) {
  const out = { added: [], already: [], unmatched: [] }; const seen = new Set();
  const read = readTickerList(String(o.text ?? ''));
  const wanted = [...read.tokens.map((t) => [t.token, everyFund(s).find((f) => f.ticker === t.token || f.class_id === t.token)]), ...(o.class_ids ?? []).map((id) => [id, anyFund(s, id)])];
  for (const [what, f] of wanted) { if (!f) { out.unmatched.push(what); continue; } if (seen.has(f.class_id)) continue; seen.add(f.class_id); if (l.items.some((i) => i.class_id === f.class_id)) out.already.push(f.ticker ?? f.class_id); else { l.items.push(itemOf(s, l, f)); out.added.push(f.ticker ?? f.class_id); } }
  // what cannot be a ticker is named as not found too, after the tickers no fund was found for
  out.unmatched.splice(read.tokens.filter((t) => out.unmatched.includes(t.token)).length, 0, ...read.skipped);
  l.updated_at = now();
  return out;
}
function screenList(s, l) {
  l.screened = { quarter: QUARTER, run: next(s, 'run') };
  let failed = 0;
  for (const i of l.items) { const f = anyFund(s, i.class_id); const r = judged(s, f, i.fund_type_override ?? f.fund_type); i.result = { passed: r.passed, flags: [...r.flags, ...(f.is_manual ? [HAND] : [])], tests: r.tests, quarter_end: QUARTER, screened_as: r.type }; failed += Number(r.passed === false); }
  return { lists: 1, failed: 0, run_id: l.screened.run, results: 0, list_results: l.items.length, watchlist_opened: 0, watchlist_withdrawn: 0, score_reviews_opened: 0, score_reviews_withdrawn: 0 };
}
const shownList = ({ items: _, screened: __, ...l }) => l;
const itemsOf = (s, l) => l.items.map(({ result, ...i }) => {
  const f = anyFund(s, i.class_id); const n = scoredOf(s, f);
  return { ...i, name: f.name, class_name: f.class_name, is_manual: f.is_manual, vehicle: f.vehicle, is_index: f.is_index, is_target_date: f.is_target_date, is_money_market: f.is_money_market, status: 'active', peer_group_code: f.peer_group_code, group_name: f.group_name, net_expense_ratio: f.net_expense_ratio, fee_12b1: f.fee_12b1, is_lowest_cost: f.is_lowest_cost, latest_net_assets: f.series_assets, inception_date: f.inception_date, score: n?.score ?? null, score_as_of: n?.as_of ?? null, ret3y: n?.measures.ret3y ?? null, ...(result ?? { passed: null, flags: null, tests: null, quarter_end: null, screened_as: null }) };
}).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
function bestFunds(s) {
  if (!usable(s)) return { run: null, picks: [], list_id: null };
  const picks = groups.map((g) => {
    const rows = peersOf(g[0]); const middle = median(rows.map((f) => f.net_expense_ratio)); const aside = new Map();
    // an index fund counts only when its distance from its index could be measured
    for (const f of rows) if (f.fund_type === 'index') { const r = judged(s, f); if (!r.passed) aside.set(f.series_id, `${f.ticker}: failed ${r.tests.filter((t) => !t.pass && !t.informational).map((t) => t.label).join('; ')}`); }
    const { pick: best, candidates, reason } = chooseForGroup(rows.map((f) => ({ ...f, score: scoreOf(f).score, scored: true, ips_passed: judged(s, f).passed, has_distribution_fee: costly(f), closed: false, net_assets: f.series_assets })), middle, aside);
    const base = { group_code: g[0], group_name: g[1], as_of_month: NEWEST, folded_from: null, group_median_expense: middle, candidates, reason: `${reason}${best || !aside.size ? '' : ` Set aside ahead of it: ${[...aside.values()].join('; ')}.`}`, prior_class_id: null, prior_ticker: null };
    const nothing = { class_id: null, ticker: null, fund_name: null, class_name: null, score: null, net_expense_ratio: null, net_assets: null, change: 'empty', change_reason: null, on_list: false, popular_index_note: null };
    return best ? { ...base, class_id: best.class_id, ticker: best.ticker, fund_name: best.name, class_name: best.class_name, score: best.score, net_expense_ratio: best.net_expense_ratio, net_assets: best.net_assets, change: 'added', change_reason: 'First rebuild.', on_list: true, popular_index_note: null } : { ...base, ...nothing };
  });
  const picked = picks.filter((p) => p.class_id).length;
  return { run: { id: 1, list_id: 1, as_of_month: NEWEST, started_at: daysAgo(19), finished_at: daysAgo(19), groups: groups.length, picked, empty_groups: groups.length - picked, added: picked, replaced: 0, removed: 0, kept: 0, note: `Scores through ${NEWEST}; 44 passing classes considered` }, picks, list_id: 1 };
}
function popularIndex(s) {
  if (!usable(s)) return { run: null, indexes: [], list_id: null };
  const classes = funds.filter((f) => f.is_index).map((f) => ({ ...f, registrant_name: null, has_distribution_fee: costly(f), net_assets: f.series_assets, closed: false }));
  const filed = new Map(classes.map((c) => { const cost = cheapestOf(c).net_expense_ratio * 100; return [c.series_id, [0, 1, 2].map((y) => ({ period_end: `${Number(QUARTER.slice(0, 4)) - y}-06-30`, before: c.trails, after: Number((c.trails - cost).toFixed(4)), sd_before: 0.08, sd_after: 0.08 }))]; }));
  const indexes = INDEX_CATEGORIES.map((category) => {
    const mine = classes.filter((c) => categoryOf(c.name)?.key === category.key);
    const r = buildIndex(category, mine, filed, new Map(mine.map((c) => [c.series_id, 2])), NEWEST); const { change, reason: why } = describeChange(r, null, false, classes);
    const row = (f, position) => ({ position, class_id: f.class_id, ticker: f.ticker, fund_name: f.name, class_name: f.class_name, is_etf: false, index_tracked: f.index_tracked, net_expense_ratio: f.net_expense_ratio, net_assets: f.net_assets, tracking_diff: f.tracking_diff, gross_diff: f.gross_diff, tracking_error: f.tracking_error, years_used: f.years, latest_period: f.latest_period, other_classes: f.other_classes, reason: position === 0 ? r.reason : `Ranked after ${r.ranked[position - 1].ticker}.` });
    return { index_key: category.key, index_label: category.label, index_kind: category.kind, added_note: category.added ?? null, share_classes: r.classes, funds: r.funds, measured: r.measured, pick: r.ranked[0] ? row(r.ranked[0], 0) : null, runners_up: r.ranked.slice(1, 4).map((f, i) => row(f, i + 1)), reason: r.reason, change, prior_ticker: null, change_reason: why };
  });
  const picked = indexes.filter((x) => x.pick).length;
  return { run: { id: 1, list_id: 2, as_of_month: NEWEST, started_at: daysAgo(19), finished_at: daysAgo(19), indexes: indexes.length, picked, empty_indexes: indexes.length - picked, added: picked, replaced: 0, removed: 0, kept: 0, note: `Built for September 2026; ${picked * 3} funds measured from their Form N-CEN reports` }, indexes, list_id: 2 };
}
const cheapestOf = (c) => funds.find((f) => f.series_id === c.series_id && f.is_lowest_cost);

// ---- the search over all funds ----
function universe(s, given, sort, dir, limit, offset = 0) {
  for (const [key, label] of [['inceptionBefore', 'The "inception before" date'], ['inceptionAfter', 'The "inception on or after" date']]) { const wrong = dateProblem(words(given[key]), label, undefined, '1900-01-01'); if (wrong) refuse(400, wrong); }
  const o = parseFilters(given); const month = usable(s) ? NEWEST : null;
  const has = (text, part) => String(text ?? '').toLowerCase().includes(part.toLowerCase());
  const over = (v, max) => max !== null && max !== undefined && (v === null || v > max);
  const under = (v, min) => min !== null && min !== undefined && (v === null || v < min);
  const tokens = (o.tickers ?? '').toUpperCase().split(/[\s,;]+/).filter(Boolean); const codes = (o.groups ?? '').split(/[\s,]+/).filter(Boolean);
  const listed = o.listId ? new Set(s.lists.find((l) => l.id === o.listId)?.items.map((i) => i.class_id)) : null;
  const mine = o.inPlan ? new Set(s.plan.funds.filter(stillOpen).map((p) => p.classId)) : null;
  const since = Number(QUARTER.slice(0, 4)) + Number(QUARTER.slice(5, 7)) / 12;
  const rows = everyFund(s).map((f) => {
    const n = newest(s, f); const input = inputOf(s, f, f.fund_type, true); const r = screenFund(input, settingsOf(s).screening); const hand = f.is_manual ? factsOf(f) : null; const began = f.sure && f.manager ? f.manager[1] : null;
    return {
      class_id: f.class_id, series_id: f.series_id, name: f.name, class_name: f.class_name, ticker: f.ticker, family: f.family, registrant_name: null, vehicle: f.vehicle, is_etf: false, is_index: f.is_index, is_money_market: f.is_money_market, is_target_date: f.is_target_date, is_manual: f.is_manual, status: 'active', peer_group_code: f.peer_group_code, group_name: f.group_name,
      net_expense_ratio: f.net_expense_ratio, gross_expense_ratio: f.gross_expense_ratio, fee_12b1: f.fee_12b1, other_distribution_fee: f.is_manual ? 0 : null, is_lowest_cost: f.is_lowest_cost, inception_date: f.inception_date ?? monthsBack(f.monthly.length - 1), inception_from_data: f.inception_date === null, inception_of_other_class: false, latest_net_assets: f.series_assets, latest_net_assets_date: f.series_assets === null ? null : QUARTER, history_months: f.monthly.length,
      score: n?.score ?? null, score_exact: n?.scored ? n.exact : null, scored: n?.scored ?? null, unscored_reason: n?.unscored_reason ?? null, as_of: n?.as_of ?? null, ret1y: n?.measures.ret1y ?? null, ret3y: n?.measures.ret3y ?? null, ret5y: n?.measures.ret5y ?? null, alpha3y: n?.measures.alpha3y ?? null, sharpe3y: n?.measures.sharpe3y ?? null,
      rank1y: hand ? hand.rank1y : f.early ? null : rankOf(f, 'ret1y'), rank3y: input.rank3y, rank5y: input.rank5y, expense_rank: input.expensePercentile, expense_median: input.expensePeerMedian, avg_36: null, manager_since_year: began, manager_names: f.manager?.[0] ?? null, index_tracked: f.index_tracked, index_proxy_ticker: null, is_multi_inverse_index: null,
      fund_type: f.fund_type, management: f.is_index ? 'index' : 'active', years: input.yearsSinceInception, manager_tenure_years: began === null ? null : Number((since - began - 0.5).toFixed(1)), has_distribution_fee: costly(f), ips_passed: r.passed, ips_tests: r.tests,
      ips_flags: [...(hand ? [hand.note] : []), ...r.flags.filter((x) => !/benchmark mapping/.test(x)), ...(f.fund_type === 'index' ? ['The index tests are measured when the fund is in your plan or on a list; here the expense and history tests apply'] : [])],
    };
  }).filter((r) => (!o.text || has(r.name, o.text) || has(r.family, o.text) || has(r.ticker, o.text) || has(r.class_name, o.text)) && (!tokens.length || tokens.includes(r.ticker) || tokens.includes(r.class_id) || tokens.includes(r.series_id))
    && ({ mutual_fund: !r.is_money_market && !r.is_manual, etf: false, money_market: r.is_money_market, cit: r.is_manual, target_date: r.is_target_date }[o.kind] ?? true)
    && (o.management === 'any' || (o.management === 'index') === (r.is_index === true)) && (!codes.length || codes.includes(r.peer_group_code)) && (!o.family || has(r.family, o.family)) && (o.includeUnscored !== false || r.scored === true)
    && !under(r.score, o.scoreMin) && !over(r.score, o.scoreMax) && !over(r.rank1y, o.rank1yMax) && !over(r.rank3y, o.rank3yMax) && !over(r.rank5y, o.rank5yMax) && !under(r.net_expense_ratio, o.expenseMin) && !over(r.net_expense_ratio, o.expenseMax) && !over(r.expense_rank, o.expenseRankMax)
    && !under(r.latest_net_assets, o.assetsMin) && !over(r.latest_net_assets, o.assetsMax) && !under(r.manager_tenure_years, o.tenureMin) && !under(r.years, o.minYears) && (!o.inceptionBefore || r.inception_date < o.inceptionBefore) && (!o.inceptionAfter || r.inception_date >= o.inceptionAfter)
    && (o.shareClass !== 'lowest_cost' || r.is_lowest_cost) && (o.shareClass !== 'with_ticker' || r.ticker !== null) && (!o.className || has(r.class_name, o.className)) && (o.fee12b1 === 'any' || (o.fee12b1 === 'yes') === r.has_distribution_fee) && (o.manual === 'any' || (o.manual === 'only') === r.is_manual)
    && (!listed || listed.has(r.class_id)) && (!mine || mine.has(r.class_id))
    && (o.ipsResult === 'any' || (o.ipsResult === 'not_evaluated' ? r.ips_flags.some((x) => x.startsWith('Not evaluated')) : r.ips_passed === (o.ipsResult === 'pass'))));
  const key = isSortKey(sort) ? sort : 'score'; const way = dir === 'desc' ? 'desc' : 'asc';
  return { as_of_month: month, money_market_as_of: month, reference_date: QUARTER, total: rows.length, rows: sortRows(rows.sort((a, b) => a.name.localeCompare(b.name)), key, way).slice(offset, offset + limit), filters: o, description: describeFilters(o), sort: { key, dir: way }, limit, offset };
}
function saveScreen(s, o) {
  const name = words(o.name);
  if (!name || name.length > 120) refuse(400, 'Give the search a name (120 characters at most).');
  if (!o.filters || typeof o.filters !== 'object' || Array.isArray(o.filters)) refuse(400, 'There are no filters to save.');
  if (s.screens.some((x) => x.name.toLowerCase() === name.toLowerCase())) refuse(409, `There is a search named "${name}" already.`);
  const filters = parseFilters(o.filters);
  const row = { id: next(s, 'screen'), name, description: words(o.description) ?? describeFilters(filters), filters, sort_key: isSortKey(o.sort_key) ? o.sort_key : 'score', sort_dir: o.sort_dir === 'desc' ? 'desc' : 'asc', last_run_at: null, last_run_count: null };
  s.screens = [...s.screens, { ...row, created_at: now(), updated_at: now() }].sort((a, b) => a.name.localeCompare(b.name));
  return row;
}

// ---- one fund ----
function sheet(s, id) {
  const f = anyFund(s, id) ?? refuse(404, 'This share class was not found.');
  const n = newest(s, f); const own = s.index.get(f.series_id); const past = scores.get(f.class_id)?.map((x) => x.score) ?? [];
  const peers = n ? peersOf(f.peer_group_code) : []; const middle = (key) => median(peers.map((p) => scoreOf(p).measures[key]).filter((x) => x !== null));
  return {
    series_id: f.series_id, class_id: f.class_id, fund_name: f.name, class_name: f.class_name, ticker: f.ticker, adviser: f.family, inception_date: f.inception_date, inception_at_latest: false, is_index: f.is_index, is_etf: false, index_tracked: own?.index_name ?? f.index_tracked, broad_index: null, narrow_index: null, net_expense_ratio: f.net_expense_ratio, gross_expense_ratio: f.gross_expense_ratio, fee_12b1: f.fee_12b1, net_assets: f.series_assets, net_assets_date: f.series_assets === null ? null : QUARTER, group_code: f.peer_group_code, group_name: f.group_name,
    peer_reason: f.is_manual ? `Entered by hand from the fact sheet${f.typed.fact_sheet_date ? ` dated ${f.typed.fact_sheet_date}` : ''}; peer group chosen on the entry form` : f.early ? null : 'Its newest holdings are of this kind.', profile: f.early ? null : f.is_manual ? (f.typed.holdings_mix ? { ...Object.fromEntries(['equity_pct', 'bond_pct', 'cash_pct', 'other_pct', 'us_pct', 'foreign_pct', 'emerging_pct'].map((k) => [k, f.typed.holdings_mix[k] ?? 0])), size_percentile: null, style_score: null, avg_years_to_maturity: null, holdings_count: null, cap_coverage_pct: null } : null) : profileOf(f),
    score: n && (({ group_code: _, exact: __, ...x }) => x)(n), rollups: n?.scored ? { avg_12: rollingAverage(past, 12), avg_36: rollingAverage(past, 36), avg_60: rollingAverage(past, 60) } : null, managers: f.early || !f.manager ? [] : [{ name: f.manager[0], start_year: f.manager[1], confidence: f.is_manual ? 1 : f.sure ? 0.95 : 0.6 }],
    returns: f.early ? [] : f.is_manual ? f.typed.monthly_returns.map((r) => ({ ...r, source: 'manual' })) : f.monthly.slice(0, 72).map((ret, i) => ({ month: monthsBack(i), ret, source: f.is_money_market ? 'nmfp' : 'nport' })).reverse(),
    classes: everyFund(s).filter((x) => x.series_id === f.series_id).sort((a, b) => (a.net_expense_ratio ?? 9) - (b.net_expense_ratio ?? 9)).map((x) => ({ class_id: x.class_id, class_name: x.class_name, ticker: x.ticker, net_expense_ratio: x.net_expense_ratio, is_lowest_cost: x.is_lowest_cost })),
    peer: n && peers.length ? { group_code: f.peer_group_code, n: peers.length, ret1y: middle('ret1y'), ret3y: middle('ret3y'), ret5y: middle('ret5y'), expense: median(peers.map((p) => p.net_expense_ratio)) } : null, ...(usFiguresHiddenFor(f.peer_group_code, settingsOf(s).reports.internationalUsFiguresHidden === true) && !f.early ? { us_figures_note: INTL_US_FIGURES_NOTE } : {}), popular_index_note: popularIndexNoteOf(f.name, f.fund_type === 'index', settingsOf(s).screening, { indexTracked: f.index_tracked, censusIndex: f.is_index }),
  };
}
const holders = (s, f) => [
  ...s.plan.funds.filter((p) => stillOpen(p) && anyFund(s, p.classId)?.series_id === f.series_id).map((p) => ({ kind: 'plan', id: 1, name: s.plan.name, row_id: s.plan.funds.indexOf(p) + 1, class_id: p.classId, ticker: p.ticker, same_class: p.classId === f.class_id })),
  ...s.lists.flatMap((l) => l.items.filter((i) => i.series_id === f.series_id).map((i) => ({ kind: 'list', id: l.id, name: l.name, row_id: i.id, class_id: i.class_id, ticker: i.ticker, same_class: i.class_id === f.class_id }))),
];
function monitoring(s, id) {
  const f = anyFund(s, id) ?? refuse(404, 'This fund was not found.');
  const by = (x) => [...(s.plan.funds.some((p) => p.classId === x.class_id && stillOpen(p)) ? ['plan'] : []), ...(s.lists.some((l) => l.monitored && l.items.some((i) => i.class_id === x.class_id)) ? ['list'] : []), ...(s.watch.get(x.class_id) ? ['switch'] : [])];
  const mine = s.watch.get(f.class_id) === false ? [] : by(f); const plan = s.screened?.rows.find((r) => r.f.class_id === f.class_id);
  const row = (r, run, more) => ({ quarter_end: QUARTER, passed: r.passed, flags: r.flags, tests: r.tests, fund_type: r.type ?? r.screened_as, run_id: run, plan_name: null, list_name: null, list_id: null, ...more });
  return {
    class_id: f.class_id, series_id: f.series_id, is_manual: f.is_manual, monitored: mine.length > 0, sources: mine, sibling_classes_monitored: everyFund(s).filter((x) => x.series_id === f.series_id && x !== f && x.class_id !== f.class_id && by(x).length).map((x) => ({ class_id: x.class_id, ticker: x.ticker })), watch: s.watch.has(f.class_id) ? { enabled: s.watch.get(f.class_id), note: null } : null, holders: holders(s, f),
    screening: [...s.lists.flatMap((l) => l.items.filter((i) => i.class_id === f.class_id && i.result).map((i) => row(i.result, l.screened.run, { list_name: l.name, list_id: l.id }))), ...(plan ? [row(plan, s.screened.run, { plan_name: s.plan.name })] : [])], alerts: s.alerts.filter((a) => a.class_id === f.class_id).map(({ id: own, alert_date, kind, severity, title, status }) => ({ id: own, alert_date, kind, severity, title, status })),
  };
}
function indexOf(s, id) {
  const f = anyFund(s, id) ?? refuse(404, 'This fund was not found.'); const own = s.index.get(f.series_id); const proxy = own?.proxy ?? null;
  return { series_id: f.series_id, fund_name: f.name, is_index: f.is_index, index_tracked: own?.index_name ?? f.index_tracked, index_tracked_source: own ? 'manual' : null, index_note: own?.note ?? null, index_set_at: own?.at ?? null, index_proxy_ticker: proxy, broad_index: null, narrow_index: null, peer_benchmark: groupOf(f.peer_group_code)?.[3][2] ?? null, class_id: f.class_id, proxy_known: proxy !== null, proxy_label: proxy, filing_names: f.index_tracked && !f.is_manual ? [{ index_kind: 'broad', index_name: f.index_tracked, source: 'ncsr-tsr', period_end: QUARTER }] : [] };
}

// ---- settings and the schedule ----
function saveSetting(s, key, value, note) {
  if (!listSettingPaths().some((x) => x.path === key)) refuse(404, 'There is no such setting.');
  const wrong = settingRangeProblem(key, value);
  if (wrong) refuse(400, `Not saved: ${wrong}`);
  const trial = structuredClone(s.own); setPath(trial, key, value);
  try { buildSettings(trial); } catch (e) { if (e instanceof ZodError) refuse(400, `Not saved: ${e.issues.map((i) => i.message).join('; ')}`); throw e; }
  s.history.unshift({ key, old_value: valueAt(s.own, key) ?? null, new_value: value, note: words(note), changed_at: now() });
  s.own = trial;
  return { ok: true };
}
function schedule(s) {
  const done = loadOf(s).state === 'done'; const at = new Date();
  const runs = done ? [['quarterly', 21], ['monthly', 24], ['daily', 0]].map(([bundle, days]) => ({ bundle, started_at: new Date(daysAgo(days)), finished_at: new Date(daysAgo(days)), status: 'ok', message: null })) : [];
  const job = (id, name, days, status, row_counts, message = '') => ({ id, job: name, started_at: daysAgo(days), finished_at: daysAgo(days), status, row_counts, message });
  return {
    bundles: BUNDLES.map((d) => { const last = runs.find((r) => r.bundle === d.bundle); return { bundle: d.bundle, label: d.label, what: d.what, schedule: d.schedule, last_started: last?.started_at.toISOString() ?? null, last_finished: last?.finished_at.toISOString() ?? null, last_status: last?.status ?? null, last_message: null, next_due: done ? localStamp(nextDue(d.bundle, at, runs)) : null, overdue: done && isOverdue(d.bundle, at, runs), running: false }; }),
    jobs: done ? [job(3, 'alerts', 1, 'ok', { funds: 17, alerts: 2 }), job(2, 'vendor-returns', 1, 'partial', { loaded: 23, waiting: 1 }, 'the hourly limit was reached, one fund waits'), job(1, 'score', 20, 'ok', { fund_scores: 224, scored: 196 })] : [],
    prices: done && s.setup.tiingo === 'set' ? { month: `${localDate(new Date(at.getFullYear(), at.getMonth() - 1, 15)).slice(0, 7)}-01`, expected: 61, loaded: 0, no_data: 0, errors: 0, never_loaded: 61 } : null,
    freshness: done ? { checked_at: daysAgo(0), overall: 'warning', items: [{ key: 'scores', label: 'Fund scores', value: 'June', detail: 'Scored through the newest month', status: 'pass' }, { key: 'ncen', label: 'Fund facts (Form N-CEN)', value: null, detail: 'The next file of the SEC is late.', status: 'warning' }] } : null,
  };
}

// ---- answers ----
const file = (body, type, name) => ({ file: body, type, name });
const excel = async (title, rows) => file(await buildWorkbook({ title, madeOn: today() }, [{ name: 'Funds', columns: [{ header: 'Ticker', key: 'ticker', width: 10 }, { header: 'Fund', key: 'name', width: 42 }, { header: 'Fund Score', key: 'score', fmt: 'int' }], rows }]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${title.replace(/[^\w-]+/g, '-')}-${today()}.xlsx`);
function pdf(lines) {
  const text = lines.map((l, i) => `BT /F1 11 Tf 50 ${760 - i * 16} Td (${String(l).replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, '-')}) Tj ET`).join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${text.length} >>\nstream\n${text}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((o, i) => { const here = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return here; });
  const xref = out.length;
  return Buffer.from(`${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}
/** Longer work: the page gets a number at once, and the result a moment later. */
function task(s, kind, label, work, ms = 0) {
  const id = next(s, 'task'); const began = now();
  s.tasks.set(id, { id, kind, label, ready: Date.now() + ms, work, status: 'running', result: null, error: null, created_at: began, started_at: began, finished_at: null });
  return { status: 202, body: { task_id: id, label, status: 'queued' } };
}
function taskOf(s, id) {
  const t = s.tasks.get(Number(id)) ?? refuse(404, 'This task was not found.');
  if (t.status === 'running' && Date.now() >= t.ready) Object.assign(t, { result: t.work(), status: 'done', finished_at: now() });
  const { ready: _, work: __, ...shown } = t;
  return shown;
}
const keyFor = (key) => { const wrong = keyProblem(key); if (wrong) refuse(400, wrong); return key.trim(); };
const contactFrom = (o) => { const wrong = contactProblem(o.contactName, o.contactEmail); if (wrong) refuse(400, wrong); return { contactName: o.contactName.trim(), contactEmail: o.contactEmail.trim() }; };
const setKey = (s, key) => { s.key = key; Object.assign(s.setup, { tiingo: key ? 'set' : 'none', keyHint: keyHint(key) }); };
/** Tiingo's answer, by what the made-up key says. */
const pretendTiingo = async (_url, o) => { const key = o.headers.Authorization; if (/offline/.test(key)) throw new TypeError('fetch failed'); return Response.json(/limit|wrong/.test(key) ? { detail: 'Invalid token.' } : { ticker: 'SPY' }, { status: /limit/.test(key) ? 429 : /wrong/.test(key) ? 403 : 200 }); };
const reviewOf = (s, r) => ({ ...r, plan_name: s.plan.name });
const watchOf = (s, w) => ({ ...w, plan_name: s.plan.name });
const inOrder = (rows, first) => [...rows].sort((a, b) => Number(b.status === first) - Number(a.status === first));

const routes = [
  ['GET', '/api/setup', (s) => s.setup],
  ['POST', '/api/setup/test-tiingo', (s, { body }) => testTiingoKey((words(body.key) ? keyFor(body.key) : s.key) ?? refuse(400, 'Enter a key first.'), pretendTiingo)],
  ['POST', '/api/setup', (s, { body }) => {
    const contact = contactFrom(body);
    if (body.agreed !== true) refuse(400, 'Tick the box to go on.');
    if (words(body.tiingoKey)) setKey(s, keyFor(body.tiingoKey));
    Object.assign(s.setup, { done: true, agreed: true, ...contact });
    s.since = Date.now();
    return s.setup;
  }],
  ['PUT', '/api/setup/tiingo', (s, { body }) => { setKey(s, body.key === null ? null : keyFor(body.key)); return s.setup; }],
  ['PUT', '/api/setup/tiingo-plan', (s, { body }) => { if (body.plan !== 'free' && body.plan !== 'business') refuse(400, 'Choose the free or the business plan.'); s.setup.tiingoPlan = body.plan; return s.setup; }],
  ['PUT', '/api/setup/contact', (s, { body }) => Object.assign(s.setup, contactFrom(body))],
  ['GET', '/api/load', loadOf],
  ['POST', '/api/load/:what', (s, { p }) => { if (!['start', 'retry', 'pause'].includes(p.what)) refuse(404, 'There is nothing at this address.'); s.paused = p.what === 'pause'; if (p.what !== 'pause' && s.scenario === 'failed') s.retried = true; return loadOf(s); }],
  ['GET', '/api/home', (s) => {
    const { asOf, rows } = planScreen(s); const { steps: _, ...load } = loadOf(s); const open = s.alerts.filter((a) => a.status === 'open'); const n = (w) => rows.filter((r) => r.result === w).length;
    return { plan: s.plan.funds.length ? { name: s.plan.name } : null, counts: { pass: n('pass'), fail: n('fail'), look: n('look'), noScore: n('none') }, funds: rows.map(({ classId, ticker, name, peerGroup, score, result, reasons }) => ({ classId, ticker, name, peerGroup, score, result, reasons })), openAlerts: open.length, alerts: open.slice(0, 5), priceNote: priceNote(s), dataDate: asOf, load };
  }],
  ['GET', '/api/plan', planOf],
  ['PUT', '/api/plan', (s, { body }) => { if (body.name !== undefined && !words(body.name)) refuse(400, 'Give the plan a name.'); if (body.name !== undefined) s.plan.name = words(body.name); if (body.notes !== undefined) s.plan.notes = words(body.notes); return planOf(s); }],
  ['POST', '/api/plan/funds', (s, { body }) => addToPlan(s, body)],
  ['PATCH', '/api/plan/funds/:id', (s, { p, body }) => changePlanFund(s, p.id, body)],
  ['DELETE', '/api/plan/funds/:id', (s, { p }) => { if (!s.plan.funds.some((f) => f.classId === p.id)) refuse(404, 'This fund is not in your plan.'); if (writtenAbout(s, p.id)) refuse(409, 'You wrote decisions or notes about this fund, and they are the record of your plan. Set the day it left the plan instead. Everything about it stays then.'); s.plan.funds = s.plan.funds.filter((f) => f.classId !== p.id); s.watchlist = s.watchlist.filter((w) => w.class_id !== p.id); return planOf(s); }],
  ['GET', '/api/plan/screen', planScreen],
  ['POST', '/api/plan/screen/run', (s) => { if (!usable(s)) refuse(409, 'The first Fund Scores are not there yet. They come with the first load.'); return task(s, 'screen', 'Screening your funds', () => { screenPlan(s); return planScreen(s); }); }],
  ['POST', '/api/plan/report', (s, { body }) => file(pdf([s.plan.name, 'Screening report', '', ...planScreen(s).rows.map((r) => `${r.ticker}  ${r.name}  ${r.score ?? '-'}  ${r.result}`), '', 'Notes', ...String(body.notes ?? '').split('\n')]), 'application/pdf', `erisa-suite-report-${today()}.pdf`)],
  ['GET', '/api/plan/results.xlsx', (s) => excel('erisa-suite-results', planScreen(s).rows)],
  ['GET', '/api/backup', (s) => file(zipOne('backup.json', Buffer.from(JSON.stringify({ app: PROGRAM_ID, plan: s.plan })), new Date()), 'application/zip', `erisa-suite-backup-${today()}.zip`)],
  ['POST', '/api/restore', (_s, { raw }) => (raw.subarray(0, 2).toString() === 'PK' && raw.includes('backup.json') ? { ok: true } : refuse(400, raw.length ? 'This file is not a backup of ERISA Suite.' : 'Choose the backup file first.'))],
  ['GET', '/api/funds', (s, { q }) => {
    const t = (q.q ?? '').trim(); const up = t.toUpperCase(); const has = (v) => (v ?? '').toUpperCase().includes(up);
    return everyFund(s).filter((f) => (has(f.name) || has(f.family) || has(f.ticker) || f.class_id === up || f.series_id === up) && (!q.group || f.peer_group_code === q.group)).sort((a, b) => Number(b.ticker === up) - Number(a.ticker === up) || a.name.localeCompare(b.name) || (a.net_expense_ratio ?? 9) - (b.net_expense_ratio ?? 9)).slice(0, listLimit(q.limit, 50, 500))
      .map((f) => ({ class_id: f.class_id, series_id: f.series_id, name: f.name, class_name: f.class_name, ticker: f.ticker, net_expense_ratio: f.net_expense_ratio, peer_group_code: f.peer_group_code, group_name: f.group_name, is_index: f.is_index, is_etf: false, is_manual: f.is_manual, vehicle: f.vehicle, latest_net_assets: f.series_assets, score: scoredOf(s, f)?.score ?? null, score_as_of: scoredOf(s, f)?.as_of ?? null }));
  }],
  ['GET', '/api/funds/:id', (s, { p }) => sheet(s, p.id)],
  ['GET', '/api/funds/:id/scores', (s, { p }) => (usable(s) ? (scores.get(p.id) ?? []).map(({ exact: _, ...x }) => x) : [])],
  ['GET', '/api/funds/:id/monitoring', (s, { p }) => monitoring(s, p.id)],
  ['PUT', '/api/funds/:id/watch', (s, { p, body }) => { if (typeof body.enabled !== 'boolean') refuse(400, 'Say whether to watch this fund.'); if (!anyFund(s, p.id)) refuse(404, 'This fund was not found.'); s.watch.set(p.id, body.enabled); return { ok: true, enabled: body.enabled }; }],
  ['GET', '/api/funds/:id/index', (s, { p }) => indexOf(s, p.id)],
  ['PUT', '/api/funds/:id/index', (s, { p, body }) => {
    const { series_id: series } = indexOf(s, p.id); const name = words(body.index_name) ?? '';
    if (name.length < 4 || name.length > 300) refuse(400, 'Enter the index name as the prospectus states it.');
    const wanted = words(body.proxy_ticker)?.toUpperCase() ?? null; const proxy = funds.some((f) => f.ticker === wanted) ? wanted : null;
    s.index.set(series, { index_name: name, proxy, note: words(body.note), at: now() });
    return { ...indexOf(s, p.id), warning: proxy ? null : wanted ? `${wanted} is not among the funds on file, so it cannot stand in for the index, and its tracking is not tested.` : 'No fund is known that stands in for this index, so its tracking is not tested. Enter the ticker of an ETF on the same index to change that.' };
  }],
  ['DELETE', '/api/funds/:id/index', (s, { p }) => { s.index.delete(indexOf(s, p.id).series_id); return indexOf(s, p.id); }],
  ['GET', '/api/platforms', (s) => [...new Set([...s.platforms.values()].flat().map((e) => e.platform))].sort()],
  ['GET', '/api/funds/:id/platforms', (s, { p }) => { const { series_id } = indexOf(s, p.id); return { series_id, platforms: s.platforms.get(series_id) ?? [] }; }],
  ['PUT', '/api/funds/:id/platforms', (s, { p, body }) => {
    const { series_id } = indexOf(s, p.id); const old = s.platforms.get(series_id) ?? [];
    const entries = platformEntries(body.platforms, [...everyFund(s).filter((f) => f.series_id === series_id).map((f) => f.class_id), ...old.flatMap((e) => e.class_id ?? [])]);
    s.platforms.set(series_id, entries.map((e) => ({ ...e, updated_at: now() })).sort((a, b) => a.platform.toLowerCase().localeCompare(b.platform.toLowerCase())));
    return { series_id, platforms: s.platforms.get(series_id) };
  }],
  ['GET', '/api/compare', (s, { q }) => {
    const ids = [...new Set((q.classes ?? '').split(/[\s,]+/).map((x) => x.toUpperCase()).filter(Boolean))];
    if (ids.length < 2 || ids.length > 5) refuse(400, 'Choose 2 to 5 funds.');
    return { quarter_end: QUARTER, as_of_month: NEWEST, funds: ids.map((id) => {
      const f = anyFund(s, id);
      if (!f) return { class_id: id, error: 'This share class was not found.' };
      const { returns: _, ...rest } = sheet(s, id); const { input, passed, tests, flags, type } = judged(s, f);
      return { ...rest, fund_type: type, is_manual: f.is_manual, vehicle: f.vehicle, holders: holders(s, f), screening: { quarter_end: QUARTER, as_of_month: NEWEST, input, passed, tests, flags, inception_used: f.inception_date, inception_at_least: false } };
    }) };
  }],
  ['GET', '/api/universe/options', (s) => {
    const all = everyFund(s); const month = usable(s) ? NEWEST : null; const counts = {};
    for (const f of all) { const kind = f.is_manual ? 'manual' : f.is_money_market ? 'money_market' : 'mutual_fund'; counts[kind] = (counts[kind] ?? 0) + 1; }
    return { as_of_month: month, money_market_as_of: month, reference_date: QUARTER, groups: groupRows(s).map(({ code, name, asset_class, funds: n }) => ({ code, name, asset_class, funds: n })), families: [...new Set(all.map((f) => f.family).filter(Boolean))].sort(), counts };
  }],
  ['GET', '/api/universe/export.xlsx', (s, { q }) => excel('funds', universe(s, q, q.sort, q.dir, 5000).rows)],
  ['GET', '/api/universe', (s, { q }) => universe(s, q, q.sort, q.dir, listLimit(q.limit, 200, 2000), Math.max(0, Math.trunc(Number(q.offset)) || 0))],
  ['GET', '/api/screens', (s) => s.screens],
  ['POST', '/api/screens', (s, { body }) => saveScreen(s, body)],
  ['DELETE', '/api/screens/:id', (s, { p }) => { s.screens = s.screens.filter((x) => String(x.id) !== p.id); return { ok: true }; }],
  ['GET', '/api/lists', (s) => [...s.lists].sort((a, b) => a.name.localeCompare(b.name)).map((l) => ({ ...shownList(l), items: l.items.length, failing: l.items.filter((i) => i.result?.passed === false).length, last_screened_quarter: l.screened?.quarter ?? null }))],
  ['POST', '/api/lists', (s, { body }) => { const name = words(body.name) ?? refuse(400, 'Give the list a name.'); nameFree(s, name); const l = makeList(s, name, { purpose: body.purpose, description: body.description, monitored: body.monitored }); return { id: l.id, ...(body.text || body.class_ids ? addItems(s, l, body) : {}) }; }],
  ['GET', '/api/lists/:id', (s, { p }) => { const l = listOf(s, p.id); const items = itemsOf(s, l); return { list: shownList(l), items, last_screened_quarter: items.map((i) => i.quarter_end).filter(Boolean).sort().at(-1) ?? null }; }],
  ['PUT', '/api/lists/:id', (s, { p, body }) => { const l = listOf(s, p.id); if (body.name !== undefined) nameFree(s, words(body.name) ?? refuse(400, 'Give the list a name.'), l); Object.assign(l, { name: words(body.name) ?? l.name, description: body.description ?? l.description, monitored: body.monitored ?? l.monitored, updated_at: now() }); return { ok: true }; }],
  ['DELETE', '/api/lists/:id', (s, { p }) => { const l = listOf(s, p.id); s.lists = s.lists.filter((x) => x !== l); return { ok: true }; }],
  ['POST', '/api/lists/:id/items', (s, { p, body }) => addItems(s, listOf(s, p.id), body)],
  ['PUT', '/api/lists/:id/items/:item', (s, { p, body }) => { const i = listOf(s, p.id).items.find((x) => String(x.id) === p.item) ?? refuse(404, 'This fund is not on the list.'); if (body.fund_type && !['active', 'index', 'cash', 'target_date'].includes(body.fund_type)) refuse(400, 'Choose how the fund is tested from the list.'); if (body.fund_type !== undefined) i.fund_type_override = body.fund_type || null; if (body.note !== undefined) i.note = body.note; return { ok: true }; }],
  ['DELETE', '/api/lists/:id/items/:item', (s, { p }) => { const l = listOf(s, p.id); l.items = l.items.filter((i) => String(i.id) !== p.item); return { ok: true }; }],
  ['POST', '/api/lists/:id/screen', (s, { p }) => { const l = listOf(s, p.id); return task(s, 'screen', `Screening "${l.name}"`, () => screenList(s, l)); }],
  ['GET', '/api/lists/:id/export.xlsx', (s, { p }) => { const l = listOf(s, p.id); return excel(`list-${l.name}`, itemsOf(s, l)); }],
  ['GET', '/api/best-funds', bestFunds],
  ['POST', '/api/best-funds/rebuild', (s) => task(s, 'list', 'Best funds of each group', () => bestFunds(s).run)],
  ['GET', '/api/popular-index', popularIndex],
  ['POST', '/api/popular-index/rebuild', (s) => task(s, 'list', 'Popular index funds', () => popularIndex(s).run)],
  ['GET', '/api/manual-funds/peer-summary', (_s, { q }) => { if (!q.group) refuse(400, 'Choose a peer group first.'); const peers = peersOf(q.group); const middle = (k) => median(peers.map((f) => scoreOf(f).measures[k]).filter((x) => x !== null)); return { group: q.group, as_of_month: NEWEST, peers: peers.length, median_expense: median(peers.map((f) => f.net_expense_ratio)), median_ret1y: middle('ret1y'), median_ret3y: middle('ret3y'), median_ret5y: middle('ret5y') }; }],
  ['POST', '/api/manual-funds/suggest-group', (s, { body }) => suggestPeerGroup(body, settingsOf(s).peers)],
  ['GET', '/api/manual-funds', (s) => s.typed.map((m) => ({ ...shownTyped(m), score: null, score_as_of: null, history_months: m.monthly_returns.length, holders: holders(s, typedFund(m)).length, popular_index_note: null }))],
  ['POST', '/api/manual-funds', (s, { body }) => typeIn(s, body)],
  ['GET', '/api/manual-funds/:id', (s, { p }) => { const m = s.typed.find((x) => String(x.id) === p.id) ?? refuse(404, 'This fund was not found.'); const f = typedFund(m); const { input, passed, tests, flags } = judged(s, f); return { fund: shownTyped(m), screening: { quarter_end: QUARTER, as_of_month: NEWEST, input, passed, tests, flags }, facts: factsOf(f), score: null, monthly_returns: m.monthly_returns, holders: holders(s, f) }; }],
  ['PUT', '/api/manual-funds/:id', (s, { p, body }) => typeIn(s, body, Number(p.id))],
  ['DELETE', '/api/manual-funds/:id', (s, { p }) => {
    const m = s.typed.find((x) => String(x.id) === p.id) ?? refuse(409, 'This fund was not found.'); const held = holders(s, typedFund(m)).map((h) => (h.kind === 'plan' ? 'your plan' : `the list ${h.name}`));
    if (held.length) refuse(409, `${m.name} is still in ${held.join(' and in ')}. Take it out there first.`);
    s.typed = s.typed.filter((x) => x !== m); s.moved = s.moved.filter((o) => o.series_id !== m.series_id); return { ok: true };
  }],
  ['GET', '/api/peer-groups/coverage', (s) => (usable(s) ? { id: 1, as_of: QUARTER, finished_at: daysAgo(20), summary: { funds: 112, groups: groups.length, merged: 0, flagged: 0, overrides: 0, unassigned: 0 } } : null)],
  ['GET', '/api/peer-groups/overrides', (s) => s.moved.map(({ group_code: code, ...o }) => ({ ...o, group_code: code, group_name: groupOf(code)?.[1] ?? null }))],
  ['POST', '/api/peer-groups/overrides', (s, { body }) => {
    const reason = writtenNote(body.reason, 10, 'The reason'); const f = everyFund(s).find((x) => x.series_id === body.series_id) ?? refuse(404, 'This fund was not found.');
    if (typeof body.group_code !== 'string') refuse(400, 'Choose a peer group.');
    s.moved = [{ series_id: f.series_id, name: f.name, group_code: body.group_code, reason, active: true, created_at: now() }, ...s.moved.filter((o) => o.series_id !== f.series_id)];
    return { ok: true };
  }],
  ['DELETE', '/api/peer-groups/overrides/:id', (s, { p }) => {
    if (s.typed.some((m) => m.series_id === p.id)) refuse(400, "A fund typed in by hand has only the peer group you gave it. Change the group in the fund's own form.");
    s.moved = s.moved.filter((o) => o.series_id !== p.id); return { ok: true };
  }],
  ['GET', '/api/peer-groups', (s) => (usable(s) ? groupRows(s) : [])],
  ['GET', '/api/peer-groups/:id/members', (s, { p }) => everyFund(s).filter((f) => f.peer_group_code === p.id && f.is_lowest_cost).sort((a, b) => a.name.localeCompare(b.name)).map((f) => ({ series_id: f.series_id, name: f.name, peer_rule: f.is_manual ? 'manual' : 'holdings', peer_reason: sheet(s, f.class_id).peer_reason, history_months: f.monthly.length, is_index: f.is_index, is_manual: f.is_manual, latest_net_assets: f.series_assets, class_id: f.class_id, ticker: f.ticker, net_expense_ratio: f.net_expense_ratio }))],
  ['GET', '/api/watchlist', (s, { q }) => inOrder(s.watchlist, 'watch').filter((w) => !q.status || w.status === q.status).map((w) => watchOf(s, w))],
  ['POST', '/api/watchlist/:id/notes', (s, { p, body }) => decide(s, Number(p.id), body)],
  ['GET', '/api/watchlist/:id/replacements', (s, { p, q }) => { const w = s.watchlist.find((x) => String(x.id) === p.id) ?? refuse(404, 'This entry was not found.'); w.replacements = others(s, w, listLimit(q.limit, 25, 200)); const { id: _, ...found } = w.replacements; return found; }],
  ['GET', '/api/score-reviews', (s, { q }) => inOrder(s.reviews, 'open').filter((r) => !q.status || r.status === q.status).map((r) => reviewOf(s, r))],
  ['POST', '/api/score-reviews/:id/decision', (s, { p, body }) => {
    if (body.decision !== 'retain' && body.decision !== 'watchlist') refuse(400, 'Choose to keep the fund or to put it on the watch list.');
    const note = writtenNote(body.note, 10); const r = s.reviews.find((x) => String(x.id) === p.id) ?? refuse(404, 'This review was not found.');
    if (r.status !== 'open') refuse(409, 'A decision is written down already. It stays as it is.');
    let w = body.decision === 'watchlist' ? s.watchlist.find((x) => x.class_id === r.class_id && x.status === 'watch') ?? null : null;
    if (body.decision === 'watchlist' && !w) { const f = anyFund(s, r.class_id); w = { id: next(s, 'watch'), class_id: f.class_id, series_id: f.series_id, ticker: f.ticker, fund_type: f.fund_type, fund_name: f.name, peer_group_code: f.peer_group_code, is_manual: false, opened_quarter: r.quarter_end, opened_at: now(), reason_opened: `Put on the watch list by your decision after the quarter ending ${r.quarter_end}: ${reviewScoreWords(r.score, r.score_limit)}, above the limit of ${r.score_limit}. Reason: ${note}`, status: 'watch', closed_at: null, closed_quarter: null, closed_reason: null, notes: null, replacements: null, latest_tests: judged(s, f).tests }; s.watchlist.push(w); }
    Object.assign(r, { status: 'decided', decision: body.decision, decision_note: note, decided_at: now(), watchlist_id: w?.id ?? null });
    return { ok: true, message: w ? 'Saved. The fund is on the watch list.' : 'Saved. The fund stays in your plan.', watchlist_id: r.watchlist_id, recorded: { decision: body.decision, note, at: r.decided_at } };
  }],
  ['GET', '/api/alerts/prices', (s) => ({ note: priceNote(s) })],
  ['GET', '/api/alerts', (s, { q }) => s.alerts.filter((a) => (q.status ?? 'open') === '' || a.status === (q.status ?? 'open'))],
  ['POST', '/api/alerts/:id/close', (s, { p, body }) => {
    if (!OUTCOMES.includes(body.outcome)) refuse(400, 'Choose what you did about it.');
    const note = writtenNote(body.note, 5); const a = s.alerts.find((x) => String(x.id) === p.id) ?? refuse(404, 'This alert was not found.');
    if (a.status === 'closed') refuse(409, 'This alert is closed already. Its note stays as it was written.');
    Object.assign(a, { status: 'closed', outcome: body.outcome, note, closed_at: now() });
    return { ok: true };
  }],
  ['GET', '/api/scheduler', schedule],
  ['POST', '/api/jobs/:name', (s, { p }) => { if (!Object.hasOwn(PAGE_JOBS, p.name)) refuse(404, 'There is no such work to start here.'); if (loadOf(s).state === 'running') refuse(409, 'The first load is still running. Start this when it is done.'); return task(s, 'job', PAGE_JOBS[p.name], () => ({ counts: { funds: 12 }, run_id: null, partial: null }), 400); }],
  ['GET', '/api/tasks/:id', (s, { p }) => taskOf(s, p.id)],
  ['GET', '/api/settings', (s) => { const mine = settingsOf(s); const standard = defaultSettings(); return { settings: listSettingPaths().map(({ path: key }) => ({ path: key, value: valueAt(mine, key) ?? null, default: valueAt(standard, key) ?? null, overridden: valueAt(s.own, key) !== undefined })), history: s.history }; }],
  ['PUT', '/api/settings/:key', (s, { p, body }) => saveSetting(s, p.key, body.value, body.note)],
  ['DELETE', '/api/settings/:key', (s, { p }) => { const wrong = resetRefusal(s.own, p.key); if (wrong) refuse(400, wrong); const old = valueAt(s.own, p.key); unsetPath(s.own, p.key); if (old !== undefined) s.history.unshift({ key: p.key, old_value: old, new_value: null, note: 'Back to the default.', changed_at: now() }); return { ok: true }; }],
].map(([method, at, answer]) => ({ method, parts: at.split('/'), answer }));
const groupRows = (s) => [...groups].sort((a, b) => a[8].localeCompare(b[8]) || a[0].localeCompare(b[0])).map((g) => { const mine = everyFund(s).filter((f) => f.peer_group_code === g[0] && f.is_lowest_cost); return { code: g[0], name: g[1], asset_class: g[8], benchmark_code: g[3][0], benchmark_name: g[3][1], benchmark_ticker: g[3][2], parent_code: null, funds: mine.length, with_history: mine.filter((f) => f.monthly.length >= 36).length }; });

// ---- the server ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png' };
export function start({ root, port }) {
  const web = path.join(root, 'dist', 'web');
  const states = new Map();
  let visitors = 0;
  const stateOf = (req) => { const id = /(?:^|;\s*)play=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? 'default'; if (!states.has(id)) states.set(id, fresh(process.env.SCENARIO ?? 'full')); return states.get(id); };
  const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'cache-control': 'no-store', ...headers }); res.end(body); };
  const json = (res, status, body) => send(res, status, JSON.stringify(body), { 'content-type': 'application/json; charset=utf-8' });

  async function answer(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/__play') {
      const scenario = url.searchParams.get('scenario') ?? 'full';
      if (!SCENARIOS.includes(scenario)) return json(res, 400, { error: `Scenarios: ${SCENARIOS.join(', ')}` });
      const id = `p${++visitors}`;
      states.set(id, fresh(scenario));
      return send(res, 302, '', { 'set-cookie': `play=${id}; Path=/; SameSite=Lax`, location: url.searchParams.get('open') ?? '/' });
    }
    if (!url.pathname.startsWith('/api/')) {
      const wanted = path.join(web, path.normalize(decodeURIComponent(url.pathname)));
      const there = wanted.startsWith(web) && existsSync(wanted) && statSync(wanted).isFile();
      if (!there && /^\/assets\//.test(url.pathname)) return json(res, 404, { error: 'There is nothing at this address.' });
      const f = there ? wanted : path.join(web, 'index.html');
      return existsSync(f) ? send(res, 200, readFileSync(f), { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' }) : send(res, 503, 'The pages are not built. Run "npm run build" first.');
    }
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, app: PROGRAM_ID, version: PROGRAM_VERSION, busy: false, busyText: null, waiting: false, problem: null });
    const s = stateOf(req);
    if (!s.setup.done && !url.pathname.startsWith('/api/setup')) return json(res, 409, { error: 'Finish the first start before you use the program.', setup: true });
    const parts = url.pathname.split('/');
    for (const r of routes) {
      if (r.method !== req.method || r.parts.length !== parts.length || !r.parts.every((x, i) => x.startsWith(':') || x === parts[i])) continue;
      const p = Object.fromEntries(r.parts.flatMap((x, i) => (x.startsWith(':') ? [[x.slice(1), decodeURIComponent(parts[i])]] : [])));
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks);
      const body = raw.length && /json/.test(req.headers['content-type'] ?? '') ? JSON.parse(raw.toString()) : {};
      const out = await r.answer(s, { p, q: Object.fromEntries(url.searchParams), body, raw });
      if (out?.file) return send(res, 200, out.file, { 'content-type': out.type, 'content-disposition': `attachment; filename="${out.name}"` });
      if (out?.status === 202) return json(res, 202, out.body);
      return json(res, 200, out ?? null);
    }
    return json(res, 404, { error: 'There is nothing at this address.' });
  }

  createServer((req, res) => {
    answer(req, res).catch((e) => { if (!(e instanceof Refusal)) console.error(e); json(res, e instanceof Refusal ? e.statusCode : 500, { error: e instanceof Refusal ? e.message : 'Something went wrong in the program. The details are in its log.' }); });
  }).listen(port, '127.0.0.1', () => console.log(`Made-up server on http://127.0.0.1:${port}  (/__play?scenario=${SCENARIOS.join('|')})`));
}
