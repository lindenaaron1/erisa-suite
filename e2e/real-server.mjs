// Starts the program's real server with made-up rows, on databases of its own that it makes afresh:
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:5432/postgres node e2e/real-server.mjs [port]
// Nothing is fetched from the internet: the jobs that would do so are pretended. See real-world.mjs.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to a PostgreSQL 16 server on which databases may be made.');
process.env.PORT = process.argv[2] ?? process.env.PORT ?? '4692';
const root = path.resolve(import.meta.dirname, '..');
const outfile = path.join(root, 'test-results', 'real-server.mjs');
// the server's own files are TypeScript; packages stay where they are
await build({ absWorkingDir: root, entryPoints: ['e2e/real-world.mjs'], outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' });
const { start } = await import(pathToFileURL(outfile).href);
await start({ root, port: Number(process.env.PORT), database: process.env.TEST_DATABASE_URL });
