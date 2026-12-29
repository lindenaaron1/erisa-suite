import { describe, expect, it } from 'vitest';
import { BackgroundTasks } from '../src/api/tasks.js';
import { Refusal } from '../src/config/refusal.js';
import type { Queryable } from '../src/db/pool.js';

/** A database that only writes down whether the program was busy when the end of a task was stored. */
function pretend() {
  const atTheEnd: Array<[string, string | null]> = [];
  let tasks: BackgroundTasks | null = null;
  const db = {
    query: async (sql: string) => {
      const end = /status = '(done|failed)'/.exec(sql);
      if (end && tasks) atTheEnd.push([end[1]!, tasks.busy()]);
      return { rows: sql.startsWith('INSERT') ? [{ id: 1 }] : [], rowCount: 0 };
    },
  } as unknown as Queryable;
  tasks = new BackgroundTasks(db, () => undefined);
  return { tasks, atTheEnd };
}

describe('tasks a page starts', () => {
  it('leave the program free before a page can read that they are over', async () => {
    const { tasks, atTheEnd } = pretend();
    let during: string | null = null;
    await tasks.start({ kind: 'a', key: 'a', label: 'Checking for alerts' }, async () => { during = tasks.busy(); });
    await new Promise((r) => { setTimeout(r, 20); });
    await tasks.start({ kind: 'b', key: 'b', label: 'Updating' }, async () => { throw new Refusal('That did not work.'); });
    await new Promise((r) => { setTimeout(r, 20); });
    expect(during).toBe('Checking for alerts');
    expect(atTheEnd).toEqual([['done', null], ['failed', null]]);
  });
});
