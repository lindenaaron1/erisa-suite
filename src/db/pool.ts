// One connection pool per process. Everything that talks to PostgreSQL goes through here.
import pg from 'pg';
import { readEnv } from '../config/settings.js';
import { localTimeZone } from '../engine/business-days.js';

const { Pool } = pg;

// Return NUMERIC and BIGINT as JavaScript numbers. Values here are money and ratios well inside double precision; exact
// cents are not needed for ratios and the snapshot keeps the original text anyway.
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
// DATE as 'YYYY-MM-DD' strings, never local-time Date objects.
pg.types.setTypeParser(1082, (v) => v);

let pool: pg.Pool | null = null;

/** Pure: the settings every connection starts with: the database counts days in the same time zone as the program. */
export function sessionOptions(timeZone = localTimeZone()): string {
  return `-c TimeZone=${timeZone}`;
}

export function getPool(): pg.Pool {
  if (!pool) {
    const env = readEnv();
    pool = new Pool({ connectionString: env.databaseUrl, options: sessionOptions(), max: 8, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000, keepAlive: true, keepAliveInitialDelayMillis: 30_000 });
    guardPool(pool);
  }
  return pool;
}

export function guardPool(p: pg.Pool, log: (line: string) => void = (l) => console.error(l)): pg.Pool {
  p.on('error', (e) => log(`database: an idle connection was dropped (${e.message}); the pool opens a new one when needed`));
  p.on('connect', (client) => { client.on('error', (e) => log(`database: a connection in use was dropped (${e.message}); its query fails and the pool opens a new one`)); });
  return p;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export type Queryable = pg.Pool | pg.PoolClient;

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  db: Queryable = getPool(),
): Promise<T[]> {
  const res = await db.query<T>(text, params);
  return res.rows;
}

export async function one<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  db: Queryable = getPool(),
): Promise<T | null> {
  const rows = await query<T>(text, params, db);
  return rows[0] ?? null;
}

export async function atomically<T>(db: Queryable, fn: (db: Queryable) => Promise<T>, opts: { statementTimeout?: string } = {}): Promise<T> {
  const limit = "SELECT set_config('statement_timeout', $1, true)";
  if (typeof (db as pg.Pool).connect === 'function' && !(db instanceof pg.Client)) {
    const client = await (db as pg.Pool).connect();
    try {
      await client.query('BEGIN');
      if (opts.statementTimeout) await client.query(limit, [opts.statementTimeout]);
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
  const c = db as pg.PoolClient;
  const before = opts.statementTimeout ? ((await c.query<{ t: string }>("SELECT current_setting('statement_timeout') AS t")).rows?.[0]?.t ?? null) : null;
  await c.query('SAVEPOINT atomically');
  try {
    if (opts.statementTimeout) await c.query(limit, [opts.statementTimeout]);
    const out = await fn(c);
    await c.query('RELEASE SAVEPOINT atomically');
    if (before !== null) await c.query(limit, [before]);
    return out;
  } catch (e) {
    // the rollback to the savepoint also undoes the limit set inside it
    await c.query('ROLLBACK TO SAVEPOINT atomically').catch(() => undefined);
    await c.query('RELEASE SAVEPOINT atomically').catch(() => undefined);
    throw e;
  }
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Bulk insert using UNNEST so one statement carries thousands of rows. `columns` maps column name to the Postgres array
 * type. `conflict` is the text after ON CONFLICT (for example "(class_id, month, source) DO UPDATE SET ret =
 * EXCLUDED.ret").
 */
export async function bulkInsert(
  table: string,
  columns: Record<string, string>,
  rows: Array<Record<string, unknown>>,
  conflict: string,
  db: Queryable = getPool(),
  batchSize = 5000,
): Promise<number> {
  const names = Object.keys(columns);
  if (names.length === 0 || rows.length === 0) return 0;
  // Array-typed columns (for example text[]) cannot ride through UNNEST as arrays of arrays, so they travel as JSON text
  // and are rebuilt per row.
  const isArray = names.map((n) => columns[n]!.endsWith('[]'));
  const placeholders = names.map((n, idx) => (isArray[idx] ? `$${idx + 1}::text[]` : `$${idx + 1}::${columns[n]}[]`)).join(', ');
  const aliases = names.map((_, idx) => `c${idx}`).join(', ');
  const projection = names
    .map((n, idx) =>
      isArray[idx]
        ? `CASE WHEN c${idx} IS NULL THEN NULL ELSE ARRAY(SELECT jsonb_array_elements_text(c${idx}::jsonb))::${columns[n]} END`
        : `c${idx}`,
    )
    .join(', ');
  const sql = `INSERT INTO ${table} (${names.join(', ')}) SELECT ${projection} FROM UNNEST(${placeholders}) AS t(${aliases}) ON CONFLICT ${conflict}`;
  let inserted = 0;
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const arrays = names.map((n, idx) =>
      batch.map((r) => {
        const v = r[n];
        if (v === undefined || v === null) return null;
        return isArray[idx] ? JSON.stringify(v) : v;
      }),
    );
    const res = await db.query(sql, arrays);
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}
