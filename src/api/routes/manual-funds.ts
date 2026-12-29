// Funds the SEC does not know, such as collective trusts, entered by hand from a fact sheet and tested against the
// peer group they belong to.
import { Refusal } from '../../config/refusal.js';
import { loadSettings } from '../../config/settings-store.js';
import { query } from '../../db/pool.js';
import { altOneGroupName, isNewAltGroup, isNewSectorGroup, suggestionInEffect } from '../../engine/classify.js';
import { screenFund, type FundType } from '../../engine/screen.js';
import { median } from '../../engine/stats.js';
import { popularIndexNoteOf } from '../../lists/rule-notes.js';
import { createManualFund, deleteManualFund, manualScreenFacts, suggestPeerGroup, updateManualFund, type ManualFundInput } from '../../manual/manual-funds.js';
import { holdersOf } from '../../plans/fund-refs.js';
import { indexProxyClassFor, lastCompletedQuarterEnd, scoresFor, screenInputFor } from '../../plans/screen-job.js';
import { asOfMonthForQuarter } from '../../scoring/score-job.js';
import { b, idOf, p, q, type RouteDeps } from '../deps.js';

const ONE_SECTOR_GROUP = 'Sector and specialty stocks';

export function registerManualFundRoutes({ app, db, ctxOf }: RouteDeps): void {
  app.get('/api/manual-funds', async () => {
    const screening = (await loadSettings(db)).screening;
    const rows = await query<Record<string, unknown> & { name: string; fund_type: string; index_name: string | null }>(
      `SELECT mf.*, g.name AS group_name, fs.score, fs.as_of::text AS score_as_of, f.history_months,
              (SELECT COUNT(*)::int FROM plan_funds pf WHERE pf.class_id = mf.class_id AND (pf.to_date IS NULL OR pf.to_date > CURRENT_DATE)) + (SELECT COUNT(*)::int FROM fund_list_items i JOIN fund_lists l ON l.id = i.list_id WHERE i.class_id = mf.class_id AND l.archived_at IS NULL) AS holders
       FROM manual_funds mf LEFT JOIN funds f ON f.series_id = mf.series_id LEFT JOIN peer_groups g ON g.code = COALESCE(f.peer_group_code, mf.peer_group_code)
       LEFT JOIN LATERAL (SELECT score, as_of FROM fund_scores x WHERE x.class_id = mf.class_id AND x.scored ORDER BY as_of DESC LIMIT 1) fs ON true
       WHERE mf.archived_at IS NULL ORDER BY lower(mf.name)`, [], db);
    return rows.map((r) => ({ ...r, popular_index_note: popularIndexNoteOf(r.name, r.fund_type === 'index', screening, { indexTracked: r.index_name }) }));
  });

  app.post('/api/manual-funds/suggest-group', async (req) => {
    const o = b<Pick<ManualFundInput, 'name' | 'fund_type' | 'holdings_mix' | 'index_name'>>(req);
    const peers = (await loadSettings(db)).peers;
    const names = new Map((await query<{ code: string; name: string }>('SELECT code, name FROM peer_groups WHERE active', [], db)).map((r) => [r.code, r.name]));
    const active = new Set(names.keys());
    let g = suggestPeerGroup(o, peers);
    if (g.code === 'PREFERRED' && !active.has(g.code)) g = suggestPeerGroup(o, { ...peers, preferredStockGroup: false });
    if (g.code === 'ALLOC_TACTICAL' && !active.has(g.code)) g = suggestPeerGroup(o, { ...peers, tacticalAllocationGroup: false });
    const code = suggestionInEffect(g.code, active, g.fallback, g.range);
    if (code === g.code) return g;
    const name = names.get(code) ?? (code === 'SECTOR' && isNewSectorGroup(g.code) ? ONE_SECTOR_GROUP : code === 'ALTERNATIVES' && isNewAltGroup(g.code) ? altOneGroupName(true) : code === 'BOND_MUNI' ? 'Municipal bonds' : g.name);
    return { ...g, code, name, reason: `${g.reason.replace(/[.\s]+$/, '')}. "${g.name}" is not in use, because it has too few funds or the peer groups are not made yet, so "${name}" is offered.` };
  });

  app.get('/api/manual-funds/peer-summary', async (req) => {
    const { group } = q(req);
    if (!group) throw new Refusal('Choose a peer group first.');
    const asOf = await asOfMonthForQuarter(await ctxOf(), lastCompletedQuarterEnd());
    const rows = await query<{ er: number | null; ret1y: number | null; ret3y: number | null; ret5y: number | null }>(
      `SELECT sc.net_expense_ratio AS er, (fs.measures->>'ret1y')::numeric AS ret1y, (fs.measures->>'ret3y')::numeric AS ret3y, (fs.measures->>'ret5y')::numeric AS ret5y FROM fund_scores fs JOIN share_classes sc ON sc.class_id = fs.class_id WHERE fs.as_of = $1 AND fs.group_code = $2 AND fs.scored`, [asOf, group], db);
    const middle = (k: 'er' | 'ret1y' | 'ret3y' | 'ret5y') => median(rows.map((r) => r[k]).filter((x): x is number => x !== null));
    return { group, as_of_month: asOf, peers: rows.length, median_expense: middle('er'), median_ret1y: middle('ret1y'), median_ret3y: middle('ret3y'), median_ret5y: middle('ret5y') };
  });

  app.post('/api/manual-funds', (req) => createManualFund(b<ManualFundInput>(req)));
  app.put('/api/manual-funds/:id', (req) => updateManualFund(idOf(p(req).id), b<ManualFundInput>(req)));
  app.delete('/api/manual-funds/:id', async (req) => {
    const r = await deleteManualFund(idOf(p(req).id));
    if (!r.ok) throw new Refusal(r.error, 409);
    return { ok: true };
  });

  app.get('/api/manual-funds/:id', async (req) => {
    const mf = (await query<Record<string, unknown> & { class_id: string; series_id: string; fund_type: FundType; index_proxy_ticker: string | null; index_name: string | null }>(
      'SELECT mf.*, g.name AS group_name FROM manual_funds mf LEFT JOIN funds f ON f.series_id = mf.series_id LEFT JOIN peer_groups g ON g.code = COALESCE(f.peer_group_code, mf.peer_group_code) WHERE mf.id = $1 AND mf.archived_at IS NULL', [idOf(p(req).id)], db))[0];
    if (!mf) throw new Refusal('This fund was not found.', 404);
    const ctx = await ctxOf();
    const quarterEnd = lastCompletedQuarterEnd();
    const asOfMonth = await asOfMonthForQuarter(ctx, quarterEnd);
    const score = (await scoresFor(ctx, [mf.class_id], asOfMonth)).get(mf.class_id);
    const proxy = mf.fund_type === 'index' ? await indexProxyClassFor(ctx, { fund_proxy: mf.index_proxy_ticker, index_tracked: mf.index_name }, mf.series_id) : null;
    const { input, manualNote } = await screenInputFor(ctx, mf.class_id, mf.fund_type, quarterEnd, asOfMonth, score, proxy?.classId ?? null, proxy?.label ?? null);
    const r = screenFund(input, ctx.settings.screening);
    if (proxy?.label) r.flags.push(`Index tests measured against ${proxy.label}`);
    if (manualNote) r.flags.push(manualNote);
    const returns = await query<{ month: string; ret: number }>(`SELECT month::text, ret FROM class_monthly_returns WHERE class_id = $1 AND source = 'manual' ORDER BY month`, [mf.class_id], db);
    return {
      fund: mf, screening: { quarter_end: quarterEnd, as_of_month: asOfMonth, input, passed: r.passed, tests: r.tests, flags: r.flags }, facts: await manualScreenFacts(db, mf.class_id, asOfMonth),
      score: score ? { score: score.score, scored: score.scored, as_of: score.as_of } : null, monthly_returns: returns, holders: await holdersOf(db, [mf.series_id], [mf.class_id]),
    };
  });
}
