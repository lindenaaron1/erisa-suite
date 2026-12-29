import { query, type Queryable } from '../db/pool.js';
import { OWN_SWITCH_GROUPS, altOneGroupName, PEER_GROUPS, groupActive, overrideRefusal, overrideSeenByRun, programGroupRow } from '../engine/classify.js';
import { muniLinesOfRun } from './muni-lines.js';
import type pg from 'pg';

export const QUEUE_LOCK = 913_087;

export async function ensureGroupRows(db: Queryable, codes: readonly string[]): Promise<string[]> {
  const have = new Set((await query<{ code: string }>('SELECT code FROM peer_groups WHERE code = ANY($1)', [[...codes]], db)).map((r) => r.code));
  const added: string[] = [];
  for (const c of codes) {
    const row = have.has(c) ? null : programGroupRow(c);
    if (!row) continue;
    await query('INSERT INTO peer_groups (code, name, asset_class, benchmark_code, parent_code, active) VALUES ($1, $2, $3, $4, $5, false) ON CONFLICT (code) DO NOTHING', [row.code, row.name, row.asset_class, row.benchmark_code, row.parent_code], db);
    added.push(c);
  }
  return added;
}

export async function saveOverride(pool: pg.Pool, o: { series_id: string; group_code: string; reason: string }): Promise<{ ok: true } | { error: string }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await saveOverrideIn(client, o);
    if ('error' in r) { await client.query('ROLLBACK'); return r; }
    await client.query('COMMIT');
    return { ok: true };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/**
 * The override's own statements, on a connection already in a transaction. A refusal writes nothing and is returned.
 */
export async function saveOverrideIn(client: Queryable, o: { series_id: string; group_code: string; reason: string }, opts: { mayOpen?: boolean } = {}): Promise<{ ok: true } | { error: string }> {
  await query('SELECT pg_advisory_xact_lock($1)', [QUEUE_LOCK], client);
  const groups = await query<{ code: string; active: boolean }>('SELECT code, active FROM peer_groups', [], client);
  const refused = opts.mayOpen === true && programGroupRow(o.group_code) ? null : overrideRefusal(o.group_code, new Set(groups.filter((g) => g.active).map((g) => g.code)), new Set(groups.map((g) => g.code)));
  if (refused) return { error: refused };
  await ensureGroupRows(client, [o.group_code]);
  await query(`INSERT INTO peer_overrides (series_id, group_code, reason, active) VALUES ($1, $2, $3, true) ON CONFLICT (series_id) DO UPDATE SET group_code = EXCLUDED.group_code, reason = EXCLUDED.reason, created_at = now(), active = true`, [o.series_id, o.group_code, o.reason], client);
  await query(`UPDATE funds SET peer_group_code = $2, peer_rule = 'override', peer_reason = $3 WHERE series_id = $1`, [o.series_id, o.group_code, `Override: ${o.reason}`], client);
  await settleGroupActivity(client, 'save');
  return { ok: true };
}

const groupNameOf = (code: string): string => PEER_GROUPS.find((g) => g.code === code)?.name ?? code;

/** Overrides the universe run resolves itself: one to the one municipal group means "municipal bonds". */
const OVERRIDES_RESOLVED_BY_THE_RUN = ['BOND_MUNI'];

export async function settleGroupActivity(db: Queryable, moment: 'save' | 'run'): Promise<{ on: string[]; off: string[] }> {
  const rows = await query<{ code: string; active: boolean }>('SELECT code, active FROM peer_groups', [], db);
  const inUse = new Set((await query<{ code: string }>(`SELECT DISTINCT f.peer_group_code AS code FROM funds f WHERE f.peer_group_code IS NOT NULL AND EXISTS (SELECT 1 FROM share_classes sc WHERE sc.series_id = f.series_id)`, [], db)).map((r) => r.code));
  const on: string[] = []; const off: string[] = [];
  for (const r of rows) { const want = groupActive(r.code, r.active, inUse.has(r.code), moment); if (want !== r.active) (want ? on : off).push(r.code); }
  if (on.length) await query('UPDATE peer_groups SET active = true WHERE code = ANY($1)', [on], db);
  if (off.length) await query('UPDATE peer_groups SET active = false WHERE code = ANY($1)', [off], db);
  return { on, off };
}

/**
 * The groups a pin to which the run places by itself, besides the prefixes of PIN_PLACED_BY_RUN_SQL (SECTOR_, ALT_,
 * BOND_MUNI_).
 */
const PLACED_BY_RUN_GROUPS = ['SECTOR', 'ALTERNATIVES', ...OWN_SWITCH_GROUPS.filter((c) => !/^(SECTOR|ALT|BOND_MUNI)_/.test(c))];
/**
 * The pins a run places by itself: to the one sector or alternatives group, to a new sector, alternatives or municipal
 * group, and to every group of its own switch, which follow the rules while the switch is off and their group where it
 * is too thin to stand.
 */
export const PIN_PLACED_BY_RUN_SQL = `(o.group_code IN (${PLACED_BY_RUN_GROUPS.map((c) => `'${c}'`).join(', ')}) OR o.group_code ~ '^(SECTOR|ALT|BOND_MUNI)_')`;

/** Pure: the reason a fund that is not in the run carries once the run is applied. */
export const INACTIVE_REASON = 'Inactive: no N-PORT filing in the last nine months';
export const INACTIVE_MONEY_MARKET_REASON = 'Inactive: no monthly N-MFP filing in the last six months and no yearly N-CEN filing in the last fifteen';

