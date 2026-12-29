// SEC mutual fund ticker map: CIK, series ID, class ID, ticker symbol.
import { atomically, bulkInsert, query } from '../db/pool.js';
import type { Job, JobContext } from '../jobs/types.js';
import { SETTINGS_WRITE_LOCK } from '../config/settings-store.js';

const URL = 'https://www.sec.gov/files/company_tickers_mf.json';
const SOURCE = 'sec-tickers';

interface TickerFile { fields: string[]; data: Array<Array<string | number>> }

/** Pure: rows from the SEC JSON. Exported for tests. */
export function parseTickerFile(json: TickerFile): Array<{ cik: string; series_id: string; class_id: string; ticker: string }> {
  const idx = (n: string) => json.fields.indexOf(n);
  const iCik = idx('cik'), iSer = idx('seriesId'), iCls = idx('classId'), iSym = idx('symbol');
  const out: Array<{ cik: string; series_id: string; class_id: string; ticker: string }> = [];
  for (const row of json.data) {
    const sym = String(row[iSym] ?? '').trim().toUpperCase();
    const cls = String(row[iCls] ?? '').trim();
    const ser = String(row[iSer] ?? '').trim();
    if (!sym || !cls || !ser) continue;
    out.push({ cik: String(Number(row[iCik])), series_id: ser, class_id: cls, ticker: sym });
  }
  return out;
}

export const SEC_LIST_NOW_SQL = `(SELECT class_id, ticker FROM sec_tickers WHERE loaded_at >= (SELECT max(loaded_at) FROM sec_tickers) - interval '1 day')`;
/** SQL: the class's own SEC ticker (one the SEC's list puts on this class only; the first alphabetically), or NULL. */
const ownSecTicker = (a: string) => `(SELECT MIN(s.ticker) FROM ${SEC_LIST_NOW_SQL} s WHERE s.class_id = ${a}.class_id AND NOT EXISTS (SELECT 1 FROM ${SEC_LIST_NOW_SQL} o WHERE o.ticker = s.ticker AND o.class_id <> s.class_id))`;
/** SQL: the class belongs to an active fund that is not hand-entered. */
const activeNotManual = (a: string) => `EXISTS (SELECT 1 FROM funds f WHERE f.series_id = ${a}.series_id AND f.status = 'active' AND NOT COALESCE(f.is_manual, false))`;
const keepBefore = (a: string) => `ticker_before_sec_rule = CASE WHEN ${a}.sec_rule_moved_at IS NULL THEN ${a}.ticker ELSE ${a}.ticker_before_sec_rule END, sec_rule_moved_at = COALESCE(${a}.sec_rule_moved_at, now())`;

export const STORED_SWITCH_ON_SQL = `EXISTS (SELECT 1 FROM settings st WHERE st.key = 'data.secTickerClass' AND st.value = 'true'::jsonb)`;

/**
 * The rule's two statements, in order. 1: a class holding a ticker the SEC's list puts on one other class only gives it
 * up and takes its own SEC ticker, or none. 2: a class the SEC's list gives a ticker of its own, holding none or one the
 * list does not put on it, takes its own.
 */
export const SEC_TICKER_RULE_SQL: string[] = [
  `UPDATE share_classes y SET ticker = ${ownSecTicker('y')}, ${keepBefore('y')}, updated_at = now()
     WHERE y.ticker IS NOT NULL AND ${activeNotManual('y')}
       AND NOT EXISTS (SELECT 1 FROM ${SEC_LIST_NOW_SQL} s WHERE s.class_id = y.class_id AND s.ticker = y.ticker)
       AND (SELECT COUNT(DISTINCT s.class_id) FROM ${SEC_LIST_NOW_SQL} s WHERE s.ticker = y.ticker) = 1
       AND ${STORED_SWITCH_ON_SQL}`,
  `UPDATE share_classes x SET ticker = ${ownSecTicker('x')}, ${keepBefore('x')}, updated_at = now()
     WHERE ${activeNotManual('x')} AND ${ownSecTicker('x')} IS NOT NULL
       AND (x.ticker IS NULL OR NOT EXISTS (SELECT 1 FROM ${SEC_LIST_NOW_SQL} s WHERE s.class_id = x.class_id AND s.ticker = x.ticker))
       AND ${STORED_SWITCH_ON_SQL}`,
];

/** A ticker that the SEC's list gives to no class any more was changed since the prospectus: the class takes its own SEC ticker. */
export const GONE_TICKER_SQL = `UPDATE share_classes x SET ticker = own.ticker, updated_at = now()
     FROM (SELECT class_id, MIN(ticker) AS ticker FROM (SELECT l.class_id, l.ticker, COUNT(*) OVER (PARTITION BY l.ticker) AS classes FROM ${SEC_LIST_NOW_SQL} l) t WHERE classes = 1 GROUP BY class_id) own
     WHERE own.class_id = x.class_id AND x.ticker IS NOT NULL AND ${activeNotManual('x')}
       AND NOT EXISTS (SELECT 1 FROM ${SEC_LIST_NOW_SQL} s WHERE s.ticker = x.ticker)`;

export const SEC_TICKER_RESTORE_SQL = `UPDATE share_classes SET ticker = ticker_before_sec_rule, ticker_before_sec_rule = NULL, sec_rule_moved_at = NULL, updated_at = now() WHERE sec_rule_moved_at IS NOT NULL`;

