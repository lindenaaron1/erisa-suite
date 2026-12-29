// A time limit for work that never gives the program a turn, such as the search in a text somebody else wrote.
import { Script } from 'node:vm';

/** Reading one text takes milliseconds, seconds at most. */
export const READ_LIMIT_MS = 20_000;

const WORK = Symbol.for('erisa-suite.timed-work');
const script = new Script(`globalThis[Symbol.for('erisa-suite.timed-work')]()`);

/** Whether an error says that the limit was reached. */
export const tookTooLong = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';

/** Does the work and gives its result. After `ms` it is broken off with an error, also in the middle of a search. */
export function withinTime<T>(work: () => T, ms: number = READ_LIMIT_MS): T {
  const place = globalThis as unknown as Record<symbol, (() => void) | undefined>;
  let result: T | undefined;
  place[WORK] = () => { result = work(); };
  try { script.runInThisContext({ timeout: ms }); } finally { delete place[WORK]; }
  return result as T;
}
