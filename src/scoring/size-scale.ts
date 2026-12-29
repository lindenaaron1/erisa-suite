import { query, type Queryable } from '../db/pool.js';
import type { Settings } from '../config/settings.js';

type Peers = Settings['peers'];
export interface AnchorReading { ticker: string; size: number; style?: number | null; as_of?: string }
export interface SizeScale { largeMax: number; midMax: number; large: number; mid: number; small: number; readings: Record<string, AnchorReading[]>; centres: { large: number; mid: number; small: number } | null }

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Pure: the lines from the anchor readings. */
export function sizeScaleFrom(readings: { large: AnchorReading[]; mid: AnchorReading[]; small600: AnchorReading[]; small2000: AnchorReading[] }): SizeScale | null {
  if (!readings.large.length || !readings.mid.length || (!readings.small600.length && !readings.small2000.length)) return null;
  const large = mean(readings.large.map((r) => r.size)); const mid = mean(readings.mid.map((r) => r.size));
  const smalls = [readings.small600, readings.small2000].filter((x) => x.length).map((x) => mean(x.map((r) => r.size)));
  const small = mean(smalls);
  if (!(large < mid && mid < small)) return null;
  // the blend centres: the style score where the index funds of each size read, so a fund that holds the market for its
  // size reads blend whatever the company figures on file; the two small-company indexes count equally
  const st = (x: AnchorReading[]) => { const v = x.map((r) => r.style).filter((y): y is number => y !== null && y !== undefined && Number.isFinite(y)); return v.length ? mean(v) : null; };
  const ls = st(readings.large); const ms = st(readings.mid);
  const ss = [st(readings.small600), st(readings.small2000)].filter((y): y is number => y !== null);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const centres = ls !== null && ms !== null && ss.length ? { large: r3(ls), mid: r3(ms), small: r3(mean(ss)) } : null;
  return { largeMax: r1((large + mid) / 2), midMax: r1((mid + small) / 2), large: r1(large), mid: r1(mid), small: r1(small), readings, centres };
}

/** The cut-offs in the form the settings use: [large share, mid share, the rest]. */
export const cutoffsOf = (sc: { largeMax: number; midMax: number }): number[] => [sc.largeMax, r1(sc.midMax - sc.largeMax), r1(100 - sc.midMax)];

/** Pure: the calendar quarter of a report date. */
export const quarterOf = (d: string): string => `${d.slice(0, 4)}Q${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1}`;

/**
 * Pure: every anchor read in one calendar quarter. The anchor funds do not share a report date, so the common date is
 * the quarter: the latest calendar quarter in which every anchor fund with a report in the last year has one, each read
 * at its last report in that quarter. When no quarter has them all, the latest quarter in which each of the four sets
 * has at least one.
 */
export function commonQuarterReadings(rows: Array<{ ticker: string; as_of: string; size: number; style: number | null }>, sets: { large: string[]; mid: string[]; small600: string[]; small2000: string[] }): { quarter: string; readings: { large: AnchorReading[]; mid: AnchorReading[]; small600: AnchorReading[]; small2000: AnchorReading[] } } | null {
  if (!rows.length) return null;
  const latest = rows.reduce((m, r) => (r.as_of > m ? r.as_of : m), rows[0]!.as_of);
  const yearAgo = `${Number(latest.slice(0, 4)) - 1}${latest.slice(4)}`;
  const recent = new Set(rows.filter((r) => r.as_of > yearAgo).map((r) => r.ticker));
  const byQ = new Map<string, Map<string, { as_of: string; size: number; style: number | null }>>();
  for (const r of rows) {
    const q = quarterOf(r.as_of); let m = byQ.get(q); if (!m) { m = new Map(); byQ.set(q, m); }
    const cur = m.get(r.ticker); if (!cur || r.as_of > cur.as_of) m.set(r.ticker, { as_of: r.as_of, size: r.size, style: r.style });
  }
  const all = [...sets.large, ...sets.mid, ...sets.small600, ...sets.small2000].filter((t) => recent.has(t));
  const quarters = [...byQ.keys()].sort().reverse();
  const hasEach = (m: Map<string, unknown>) => [sets.large, sets.mid].every((l) => l.some((t) => m.has(t))) && (sets.small600.some((t) => m.has(t)) || sets.small2000.some((t) => m.has(t)));
  const q = quarters.find((k) => all.every((t) => byQ.get(k)!.has(t)) && hasEach(byQ.get(k)!)) ?? quarters.find((k) => hasEach(byQ.get(k)!));
  if (!q) return null;
  const m = byQ.get(q)!;
  const pick = (l: string[]) => l.filter((t) => m.has(t)).map((t) => ({ ticker: t, size: m.get(t)!.size, style: m.get(t)!.style, as_of: m.get(t)!.as_of }));
  return { quarter: q, readings: { large: pick(sets.large), mid: pick(sets.mid), small600: pick(sets.small600), small2000: pick(sets.small2000) } };
}

