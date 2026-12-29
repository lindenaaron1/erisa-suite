import { query, type Queryable } from '../db/pool.js';
import type { Settings } from '../config/settings.js';

type Peers = Settings['peers'];
export interface MuniAnchorReading { ticker: string; years: number | null; as_of?: string | null; name?: string | null; index?: string | null }
export interface MuniLines {
  shortMax: number;
  longMin: number;
  /**
   * true when the lines were set from the anchor funds in this run; false when lines recorded earlier, or the settings',
   * apply
   */
  anchored: boolean;
  /** one sentence for the run's log: the readings and the lines, or why the lines were not moved and which apply */
  why: string;
  /** the anchor readings used */
  readings: MuniAnchorReading[];
  /** each anchor set's average, when anchored */
  means?: { short: number; broad: number; long: number };
  notes: string[];
}
/**
 * The lines a run keeps when its anchors set none: the lines last recorded by a run, or the settings' lines.
 */
export interface MuniLinesFallback { shortMax: number; longMin: number; source: string }

export const ANCHOR_MAX_AGE_MONTHS = 12;

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const r1 = (x: number) => Math.round(x * 10) / 10;
const known = (y: unknown): y is number => typeof y === 'number' && Number.isFinite(y) && y > 0;
const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
const SET_WORDS = { short: 'short-term', broad: 'broad', long: 'long-term' } as const;

export function muniLinesFrom(readings: MuniAnchorReading[], anchors: { broad: string[]; short: string[]; long: string[] }, opts: { asOf: string; fallback: MuniLinesFallback }): MuniLines {
  const notes: string[] = [];
  const byTicker = new Map<string, MuniAnchorReading>();
  for (const r of readings) {
    if (byTicker.has(r.ticker) || !known(r.years)) continue;
    if (!r.as_of) { notes.push(`${r.ticker} not read (no report date)`); continue; }
    if (monthsBetween(r.as_of, opts.asOf) > ANCHOR_MAX_AGE_MONTHS) { notes.push(`${r.ticker} not read (its report of ${r.as_of} is older than twelve months)`); continue; }
    byTicker.set(r.ticker, r);
  }
  const sets = { short: anchors.short, broad: anchors.broad, long: anchors.long };
  const all = [...sets.broad, ...sets.short, ...sets.long];
  for (const t of all) if (!byTicker.has(t) && !notes.some((n) => n.startsWith(`${t} `))) notes.push(`${t} not read (no holdings profile with an average maturity)`);
  const used = all.map((t) => byTicker.get(t)).filter((r): r is MuniAnchorReading => !!r);
  const about = (r: MuniAnchorReading) => [...(r.name !== undefined ? [r.name ?? 'no name on file', r.index ? `index: ${r.index}` : 'no index on file'] : []), ...(r.as_of ? [`report of ${r.as_of}`] : [])];
  const words = used.map((r) => `${r.ticker} ${r.years!.toFixed(1)}${about(r).length ? ` (${about(r).join('; ')})` : ''}`).join(', ');
  const noteWords = notes.length ? `; ${notes.join('; ')}` : '';
  const kept = (reason: string): MuniLines => ({ shortMax: opts.fallback.shortMax, longMin: opts.fallback.longMin, anchored: false, readings: used, notes,
    why: `not moved: ${reason}; kept ${opts.fallback.source}: short-term under ${opts.fallback.shortMax}, long-term over ${opts.fallback.longMin} years to stated final maturity${words ? ` (read: ${words})` : ''}${noteWords}` });
  const read = (k: keyof typeof sets) => sets[k].filter((t) => byTicker.has(t));
  const empty = (Object.keys(sets) as Array<keyof typeof sets>).filter((k) => read(k).length === 0);
  if (empty.length) return kept(`no reading for the ${empty.map((k) => `${SET_WORDS[k]} set (${sets[k].join(', ') || 'none named'})`).join(' or the ')}`);
  const avg = (k: keyof typeof sets) => mean(read(k).map((t) => byTicker.get(t)!.years!));
  const short = avg('short'); const broad = avg('broad'); const long = avg('long');
  if (!(short < broad && broad < long)) return kept(`the anchor readings are out of order (short-term funds ${r1(short)}, broad ${r1(broad)}, long-term ${r1(long)})`);
  const shortMax = r1((short + broad) / 2); const longMin = r1((broad + long) / 2);
  const own = (y: number, k: keyof typeof sets) => (k === 'short' ? y < shortMax : k === 'long' ? y > longMin : y >= shortMax && y <= longMin);
  const off = (Object.keys(sets) as Array<keyof typeof sets>).flatMap((k) => read(k).filter((t) => !own(byTicker.get(t)!.years!, k)).map((t) => `${t} (${SET_WORDS[k]}, ${byTicker.get(t)!.years!.toFixed(1)})`));
  if (off.length) return kept(`on the lines they would set (short-term under ${shortMax}, long-term over ${longMin}), ${off.join(', ')} would not read ${off.length === 1 ? 'its' : 'their'} own range`);
  const single = (Object.keys(sets) as Array<keyof typeof sets>).filter((k) => read(k).length === 1).map((k) => `the ${SET_WORDS[k] === 'broad' ? 'broad set' : `${SET_WORDS[k]} line`} rests on one fund (${read(k)[0]})`);
  return { shortMax, longMin, anchored: true, readings: used, means: { short, broad, long }, notes: [...notes, ...single],
    why: `anchored on the municipal index funds: short-term funds average ${r1(short)}, broad ${r1(broad)}, long-term ${r1(long)} years to stated final maturity; short-term under ${shortMax}, long-term over ${longMin}, each halfway between (${words})${single.length ? `; ${single.join('; ')}` : ''}${noteWords}` };
}

