// The database of the tests. TEST_DATABASE_URL names a PostgreSQL 16 server the tests may make databases on; without it
// a throw-away container is started when Docker is there. With neither, the tests that need a database are left out.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { closePool } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../db/migrations');

const withName = (url: string, name: string) => { const u = new URL(url); u.pathname = `/${name}`; return u.toString(); };

async function onServer(url: string, sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

async function container(): Promise<{ url: string; remove: () => void } | null> {
  const name = `erisa-test-${randomBytes(4).toString('hex')}`;
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  try { docker('run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=test', '-p', '127.0.0.1::5432', 'postgres:16'); } catch { return null; }
  const port = docker('port', name, '5432').split('\n')[0]!.split(':').pop()!;
  const url = `postgresql://postgres:test@127.0.0.1:${port}/postgres`;
  const remove = () => { try { docker('rm', '-f', name); } catch { /* gone already */ } };
  for (let i = 0; i < 60; i++) {
    try { await onServer(url, 'SELECT 1'); return { url, remove }; } catch { await new Promise((r) => { setTimeout(r, 1000); }); }
  }
  remove();
  return null;
}

/** Runs once, before all tests: one database with the program's tables, named in DATABASE_URL for every test file. */
export default async function setup(): Promise<() => Promise<void>> {
  const own = process.env.TEST_DATABASE_URL ? null : await container();
  const server = process.env.TEST_DATABASE_URL ?? own?.url;
  if (!server) {
    console.warn('No TEST_DATABASE_URL and no Docker: the tests that need a database are left out.');
    delete process.env.DATABASE_URL; delete process.env.TEST_DATABASE_SERVER;
    return async () => undefined;
  }
  const name = `erisa_test_${randomBytes(4).toString('hex')}`;
  await onServer(server, `CREATE DATABASE ${name}`);
  process.env.TEST_DATABASE_SERVER = server;
  process.env.DATABASE_URL = withName(server, name);
  await migrate(MIGRATIONS);
  await closePool();
  return async () => {
    if (own) own.remove();
    else await onServer(server, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  };
}

/** Whether there is a database to test on. */
export const hasDatabase = (): boolean => !!process.env.TEST_DATABASE_SERVER;

/** An empty database with the program's tables, for a test file that saves for good; the program's pool uses it. */
export async function ownDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const server = process.env.TEST_DATABASE_SERVER!;
  const name = `erisa_test_${randomBytes(6).toString('hex')}`;
  await onServer(server, `CREATE DATABASE ${name}`);
  await closePool();
  process.env.DATABASE_URL = withName(server, name);
  await migrate(MIGRATIONS);
  return { url: process.env.DATABASE_URL, drop: async () => { await closePool(); await onServer(server, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } };
}
