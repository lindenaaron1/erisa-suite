import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { differences, readAll, readRefusals, sizes } from './answers.mjs';

// The pages' types and the made-up server are held against what the real server answers.
const ROOT = path.resolve(import.meta.dirname, '..');
type Answer = readonly [type: string, name: string, answer: unknown];

/** Lets the type check decide whether answers have the types that the pages count on. */
function typeFaults(name: string, answers: readonly Answer[]): string {
  const file = path.join(ROOT, 'test-results', `answers-${name}.ts`);
  mkdirSync(path.dirname(file), { recursive: true });
  // "readonly" and the single values of a union only fit when the answer is a constant
  const typeOf = (t: string): string => t.replace(/\b[A-Z]\w+\b/g, (w) => (/^(Array|Pick|NonNullable)$/.test(w) ? w : `T.${w}`)).replace(/^Array</, 'ReadonlyArray<').replace(/^(.*)\[\]$/, 'ReadonlyArray<$1>');
  writeFileSync(file, `import type * as T from '../web/src/lib/types';\n${answers.map(([type, at, a], i) => (type === 'any' ? '' : `// ${at}\nconst a${i} = ${JSON.stringify(a)}${a === null ? '' : ' as const'};\nexport const c${i}: ${typeOf(type)} = a${i};\n`)).join('')}`);
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '--ignoreConfig', '--strict', '--skipLibCheck', '--module', 'esnext', '--moduleResolution', 'bundler', '--target', 'es2022', file], { cwd: ROOT, stdio: 'pipe' });
    return '';
  } catch (e) { return String((e as { stdout?: Buffer }).stdout ?? e); }
}

test('every answer has the type that the pages count on', async ({ baseURL }, info) => {
  test.setTimeout(180_000);
  const answers = await readAll(baseURL!);
  expect(answers.length).toBeGreaterThan(60);
  expect(typeFaults(info.project.name, answers)).toBe('');
});

test.describe('the made-up server answers as the real one', () => {
  test.beforeEach(({}, info) => { test.skip(info.project.name !== 'real', 'Needs the real server.'); test.setTimeout(180_000); });
  const madeUp = (): string => process.env.MADE_UP_SERVER ?? 'http://127.0.0.1:4691';

  test('with the same fields, kinds of value and sizes of figures', async ({ baseURL }) => {
    const [real, made] = [await readAll(baseURL!), await readAll(madeUp())];
    expect(made.map((a) => a[1])).toEqual(real.map((a) => a[1]));
    const faults: string[] = [];
    for (const [i, [, name, answer]] of real.entries()) {
      for (const d of differences(answer, made[i]![2])) faults.push(`${name}: ${d}`);
      const other = sizes(made[i]![2]);
      for (const [at, n] of sizes(answer)) { const m = other.get(at); if (n && m && (m / n > 25 || n / m > 25)) faults.push(`${name}: ${at} is about ${m}, but really about ${n}`); }
    }
    expect(faults).toEqual([]);
  });

  test('with the same refusals, word for word', async ({ baseURL }) => {
    const real = await readRefusals(baseURL!);
    expect(real.length).toBeGreaterThan(40);
    expect(await readRefusals(madeUp())).toEqual(real);
  });
});
