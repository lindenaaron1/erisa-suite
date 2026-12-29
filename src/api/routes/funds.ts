// Search, the fund page, its scores, and the index an index fund follows.
import { fundNameSql, SEARCH_TEXT_SQL, searchPatterns } from '../../funds/fund-name.js';
import { Refusal } from '../../config/refusal.js';
import { query } from '../../db/pool.js';
import { indexProxyFor } from '../../engine/index-proxies.js';
import { fundSheetData } from '../../funds/fund-sheet.js';
import { deleteIndexChoice, saveIndexChoice } from '../../funds/index-choice.js';
import { FILE_MARK, NOT_AN_INDEX_NAME } from '../../funds/index-names.js';
import { b, p, q, type RouteDeps } from '../deps.js';
import { listLimit } from '../limits.js';

interface IndexView {
  series_id: string; class_id: string; fund_name: string | null; is_index: boolean | null;
  index_tracked: string | null; index_tracked_source: string | null; index_note: string | null; index_set_at: string | null;
  index_proxy_ticker: string | null; proxy_known: boolean; proxy_label: string | null; broad_index: string | null; narrow_index: string | null;
  filing_names: Array<{ index_kind: string; index_name: string; source: string; period_end: string | null }>;
  peer_benchmark: string | null;
}

export function registerFundRoutes({ app, db }: RouteDeps): void {
  app.get('/api/funds', (req) => {
    const { q: text = '', group = '', limit } = q(req);
    const t = text.trim();
    return query(
      `SELECT sc.class_id, sc.series_id, ${fundNameSql({ id: 'sc.class_id' })} AS name, sc.class_name, sc.ticker, sc.net_expense_ratio, f.peer_group_code, g.name AS group_name, f.is_index, f.is_etf, f.is_manual, f.vehicle, f.latest_net_assets,
              fs.score, fs.as_of::text AS score_as_of
       FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id LEFT JOIN peer_groups g ON g.code = f.peer_group_code
       LEFT JOIN LATERAL (SELECT score, as_of FROM fund_scores x WHERE x.class_id = sc.class_id AND x.scored ORDER BY as_of DESC LIMIT 1) fs ON true
       WHERE (${SEARCH_TEXT_SQL} ILIKE ALL ($1::text[]) OR sc.class_id = $4 OR sc.series_id = $4) AND ($2 = '' OR f.peer_group_code = $2)
       ORDER BY (sc.ticker = $4) DESC, (sc.ticker IS NOT NULL) DESC, (f.status = 'active') DESC, (concat_ws(' ', f.name, sc.class_name, sc.ticker) ILIKE ALL ($1::text[])) DESC, f.name, sc.net_expense_ratio NULLS LAST LIMIT $3`,
      [searchPatterns(t), group, listLimit(limit, 50, 500), t.toUpperCase()], db);
  });

  app.get('/api/funds/:classId', async (req) => {
    const classId = p(req).classId!;
    const sheet = await fundSheetData(db, classId, null);
    // a fund someone looks at gets its prices before the rest
    await query('INSERT INTO opened_funds (class_id, opened_at) VALUES ($1, now()) ON CONFLICT (class_id) DO UPDATE SET opened_at = now()', [classId], db);
    return sheet;
  });
  app.get('/api/funds/:classId/scores', (req) => query('SELECT as_of::text, score, points, scored, unscored_reason, group_code, criteria, measures FROM fund_scores WHERE class_id = $1 ORDER BY as_of DESC LIMIT 72', [p(req).classId], db));

  async function indexView(classId: string): Promise<IndexView> {
    const f = (await query<Omit<IndexView, 'class_id' | 'proxy_known' | 'proxy_label' | 'filing_names'>>(
      `SELECT f.series_id, ${fundNameSql({ id: 'sc.class_id' })} AS fund_name, f.is_index, f.index_tracked, f.index_tracked_source, f.index_note, f.index_set_at::text, f.index_proxy_ticker, f.broad_index, f.narrow_index, bm.etf_ticker AS peer_benchmark
       FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id LEFT JOIN peer_groups g ON g.code = f.peer_group_code LEFT JOIN benchmarks bm ON bm.code = g.benchmark_code WHERE sc.class_id = $1`, [classId], db))[0];
    if (!f) throw new Refusal('This fund was not found.', 404);
    const names = await query<IndexView['filing_names'][number]>(
      `SELECT DISTINCT ON (index_kind, index_name) index_kind, index_name, source, period_end::text FROM index_names WHERE series_id = $1 AND index_name ~ '[a-z]' AND length(index_name) >= 6 AND index_name !~* $2 AND index_name !~* $3 ORDER BY index_kind, index_name, period_end DESC NULLS LAST`, [f.series_id, NOT_AN_INDEX_NAME, FILE_MARK], db);
    const proxy = f.index_proxy_ticker;
    const known = indexProxyFor(f.index_tracked);
    const onFile = proxy ? (await query('SELECT 1 FROM share_classes WHERE ticker = $1 LIMIT 1', [proxy], db)).length > 0 : false;
    return { ...f, class_id: classId, proxy_known: onFile, proxy_label: proxy ? (known?.ticker === proxy ? `${proxy} (${known.index})` : proxy) : null, filing_names: names };
  }

  app.get('/api/funds/:classId/index', (req) => indexView(p(req).classId!));

  app.put('/api/funds/:classId/index', async (req) => {
    const classId = p(req).classId!;
    const o = b<{ index_name?: unknown; proxy_ticker?: unknown; note?: unknown }>(req);
    const { series_id: seriesId } = await indexView(classId);
    const name = typeof o.index_name === 'string' ? o.index_name.trim() : '';
    if (name.length < 4 || name.length > 300) throw new Refusal('Enter the index name as the prospectus states it.');
    let proxy = (typeof o.proxy_ticker === 'string' ? o.proxy_ticker : '').trim().toUpperCase() || indexProxyFor(name)?.ticker || null;
    let warning: string | null = null;
    if (!proxy) warning = 'No fund is known that stands in for this index, so its tracking is not tested. Enter the ticker of an ETF on the same index to change that.';
    else if (!(await query('SELECT 1 FROM share_classes WHERE ticker = $1 LIMIT 1', [proxy], db)).length) {
      warning = `${proxy} is not among the funds on file, so it cannot stand in for the index, and its tracking is not tested.`;
      proxy = null;
    }
    await saveIndexChoice(db, { series_id: seriesId, index_name: name, proxy_ticker: proxy, note: typeof o.note === 'string' ? o.note.trim().slice(0, 2000) || null : null });
    return { ...(await indexView(classId)), warning };
  });

  app.delete('/api/funds/:classId/index', async (req) => {
    const classId = p(req).classId!;
    const { series_id: seriesId } = await indexView(classId);
    await deleteIndexChoice(db, seriesId);
    return indexView(classId);
  });
}
