// A stand-in for the program's server that needs no database, for work on the pages and for their tests:
//   node e2e/made-up-server.mjs [port]
// What it answers is in made-up-answers.mjs. real-server.mjs starts the program itself with the same funds.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const outfile = path.join(root, 'test-results', 'made-up-server.mjs');
// the tests, words and limits come from the program's own files, which are TypeScript; packages stay where they are
await build({ absWorkingDir: root, entryPoints: ['e2e/made-up-answers.mjs'], outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' });
const { start } = await import(pathToFileURL(outfile).href);
start({ root, port: Number(process.argv[2] ?? process.env.PORT ?? 4610) });
