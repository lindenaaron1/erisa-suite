import v8 from 'node:v8';

/** The share of the heap limit past which a load stops itself. */
export const HEAP_STOP_SHARE = 0.9;

const MB = 1024 * 1024;

export interface HeapNow { used: number; limit: number }

export function heapNow(): HeapNow {
  const s = v8.getHeapStatistics();
  return { used: s.used_heap_size, limit: s.heap_size_limit };
}

/** Pure: "heap N of M MB". */
export function heapWords(h: HeapNow = heapNow()): string {
  return `heap ${Math.round(h.used / MB)} of ${Math.round(h.limit / MB)} MB`;
}

/** Pure: whether the heap in use has passed the stopping share of its limit. */
export function heapOver(h: HeapNow): boolean {
  return h.limit > 0 && h.used > HEAP_STOP_SHARE * h.limit;
}

/** The error a load stops with when its heap passes the stopping share. */
export class HeapLimitError extends Error {
  constructor(message: string) { super(message); this.name = 'HeapLimitError'; }
}

/**
 * The checks in a row past the stopping share before a load stops: one sample can count garbage not yet collected, so a
 * single high reading is not enough.
 */
export const HEAP_STOP_SAMPLES = 3;

/** Pure: the line logged, and the error's message, when a load stops for its heap. */
export function heapStopLine(h: HeapNow): string {
  return `stopping: ${heapWords(h)} in use, past ${Math.round(HEAP_STOP_SHARE * 100)}% of the limit in ${HEAP_STOP_SAMPLES} checks in a row; the load ends here and is not ok (an open transaction is rolled back, so the data stays as it was)`;
}

/** Counts the checks in a row past the stopping share; a check under it starts the count again. */
export class HeapGuard {
  private over = 0;
  private lastCounted = 0;
  /**
   * `minGapMs`: a high sample counts only that long after the last one counted, so checks made in quick succession
   * (every 5,000 rows) cannot add up to a stop within a second; the timer's checks are already spaced. A low sample
   * starts the count again at once.
   */
  constructor(private readonly now: () => HeapNow = heapNow, private readonly needed = HEAP_STOP_SAMPLES, private readonly minGapMs = 0, private readonly clock: () => number = Date.now) {}
  /** One check: the stopping line when it is the last of the checks in a row needed, else null. */
  sample(): string | null {
    const h = this.now();
    if (!heapOver(h)) { this.over = 0; return null; }
    const t = this.clock();
    if (this.over > 0 && t - this.lastCounted < this.minGapMs) return null;
    this.lastCounted = t;
    this.over += 1;
    return this.over >= this.needed ? heapStopLine(h) : null;
  }
}

/** One check of `guard`: logs the stopping line and throws when it is the third in a row past the stopping share. */
export function checkHeap(log: (line: string) => void, guard: HeapGuard): void {
  const line = guard.sample();
  if (line === null) return;
  log(line);
  throw new HeapLimitError(line);
}

/**
 * Checks the heap every `everyMs` on a timer too (a phase that reads no rows, such as the sums after a stream), and
 * after HEAP_STOP_SAMPLES checks in a row past the stopping share logs the stopping line and hands `onTrip` the error
 * (which aborts the load). The timer never keeps the process alive. Stop it with `stop()` when the load ends, and before
 * a commit.
 */
export function startHeapWatch(log: (line: string) => void, onTrip: (e: HeapLimitError) => void, everyMs = 5_000, now: () => HeapNow = heapNow): { stop: () => void } {
  const guard = new HeapGuard(now);
  const t = setInterval(() => {
    const line = guard.sample();
    if (line === null) return;
    clearInterval(t);
    log(line);
    onTrip(new HeapLimitError(line));
  }, everyMs);
  t.unref?.();
  return { stop: () => clearInterval(t) };
}
