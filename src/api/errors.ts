// What a page is told when a request fails: the program's own words, or one fixed sentence when the reason is not the
// person's to fix. The details go to the log.
import type { FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { Refusal } from '../config/refusal.js';
import { NotConfiguredError } from '../vendors/types.js';

export const SERVER_FAILED = 'Something went wrong in the program. The details are in its log.';
export const TASK_FAILED = 'This did not finish because something went wrong in the program. The details are in its log.';

/** Pure: an error's words for the person with the status, or null when they are not meant for them. */
export function wordsOf(e: unknown): { status: number; message: string } | null {
  if (e instanceof Refusal) return { status: e.statusCode, message: e.message };
  if (e instanceof NotConfiguredError) return { status: 409, message: e.message };
  if (e instanceof ZodError) return { status: 400, message: e.issues.map((i) => i.message).join('; ') };
  const f = e as { code?: unknown; statusCode?: unknown; message?: unknown } | null;
  if (f?.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return { status: 413, message: 'This file is too large.' };
  if (typeof f?.code === 'string' && f.code.startsWith('FST_') && Number(f.statusCode) >= 400 && Number(f.statusCode) < 500) return { status: Number(f.statusCode), message: String(f.message) };
  return null;
}

export function registerErrorAnswer(app: FastifyInstance, log: (e: unknown, where: string) => void): void {
  app.setErrorHandler((error, req, reply) => {
    const known = wordsOf(error);
    if (known) return reply.code(known.status).send({ error: known.message });
    log(error, `${req.method} ${req.url.split('?')[0]}`);
    return reply.code(500).send({ error: SERVER_FAILED });
  });
}
