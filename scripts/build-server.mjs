// Builds the server into dist/server: one file that needs no node_modules, with the files it reads at run time beside it.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { licenceNameOf, licenceTextOf } from './licence-text.mjs';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist', 'server');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/main.ts'],
  outfile: path.join(out, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minifySyntax: true,
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
  // the database package can use a native helper; the program goes without it
  external: ['pg-native'],
  // reading Excel files is not needed, and its ZIP reader asks for a package that is not there
  alias: { unzipper: path.join(root, 'scripts', 'left-out.mjs') },
  // some packages are written for "require"
  banner: { js: "import { createRequire as createRequireOfNode } from 'node:module'; const require = createRequireOfNode(import.meta.url);" },
});

cpSync(path.join(root, 'db', 'migrations'), path.join(out, 'migrations'), { recursive: true });

// The licence of every package whose code is in the file.
const folders = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const at = input.replaceAll('\\', '/');
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(at);
  if (m) folders.add(m[1]);
}
// puppeteer-core brings copies of other packages along as single files. Their licence is the first comment of each file.
const copies = [...new Set(Object.keys(result.metafile.inputs).map((input) => input.replaceAll('\\', '/')).filter((input) => /\/third_party\/[^/]+\//.test(input) && !/\.json$/.test(input)))].sort().map((input) => {
  const name = /\/third_party\/([^/]+)\//.exec(input)[1];
  const comment = /^\s*(?:#![^\n]*\n)?\s*\/\*\*?([\s\S]*?)\*\//.exec(readFileSync(path.join(root, input), 'utf8'))?.[1];
  if (!comment || !/copyright|licen[cs]e/i.test(comment)) throw new Error(`No licence found at the start of ${input}.`);
  return `${name} (a copy inside ${/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input)[1]})\n\n${comment.replace(/^ \* ?/gm, '').trim()}\n`;
});
const parts = [...folders].sort().map((folder) => {
  const dir = path.join(root, folder);
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return `${pkg.name} ${pkg.version} (${licenceNameOf(pkg)})\n\n${licenceTextOf(dir, pkg)}\n`;
}).concat(copies);
writeFileSync(path.join(out, 'licences.txt'), `The server of this program contains these packages.\n\n${parts.join(`\n${'-'.repeat(80)}\n\n`)}`);

const bytes = Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0);
console.log(`dist/server/server.mjs: ${(bytes / 1024 / 1024).toFixed(1)} MB, ${folders.size} packages`);
