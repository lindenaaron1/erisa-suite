import type pg from 'pg';
import type { Env, Settings } from '../config/settings.js';
import type { SecClient } from '../ingest/sec-client.js';
import type { RawStore } from '../ingest/raw-store.js';
import type { TiingoPlan } from '../vendors/budget.js';
import type { PriceProvider } from '../vendors/types.js';

export interface JobContext {
  env: Env;
  settings: Settings;
  sec: SecClient;
  raw: RawStore;
  db: pg.Pool;
  log: (message: string) => void;
  signal?: AbortSignal;
  markCommitted?: (committed?: boolean) => void;
  /** Tells whoever started the job how far it is. */
  progress?: (done: number, total: number | null, unit: string) => void;
  /** prices with the person's own Tiingo key, inside the limits of their plan */
  prices: PriceProvider;
  tiingoPlan: TiingoPlan;
}

export type JobParams = Record<string, string>;

export interface Job {
  name: string;
  description: string;
  /** Returns row counts for the run log. */
  run(ctx: JobContext, params: JobParams): Promise<Record<string, number>>;
}

/** Marks a run whose work is only partly done, with the reason and, when it can go on by itself later, from when. */
export function withPartial<T extends Record<string, number>>(counts: T, message: string, resumeAt: Date | null = null): T {
  Object.defineProperty(counts, 'partialMessage', { value: message, enumerable: false, configurable: true });
  Object.defineProperty(counts, 'resumeAt', { value: resumeAt, enumerable: false, configurable: true });
  return counts;
}
/** Pure: the partial run's message a job's counts carry (withPartial), or null. */
export function partialOf(counts: unknown): string | null {
  const m = counts && typeof counts === 'object' ? (counts as { partialMessage?: unknown }).partialMessage : undefined;
  return typeof m === 'string' ? m : null;
}
/** Pure: from when a partial run can go on, or null. */
export function resumeAtOf(counts: unknown): Date | null {
  const d = counts && typeof counts === 'object' ? (counts as { resumeAt?: unknown }).resumeAt : undefined;
  return d instanceof Date ? d : null;
}

export function flag(params: JobParams, key: string, dflt = false): boolean {
  const v = params[key];
  if (v === undefined) return dflt;
  return !['false', '0', 'no', 'off'].includes(v.toLowerCase());
}

export function intParam(params: JobParams, key: string, dflt: number): number {
  const v = params[key];
  if (v === undefined || v === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : dflt;
}

export function listParam(params: JobParams, key: string): string[] {
  const v = params[key];
  if (!v) return [];
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}
