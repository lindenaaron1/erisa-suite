// The request limits of the person's own Tiingo plan. Requests are counted in the database in five-minute buckets, so
// the hourly and daily limits hold across jobs and restarts; the symbols asked for are counted by calendar month. At a
// limit a job stops, and goes on by itself when the limit allows it again.
import type { Queryable } from '../db/pool.js';
import { query } from '../db/pool.js';

export type TiingoPlan = 'free' | 'business';
export interface BudgetLimits { perHour: number; perDay: number; symbolsPerMonth: number | null; minIntervalMs: number }

/** Each a tenth under what Tiingo allows. */
export const TIINGO_LIMITS: Record<TiingoPlan, BudgetLimits> = {
  free: { perHour: 45, perDay: 900, symbolsPerMonth: 450, minIntervalMs: 250 },
  business: { perHour: 9_000, perDay: 90_000, symbolsPerMonth: null, minIntervalMs: 405 },
};

/** A wait up to this long happens inside the job; a longer one ends it for now. */
export const WAIT_IN_PLACE_MS = 10 * 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const BUCKET = 5 * 60_000;

export type LimitKind = 'hour' | 'day' | 'symbols';

/** The plan's limit is reached. `resumesAt` is when asking makes sense again. */
export class BudgetReached extends Error {
  constructor(readonly limit: LimitKind, readonly resumesAt: Date) {
    super(limit === 'symbols' ? 'The Tiingo plan\'s number of different symbols for this month is used up.' : `The Tiingo plan's limit for ${limit === 'hour' ? 'this hour' : 'today'} is reached.`);
    this.name = 'BudgetReached';
  }
}

/**
 * Pure: when a job that stopped at a limit goes on, in words, by the clock of `timeZone`: "at about 3:40 PM",
 * "tomorrow at about 9:05 AM", "on January 1". The time is rounded up to five minutes, the size of a bucket.
 */
export function resumesWords(at: Date, now: Date, timeZone: string): string {
  const when = new Date(Math.ceil(at.getTime() / BUCKET) * BUCKET);
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone });
  // newer Node versions put a narrow no-break space before AM and PM: a plain space reads the same everywhere
  const clock = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).replace(/\s/g, ' ');
  if (day(when) === day(now)) return `at about ${clock}`;
  if (day(when) === day(new Date(now.getTime() + 86_400_000))) return `tomorrow at about ${clock}`;
  return `on ${when.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone })}`;
}

/** The sentence a job ends with when it stopped at a limit: what is left, and when the program goes on. */
export function limitNote(reached: BudgetReached, left: number, now: Date, timeZone: string): string {
  return `${reached.message} ${left} funds are left; the program goes on by itself ${resumesWords(reached.resumesAt, now, timeZone)}.`;
}

/** Pure: the bucket a time falls into (five minutes). */
export function bucketOf(t: Date): string {
  return new Date(Math.floor(t.getTime() / BUCKET) * BUCKET).toISOString();
}

const ahead = (bucket: string, now: Date): boolean => Date.parse(bucket) > now.getTime() + 2 * BUCKET;

/** Pure: how long until one more request fits under `limit` within the last `windowMs`; 0 when it fits now. */
export function waitFor(buckets: Array<{ bucket: string; n: number }>, now: Date, windowMs: number, limit: number): number {
  // a bucket counts until its last moment has left the window; one from the future was stored while the clock was ahead
  const inWindow = buckets.filter((b) => !ahead(b.bucket, now) && now.getTime() - (Date.parse(b.bucket) + BUCKET) < windowMs).sort((a, b) => a.bucket.localeCompare(b.bucket));
  let used = inWindow.reduce((s, b) => s + b.n, 0);
  for (const b of inWindow) {
    if (used < limit) return 0;
    used -= b.n;
    if (used < limit) return Math.max(1_000, Date.parse(b.bucket) + BUCKET + windowMs - now.getTime());
  }
  return 0;
}

/** Pure: the first moment of the next calendar month. */
export function nextMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export interface BudgetDeps { log?: (m: string) => void; now?: () => Date; sleep?: (ms: number) => Promise<void> }

