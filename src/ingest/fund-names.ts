import { query, type Queryable } from '../db/pool.js';

/** Pure: a filed name as shown: without trademark marks ((R), (TM), (SM) and their symbols) and doubled spaces. */
export function cleanFundName(name: string): string {
  return name.replace(/\s*(\((R|TM|SM)\)|®|™|℠)/gi, '').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Pure: which source names the fund: the newer by its own date; the N-PORT report on the same date or when there is no
 * census.
 */
export function nameSource(nport: { name: string; date: string } | null, ncen: { name: string; date: string } | null): { name: string; source: 'nport' | 'ncen' } | null {
  if (nport && (!ncen || nport.date >= ncen.date)) return { name: cleanFundName(nport.name), source: 'nport' };
  if (ncen) return { name: cleanFundName(ncen.name), source: 'ncen' };
  return null;
}

/**
 * The statistics of the three tables the names are read from. The job that sets the names has just written them: with
 * the statistics from before (a table still empty, every name still missing) the database reads one table again for
 * every fund, and a new installation waits over a minute for what takes a second.
 */
export const FUND_NAMES_STATISTICS_SQL = 'ANALYZE funds (series_id, name, is_manual), ncen_facts (series_id, fund_name, period_end), nport_filings (series_id, series_name, report_date, filing_date)';

/** Every fund's name by that rule, in one statement that gives how many names changed. */
export const FUND_NAMES_SQL = `WITH np AS (SELECT DISTINCT ON (series_id) series_id, series_name AS name, report_date AS d FROM nport_filings WHERE series_name IS NOT NULL AND report_date IS NOT NULL ORDER BY series_id, report_date DESC, filing_date DESC NULLS LAST),
          nc AS (SELECT DISTINCT ON (series_id) series_id, fund_name AS name, period_end AS d FROM ncen_facts WHERE fund_name IS NOT NULL AND period_end IS NOT NULL ORDER BY series_id, period_end DESC),
          -- a fund with neither filing yet (named from a prospectus data set) keeps its name, without the marks
          x AS (SELECT f.series_id, btrim(regexp_replace(regexp_replace(COALESCE(CASE WHEN np.d IS NOT NULL AND (nc.d IS NULL OR np.d >= nc.d) THEN np.name ELSE nc.name END, f.name),
                         '\\s*(\\((R|TM|SM)\\)|®|™|℠)', '', 'gi'), '\\s{2,}', ' ', 'g')) AS name
                FROM funds f LEFT JOIN np ON np.series_id = f.series_id LEFT JOIN nc ON nc.series_id = f.series_id
                WHERE f.is_manual = false AND f.name IS NOT NULL),
          u AS (UPDATE funds f SET name = x.name, updated_at = now() FROM x WHERE x.series_id = f.series_id AND x.name <> '' AND f.name IS DISTINCT FROM x.name RETURNING 1)
     SELECT COUNT(*)::int AS n FROM u`;

/** Sets every fund's name by that rule; returns how many names changed. */
export async function refreshFundNames(db: Queryable): Promise<number> {
  await query(FUND_NAMES_STATISTICS_SQL, [], db);
  const r = await query<{ n: number }>(FUND_NAMES_SQL, [], db);
  return r[0]?.n ?? 0;
}