/** Run the rule when data.secTickerClass is on; with it off, nothing (no statement). */
export async function applySecTickerRule(ctx: JobContext): Promise<void> {
  if (ctx.settings.data.secTickerClass !== true) return;
  await atomically(ctx.db, async (tx) => {
    await query('SELECT pg_advisory_xact_lock($1)', [SETTINGS_WRITE_LOCK], tx);
    for (const st of SEC_TICKER_RULE_SQL) await query(st, [], tx);
  });
}

/**
 * Pure: the rule on plain lists (the statements' mirror, for the tests): the classes whose ticker
 * changes, to what.
 */
export function secTickerFix(classes: Array<{ class_id: string; ticker: string | null; manual: boolean; active?: boolean }>, secAll: Array<{ class_id: string; ticker: string; loaded_at?: string | Date | null }>): Map<string, string | null> {
  const at = (r: { loaded_at?: string | Date | null }) => (r.loaded_at ? new Date(r.loaded_at).getTime() : NaN);
  const newest = Math.max(...secAll.map(at).filter((t) => Number.isFinite(t)));
  const sec = Number.isFinite(newest) ? secAll.filter((r) => !Number.isFinite(at(r)) || at(r) >= newest - 86_400_000) : secAll;
  classes = classes.filter((c) => c.active !== false);
  const classesOf = new Map<string, Set<string>>();
  for (const s of sec) { let c = classesOf.get(s.ticker); if (!c) { c = new Set(); classesOf.set(s.ticker, c); } c.add(s.class_id); }
  const listedOn = (cid: string, t: string) => classesOf.get(t)?.has(cid) === true;
  // each class's own ticker (one the SEC's list puts on that class alone; the first in order where it has several),
  // built once so the mirror runs over every class of a database
  const ownOf = new Map<string, string>();
  for (const s of sec) { if (classesOf.get(s.ticker)!.size !== 1) continue; const cur = ownOf.get(s.class_id); if (cur === undefined || s.ticker < cur) ownOf.set(s.class_id, s.ticker); }
  const own = (cid: string) => ownOf.get(cid) ?? null;
  const now = new Map(classes.map((c) => [c.class_id, c.ticker]));
  const out = new Map<string, string | null>();
  for (const c of classes) {
    if (c.manual || c.ticker === null || listedOn(c.class_id, c.ticker) || classesOf.get(c.ticker)?.size !== 1) continue;
    const t = own(c.class_id); now.set(c.class_id, t); out.set(c.class_id, t);
  }
  for (const c of classes) {
    if (c.manual) continue;
    const t = own(c.class_id); const cur = now.get(c.class_id) ?? null;
    if (t !== null && (cur === null || !listedOn(c.class_id, cur))) out.set(c.class_id, t);
  }
  return out;
}

/**
 * A class that got a new ticker takes it: the SEC's list once gave it the ticker it has, does so no more, and now gives
 * it another one that no other class has.
 */
export const RENAMED_TICKER_SQL = `UPDATE share_classes x SET ticker = ${ownSecTicker('x')}, updated_at = now()
     WHERE ${activeNotManual('x')} AND x.ticker IS NOT NULL AND ${ownSecTicker('x')} IS NOT NULL
       AND EXISTS (SELECT 1 FROM sec_tickers old WHERE old.class_id = x.class_id AND old.ticker = x.ticker)
       AND NOT EXISTS (SELECT 1 FROM ${SEC_LIST_NOW_SQL} s WHERE s.class_id = x.class_id AND s.ticker = x.ticker)`;

export const tickersJob: Job = {
  name: 'tickers',
  description: 'SEC company_tickers_mf.json: ticker symbols for share classes.',
  async run(ctx: JobContext) {
    const buf = await ctx.sec.getBuffer(URL);
    await ctx.raw.save(SOURCE, URL, buf);
    const rows = parseTickerFile(JSON.parse(buf.toString('utf8')) as TickerFile);
    const dedup = new Map<string, (typeof rows)[number]>();
    for (const r of rows) dedup.set(`${r.class_id}|${r.ticker}`, r);
    const n = await bulkInsert('sec_tickers', { cik: 'text', series_id: 'text', class_id: 'text', ticker: 'text' }, [...dedup.values()], '(class_id, ticker) DO UPDATE SET cik = EXCLUDED.cik, series_id = EXCLUDED.series_id, loaded_at = now()', ctx.db);
    // one ticker per class: prefer the one already on the class, else the first alphabetically
    const classRows = new Map<string, Record<string, unknown>>();
    for (const r of [...dedup.values()].sort((a, b) => a.ticker.localeCompare(b.ticker))) {
      if (!classRows.has(r.class_id)) classRows.set(r.class_id, { class_id: r.class_id, series_id: r.series_id, ticker: r.ticker });
    }
    await bulkInsert('funds', { series_id: 'text', cik: 'text' }, [...new Map([...dedup.values()].map((r) => [r.series_id, { series_id: r.series_id, cik: r.cik }])).values()], '(series_id) DO UPDATE SET cik = COALESCE(funds.cik, EXCLUDED.cik)', ctx.db);
    const c = await bulkInsert('share_classes', { class_id: 'text', series_id: 'text', ticker: 'text' }, [...classRows.values()], '(class_id) DO UPDATE SET ticker = COALESCE(share_classes.ticker, EXCLUDED.ticker), updated_at = now()', ctx.db);
    const renamed = await ctx.db.query(RENAMED_TICKER_SQL);
    if (renamed.rowCount) ctx.log(`${renamed.rowCount} share classes have a new ticker`);
    await applySecTickerRule(ctx);
    const r =await query<{ n: number }>('SELECT COUNT(*)::int n FROM share_classes WHERE ticker IS NOT NULL', [], ctx.db);
    return { sec_tickers: n, share_classes: c, classes_with_ticker: r[0]!.n };
  },
};
