import type { Queryable } from '../db/pool.js';
import { query, withTransaction } from '../db/pool.js';
import { buildSettings, listSettingPaths, type Settings } from './settings.js';
import { SEC_TICKER_RESTORE_SQL } from '../ingest/tickers.js';
import { ZodError } from 'zod';
import { Refusal } from './refusal.js';
import { settingRangeProblem } from './setting-ranges.js';

export function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i]!;
    if (typeof cur[k] !== 'object' || cur[k] === null) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = value;
}

export async function loadOverrides(db: Queryable): Promise<Record<string, unknown>> {
  const rows = await query<{ key: string; value: unknown }>('SELECT key, value FROM settings', [], db);
  const out: Record<string, unknown> = {};
  for (const r of rows) setPath(out, r.key, r.value);
  return out;
}

export async function loadSettings(db: Queryable): Promise<Settings> {
  return buildSettings(await loadOverrides(db));
}

export const SETTINGS_WRITE_LOCK = 7230512;

/**
 * Pure: whether the stored overrides switch the SEC ticker rule on, read from that one key alone (its default is off),
 * so a save or reset never builds the whole stored settings, which may fail the checks it is repairing.
 */
export function storedTickerSwitchOn(overrides: Record<string, unknown>): boolean {
  const data = overrides.data;
  return typeof data === 'object' && data !== null && (data as Record<string, unknown>).secTickerClass === true;
}

/** Checks and saves one setting and keeps what it was before. */
export async function saveSetting(key: string, value: unknown, note: string | null): Promise<Settings> {
  if (!listSettingPaths().some((p) => p.path === key)) throw new Refusal('There is no such setting.', 404);
  const outOfRange = settingRangeProblem(key, value);
  if (outOfRange) throw new Refusal(`Not saved: ${outOfRange}`);
  try { return await withTransaction((client) => saveSettingIn(client, key, value, note)); } catch (e) {
    if (e instanceof ZodError) throw new Refusal(`Not saved: ${e.issues.map((i) => i.message).join('; ')}`);
    throw e;
  }
}

/**
 * saveSetting's work inside its transaction, on that transaction's connection. The caller holds the transaction;
 * saveSetting is the only caller outside the tests.
 */
export async function saveSettingIn(client: Queryable, key: string, value: unknown, note: string | null): Promise<Settings> {
  {
    await client.query('SELECT pg_advisory_xact_lock($1)', [SETTINGS_WRITE_LOCK]);
    const current = await loadOverrides(client);
    const trial: Record<string, unknown> = structuredClone(current);
    setPath(trial, key, value);
    const settings = buildSettings(trial); // throws on a bad value
    if (storedTickerSwitchOn(current) && settings.data.secTickerClass !== true) await client.query(SEC_TICKER_RESTORE_SQL);
    const old = await query<{ value: unknown }>('SELECT value FROM settings WHERE key = $1', [key], client);
    await client.query(
      `INSERT INTO settings (key, value, note, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, note = EXCLUDED.note, updated_at = now()`,
      [key, JSON.stringify(value), note],
    );
    await client.query('INSERT INTO settings_history (key, old_value, new_value, note) VALUES ($1, $2, $3, $4)', [
      key,
      old[0] ? JSON.stringify(old[0].value) : null,
      JSON.stringify(value),
      note,
    ]);
    return settings;
  }
}

/** Pure: the overrides without one dotted path (the reverse of setPath); a path not there is left as it is. */
export function unsetPath(target: Record<string, unknown>, path: string): void {
  const parts = path.split('.');
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const next = cur[parts[i]!];
    if (typeof next !== 'object' || next === null) return;
    cur = next as Record<string, unknown>;
  }
  delete cur[parts[parts.length - 1]!];
}

/** Pure: why resetting one override to its default must be refused, or null. */
export function resetRefusal(current: Record<string, unknown>, key: string): string | null {
  const trial: Record<string, unknown> = structuredClone(current);
  unsetPath(trial, key);
  try { buildSettings(trial); return null; } catch (e) {
    const issues = (e as { issues?: Array<{ message?: string }> } | null)?.issues;
    return `${key} was not reset: ${Array.isArray(issues) ? issues.map((i) => i.message ?? '').join('; ') : String((e as Error)?.message ?? e)}`;
  }
}

export async function resetSetting(key: string): Promise<void> {
  await withTransaction((client) => resetSettingIn(client, key));
}

/** resetSetting's work inside its transaction. */
export async function resetSettingIn(client: Queryable, key: string): Promise<void> {
  {
    await client.query('SELECT pg_advisory_xact_lock($1)', [SETTINGS_WRITE_LOCK]);
    const refused = resetRefusal(await loadOverrides(client), key);
    if (refused) throw new Refusal(refused);
    const stored = await loadOverrides(client);
    if (storedTickerSwitchOn(stored)) {
      const after: Record<string, unknown> = structuredClone(stored); unsetPath(after, key);
      if (!storedTickerSwitchOn(after)) await client.query(SEC_TICKER_RESTORE_SQL);
    }
    const old = await query<{ value: unknown }>('SELECT value FROM settings WHERE key = $1', [key], client);
    await client.query('DELETE FROM settings WHERE key = $1', [key]);
    if (old[0]) {
      await client.query('INSERT INTO settings_history (key, old_value, new_value, note) VALUES ($1, $2, NULL, $3)', [
        key,
        JSON.stringify(old[0].value),
        'Back to the default.',
      ]);
    }
  }
}
