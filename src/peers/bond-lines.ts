import { query, type Queryable } from '../db/pool.js';
import type { Settings } from '../config/settings.js';
import { ANCHOR_MAX_AGE_MONTHS } from './muni-lines.js';

type Peers = Settings['peers'];
export type BondDurationReading = 'plain' | 'from-filing';
export interface BondAnchorReading { ticker: string; years: number | null; as_of?: string | null; name?: string | null; index?: string | null }
export interface BondLines {
  shortMax: number;
  longMin: number;
  corporateLongMin?: number | null;
  /**
   * true when the lines were set from the anchor funds in this run; false when lines recorded earlier, or the settings',
   * apply
   */
  anchored: boolean;
  reading: BondDurationReading;
  /** one sentence for the run's log: the readings and the lines, or why the lines were not moved and which apply */
  why: string;
  readings: BondAnchorReading[];
  means?: { core: number; short: number; long: number };
  /** halfway between the sets, for comparison only (not used) */
  halfway?: { shortMax: number; longMin: number };
  notes: string[];
}
export interface BondLinesFallback { shortMax: number; longMin: number; corporateLongMin: number | null; source: string }

export const BOND_SHORT_SHARE = 0.75;
export const BOND_LONG_SHARE = 1.25;
export const BOND_CORPORATE_LONG_SHARE = 1.5;

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const r1 = (x: number) => Math.round(x * 10) / 10;
const known = (y: unknown): y is number => typeof y === 'number' && Number.isFinite(y) && y > 0;
const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));
const SET_WORDS = { core: 'core', short: 'short-term', long: 'long-term' } as const;
type SetKey = keyof typeof SET_WORDS;

/**
 * Pure: the two taxable duration lines from the anchor funds' readings (estimated duration in years). See the head of
 * this file for when the lines are not moved; `opts.fallback` is what applies then. Readings of funds that are no anchor
 * are not read.
 */
export function bondLinesFrom(readings: BondAnchorReading[], anchors: { core: string[]; short: string[]; long: string[] }, opts: { asOf: string; fallback: BondLinesFallback; reading: BondDurationReading }): BondLines {
  const notes: string[] = [];
  const byTicker = new Map<string, BondAnchorReading>();
  for (const r of readings) {
    if (byTicker.has(r.ticker) || !known(r.years)) continue;
    if (!r.as_of) { notes.push(`${r.ticker} not read (no report date)`); continue; }
    if (monthsBetween(r.as_of, opts.asOf) > ANCHOR_MAX_AGE_MONTHS) { notes.push(`${r.ticker} not read (its report of ${r.as_of} is older than twelve months)`); continue; }
    byTicker.set(r.ticker, r);
  }
  const sets: Record<SetKey, string[]> = { core: anchors.core, short: anchors.short, long: anchors.long };
  const all = [...sets.core, ...sets.short, ...sets.long];
  for (const t of all) if (!byTicker.has(t) && !notes.some((n) => n.startsWith(`${t} `))) notes.push(`${t} not read (no holdings profile with an estimated duration)`);
  const used = all.map((t) => byTicker.get(t)).filter((r): r is BondAnchorReading => !!r);
  const about = (r: BondAnchorReading) => [...(r.name !== undefined ? [r.name ?? 'no name on file', r.index ? `index: ${r.index}` : 'no index on file'] : []), ...(r.as_of ? [`report of ${r.as_of}`] : [])];
  const words = used.map((r) => `${r.ticker} ${r.years!.toFixed(1)}${about(r).length ? ` (${about(r).join('; ')})` : ''}`).join(', ');
  const noteWords = notes.length ? `; ${notes.join('; ')}` : '';
  const kept = (reason: string): BondLines => ({ shortMax: opts.fallback.shortMax, longMin: opts.fallback.longMin, corporateLongMin: opts.fallback.corporateLongMin, anchored: false, reading: opts.reading, readings: used, notes,
    why: `not moved: ${reason}; kept ${opts.fallback.source}: short-term at or under ${opts.fallback.shortMax}, long-term at or over ${opts.fallback.longMin} years of estimated duration${words ? ` (read: ${words})` : ''}${noteWords}` });
  const keys = Object.keys(sets) as SetKey[];
  const read = (k: SetKey) => sets[k].filter((t) => byTicker.has(t));
  const empty = keys.filter((k) => read(k).length === 0);
  if (empty.length) return kept(`no reading for the ${empty.map((k) => `${SET_WORDS[k]} set (${sets[k].join(', ') || 'none named'})`).join(' or the ')}`);
  const avg = (k: SetKey) => mean(read(k).map((t) => byTicker.get(t)!.years!));
  const core = avg('core'); const short = avg('short'); const long = avg('long');
  if (!(short < core && core < long)) return kept(`the anchor readings are out of order (short-term funds ${r1(short)}, core ${r1(core)}, long-term ${r1(long)})`);
  const shortMax = r1(core * BOND_SHORT_SHARE); const longMin = r1(core * BOND_LONG_SHARE);
  const own = (y: number, k: SetKey) => (k === 'short' ? y <= shortMax : k === 'long' ? y >= longMin : y > shortMax && y < longMin);
  const off = keys.flatMap((k) => read(k).filter((t) => !own(byTicker.get(t)!.years!, k)).map((t) => `${t} (${SET_WORDS[k]}, ${byTicker.get(t)!.years!.toFixed(1)})`));
  if (off.length) return kept(`on the lines they would set (short-term at or under ${shortMax}, long-term at or over ${longMin}), ${off.join(', ')} would not read ${off.length === 1 ? 'its' : 'their'} own range`);
  const halfway = { shortMax: r1((short + core) / 2), longMin: r1((core + long) / 2) };
  const corporateLongMin = r1(core * BOND_CORPORATE_LONG_SHARE);
  const single = keys.filter((k) => read(k).length === 1).map((k) => `the ${SET_WORDS[k]} set rests on one fund (${read(k)[0]})`);
  return { shortMax, longMin, corporateLongMin, anchored: true, reading: opts.reading, readings: used, means: { core, short, long }, halfway, notes: [...notes, ...single],
    why: `anchored on index funds of the Bloomberg U.S. Aggregate, read from each fund's latest report: their estimated duration averages ${r1(core)} years; short-term at or under ${shortMax} and long-term at or over ${longMin} years, ${BOND_SHORT_SHARE * 100}% and ${BOND_LONG_SHARE * 100}% of it, and corporate bond funds long-term at or over ${corporateLongMin} years, ${BOND_CORPORATE_LONG_SHARE * 100}% of it; the short-term funds average ${r1(short)} and the long-term funds ${r1(long)}, each in its own range; halfway between the sets would give ${halfway.shortMax} and ${halfway.longMin} (not used) (${words})${single.length ? `; ${single.join('; ')}` : ''}${noteWords}` };
}