/**
 * What putting a run in effect did; `late_overrides`: each fund whose override to the one municipal group was saved
 * while the run was being made, and where it was placed.
 */
export interface AppliedRun { run_id: number; placed: number; changed: number; cleared: number; overrides: number; late_overrides: Array<{ series_id: string; group_code: string }> }

/**
 * Puts a run in effect, inside the transaction that finishes it: each fund the run placed gets its group, rule and
 * reason; an inactive fund the run did not place leaves its group.
 */
export async function applyPeerRunIn(tx: Queryable, runId: number): Promise<AppliedRun> {
  const lateOverrides: AppliedRun['late_overrides'] = [];
  {
    const changed = (await query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM funds f JOIN peer_assignments a ON a.series_id = f.series_id AND a.run_id = $1 WHERE f.peer_group_code IS DISTINCT FROM a.group_code`, [runId], tx))[0]!.n;
    const placed = (await query(`UPDATE funds f SET peer_group_code = a.group_code, peer_rule = a.rule, peer_reason = a.reason, peer_as_of = a.as_of FROM peer_assignments a
      WHERE a.run_id = $1 AND a.series_id = f.series_id AND (f.peer_group_code, f.peer_rule, f.peer_reason, f.peer_as_of) IS DISTINCT FROM (a.group_code, a.rule, a.reason, a.as_of) RETURNING 1`, [runId], tx)).length;
    const cleared = (await query(`UPDATE funds f SET peer_group_code = NULL, peer_rule = NULL, peer_reason = CASE WHEN f.is_money_market IS TRUE THEN $3::text ELSE $2::text END, peer_as_of = (SELECT as_of FROM peer_runs WHERE id = $1)
      WHERE f.status = 'inactive' AND f.peer_group_code IS NOT NULL AND NOT EXISTS (SELECT 1 FROM peer_assignments a WHERE a.run_id = $1 AND a.series_id = f.series_id) RETURNING 1`, [runId, INACTIVE_REASON, INACTIVE_MONEY_MARKET_REASON], tx)).length;
    const late = (await query<{ series_id: string; reason: string; is_override: boolean | null; group_code: string | null }>(`SELECT o.series_id, o.reason, a.is_override, a.group_code
      FROM peer_overrides o JOIN funds f ON f.series_id = o.series_id LEFT JOIN peer_assignments a ON a.run_id = $1 AND a.series_id = o.series_id
      WHERE o.active AND o.group_code = ANY($2)`, [runId, OVERRIDES_RESOLVED_BY_THE_RUN], tx))
      .filter((r) => !overrideSeenByRun(r.group_code === null ? null : { is_override: !!r.is_override, group_code: r.group_code }));
    if (late.length) {
      const standing = new Set((await query<{ code: string }>('SELECT DISTINCT group_code AS code FROM peer_assignments WHERE run_id = $1', [runId], tx)).map((r) => r.code));
      const { loadSettings } = await import('../config/settings-store.js');
      const { municipalPlacements } = await import('../ingest/universe.js');
      const runSettings = (await query<{ settings: unknown }>('SELECT settings FROM peer_runs WHERE id = $1', [runId], tx))[0]?.settings ?? null;
      const where = await municipalPlacements(tx, muniLinesOfRun((await loadSettings(tx)).peers, runSettings), late.map((l) => l.series_id), standing);
      for (const l of late) {
        const code = where.get(l.series_id);
        if (!code) continue;
        await query(`UPDATE funds SET peer_group_code = $2, peer_rule = 'override', peer_reason = $3 WHERE series_id = $1`, [l.series_id, code, code === 'BOND_MUNI'
          ? `Override: ${l.reason}; this run has no municipal groups by maturity and state, so the fund stays with the other municipal funds in the one municipal group`
          : `Override: ${l.reason}; the override names the one municipal group "Municipal bonds", which the municipal groups by maturity and state replaced: placed in "${groupNameOf(code)}" by its maturity and state (a high-yield fund by its name)`], tx);
        lateOverrides.push({ series_id: l.series_id, group_code: code });
      }
    }
    const overrides = (await query(`UPDATE funds f SET peer_group_code = o.group_code, peer_rule = 'override', peer_reason = 'Override: ' || o.reason
      FROM peer_overrides o WHERE o.active AND o.series_id = f.series_id AND o.group_code <> ALL($1) AND (f.peer_group_code, f.peer_rule, f.peer_reason) IS DISTINCT FROM (o.group_code, 'override', 'Override: ' || o.reason)
        AND NOT EXISTS (SELECT 1 FROM peer_assignments a JOIN peer_runs r ON r.id = a.run_id WHERE a.run_id = $2 AND a.series_id = o.series_id AND a.is_override AND o.created_at <= COALESCE((r.summary->>'pins_read_at')::timestamptz, r.started_at) AND ${PIN_PLACED_BY_RUN_SQL}) RETURNING 1`, [OVERRIDES_RESOLVED_BY_THE_RUN, runId], tx)).length;
    await settleGroupActivity(tx, 'run');
    await query(`UPDATE peer_groups SET name = CASE WHEN EXISTS (SELECT 1 FROM peer_assignments a WHERE a.run_id = $1 AND a.group_code ~ '^ALT_') THEN $2 ELSE $3 END WHERE code = 'ALTERNATIVES'`, [runId, altOneGroupName(true), altOneGroupName(false)], tx);
    return { run_id: runId, placed, changed, cleared, overrides, late_overrides: lateOverrides };
  }
}

