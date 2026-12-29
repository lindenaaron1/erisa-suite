// Search over every fund with filters, its Excel file, and saved searches.
import { Refusal } from '../../config/refusal.js';
import { loadSettings } from '../../config/settings-store.js';
import { query } from '../../db/pool.js';
import { isRealDate } from '../../engine/business-days.js';
import { describeFilters, isSortKey, parseFilters, type SortKey } from '../../engine/universe-filters.js';
import { classIsEtfSql } from '../../engine/vehicle.js';
import { buildWorkbook, type SheetColumn } from '../../export/xlsx.js';
import { RULE_NOTE_COLUMNS, ruleNoteCells, type RuleTests } from '../../lists/rule-notes.js';
import { lastCompletedQuarterEnd } from '../../plans/screen-job.js';
import { keptValue, moneyMarketMonth, onUniverseForget, runUniverse, scoringMonth, type UniverseRow } from '../../universe/universe.js';
import { b, idOf, p, q, sendFile, today, XLSX_TYPE, type RouteDeps } from '../deps.js';
import { dateProblem, FUND_HISTORY_EARLIEST, listLimit } from '../limits.js';
import { monthWords } from '../../engine/date-words.js';

const INCEPTION_DATES = [['inceptionBefore', 'The "inception before" date'], ['inceptionAfter', 'The "inception on or after" date']] as const;

function checkDates(filters: Record<string, unknown>): void {
  for (const [key, label] of INCEPTION_DATES) {
    const v = String(filters[key] ?? '').trim();
    const wrong = v === '' ? null : dateProblem(v, label, undefined, FUND_HISTORY_EARLIEST);
    if (wrong) throw new Refusal(wrong);
  }
}

function sortFrom(o: { sort?: string; dir?: string }): { key: SortKey; dir: 'asc' | 'desc' } {
  return { key: isSortKey(o.sort) ? o.sort : 'score', dir: o.dir === 'desc' ? 'desc' : 'asc' };
}

const COLUMNS: SheetColumn[] = [
  { header: 'Ticker', key: 'ticker', width: 10 }, { header: 'Fund', key: 'name', width: 42 }, { header: 'Share class', key: 'class_name', width: 24 }, { header: 'Company', key: 'family', width: 30 },
  { header: 'Vehicle', key: 'vehicle', width: 12 }, { header: 'Index or active', key: 'management', width: 12 }, { header: 'Tested as', key: 'fund_type', width: 12 }, { header: 'Peer group', key: 'group_name', width: 32 },
  { header: 'Fund Score', key: 'score', fmt: 'int' }, { header: '3-yr average score', key: 'avg_36', fmt: 'int' }, { header: 'Scored as of', key: 'as_of', fmt: 'date' },
  { header: '1-yr return', key: 'ret1y', fmt: 'pct' }, { header: '3-yr return', key: 'ret3y', fmt: 'pct' }, { header: '5-yr return', key: 'ret5y', fmt: 'pct' },
  { header: '1-yr rank', key: 'rank1y', fmt: 'int' }, { header: '3-yr rank', key: 'rank3y', fmt: 'int' }, { header: '5-yr rank', key: 'rank5y', fmt: 'int' },
  { header: 'Net expense', key: 'net_expense_ratio', fmt: 'pct' }, { header: 'Gross expense', key: 'gross_expense_ratio', fmt: 'pct' }, { header: 'Expense percentile', key: 'expense_rank', fmt: 'int' }, { header: '12b-1 fee', key: 'fee_12b1', fmt: 'pct' },
  { header: 'Net assets', key: 'latest_net_assets', fmt: 'money' }, { header: 'Inception', key: 'inception_date', fmt: 'date' }, { header: 'Years of history', key: 'years', fmt: 'num' },
  { header: 'Manager years', key: 'manager_tenure_years', fmt: 'num' }, { header: 'Managers', key: 'manager_names', width: 30 }, { header: 'Lowest-cost class', key: 'is_lowest_cost', fmt: 'bool' },
  { header: 'Result', key: 'result', width: 14 }, { header: 'Why', key: 'why', width: 60 }, { header: 'Entered by hand', key: 'is_manual', fmt: 'bool' }, { header: 'Class ID', key: 'class_id', width: 12 }, { header: 'Series ID', key: 'series_id', width: 12 }, ...RULE_NOTE_COLUMNS,
];

function exportRow(r: UniverseRow): Record<string, unknown> {
  const tests = r.ips_tests as Array<{ label: string; pass: boolean; informational?: boolean; note: string }>;
  return { ...r, ...ruleNoteCells(r.ips_tests as RuleTests), result: r.ips_passed === true ? 'Pass' : r.ips_passed === false ? 'Fail' : 'Take a look', why: tests.filter((t) => !t.pass && !t.informational).map((t) => `${t.label}: ${t.note}`).join('; ') };
}