/** Measure the anchors and record the scale. Returns null (and records nothing) when an anchor set has no reading. */
export async function measureSizeScale(db: Queryable, peers: Peers, peerRunNote: string, opts: { record?: boolean } = {}): Promise<(SizeScale & { quarter: string }) | null> {
  const a = peers.sizeAnchors;
  const rows = await query<{ ticker: string; as_of: string; size: number; style: number | null }>(
    `SELECT DISTINCT ON (sc.ticker, h.as_of) sc.ticker, h.as_of::text AS as_of, h.size_percentile::float AS size, h.style_score::float AS style
     FROM share_classes sc JOIN fund_style_history h ON h.series_id = sc.series_id
     WHERE sc.ticker = ANY($1) AND h.size_percentile IS NOT NULL AND COALESCE(h.cap_coverage_pct, 0) >= $2 ORDER BY sc.ticker, h.as_of`,
    [[...a.large, ...a.mid, ...a.small600, ...a.small2000], 80], db);
  const common = commonQuarterReadings(rows.map((r) => ({ ticker: r.ticker, as_of: r.as_of, size: Number(r.size), style: r.style === null ? null : Number(r.style) })), a);
  if (!common) return null;
  const sc = sizeScaleFrom(common.readings);
  if (!sc) return null;
  if (opts.record !== false) await query('INSERT INTO size_scales (large_max, mid_max, large, mid, small, readings, note, large_style, mid_style, small_style, common_quarter) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [sc.largeMax, sc.midMax, sc.large, sc.mid, sc.small, JSON.stringify(sc.readings), peerRunNote, sc.centres?.large ?? null, sc.centres?.mid ?? null, sc.centres?.small ?? null, common.quarter], db);
  return { ...sc, quarter: common.quarter };
}

/** The scale in effect, or null. */
export async function latestSizeScale(db: Queryable, opts: { latestRecorded?: boolean } = {}): Promise<{ largeMax: number; midMax: number; centres: { large: number; mid: number; small: number } | null } | null> {
  const r = (await query<{ large_max: number; mid_max: number; ls: number | null; ms: number | null; ss: number | null }>(`SELECT large_max::float AS large_max, mid_max::float AS mid_max, large_style::float AS ls, mid_style::float AS ms, small_style::float AS ss FROM size_scales
     WHERE $1::boolean OR NOT EXISTS (SELECT 1 FROM peer_runs WHERE finished_at IS NOT NULL) OR computed_at <= (SELECT finished_at FROM peer_runs WHERE id = (SELECT MAX(id) FROM peer_runs WHERE finished_at IS NOT NULL))
     ORDER BY id DESC LIMIT 1`, [opts.latestRecorded ?? false], db))[0];
  if (!r) return null;
  return { largeMax: Number(r.large_max), midMax: Number(r.mid_max), centres: r.ls !== null && r.ms !== null && r.ss !== null ? { large: Number(r.ls), mid: Number(r.ms), small: Number(r.ss) } : null };
}

/**
 * The peer settings with the size lines in force: the latest anchored scale, or the fixed lines when the setting says so
 * or none is recorded.
 */
export async function withSizeScale(db: Queryable, peers: Peers, opts: { latestRecorded?: boolean } = {}): Promise<Peers> {
  if (peers.sizeScale !== 'anchored') return peers;
  const sc = await latestSizeScale(db, opts);
  if (!sc) return peers;
  return withScale(peers, sc);
}

/** Pure: the peer settings with these size lines (and blend centres) applied. */
export function withScale(peers: Peers, sc: { largeMax: number; midMax: number; centres: { large: number; mid: number; small: number } | null }): Peers {
  if (peers.sizeScale !== 'anchored') return peers;
  return { ...peers, sizeCutoffsPct: cutoffsOf(sc), ...(peers.styleCentresAnchored !== false && sc.centres ? { styleBlendCentres: sc.centres } : {}) };
}
