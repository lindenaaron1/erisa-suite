// What the pages ask the server for, asked of any server that runs: used to hold the real server, the made-up one and
// the pages' types against each other.

const INDEX = 'C9100001', ACTIVE = 'C9100025', YOUNG = 'C9100014', UNNAMED = 'C9100110', GAPS = 'C9100174';

/** One scenario of one server, with a cookie of its own. */
export async function visit(base, scenario) {
  const first = await fetch(`${base}/__play?scenario=${scenario}`, { redirect: 'manual' });
  const cookie = first.headers.get('set-cookie')?.split(';')[0];
  const ask = async (method, address, body, type = 'application/json') => {
    const r = await fetch(base + address, { method, headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': type }) }, body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body });
    const text = await r.text();
    let answer = text;
    try { answer = JSON.parse(text); } catch { /* a file */ }
    return { status: r.status, answer };
  };
  const get = async (address) => { const r = await ask('GET', address); if (r.status !== 200) throw new Error(`GET ${address} answered ${r.status}: ${JSON.stringify(r.answer)}`); return r.answer; };
  /** Waits for longer work, as a page does. */
  const work = async (method, address, body) => {
    const r = await ask(method, address, body);
    if (r.status !== 202) throw new Error(`${method} ${address} answered ${r.status}, not 202: ${JSON.stringify(r.answer)}`);
    for (;;) { const t = await get(`/api/tasks/${r.answer.task_id}`); if (t.status === 'done' || t.status === 'failed') return { started: r.answer, task: t }; await new Promise((x) => { setTimeout(x, 100); }); }
  };
  return { ask, get, work };
}

/** Everything a page reads, as [name of the type in web/src/lib/types.ts, address, answer]. */
export async function readAll(base) {
  const out = [];
  const setup = await visit(base, 'setup');
  out.push(['Setup', '/api/setup (first start)', await setup.get('/api/setup')]);
  const empty = await visit(base, 'empty');
  for (const [type, at] of [['Home', '/api/home'], ['Plan', '/api/plan'], ['PlanScreen', '/api/plan/screen'], ['ManualFund[]', '/api/manual-funds'], ['AlertRow[]', '/api/alerts'], ['WatchItem[]', '/api/watchlist']]) out.push([type, `${at} (empty)`, await empty.get(at)]);
  const early = await visit(base, 'load');
  for (const [type, at] of [['LoadState', '/api/load'], ['Home', '/api/home'], ['UniverseResult', '/api/universe?limit=5&text=hollow'], ['UniverseOptions', '/api/universe/options'], ['FundSheet', `/api/funds/${ACTIVE}`], ['PeerGroup[]', '/api/peer-groups'], ['PeerCoverage | null', '/api/peer-groups/coverage'], ['BestFunds', '/api/best-funds'], ['PopularIndex', '/api/popular-index']]) out.push([type, `${at} (first load)`, await early.get(at)]);
  const full = await visit(base, 'full');
  const list = (await full.get('/api/lists')).find((l) => l.name === 'Funds to look at').id;
  const typed = (await full.get('/api/manual-funds'))[0];
  const best = (await full.get('/api/best-funds')).list_id;
  for (const [type, at] of [
    ['Setup', '/api/setup'], ['LoadState', '/api/load'], ['Home', '/api/home'], ['Plan', '/api/plan'], ['PlanScreen', '/api/plan/screen'], ['Scheduler', '/api/scheduler'], ['Settings', '/api/settings'],
    ['FundHit[]', '/api/funds?q=hollow&limit=60'], ['FundSheet', `/api/funds/${INDEX}`], ['FundSheet', `/api/funds/${ACTIVE}`], ['FundSheet', `/api/funds/${YOUNG}`], ['FundSheet', `/api/funds/${UNNAMED}`], ['FundSheet', `/api/funds/${GAPS}`], ['FundSheet', `/api/funds/${typed.class_id}`],
    ['Array<Pick<FundScore, "as_of" | "score" | "scored">>', `/api/funds/${ACTIVE}/scores`], ['Monitoring', `/api/funds/${ACTIVE}/monitoring`], ['Monitoring', `/api/funds/${GAPS}/monitoring`], ['IndexInfo', `/api/funds/${INDEX}/index`], ['IndexInfo', `/api/funds/${ACTIVE}/index`],
    ['CompareResult', `/api/compare?classes=${INDEX},${ACTIVE},${YOUNG},${typed.class_id}`], ['UniverseOptions', '/api/universe/options'], ['UniverseResult', '/api/universe?limit=60&text=hollow'], ['UniverseResult', '/api/universe?inPlan=true&sort=name&limit=50'], ['UniverseResult', '/api/universe?management=index&groups=US_LARGE_BLEND&limit=5'], ['SavedScreen[]', '/api/screens'],
    ['ListSummary[]', '/api/lists'], ['ListDetail', `/api/lists/${list}`], ['ListDetail', `/api/lists/${best}`], ['BestFunds', '/api/best-funds'], ['PopularIndex', '/api/popular-index'],
    ['PeerGroup[]', '/api/peer-groups'], ['PeerCoverage', '/api/peer-groups/coverage'], ['PeerMember[]', '/api/peer-groups/BOND_HIGH_YIELD/members'], ['PeerOverride[]', '/api/peer-groups/overrides'],
    ['ManualFund[]', '/api/manual-funds'], ['ManualDetail', `/api/manual-funds/${typed.id}`], ['WatchItem[]', '/api/watchlist'], ['ScoreReview[]', '/api/score-reviews'], ['AlertRow[]', '/api/alerts?status='], ['AlertRow[]', '/api/alerts?status=closed'],
  ]) out.push([type, at.replace(`/lists/${list}`, '/lists/own').replace(`/lists/${best}`, '/lists/best').replace(typed.class_id, 'typed').replace(`/manual-funds/${typed.id}`, '/manual-funds/typed'), await full.get(at)]);

  // what changes something answers too
  const doing = await visit(base, 'full');
  const say = async (type, name, method, at, body) => { const r = await doing.ask(method, at, body); if (r.status !== 200) throw new Error(`${method} ${at} answered ${r.status}: ${JSON.stringify(r.answer)}`); out.push([type, name, r.answer]); return r.answer; };
  await say('TiingoTest', 'POST test-tiingo', 'POST', '/api/setup/test-tiingo', { key: 'made-up-key-that-works' });
  await say('TiingoTest', 'POST test-tiingo (wrong)', 'POST', '/api/setup/test-tiingo', { key: 'made-up-key-that-is-wrong' });
  await say('TiingoTest', 'POST test-tiingo (limit)', 'POST', '/api/setup/test-tiingo', { key: 'made-up-key-at-its-limit' });
  await say('Setup', 'PUT tiingo-plan', 'PUT', '/api/setup/tiingo-plan', { plan: 'business' });
  await say('Plan', 'PUT plan', 'PUT', '/api/plan', { name: 'Sample Works 401(k) Plan' });
  await say('Plan', 'POST plan/funds', 'POST', '/api/plan/funds', { classId: 'C9100009' });
  await say('IndexInfo', 'PUT index', 'PUT', `/api/funds/${INDEX}/index`, { index_name: 'Example Other Index', proxy_ticker: '', note: '' });
  await say('FundPlatforms', 'PUT platforms', 'PUT', `/api/funds/${INDEX}/platforms`, { platforms: [{ platform: 'Example Recordkeeping', available: true, class_id: INDEX, note: 'Asked in March.' }, { platform: 'Sample Retirement', available: null }] });
  out.push(['string[]', 'GET platforms', await doing.get('/api/platforms')]);
  await say('PeerOverride[]', 'GET overrides after a move', 'POST', '/api/peer-groups/overrides', { series_id: (await doing.get(`/api/funds/${ACTIVE}`)).series_id, group_code: 'US_LARGE_BLEND', reason: 'It holds mostly large companies.' });
  out[out.length - 1][2] = await doing.get('/api/peer-groups/overrides');
  out.push(['any', 'peer-summary', await doing.get('/api/manual-funds/peer-summary?group=US_LARGE_BLEND')]);
  await say('any', 'suggest-group', 'POST', '/api/manual-funds/suggest-group', { name: 'Granite Harbor Bond Trust', fund_type: 'active', holdings_mix: { bond_pct: 95, cash_pct: 5 } });
  const made = await say('any', 'POST lists', 'POST', '/api/lists', { name: 'Bond ideas', text: 'ZBUWX NOFUND' });
  await say('any', 'POST list items', 'POST', `/api/lists/${made.id}/items`, { class_ids: [INDEX] });
  const screened = await doing.work('POST', `/api/lists/${made.id}/screen`);
  out.push(['any', 'POST list screen', screened.started], ['any', 'POST list screen, its task', screened.task]);
  const all = await doing.work('POST', '/api/plan/screen/run');
  out.push(['PlanScreen', 'POST plan/screen/run, its result', all.task.result]);
  out.push(['any', 'POST jobs/freshness, its task', (await doing.work('POST', '/api/jobs/freshness')).task]);
  const watch = (await doing.get('/api/watchlist?status=watch'))[0];
  const better = await say('NonNullable<WatchItem["replacements"]>', 'GET replacements', 'GET', `/api/watchlist/${watch.id}/replacements`);
  await say('any', 'POST watchlist notes', 'POST', `/api/watchlist/${watch.id}/notes`, { decision: 'replace', note: 'It costs too much for what it does.', replacement_class_id: better.candidates[0]?.class_id ?? INDEX });
  out.push(['Plan', '/api/plan after a replacement', await doing.get('/api/plan')], ['WatchItem[]', '/api/watchlist?status=replaced', await doing.get('/api/watchlist?status=replaced')]);
  return out;
}

/** What is refused, as [what was asked, status, words]. */
export async function readRefusals(base) {
  const out = [];
  const setup = await visit(base, 'setup');
  const say = async (who, method, at, body, type) => { const r = await who.ask(method, at, body, type); out.push([`${method} ${at.replace(/\/\d+(?=\/|$)/g, '/:id')} ${type ? '(file)' : JSON.stringify(body) ?? ''}`.trim(), r.status, r.answer?.error ?? null]); };
  await say(setup, 'GET', '/api/home');
  await say(setup, 'POST', '/api/setup', { contactName: '', contactEmail: '', agreed: true });
  await say(setup, 'POST', '/api/setup', { contactName: 'Pat Example', contactEmail: 'pat', agreed: true });
  await say(setup, 'POST', '/api/setup', { contactName: 'Pat Example', contactEmail: 'pat@example.com', agreed: false });
  await say(setup, 'POST', '/api/setup/test-tiingo', { key: 'short' });
  await say(setup, 'POST', '/api/setup/test-tiingo', {});
  // a new visit starts over, so the first start is asked completely before it
  const full = await visit(base, 'full');
  const list = (await full.get('/api/lists')).find((l) => l.name === 'Funds to look at').id;
  const watch = (await full.get('/api/watchlist?status=watch'))[0].id;
  const alerts = await full.get('/api/alerts?status=');
  const closed = alerts.find((a) => a.status === 'closed').id;
  for (const [method, at, body] of [
    ['GET', '/api/nowhere'], ['GET', '/api/funds/C0'], ['GET', '/api/funds/C0/monitoring'], ['GET', '/api/funds/C0/index'], ['GET', '/api/lists/999999'], ['GET', '/api/manual-funds/999999'], ['GET', '/api/tasks/999999'], ['GET', `/api/compare?classes=${INDEX}`],
    ['PUT', '/api/plan', { name: ' ' }], ['POST', '/api/plan/funds', { ticker: 'NOFUND' }], ['POST', '/api/plan/funds', { ticker: 'ZALIX' }], ['POST', '/api/plan/funds', { classId: 'C0' }], ['POST', '/api/plan/funds', {}], ['PATCH', `/api/plan/funds/${ACTIVE}`, { to: '2020-01-01', from: '2021-01-01' }], ['DELETE', '/api/plan/funds/C0'],
    ['PUT', '/api/settings/screening.scoreLimit', { value: 400 }], ['PUT', '/api/settings/screening.nothing', { value: 4 }], ['PUT', '/api/settings/data.secMaxRps', { value: 10 }], ['PUT', '/api/settings/screening.flagDistributionFees', { value: 5 }],
    ['POST', '/api/lists', { name: '' }], ['POST', '/api/lists', { name: 'funds to LOOK at' }], ['PUT', `/api/lists/${list}`, { name: '' }], ['DELETE', '/api/lists/999999'], ['POST', '/api/screens', { name: 'Low-cost index funds', filters: {} }], ['POST', '/api/screens', { name: '', filters: {} }],
    ['POST', `/api/alerts/${closed}/close`, { outcome: 'other', note: 'Seen again.' }], ['POST', `/api/alerts/${closed}/close`, { outcome: 'other', note: 'ok' }], ['POST', `/api/alerts/${closed}/close`, { note: 'Seen again.' }], ['POST', '/api/alerts/999999/close', { outcome: 'other', note: 'Seen again.' }],
    ['POST', `/api/watchlist/${watch}/notes`, { decision: 'retain', note: 'short' }], ['POST', `/api/watchlist/${watch}/notes`, { decision: 'replace', note: 'It costs too much.' }], ['POST', `/api/watchlist/${watch}/notes`, { note: 'It costs too much.' }], ['POST', '/api/watchlist/999999/notes', { decision: 'retain', note: 'It costs too much.' }],
    ['POST', '/api/score-reviews/999999/decision', { decision: 'retain', note: 'It is cheap and large.' }], ['POST', '/api/peer-groups/overrides', { series_id: 'S0', group_code: 'BOND_CORE', reason: 'It holds mostly bonds.' }], ['POST', '/api/peer-groups/overrides', { series_id: 'S9100001', group_code: 'BOND_CORE', reason: 'Bonds' }],
    ['PUT', `/api/funds/${INDEX}/index`, { index_name: 'ab' }], ['PUT', `/api/funds/${INDEX}/platforms`, { platforms: [{ platform: ' ' }] }], ['PUT', `/api/funds/${INDEX}/platforms`, { platforms: [{ platform: 'Example' }, { platform: 'example' }] }], ['PUT', `/api/funds/${INDEX}/platforms`, { platforms: [{ platform: 'Example', class_id: 'C0' }] }], ['GET', '/api/manual-funds/peer-summary'], ['POST', '/api/manual-funds', { name: '' }], ['POST', '/api/manual-funds', { name: 'Granite Trust' }], ['POST', '/api/jobs/nothing'], ['PUT', '/api/setup/tiingo-plan', { plan: 'gold' }], ['PUT', '/api/setup/contact', { contactName: 'P', contactEmail: 'pat@example.com' }],
  ]) await say(full, method, at, body);
  await say(full, 'POST', '/api/restore', 'not a backup', 'application/zip');
  return out;
}

// ---- shapes ----
/** Below these, the keys are data. */
const FREE = /(^|\.)(row_counts|counts|calendar_returns|trailing_returns|summary|filters|evidence|value|default|old_value|new_value|input|result)$/;
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v !== 'string' ? typeof v : /^\d{4}-\d{2}-\d{2}$/.test(v) ? 'day' : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? 'local time' : /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}.*(Z|[+-]\d{2})/.test(v) ? 'moment' : 'string');
/** Every path of an answer with the kinds of value it holds; the rows of a list count as one. */
export function shapeOf(answer, at = '', out = new Map()) {
  if (at) (out.get(at) ?? out.set(at, new Set()).get(at)).add(kindOf(answer));
  if (answer === null || typeof answer !== 'object' || FREE.test(at)) return out;
  if (Array.isArray(answer)) { for (const x of answer) shapeOf(x, `${at}[]`, out); return out; }
  for (const [k, v] of Object.entries(answer)) shapeOf(v, at ? `${at}.${k}` : k, out);
  return out;
}
/** How a made-up answer differs from the real one: fields too many or too few, and values of another kind. */
export function differences(real, made) {
  const [r, m] = [shapeOf(real), shapeOf(made)];
  const known = (s, at) => { const up = at.replace(/(\[\]|\.[^.[]+)$/, ''); return up === at || up === '' || s.get(up)?.has(at.startsWith(`${up}[]`) ? 'list' : 'object') === true; };
  const out = [];
  for (const [at, kinds] of m) { if (!r.has(at)) { if (known(r, at)) out.push(`${at}: the real server does not send it`); } else for (const k of kinds) if (k !== 'null' && !r.get(at).has(k) && [...r.get(at)].some((x) => x !== 'null')) out.push(`${at}: ${k}, but really ${[...r.get(at)].join(' or ')}`); }
  for (const at of r.keys()) if (!m.has(at) && known(m, at)) out.push(`${at}: the made-up server leaves it out`);
  return out;
}
/** Figures of the same field must be of the same size: a share is not a percentage. */
export function sizes(answer, at = '', out = new Map()) {
  if (typeof answer === 'number' && /(expense|ret\d|diff|error|fee|alpha)/.test(at.split('.').at(-1))) out.set(at, Math.max(out.get(at) ?? 0, Math.abs(answer)));
  else if (Array.isArray(answer)) for (const x of answer) sizes(x, `${at}[]`, out);
  else if (answer && typeof answer === 'object') for (const [k, v] of Object.entries(answer)) sizes(v, at ? `${at}.${k}` : k, out);
  return out;
}
