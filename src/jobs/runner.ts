// Starts jobs as child processes, so a heavy one never slows the pages and gives its memory back when it ends.
import { spawn, type ChildProcess } from 'node:child_process';
import type { ChildMessage, JobResult } from './child.js';

export type { JobResult } from './child.js';
export interface JobProgress { done: number; total: number | null; unit: string }
export interface RunOptions { onProgress?: (p: JobProgress) => void; /** the SEC makes the job wait until then */ onWait?: (until: Date) => void; signal?: AbortSignal }
export interface JobRunner {
  run(name: string, params: Record<string, string>, opts?: RunOptions): Promise<JobResult>;
  /** the jobs running now */
  running(): string[];
  /** asks every job to stop and waits until they have */
  stopAll(): Promise<void>;
}

/** The memory limit of a job's heap. The largest job (holdings of one quarter) stays well below it. */
export const JOB_HEAP_MB = 1536;
/** A job that does not end this long after it was asked to is ended. */
export const KILL_AFTER_MS = 45_000;

/** Pure: the Node options of a job's process: the server's own, with the job's memory limit. */
export function childExecArgv(own: readonly string[], heapMb = JOB_HEAP_MB): string[] {
  return [...own.filter((a) => !a.startsWith('--max-old-space-size') && !a.startsWith('--inspect')), `--max-old-space-size=${heapMb}`];
}

/** How many of the last lines a job wrote are kept to say why it ended without a result. */
export const LAST_LINES_KEPT = 60;

/**
 * Pure: why a job ended without a result, from the last lines it wrote. The program's own error line when there is
 * one, else the line that names the error (Node writes its stack and its own version after it), else the last thing
 * written as an error.
 */
export function reasonFrom(lines: ReadonlyArray<{ text: string; error: boolean }>): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i]!.text.trim();
    if (!t.startsWith('{')) continue;
    try {
      const o = JSON.parse(t) as { event?: unknown; message?: unknown };
      if (o.event === 'error' && typeof o.message === 'string' && o.message) return o.message;
    } catch { /* not a line of the program's log */ }
  }
  const errors = lines.filter((l) => l.error).map((l) => l.text.trim()).filter((t) => t && !/^Node\.js v\d/.test(t));
  const named = errors.findLast((t) => /^(\w*error|fatal error)\b[^:]*: \S/i.test(t));
  return named ?? errors.at(-1) ?? null;
}

export class ProcessJobRunner implements JobRunner {
  private readonly children = new Map<ChildProcess, { name: string; ended: Promise<unknown> }>();
  constructor(private readonly entry: string, private readonly log: (job: string, text: string) => void) {}

  running(): string[] { return [...this.children.values()].map((c) => c.name); }

  run(name: string, params: Record<string, string>, opts: RunOptions = {}): Promise<JobResult> {
    if (opts.signal?.aborted) return Promise.resolve({ status: 'stopped', message: null, counts: null, resumeAt: null, runId: null, peakMb: null });
    const child = spawn(process.execPath, [...childExecArgv(process.execArgv), this.entry, 'job', name, ...Object.entries(params).map(([k, v]) => `${k}=${v}`)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: process.env, windowsHide: true });
    let result: JobResult | null = null;
    const last: Array<{ text: string; error: boolean }> = [];
    const lines = (stream: NodeJS.ReadableStream, error: boolean) => {
      let rest = '';
      const line = (l: string) => {
        if (!l.trim()) return;
        last.push({ text: l.trimEnd(), error });
        if (last.length > LAST_LINES_KEPT) last.shift();
        this.log(name, l.trimEnd());
      };
      stream.setEncoding('utf8');
      stream.on('data', (d: string) => { const parts = (rest + d).split('\n'); rest = parts.pop() ?? ''; for (const l of parts) line(l); });
      stream.on('end', () => line(rest));
    };
    lines(child.stdout!, false);
    lines(child.stderr!, true);
    child.on('message', (m) => {
      const msg = m as ChildMessage;
      if (msg.type === 'log') this.log(name, msg.text);
      else if (msg.type === 'progress') opts.onProgress?.({ done: msg.done, total: msg.total, unit: msg.unit });
      else if (msg.type === 'wait') opts.onWait?.(new Date(msg.until));
      else if (msg.type === 'result' && !result) { const { type: _t, ...r } = msg; result = r; }
    });
    let kill: NodeJS.Timeout | undefined;
    const stop = () => {
      if (child.connected) child.send({ type: 'stop' }, () => undefined);
      kill = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
    };
    opts.signal?.addEventListener('abort', stop, { once: true });
    const ended = new Promise<JobResult>((resolve) => {
      const done = (code: number | null, error?: Error) => {
        clearTimeout(kill);
        opts.signal?.removeEventListener('abort', stop);
        this.children.delete(child);
        resolve(result ?? { status: opts.signal?.aborted ? 'stopped' : 'failed', message: error?.message ?? reasonFrom(last) ?? `The job ended without a result (code ${code}).`, counts: null, resumeAt: null, runId: null, peakMb: null });
      };
      child.once('error', (e) => done(null, e));
      child.once('close', (code) => done(code));
    });
    this.children.set(child, { name, ended });
    return ended;
  }

  async stopAll(): Promise<void> {
    const all = [...this.children];
    for (const [child] of all) if (child.connected) child.send({ type: 'stop' }, () => undefined);
    const kill = setTimeout(() => { for (const [child] of all) child.kill('SIGKILL'); }, KILL_AFTER_MS);
    await Promise.all(all.map(([, c]) => c.ended));
    clearTimeout(kill);
  }
}
