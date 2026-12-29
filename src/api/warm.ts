// Works the fund search's first two views out before anyone opens them: at the start, after a job, and after a save.
import type { Queryable } from '../db/pool.js';
import { parseFilters } from '../engine/universe-filters.js';
import { onUniverseForget, runUniverse } from '../universe/universe.js';

/** Every fund, and the funds of the plan. */
const FIRST_VIEWS = [{ inPlan: 'true' }, {}];
const AFTER_CHANGE_MS = 3_000;

export class Warmer {
  private timer: NodeJS.Timeout | null = null;
  private work: Promise<void> = Promise.resolve();
  private stopped = false;
  constructor(private readonly db: Queryable, private readonly log: (m: string) => void) {
    onUniverseForget(() => this.soon());
  }
  soon(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.work = this.work.then(() => this.warm()); }, AFTER_CHANGE_MS);
    this.timer.unref();
  }
  private async warm(): Promise<void> {
    if (this.stopped) return;
    try {
      for (const view of FIRST_VIEWS) await runUniverse(this.db, parseFilters(view), 'score', 'asc', 50, undefined, null, 0, true, true);
    } catch (e) { this.log(`the first views of the fund search were not prepared: ${(e as Error).message}`); }
  }
  async shutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.work;
  }
}
