// What a job does when it is told to stop (a pause, or the program closing).

/**
 * How long a job told to stop is given to undo its open work before its run is recorded failed and the process ends.
 */
export const STOP_GRACE_MS = 10_000;
export const STOP_POOL_MS = 5_000;
export const STOP_COMMITTED_WAIT_MS = 20_000;
/** How long the job's own ok record, or the record of a stop after the commit, may take. */
export const STOP_RECORD_MS = 5_000;
/**
 * The run's message when it was stopped after its commit and did not finish its closing steps (its status "partial", not
 * "failed").
 */
export const STOPPED_AFTER_COMMIT = 'stopped after its commit; closing steps unfinished';
/** How long the process's output may take to drain before it ends anyway. */
export const DRAIN_MS = 2_000;

export interface StopDeps {
  log: (message: string) => void;
  /** tells the job to stop (its stop signal) */
  abort: (reason: Error) => void;
  /** settles when the job's own run has ended, well or not */
  jobDone: Promise<unknown>;
  /** whether the job's run ended well (its work, a commit included, done) */
  completedOk: () => boolean;
  /**
   * whether the load has committed (src/ingest/nport.ts, through the job's markCommitted): from then on its work stands
   */
  committed: () => boolean;
  /** settles with how the job recorded its own run ('ok' only once the ok record is written) */
  recorded: Promise<'ok' | 'failed'>;
  recordFailed: (message: string) => Promise<unknown>;
  /** records the run as stopped after its commit, its closing steps unfinished (no loss: what was committed stands) */
  recordStoppedAfterCommit: (message: string) => Promise<unknown>;
  closePool: () => Promise<unknown>;
  exit: (code: number) => void;
  graceMs?: number;
  poolMs?: number;
  committedWaitMs?: number;
}

/** Waits for `p` to settle, at most `ms`: its value when it was fulfilled in time, else undefined. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p.then((v) => v, () => undefined), new Promise<undefined>((r) => { t = setTimeout(() => r(undefined), ms); })]);
  } finally { clearTimeout(t); }
}

interface Drainable { write: (chunk: string, cb: () => void) => boolean }

/** Waits until the process's output streams have written what they hold, at most `ms`. */
export async function drainOutput(ms = DRAIN_MS, streams: readonly Drainable[] = [process.stdout, process.stderr]): Promise<void> {
  await within(Promise.all(streams.map((s) => new Promise<void>((r) => { try { s.write('', () => r()); } catch { r(); } }))), ms);
}

/** The handler of one stop signal: resolves once it has called `exit`. */
export function makeStopHandler(jobName: string, d: StopDeps): (sig: 'SIGTERM' | 'SIGINT') => Promise<void> {
  const grace = d.graceMs ?? STOP_GRACE_MS;
  return async (sig) => {
    d.log(`job ${jobName} stopped by ${sig}`);
    const stopCode = sig === 'SIGTERM' ? 143 : 130;
    if (!d.completedOk() && !d.committed()) {
      d.abort(new Error(`stopped by ${sig}`));
      await within(d.jobDone, grace);
    }
    let code = stopCode;
    if (d.completedOk() || d.committed()) {
      // the load's work stands (committed): wait for the job (at most 20 seconds) and for its own record; a job still
      // running, or whose record never came, is recorded stopped after its commit, so a SIGKILL at 30 seconds never
      // leaves the run "running"
      const ended = await within(d.jobDone.then(() => true, () => true), d.committedWaitMs ?? STOP_COMMITTED_WAIT_MS);
      const how = ended ? await within(d.recorded, STOP_RECORD_MS) : undefined;
      if (how === undefined) await within(d.recordStoppedAfterCommit(STOPPED_AFTER_COMMIT), STOP_RECORD_MS);
      code = how === 'ok' ? 0 : how === 'failed' ? 1 : stopCode;
    } else {
      await within(d.recordFailed(`stopped by ${sig} before it finished`), grace);
    }
    await within(d.closePool(), d.poolMs ?? STOP_POOL_MS);
    d.exit(code);
  };
}
