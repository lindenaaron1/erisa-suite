// What every route module gets, and the small helpers they share.
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import type { Env } from '../config/settings.js';
import { localDate } from '../engine/business-days.js';
import type { JobContext } from '../jobs/types.js';
import type { JobRunner } from '../jobs/runner.js';
import type { FirstLoad } from '../load/first-load.js';
import type { PdfPrinter } from '../pdf/print.js';
import type { BackgroundTasks } from './tasks.js';

export interface RouteDeps {
  app: FastifyInstance;
  db: pg.Pool;
  env: Env;
  load: FirstLoad;
  runner: JobRunner;
  tasks: BackgroundTasks;
  printPdf: PdfPrinter;
  ctxOf: () => Promise<JobContext>;
  /** the scheduled work running now, in words */
  scheduledWork: () => string | null;
  /** how the Tiingo key test reaches the internet (a test gives its own) */
  fetch: typeof fetch;
}

/** The work running now apart from the first load, in words: the program's own, or what a page started. */
export const otherWork = (d: Pick<RouteDeps, 'tasks' | 'scheduledWork'>): string | null => d.scheduledWork() ?? d.tasks.busy();

type Words = Record<string, string>;
export const q = (req: { query: unknown }) => (req.query ?? {}) as Words;
export const p = (req: { params: unknown }) => req.params as Words;
export const b = <T>(req: { body: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as T;
export const today = () => localDate();

/** An id in an address; anything else finds nothing. */
export function idOf(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export function sendFile(reply: FastifyReply, type: string, fileName: string, buffer: Buffer): FastifyReply {
  return reply.type(type).header('Content-Disposition', `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]+/g, '-')}"`).send(buffer);
}
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
