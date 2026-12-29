// What the style consistency criterion reads from the database: each fund's size and style by holdings report, and each
// peer group's middle by calendar quarter.
import { query, type Queryable } from '../db/pool.js';
import type { GroupTrend, PooledDist, StylePoint } from '../engine/style-consistency.js';
import { INTL_JUDGED_GROUPS, type IntlReading } from '../engine/intl-style.js';


export async function loadTrackedIndexes(db: Queryable): Promise<Map<string, string>> {
  const rows = await query<{ series_id: string; index_tracked: string }>(`SELECT series_id, index_tracked FROM funds WHERE is_index IS TRUE AND index_tracked IS NOT NULL AND trim(index_tracked) <> ''`, [], db);
  return new Map(rows.map((r) => [r.series_id, r.index_tracked]));
}

export const US_STYLE_GROUPS = '^US_(LARGE|MID|SMALL)_(VALUE|BLEND|GROWTH)$';
/** A group's middle for a quarter is used only when at least this many of its funds have a usable report in it. */
export const MIN_FUNDS_FOR_MIDDLE = 5;

/** Each fund's reports dated in the window ending with the scoring month. */
export async function loadStyleHistories(db: Queryable, asOfMonth: string, lookbackMonths: number): Promise<Map<string, StylePoint[]>> {
  const out = new Map<string, StylePoint[]>();
  for (const r of await query<StylePoint & { series_id: string }>(
    `SELECT h.series_id, h.as_of::text AS as_of, h.size_percentile::float AS size_percentile, h.style_score::float AS style_score, h.cap_coverage_pct::float AS cap_coverage_pct
     FROM fund_style_history h JOIN funds f ON f.series_id = h.series_id
     WHERE f.peer_group_code ~ $3 AND h.as_of <= ($1::date + interval '1 month' - interval '1 day') AND h.as_of >= ($1::date - make_interval(months => $2))`,
    [asOfMonth, lookbackMonths + 1, US_STYLE_GROUPS], db)) { if (!out.has(r.series_id)) out.set(r.series_id, []); out.get(r.series_id)!.push(r); }
  return out;
}

/**
 * Each group's middle by calendar quarter over the same window: the medians of size percentile and style score across
 * the group's funds with a usable report in the quarter (every fund reports once in each calendar quarter). Funds are
 * taken in the group they are in today.
 */
export async function loadGroupTrends(db: Queryable, asOfMonth: string, lookbackMonths: number, minCoveragePct: number): Promise<Map<string, GroupTrend>> {
  const out = new Map<string, GroupTrend>();
  for (const r of await query<{ g: string; y: number; q: number; size: number; style: number | null }>(
    `SELECT f.peer_group_code AS g, EXTRACT(YEAR FROM h.as_of)::int AS y, EXTRACT(QUARTER FROM h.as_of)::int AS q,
            (percentile_cont(0.5) WITHIN GROUP (ORDER BY h.size_percentile))::float AS size,
            (percentile_cont(0.5) WITHIN GROUP (ORDER BY h.style_score) FILTER (WHERE h.style_score IS NOT NULL))::float AS style
     FROM fund_style_history h JOIN funds f ON f.series_id = h.series_id
     WHERE f.peer_group_code ~ $4 AND h.size_percentile IS NOT NULL AND COALESCE(h.cap_coverage_pct, 0) >= $3
       AND h.as_of <= ($1::date + interval '1 month' - interval '1 day') AND h.as_of >= ($1::date - make_interval(months => $2))
     GROUP BY 1, 2, 3 HAVING COUNT(*) >= $5`,
    [asOfMonth, lookbackMonths + 1, minCoveragePct, US_STYLE_GROUPS, MIN_FUNDS_FOR_MIDDLE], db)) {
    if (!out.has(r.g)) out.set(r.g, new Map());
    out.get(r.g)!.set(`${r.y}Q${r.q}`, { size: Number(r.size), style: r.style === null ? null : Number(r.style) });
  }
  return out;
}

/**
 * A calendar quarter's middle of U.S. stock funds is used only when at least this many of them have a usable report in
 * it.
 */
export const MIN_FUNDS_FOR_POOLED_MIDDLE = 100;

