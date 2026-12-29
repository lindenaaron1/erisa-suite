// Jobs take turns on one database, whoever started them: the first load, the schedule, a page, a second copy of the
// program or a person at the command line. Two jobs at once would write the same tables and ask the SEC twice as often.
import pg from 'pg';
import { readEnv } from '../config/settings.js';

/** One number for every job process on a database. */
export const JOB_TURN_LOCK = 7230513;
/** How often a waiting job asks whether it is its turn. */
export const TURN_ASK_MS = 1000;

export interface Turn { /** gives the turn to the next job */ free: () => Promise<void> }

/**
 * Waits until no other job works on this database and takes the turn. The turn is held on a connection of its own, so
 * it ends with the process whatever happens to it, and the job keeps all of its pool.
 */
export async function takeTurn(o: { databaseUrl?: string; signal?: AbortSignal; log?: (m: string) => void; askEveryMs?: number } = {}): Promise<Turn> {
  const client = new pg.Client({ connectionString: o.databaseUrl ?? readEnv().databaseUrl, keepAlive: true });
  // a connection that drops takes the turn with it; the job's own queries then fail by themselves
  client.on('error', () => undefined);
  await client.connect();
  const free = async () => { await client.end().catch(() => undefined); };
  try {
    for (let asked = 0; ; asked++) {
      o.signal?.throwIfAborted();
      if ((await client.query<{ mine: boolean }>('SELECT pg_try_advisory_lock($1) AS mine', [JOB_TURN_LOCK])).rows[0]!.mine) return { free };
      if (asked === 0) o.log?.('other work runs on this database; this job starts when it is done');
      await new Promise((r) => { setTimeout(r, o.askEveryMs ?? TURN_ASK_MS); });
    }
  } catch (e) {
    await free();
    throw e;
  }
}