export class RequestBudget {
  private lastAt = 0;
  private readonly log: (m: string) => void;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  constructor(private readonly db: Queryable, private readonly vendor: string, private readonly limits: BudgetLimits, deps: BudgetDeps = {}) {
    this.log = deps.log ?? (() => {});
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private buckets(): Promise<Array<{ bucket: string; n: number }>> {
    return query<{ bucket: string; n: number }>(`SELECT to_char(bucket AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS bucket, n FROM vendor_request_counts WHERE vendor = $1 AND bucket > $2::timestamptz`, [this.vendor, new Date(this.now().getTime() - DAY - BUCKET).toISOString()], this.db);
  }

  async usage(): Promise<{ hour: number; day: number; symbols: number }> {
    const now = this.now().getTime();
    const all = await this.buckets();
    const sum = (ms: number) => all.filter((b) => !ahead(b.bucket, new Date(now)) && now - (Date.parse(b.bucket) + BUCKET) < ms).reduce((s, b) => s + b.n, 0);
    return { hour: sum(HOUR), day: sum(DAY), symbols: await this.symbolsUsed() };
  }

  private month(): string { return `${this.now().toISOString().slice(0, 7)}-01`; }

  private async symbolsUsed(): Promise<number> {
    return (await query<{ n: number }>('SELECT COUNT(*)::int AS n FROM vendor_symbols WHERE vendor = $1 AND month = $2::date', [this.vendor, this.month()], this.db))[0]!.n;
  }

  /** Counts one request for `symbol`, or throws BudgetReached without counting it. Call it right before the request. */
  async take(symbol: string): Promise<void> {
    const key = symbol.toUpperCase();
    if (this.limits.symbolsPerMonth !== null) {
      const known = (await query('SELECT 1 FROM vendor_symbols WHERE vendor = $1 AND month = $2::date AND symbol = $3', [this.vendor, this.month(), key], this.db)).length > 0;
      if (!known && (await this.symbolsUsed()) >= this.limits.symbolsPerMonth) throw new BudgetReached('symbols', nextMonth(this.now()));
    }
    for (;;) {
      const all = await this.buckets();
      const hour = waitFor(all, this.now(), HOUR, this.limits.perHour);
      const day = waitFor(all, this.now(), DAY, this.limits.perDay);
      const wait = Math.max(hour, day);
      if (wait === 0) break;
      if (wait > WAIT_IN_PLACE_MS) throw new BudgetReached(day >= hour ? 'day' : 'hour', new Date(this.now().getTime() + wait));
      this.log(`Tiingo limit reached; waiting ${Math.ceil(wait / 60_000)} minutes`);
      await this.sleep(wait);
    }
    const gap = this.limits.minIntervalMs - (this.now().getTime() - this.lastAt);
    if (gap > 0) await this.sleep(gap);
    this.lastAt = this.now().getTime();
    await query('INSERT INTO vendor_request_counts (vendor, bucket, n) VALUES ($1, $2::timestamptz, 1) ON CONFLICT (vendor, bucket) DO UPDATE SET n = vendor_request_counts.n + 1', [this.vendor, bucketOf(this.now())], this.db);
    await query('INSERT INTO vendor_symbols (vendor, month, symbol) VALUES ($1, $2::date, $3) ON CONFLICT DO NOTHING', [this.vendor, this.month(), key], this.db);
  }
}

/**
 * The order in which funds get the plan's requests. What the plan's funds are compared with comes right after them: the
 * daily alerts compare the two.
 */
export const PRICE_ORDER = ['plan', 'plan-benchmark', 'watchlist', 'opened', 'list', 'benchmark'] as const;
export type PriceReason = (typeof PRICE_ORDER)[number];
/** An opened fund keeps its place this many days. */
export const OPENED_DAYS = 90;

/** Pure: each symbol once, under its first reason in PRICE_ORDER, in that order. */
export function inPriceOrder<T extends { ticker: string; reason: PriceReason }>(rows: T[]): T[] {
  const best = new Map<string, T>();
  const rank = (r: T) => PRICE_ORDER.indexOf(r.reason);
  for (const r of rows) { const b = best.get(r.ticker); if (!b || rank(r) < rank(b)) best.set(r.ticker, r); }
  return [...best.values()].sort((a, b) => rank(a) - rank(b));
}
