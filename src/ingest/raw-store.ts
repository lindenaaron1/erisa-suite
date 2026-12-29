// What was downloaded, when and with which fingerprint, so a file that has not changed is not read twice. The files are
// read as they arrive and no copy stays on the disk.
import { createHash } from 'node:crypto';
import type { Queryable } from '../db/pool.js';
import { getPool, one, query } from '../db/pool.js';
import { partialOf, resumeAtOf } from '../jobs/types.js';

export interface RawRecord {
  id: number;
  source: string;
  url: string;
  sha256: string;
  bytes: number;
  downloaded_at: string;
  etag: string | null;
  last_modified: string | null;
}

export function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export class RawStore {
  constructor(private readonly db: Queryable = getPool()) {}

  /** The latest record for a URL, if any. */
  async latest(source: string, url: string): Promise<RawRecord | null> {
    return one<RawRecord>('SELECT * FROM raw_downloads WHERE source = $1 AND url = $2 ORDER BY downloaded_at DESC, id DESC LIMIT 1', [source, url], this.db);
  }

  /** The latest record when it carries the same ETag or Last-Modified as the file has now. */
  async isCurrent(source: string, url: string, etag: string | null, lastModified: string | null): Promise<RawRecord | null> {
    const rec = await this.latest(source, url);
    if (!rec) return null;
    const sameEtag = etag && rec.etag && etag === rec.etag;
    const sameLm = lastModified && rec.last_modified && lastModified === rec.last_modified;
    return sameEtag || sameLm ? rec : null;
  }

  /** Records one download (or one finished load) of `url`. */
  async save(source: string, url: string, buf: Buffer, opts: { etag?: string | null; lastModified?: string | null; httpStatus?: number } = {}): Promise<{ record: RawRecord; isNew: boolean }> {
    return this.record(source, url, { sha256: sha256(buf), bytes: buf.length, ...opts });
  }

  /** The same for a file that was streamed: its fingerprint and size are already known. */
  async record(source: string, url: string, r: { sha256: string; bytes: number; etag?: string | null; lastModified?: string | null; httpStatus?: number }): Promise<{ record: RawRecord; isNew: boolean }> {
    const rows = await query<RawRecord & { is_new: boolean }>(
      `INSERT INTO raw_downloads (source, url, sha256, bytes, etag, last_modified, http_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (source, url, sha256) DO UPDATE SET etag = EXCLUDED.etag, last_modified = EXCLUDED.last_modified, downloaded_at = now()
       RETURNING *, (xmax = 0) AS is_new`,
      [source, url, r.sha256, r.bytes, r.etag ?? null, r.lastModified ?? null, r.httpStatus ?? 200],
      this.db,
    );
    const { is_new: isNew, ...record } = rows[0]!;
    return { record, isNew };
  }
}

export async function finishJobRun(run: { finish: (status: 'ok' | 'partial' | 'failed' | 'stopped', rowCounts?: Record<string, number>, message?: string, resumeAt?: Date | null) => Promise<void> }, counts: Record<string, number>): Promise<string | null> {
  const partial = partialOf(counts);
  await run.finish(partial ? 'partial' : 'ok', counts, partial ?? undefined, resumeAtOf(counts));
  return partial;
}

/** Records one job run in ingest_runs and returns a finisher. */
export async function startRun(job: string, params: unknown = null, db: Queryable = getPool()): Promise<{
  id: number;
  /** 'partial': the job did its work, but part of it could not be done; the message says which */
  finish: (status: 'ok' | 'partial' | 'failed' | 'stopped', rowCounts?: Record<string, number>, message?: string, resumeAt?: Date | null) => Promise<void>;
}> {
  const row = await one<{ id: number }>(
    'INSERT INTO ingest_runs (job, params) VALUES ($1, $2) RETURNING id',
    [job, params === null ? null : JSON.stringify(params)],
    db,
  );
  const id = row!.id;
  return {
    id,
    finish: async (status, rowCounts, message, resumeAt) => {
      await query(
        'UPDATE ingest_runs SET finished_at = now(), status = $2, row_counts = $3, message = $4, resume_at = $5 WHERE id = $1',
        [id, status, rowCounts ? JSON.stringify(rowCounts) : null, message ?? null, resumeAt ?? null],
        db,
      );
    },
  };
}