export function lastAnchoredLines(rows: ReadonlyArray<{ run_id: number; lines: unknown }>, peers: Peers): MuniLinesFallback {
  for (const r of rows) {
    const l = r.lines && typeof r.lines === 'object' ? (r.lines as Record<string, unknown>) : null;
    if (!l || l.anchored !== true || !known(l.short_max) || !known(l.long_min) || !(l.short_max < l.long_min)) continue;
    return { shortMax: l.short_max, longMin: l.long_min, source: `the lines of peer run ${r.run_id}, the last run whose lines were anchored` };
  }
  return { shortMax: peers.muniShortMaxYears, longMin: peers.muniLongMinYears, source: "the settings' lines (no run has anchored lines yet)" };
}

/** Pure: the placement settings with these municipal maturity lines. */
export function withMuniLines(peers: Peers, lines: { shortMax: number; longMin: number }): Peers {
  return { ...peers, muniShortMaxYears: lines.shortMax, muniLongMinYears: lines.longMin };
}

/**
 * Pure: the placement settings with the municipal maturity lines a peer run was made with (its stored settings), so the
 * program places a late override as the run placed every other fund. A run whose stored settings carry no usable pair
 * leaves the settings' lines.
 */
export function muniLinesOfRun(peers: Peers, runSettings: unknown): Peers {
  const r = runSettings && typeof runSettings === 'object' ? (runSettings as Record<string, unknown>) : {};
  const a = r.muniShortMaxYears; const b = r.muniLongMinYears;
  if (!known(a) || !known(b) || !(a < b)) return peers;
  return withMuniLines(peers, { shortMax: a, longMin: b });
}

/**
 * The lines for a universe run made as of `asOf`: with the setting 'fixed', the settings' lines (nothing read);
 * otherwise each anchor fund's average years to stated final maturity from its latest holdings profile, and the lines
 * last recorded by a run (for when the anchors set none), through muniLinesFrom. Read-only; the statements
 * carry the anchor tickers only.
 */
export async function measureMuniLines(db: Queryable, peers: Peers, asOf: string): Promise<MuniLines> {
  if (peers.muniMaturityLines === 'fixed') return { shortMax: peers.muniShortMaxYears, longMin: peers.muniLongMinYears, anchored: false, readings: [], notes: [], why: `fixed by the setting peers.muniMaturityLines: short-term under ${peers.muniShortMaxYears}, long-term over ${peers.muniLongMinYears} years to stated final maturity` };
  const a = peers.muniMaturityAnchors;
  const tickers = [...a.broad, ...a.short, ...a.long];
  const rows = await query<{ ticker: string; years: number | string | null; as_of: string | null; name: string | null; index: string | null }>(
    `SELECT DISTINCT ON (sc.ticker) sc.ticker, p.avg_years_to_maturity AS years, p.as_of::text AS as_of, f.name AS name, f.index_tracked AS index
     FROM share_classes sc JOIN fund_profile p ON p.series_id = sc.series_id LEFT JOIN funds f ON f.series_id = sc.series_id
     WHERE sc.ticker = ANY($1) AND p.avg_years_to_maturity IS NOT NULL ORDER BY sc.ticker, p.as_of DESC`,
    [tickers], db);
  const recorded = await query<{ run_id: number | string; lines: unknown }>(
    `SELECT r.id AS run_id, r.summary->'muni_lines' AS lines FROM peer_runs r WHERE r.finished_at IS NOT NULL ORDER BY r.id DESC`, [], db);
  const fallback = lastAnchoredLines(recorded.map((r) => ({ run_id: Number(r.run_id), lines: r.lines })), peers);
  return muniLinesFrom(rows.map((r) => ({ ticker: r.ticker, years: r.years === null ? null : Number(r.years), as_of: r.as_of, name: r.name ?? null, index: r.index ?? null })), a, { asOf, fallback });
}
