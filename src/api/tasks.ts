// Longer work a page starts: the page gets a number at once and asks for the result every few seconds. Tasks run one at
// a time. A task cut off by the end of the program is marked so at the next start.
import { randomUUID } from 'node:crypto';
import { Refusal } from '../config/refusal.js';
import { query, type Queryable } from '../db/pool.js';
import { TASK_FAILED, wordsOf } from './errors.js';

export const INTERRUPTED = 'The program was closed while this was running, so it did not finish. Start it again.';
export interface TaskRow { id: number; kind: string; label: string; status: 'queued' | 'running' | 'done' | 'failed' | 'interrupted'; result: unknown; error: string | null; created_at: string; started_at: string | null; finished_at: string | null }

export class BackgroundTasks {
  /** this start of the program */
  private readonly instance = randomUUID();
  private chain: Promise<void> = Promise.resolve();
  private label: string | null = null;
  private closed = false;
  constructor(private readonly db: Queryable, private readonly log: (e: unknown, where: string) => void) {}

  /** The work running now, in words. */
  busy(): string | null { return this.label; }

  async start(o: { kind: string; key: string; label: string }, work: () => Promise<unknown>): Promise<{ task_id: number; label: string; status: 'queued' }> {
    const same = (await query(`SELECT id FROM background_tasks WHERE key = $1 AND status IN ('queued', 'running') AND instance = $2`, [o.key, this.instance], this.db))[0];
    if (same) throw new Refusal('This is already running. Wait for it to finish.', 409);
    const id = (await query<{ id: number }>('INSERT INTO background_tasks (kind, key, label, instance) VALUES ($1, $2, $3, $4) RETURNING id', [o.kind, o.key, o.label, this.instance], this.db))[0]!.id;
    this.chain = this.chain.then(() => this.run(id, o.label, work)).catch((e) => this.log(e, `task ${id}`));
    return { task_id: id, label: o.label, status: 'queued' };
  }

  private async run(id: number, label: string, work: () => Promise<unknown>): Promise<void> {
    if (this.closed) return;
    this.label = label;
    try {
      await query(`UPDATE background_tasks SET status = 'running', started_at = now() WHERE id = $1`, [id], this.db);
      // the program is free as soon as the work itself is over: whoever reads "done" can start the next at once
      const result = await work().finally(() => { this.label = null; });
      await query(`UPDATE background_tasks SET status = 'done', result = $2, finished_at = now() WHERE id = $1`, [id, JSON.stringify(result ?? null)], this.db);
    } catch (e) {
      const known = wordsOf(e);
      if (!known) this.log(e, `task ${id} (${label})`);
      await query(`UPDATE background_tasks SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [id, known?.message ?? TASK_FAILED], this.db);
    } finally { this.label = null; }
  }

  async byId(id: number): Promise<TaskRow | null> {
    return (await query<TaskRow>('SELECT id, kind, label, status, result, error, created_at, started_at, finished_at FROM background_tasks WHERE id = $1', [id], this.db))[0] ?? null;
  }

  /** At the start: what an earlier start left unfinished, and old rows. */
  async recover(): Promise<void> {
    await query(`UPDATE background_tasks SET status = 'interrupted', error = $2, finished_at = now() WHERE status IN ('queued', 'running') AND instance <> $1`, [this.instance, INTERRUPTED], this.db);
    await query(`DELETE FROM background_tasks WHERE finished_at < now() - interval '30 days'`, [], this.db);
  }

  /** The program ends: the running task may finish, the waiting ones do not start. */
  async shutdown(): Promise<void> { this.closed = true; await this.chain; }
}