export async function loadPooledTrend(db: Queryable, minCoveragePct: number, groupOf: Map<string, string | null> | null = null): Promise<{ pooled: PooledDist; nowKey: string | null; byGroup: Map<string, PooledDist> }> {
  const byQ: PooledDist = new Map();
  const groupQ = new Map<string, PooledDist>();
  const usRe = new RegExp(US_STYLE_GROUPS);
  const rows = await query<{ series_id: string; g: string | null; y: number; q: number; size: number; style: number | null }>(
    `SELECT h.series_id, f.peer_group_code AS g, EXTRACT(YEAR FROM h.as_of)::int AS y, EXTRACT(QUARTER FROM h.as_of)::int AS q, h.size_percentile::float AS size, h.style_score::float AS style
     FROM fund_style_history h JOIN funds f ON f.series_id = h.series_id
     WHERE ($3 OR f.peer_group_code ~ $1) AND h.size_percentile IS NOT NULL AND COALESCE(h.cap_coverage_pct, 0) >= $2`, [US_STYLE_GROUPS, minCoveragePct, groupOf !== null], db);
  for (const r0 of rows) {
    const r = groupOf ? { ...r0, g: groupOf.get(r0.series_id) ?? null } : r0;
    if (!r.g || !usRe.test(r.g)) continue;
    const k = `${r.y}Q${r.q}`; let d = byQ.get(k); if (!d) { d = { size: [], style: [] }; byQ.set(k, d); }
    d.size.push(Number(r.size)); if (r.style !== null) d.style.push(Number(r.style));
    let gm = groupQ.get(r.g); if (!gm) { gm = new Map(); groupQ.set(r.g, gm); }
    let gd = gm.get(k); if (!gd) { gd = { size: [], style: [] }; gm.set(k, gd); }
    gd.size.push(Number(r.size)); if (r.style !== null) gd.style.push(Number(r.style));
  }
  const pooled: PooledDist = new Map();
  for (const [k, d] of byQ) if (d.size.length >= MIN_FUNDS_FOR_POOLED_MIDDLE) pooled.set(k, { size: d.size.sort((x, y) => x - y), style: d.style.sort((x, y) => x - y) });
  // today is the latest quarter with at least half as many reports as the best-covered one: the newest quarter holds
  // only the funds whose fiscal quarters end a month or two after the calendar quarter, and is read in the previous
  // quarter's terms
  const most = Math.max(0, ...[...pooled.values()].map((d) => d.size.length));
  const nowKey = [...pooled.keys()].filter((k) => pooled.get(k)!.size.length * 2 >= most).sort().pop() ?? null;
  // each peer group's own reports by quarter, where the group has enough in a quarter: a report is ranked among its own
  // group's, because the drift that today's company figures put into old reports differs by segment (small-company
  // growth portfolios of three years ago read far more value-leaning today: their winners have since grown out of the
  // small-company range)
  const byGroup = new Map<string, PooledDist>();
  for (const [g, gm] of groupQ) {
    const d: PooledDist = new Map();
    for (const [k, v] of gm) if (v.size.length >= MIN_FUNDS_FOR_GROUP_QUARTER) d.set(k, { size: v.size.sort((x, y) => x - y), style: v.style.sort((x, y) => x - y) });
    if (nowKey && d.has(nowKey)) byGroup.set(g, d);
  }
  return { pooled, nowKey, byGroup };
}

/** A peer group's reports of a quarter are ranked among themselves only when at least this many are on file. */
export const MIN_FUNDS_FOR_GROUP_QUARTER = 20;

export async function loadIntlStyleReadings(db: Queryable): Promise<Map<string, IntlReading>> {
  const out = new Map<string, IntlReading>();
  for (const r of await query<IntlReading & { series_id: string }>(
    `SELECT p.series_id, p.as_of::text AS as_of, p.intl_size_percentile::float AS size_percentile, p.intl_size_coverage_pct::float AS size_coverage_pct,
            p.intl_style_tilt::float AS style_tilt, p.intl_style_coverage_pct::float AS style_coverage_pct,
            CASE WHEN a.group_code = f.peer_group_code AND NOT COALESCE(a.is_override, false) AND a.original_code IS NOT NULL AND a.original_code <> a.group_code
                 THEN a.original_code END AS merged_from,
            p.intl_size_percentile_3y::float AS size_3y, p.intl_style_tilt_3y::float AS tilt_3y, p.intl_reports_3y AS reports_3y, p.intl_style_reports_3y AS style_reports_3y,
            CASE WHEN a.group_code = f.peer_group_code AND NOT COALESCE(a.is_override, false) THEN a.intl_reports_3y END AS placed_reports_3y,
            CASE WHEN a.group_code = f.peer_group_code AND NOT COALESCE(a.is_override, false) THEN a.intl_style_reports_3y END AS placed_style_reports_3y,
            (SELECT (r.settings->>'intlLongerTermPlacement')::boolean FROM peer_runs r WHERE r.id = (SELECT MAX(id) FROM peer_runs WHERE finished_at IS NOT NULL)) AS run_placement_on,
            (f.peer_rule = 'override' OR COALESCE(a.is_override, false) OR a.group_code IS DISTINCT FROM f.peer_group_code) AS placed_by_hand
     FROM fund_profile p JOIN funds f ON f.series_id = p.series_id
     LEFT JOIN peer_assignments a ON a.series_id = p.series_id AND a.run_id = (SELECT MAX(id) FROM peer_runs WHERE finished_at IS NOT NULL)
     WHERE f.peer_group_code = ANY($1)`, [[...INTL_JUDGED_GROUPS]], db)) {
    const { series_id, ...all } = r;
    const reading: IntlReading & Record<string, unknown> = { ...all };
    for (const k of ['size_3y', 'tilt_3y', 'reports_3y', 'style_reports_3y', 'placed_reports_3y', 'placed_style_reports_3y'] as const) {
      if (reading[k] === null || reading[k] === undefined) delete reading[k]; else reading[k] = Number(reading[k]);
    }
    if (reading.run_placement_on !== true) { delete reading.run_placement_on; delete reading.placed_by_hand; } else reading.placed_by_hand = reading.placed_by_hand === true;
    out.set(series_id, reading);
  }
  return out;
}