export function registerUniverseRoutes({ app, db }: RouteDeps): void {
  app.get('/api/universe', async (req) => {
    const o = q(req);
    checkDates(o);
    const { key, dir } = sortFrom(o);
    return runUniverse(db, parseFilters(o), key, dir, listLimit(o.limit, 200, 2000), undefined, null, Math.max(0, Math.trunc(Number(o.offset)) || 0), true);
  });

  app.get('/api/universe/export.xlsx', async (req, reply) => {
    const o = q(req);
    checkDates(o);
    const { key, dir } = sortFrom(o);
    const res = await runUniverse(db, parseFilters(o), key, dir, listLimit(o.limit, 5000, 20_000), undefined, null, 0, true);
    const file = await buildWorkbook({ title: 'Fund search', subtitle: res.description, madeOn: today(), asOf: res.as_of_month ? `Scores through ${monthWords(res.as_of_month)}` : undefined }, [
      { name: 'Funds', columns: COLUMNS, rows: res.rows.map(exportRow), note: `${res.total.toLocaleString('en-US')} funds found, ${res.rows.length.toLocaleString('en-US')} in this file` },
      { name: 'Filters', columns: [{ header: 'Filter', key: 'k', width: 24 }, { header: 'Value', key: 'v', width: 40 }], rows: Object.entries(res.filters).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== 'any').map(([k, v]) => ({ k, v: String(v) })) },
    ]);
    return sendFile(reply, XLSX_TYPE, `funds-${today()}.xlsx`, file);
  });

  const options = keptValue(async () => {
    const settings = await loadSettings(db);
    const groups = await query(`SELECT g.code, g.name, g.asset_class, COUNT(f.series_id)::int AS funds FROM peer_groups g LEFT JOIN funds f ON f.peer_group_code = g.code AND f.status = 'active' WHERE g.active GROUP BY g.code, g.name, g.asset_class ORDER BY g.asset_class, g.name`, [], db);
    const families = await query<{ family: string }>(`SELECT COALESCE(f.adviser_name, r.name) AS family, COUNT(*)::int AS funds FROM funds f LEFT JOIN registrants r ON r.cik = f.cik WHERE f.status = 'active' AND COALESCE(f.adviser_name, r.name) IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 400`, [], db);
    const counts = await query<{ k: string; n: number }>(`SELECT k, COUNT(*)::int n FROM (SELECT CASE WHEN f.is_manual THEN 'manual' WHEN ${classIsEtfSql()} THEN 'etf' WHEN f.is_money_market THEN 'money_market' ELSE 'mutual_fund' END AS k FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE f.status = 'active') x GROUP BY k`, [], db);
    const month = await scoringMonth(db, settings.scoring.minCoverage);
    return { as_of_month: month, money_market_as_of: await moneyMarketMonth(db, month), reference_date: lastCompletedQuarterEnd(), groups, families: families.map((f) => f.family), counts: Object.fromEntries(counts.map((c) => [c.k, c.n])) };
  });
  onUniverseForget(() => options.forget());
  app.get('/api/universe/options', () => options.get());

  app.get('/api/screens', () => query('SELECT id, name, description, filters, sort_key, sort_dir, created_at, updated_at, last_run_at, last_run_count FROM saved_screens ORDER BY lower(name)', [], db));

  app.post('/api/screens', async (req) => {
    const o = b<{ name?: unknown; description?: unknown; filters?: unknown; sort_key?: string; sort_dir?: string }>(req);
    const name = typeof o.name === 'string' ? o.name.trim() : '';
    if (!name || name.length > 120) throw new Refusal('Give the search a name (120 characters at most).');
    if (!o.filters || typeof o.filters !== 'object' || Array.isArray(o.filters)) throw new Refusal('There are no filters to save.');
    checkDates(o.filters as Record<string, unknown>);
    const filters = parseFilters(o.filters as Record<string, unknown>);
    if ((await query('SELECT 1 FROM saved_screens WHERE lower(name) = lower($1)', [name], db)).length) throw new Refusal(`There is a search named "${name}" already.`, 409);
    const { key, dir } = sortFrom({ sort: o.sort_key, dir: o.sort_dir });
    return (await query('INSERT INTO saved_screens (name, description, filters, sort_key, sort_dir) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, description, filters, sort_key, sort_dir, last_run_at, last_run_count',
      [name, typeof o.description === 'string' && o.description.trim() ? o.description.trim().slice(0, 2000) : describeFilters(filters), JSON.stringify(filters), key, dir], db))[0];
  });

  app.delete('/api/screens/:id', async (req) => { await query('DELETE FROM saved_screens WHERE id = $1', [idOf(p(req).id)], db); return { ok: true }; });

  app.post('/api/screens/:id/run', async (req) => {
    const s = (await query<{ id: number; filters: Record<string, unknown>; sort_key: string | null; sort_dir: string | null }>('SELECT id, filters, sort_key, sort_dir FROM saved_screens WHERE id = $1', [idOf(p(req).id)], db))[0];
    if (!s) throw new Refusal('This saved search was not found.', 404);
    if (INCEPTION_DATES.some(([k]) => s.filters[k] && !isRealDate(String(s.filters[k])))) throw new Refusal('A date in this saved search is not a real date. Save it again with a correct one.');
    const { key, dir } = sortFrom({ sort: s.sort_key ?? undefined, dir: s.sort_dir ?? undefined });
    const res = await runUniverse(db, parseFilters(s.filters), key, dir, listLimit(q(req).limit, 200, 2000), undefined, null, 0, true);
    await query('UPDATE saved_screens SET last_run_at = now(), last_run_count = $2 WHERE id = $1', [s.id, res.total], db);
    return res;
  });
}
