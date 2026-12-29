import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KNOWN_JOB_PARAMS, paramProblems } from '../src/jobs/known-params.js';
import { LOAD_STEPS } from '../src/load/steps.js';
import { BUNDLES } from '../src/scheduler/bundles.js';

const SRC = path.resolve(import.meta.dirname, '../src');

describe('the words given to a job', () => {
  it('a misspelt name is refused, with the name that was meant', () => {
    expect(paramProblems(['months=12', 'quaters=2026q3'])).toBe('Refused, nothing was run: "quaters" is not a job parameter (did you mean quarters?).');
    expect(paramProblems(['--lates=3'])).toMatch(/"lates" is not a job parameter \(did you mean latest\?\)/);
    expect(paramProblems(['somethingElseEntirely=1'])).toBe('Refused, nothing was run: "somethingElseEntirely" is not a job parameter.');
  });

  it('a word without "=" is refused, with how to write it; every problem of a line is named', () => {
    expect(paramProblems(['force'])).toBe('Refused, nothing was run: "force" has no "=" (write force=true, or name=value).');
    expect(paramProblems(['force', 'moths=3'])).toMatch(/"force" has no "=".*; "moths" is not a job parameter \(did you mean months\?\)\.$/);
  });

  it('right names pass, with or without dashes; the value is the job\'s to check; empty words are passed over', () => {
    expect(paramProblems([])).toBeNull();
    expect(paramProblems(['peers=lsit'])).toBeNull();
    expect(paramProblems(['force=true', '--latest=13', '-quarters=2026q2', '', '  ', 'tickers=AAA BBB'])).toBeNull();
    expect(paramProblems(['--force'])).toBeNull();
  });

  it('the list holds every parameter the code reads and every one the first load and the schedule pass', () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.ts')) files.push(p); } };
    walk(SRC);
    const names = new Set<string>();
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      // "params.name", but not the file name "known-params.js"
      for (const m of text.matchAll(/(?<![\w./-])params\.([a-zA-Z_][a-zA-Z0-9_]*)/g)) names.add(m[1]!);
      for (const m of text.matchAll(/\b(?:flag|intParam|listParam)\(params, '([a-zA-Z0-9_]+)'/g)) names.add(m[1]!);
    }
    // two files call a list of SQL values "params" too
    for (const ofAList of ['push', 'length']) names.delete(ofAList);
    expect(names.size).toBeGreaterThan(25);
    expect([...names].filter((n) => !KNOWN_JOB_PARAMS.has(n))).toEqual([]);
    const passed = new Set([...LOAD_STEPS.flatMap((s) => Object.keys(s.params ?? {})), ...BUNDLES.flatMap((b) => b.steps.flatMap((s) => Object.keys(s.params ?? {})))]);
    expect(passed.size).toBeGreaterThan(5);
    expect([...passed].filter((n) => !KNOWN_JOB_PARAMS.has(n))).toEqual([]);
  });
});