export function lastAnchoredBondLines(rows: ReadonlyArray<{ run_id: number; lines: unknown }>, peers: Peers, reading: BondDurationReading): BondLinesFallback {
  for (const r of rows) {
    const l = r.lines && typeof r.lines === 'object' ? (r.lines as Record<string, unknown>) : null;
    if (!l || l.anchored !== true || l.reading !== reading || !known(l.short_max) || !known(l.long_min) || !(l.short_max < l.long_min)) continue;
    return { shortMax: l.short_max, longMin: l.long_min, corporateLongMin: known(l.corporate_long_min) && l.corporate_long_min > l.long_min ? l.corporate_long_min : null, source: `the lines of peer run ${r.run_id}, the last run whose taxable duration lines were anchored on this reading` };
  }
  return { shortMax: peers.bondDurationShortMax, longMin: peers.bondDurationLongMin, corporateLongMin: null, source: "the settings' lines (no run has anchored lines on this reading yet)" };
}

/**
 * Pure: the placement settings with these taxable duration lines (taxableBondLines then reads them); no corporate line
 * given: the long line holds for corporate funds too.
 */
export function withBondLines(peers: Peers, lines: { shortMax: number; longMin: number; corporateLongMin?: number | null }): Peers {
  return { ...peers, bondDurationShortMax: lines.shortMax, bondDurationLongMin: lines.longMin, bondCorporateDurationLongMin: lines.corporateLongMin ?? null };
}

/**
 * The lines for a universe run made as of `asOf`: with the setting 'fixed', the settings' lines (nothing read);
 * otherwise each anchor fund's estimated duration from its latest holdings profile, on the reading the placement uses
 * (the one from the filing where peers.bondDurationFromFiling is on and the profile holds it), and the lines last
 * recorded by a run, through bondLinesFrom. Read-only; the statements carry the anchor tickers only.
 */
export async function measureBondLines(db: Queryable, peers: Peers, asOf: string): Promise<BondLines> {
  const reading: BondDurationReading = peers.bondDurationFromFiling === true ? 'from-filing' : 'plain';
  if (peers.bondDurationLines !== 'anchored') return { shortMax: peers.bondDurationShortMax, longMin: peers.bondDurationLongMin, corporateLongMin: null, anchored: false, reading, readings: [], notes: [], why: `fixed by the setting peers.bondDurationLines: short-term at or under ${peers.bondDurationShortMax}, long-term at or over ${peers.bondDurationLongMin} years of estimated duration` };
  const a = peers.bondDurationAnchors;
  const tickers = [...a.core, ...a.short, ...a.long];
  const col = reading === 'from-filing' ? 'COALESCE(p.duration_from_filing_years, p.duration_years)' : 'p.duration_years';
  const rows = await query<{ ticker: string; years: number | string | null; as_of: string | null; name: string | null; index: string | null }>(
    `SELECT DISTINCT ON (sc.ticker) sc.ticker, ${col} AS years, p.as_of::text AS as_of, f.name AS name, f.index_tracked AS index
     FROM share_classes sc JOIN fund_profile p ON p.series_id = sc.series_id LEFT JOIN funds f ON f.series_id = sc.series_id
     WHERE sc.ticker = ANY($1) AND ${col} IS NOT NULL ORDER BY sc.ticker, p.as_of DESC`,
    [tickers], db);
  const recorded = await query<{ run_id: number | string; lines: unknown }>(
    `SELECT r.id AS run_id, r.summary->'bond_lines' AS lines FROM peer_runs r WHERE r.finished_at IS NOT NULL ORDER BY r.id DESC`, [], db);
  const fallback = lastAnchoredBondLines(recorded.map((r) => ({ run_id: Number(r.run_id), lines: r.lines })), peers, reading);
  return bondLinesFrom(rows.map((r) => ({ ticker: r.ticker, years: r.years === null ? null : Number(r.years), as_of: r.as_of, name: r.name ?? null, index: r.index ?? null })), a, { asOf, fallback, reading });
}
