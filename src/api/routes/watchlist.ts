// The watch list with its decisions, and the reviews of index funds above the score limit.
import { fundNameSql } from '../../funds/fund-name.js';
import { Refusal } from '../../config/refusal.js';
import { query, withTransaction } from '../../db/pool.js';
import { localDate } from '../../engine/business-days.js';
import { reviewScoreWords } from '../../engine/screen.js';
import { addPlanFund, changePlanFund } from '../../plans/plan.js';
import { lastCompletedQuarterEnd, replacementCandidates } from '../../plans/screen-job.js';
import { b, idOf, p, q, type RouteDeps } from '../deps.js';
import { dateProblem, listLimit, writtenNote } from '../limits.js';
import { dayWords } from '../../engine/date-words.js';

/** The decisions that close an entry, and the state it then has. */
export const CLOSING: Record<string, string> = { retain: 'retained', replace: 'replaced', remove: 'removed' };
const DECISIONS = ['monitor', 'note', ...Object.keys(CLOSING)];
/** The same words saved again within this many minutes are a second click, not a second decision. */
const SAME_AGAIN_MINUTES = 10;

export function registerWatchlistRoutes({ app, db, ctxOf }: RouteDeps): void {
  app.get('/api/watchlist', (req) => query(
    `SELECT w.id, w.class_id, w.series_id, sc.ticker, pf.fund_type, ${fundNameSql({ id: 'w.class_id' })} AS fund_name, f.peer_group_code, f.is_manual, (SELECT name FROM plan) AS plan_name,
            w.opened_quarter::text, w.opened_at, w.reason_opened, w.status, w.closed_at, w.closed_quarter::text, w.closed_reason,
       (SELECT jsonb_agg(jsonb_build_object('id', n.id, 'created_at', n.created_at, 'decision', n.decision, 'note', n.note, 'author', n.author, 'replacement_class_id', n.replacement_class_id) ORDER BY n.created_at, n.id) FROM watchlist_notes n WHERE n.watchlist_id = w.id) AS notes,
       (SELECT jsonb_build_object('id', s.id, 'created_at', s.created_at, 'quarter_end', s.quarter_end, 'candidates', s.candidates) FROM replacement_searches s WHERE s.watchlist_id = w.id ORDER BY s.id DESC LIMIT 1) AS replacements,
       (SELECT x.tests FROM screening_results x WHERE x.plan_fund_id = w.plan_fund_id ORDER BY x.quarter_end DESC, x.run_id DESC LIMIT 1) AS latest_tests
     FROM watchlist w JOIN plan_funds pf ON pf.id = w.plan_fund_id LEFT JOIN share_classes sc ON sc.class_id = w.class_id LEFT JOIN funds f ON f.series_id = w.series_id
     WHERE ($1 = '' OR w.status = $1) ORDER BY (w.status = 'watch') DESC, w.opened_quarter DESC, w.id`, [q(req).status ?? ''], db));

  // everything a decision changes is saved together or not at all
  app.post('/api/watchlist/:id/notes', (req) => {
    const o = b<{ decision?: unknown; note?: unknown; replacement_class_id?: unknown; effective_date?: unknown }>(req);
    const decision = String(o.decision ?? '');
    if (!DECISIONS.includes(decision)) throw new Refusal('Choose what you decided.');
    const note = writtenNote(o.note, 10);
    const wrong = dateProblem(o.effective_date, 'The date');
    if (wrong) throw new Refusal(wrong);
    const from = typeof o.effective_date === 'string' && o.effective_date ? o.effective_date : localDate();
    const replacement = typeof o.replacement_class_id === 'string' && o.replacement_class_id.trim() ? o.replacement_class_id.trim() : null;
    const id = idOf(p(req).id);
    return withTransaction(async (tx) => {
      const w = (await query<{ class_id: string; status: string }>('SELECT class_id, status FROM watchlist WHERE id = $1 FOR UPDATE', [id], tx))[0];
      if (!w) throw new Refusal('This entry was not found.', 404);
      const closes = CLOSING[decision] ?? null;
      if (closes && w.status !== 'watch') throw new Refusal('This entry is closed already. Its decision stays as it was written; you can still add a note.', 409);
      if (decision === 'replace' && !replacement) throw new Refusal('Choose the fund that takes its place.');
      const again = await query(
        `SELECT 1 FROM watchlist_notes WHERE watchlist_id = $1 AND decision = $2 AND btrim(note) = $3 AND replacement_class_id IS NOT DISTINCT FROM $4 AND created_at > now() - make_interval(mins => $5)`, [id, decision, note, replacement, SAME_AGAIN_MINUTES], tx);
      if (again.length) throw new Refusal('This is saved already.', 409);
      if (replacement === w.class_id && decision === 'replace') throw new Refusal('Choose another fund than the one it replaces.');
      if (decision === 'replace' || decision === 'remove') await changePlanFund(tx, w.class_id, { to: from });
      // a fund that is in the plan already takes the place without being added
      const held = decision === 'replace' && (await query('SELECT 1 FROM plan_funds WHERE class_id = $1 AND to_date IS NULL AND (from_date IS NULL OR from_date <= $2::date)', [replacement, from], tx)).length > 0;
      if (decision === 'replace' && !held) await addPlanFund(tx, { classId: replacement, from });
      const recorded = (await query('INSERT INTO watchlist_notes (watchlist_id, quarter_end, decision, note, replacement_class_id) VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at, decision, note, author, replacement_class_id', [id, lastCompletedQuarterEnd(), decision, note, replacement], tx))[0];
      if (closes) await query('UPDATE watchlist SET status = $2, closed_at = now(), closed_quarter = $3, closed_reason = $4 WHERE id = $1', [id, closes, lastCompletedQuarterEnd(), note], tx);
      return { ok: true, recorded, closed: closes !== null };
    });
  });

  app.get('/api/watchlist/:id/replacements', async (req) => {
    const id = idOf(p(req).id);
    const w = (await query<{ series_id: string; group_code: string | null }>('SELECT w.series_id, f.peer_group_code AS group_code FROM watchlist w LEFT JOIN funds f ON f.series_id = w.series_id WHERE w.id = $1', [id], db))[0];
    if (!w) throw new Refusal('This entry was not found.', 404);
    const quarterEnd = lastCompletedQuarterEnd();
    if (!w.group_code) return { created_at: new Date().toISOString(), quarter_end: quarterEnd, candidates: [] };
    const candidates = await replacementCandidates(await ctxOf(), w.group_code, quarterEnd, w.series_id, listLimit(q(req).limit, 25, 200));
    return (await query('INSERT INTO replacement_searches (watchlist_id, group_code, quarter_end, candidates) VALUES ($1, $2, $3, $4) RETURNING created_at, quarter_end::text, candidates', [id, w.group_code, quarterEnd, JSON.stringify(candidates)], db))[0];
  });

  app.get('/api/score-reviews', (req) => query(
    `SELECT r.id, r.class_id, r.quarter_end::text, r.score, r.score_limit, r.status, r.decision, r.decision_note, r.decided_at, r.watchlist_id, sc.ticker, ${fundNameSql({ id: 'r.class_id' })} AS fund_name, f.peer_group_code, (SELECT name FROM plan) AS plan_name
     FROM score_reviews r LEFT JOIN share_classes sc ON sc.class_id = r.class_id LEFT JOIN funds f ON f.series_id = r.series_id
     WHERE ($1 = '' OR r.status = $1) ORDER BY (r.status = 'open') DESC, r.quarter_end DESC, sc.ticker`, [q(req).status ?? ''], db));

  app.post('/api/score-reviews/:id/decision', (req) => {
    const o = b<{ decision?: unknown; note?: unknown }>(req);
    if (o.decision !== 'retain' && o.decision !== 'watchlist') throw new Refusal('Choose to keep the fund or to put it on the watch list.');
    const decision = o.decision;
    const note = writtenNote(o.note, 10);
    const id = idOf(p(req).id);
    return withTransaction(async (tx) => {
      const r = (await query<{ plan_fund_id: number; class_id: string; series_id: string; quarter_end: string; run_id: number | null; score: number; score_limit: number; status: string }>('SELECT plan_fund_id, class_id, series_id, quarter_end::text, run_id, score, score_limit, status FROM score_reviews WHERE id = $1 FOR UPDATE', [id], tx))[0];
      if (!r) throw new Refusal('This review was not found.', 404);
      if (r.status !== 'open') throw new Refusal('A decision is written down already. It stays as it is.', 409);
      let watchId: number | null = null;
      if (decision === 'watchlist') {
        watchId = (await query<{ id: number }>(`SELECT id FROM watchlist WHERE plan_fund_id = $1 AND status = 'watch'`, [r.plan_fund_id], tx))[0]?.id
          ?? (await query<{ id: number }>('INSERT INTO watchlist (plan_fund_id, class_id, series_id, opened_quarter, opened_run_id, reason_opened) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
            [r.plan_fund_id, r.class_id, r.series_id, r.quarter_end, r.run_id, `Put on the watch list by your decision after the quarter ending ${dayWords(r.quarter_end)}: ${reviewScoreWords(r.score, r.score_limit)}, above the limit of ${r.score_limit}. Reason: ${note}`], tx))[0]!.id;
      }
      const at = (await query<{ decided_at: string }>(`UPDATE score_reviews SET status = 'decided', decision = $2, decision_note = $3, decided_at = now(), watchlist_id = $4 WHERE id = $1 RETURNING decided_at`, [id, decision, note, watchId], tx))[0]!.decided_at;
      return { ok: true, message: decision === 'watchlist' ? 'Saved. The fund is on the watch list.' : 'Saved. The fund stays in your plan.', watchlist_id: watchId, recorded: { decision, note, at } };
    });
  });
}
