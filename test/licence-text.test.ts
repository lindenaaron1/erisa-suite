import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { holderOf, licenceTextOf, type PackageFacts } from '../scripts/licence-text.mjs';

describe('the licence text of a package that goes with the program', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'erisa-suite-licence-'));
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
  const bare = path.join(dir, 'no-file');

  it('is the package\'s own file when it ships one', () => {
    writeFileSync(path.join(dir, 'LICENSE.md'), '\nThe words of the package itself.\n');
    expect(licenceTextOf(dir, { name: 'made-up', version: '1.0.0', license: 'MIT', author: 'Pat Example' })).toBe('The words of the package itself.');
  });

  it('is the standard text with the author as the holder when the package ships no file', () => {
    const mit = licenceTextOf(bare, { name: 'made-up', version: '1.0.0', license: 'MIT', author: 'Pat Example <pat@example.com> (https://example.com)' });
    expect(mit.startsWith('MIT License\n\nCopyright (c) Pat Example\n\nPermission is hereby granted, free of charge')).toBe(true);
    expect(mit).toContain('The above copyright notice and this permission notice shall be included');
    expect(mit).not.toContain('example.com');
    const isc = licenceTextOf(bare, { name: 'made-up', version: '1.0.0', license: { type: 'ISC' }, author: { name: 'Sam Example' } });
    expect(isc.startsWith('ISC License\n\nCopyright (c) Sam Example\n\nPermission to use, copy, modify, and/or distribute')).toBe(true);
    const apache = licenceTextOf(bare, { name: 'made-up', version: '1.0.0', license: 'Apache-2.0', author: 'The Example Authors' });
    expect(apache.startsWith('Copyright The Example Authors\n\n')).toBe(true);
    expect(apache).toContain('Apache License');
    expect(apache).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
    expect(apache).toContain('END OF TERMS AND CONDITIONS');
  });

  it('is the text in the README, with its own copyright line, when the package ships no file', () => {
    const readme = path.join(dir, 'readme-only');
    mkdirSync(readme);
    writeFileSync(path.join(readme, 'README.md'), '# made-up\r\n\r\n## License\r\n\r\nCopyright (c) 2013 Pat Example &lt;pat@example.com&gt;\r\n\r\nPermission is hereby granted, free of charge\r\n\r\nTHE SOFTWARE IS PROVIDED "AS IS"\r\n\r\n## Thanks\r\n\r\nTo everybody.\r\n');
    const pkg = { name: 'made-up', version: '1.0.0', license: 'MIT', author: 'Pat Example' };
    expect(licenceTextOf(readme, pkg)).toBe('Copyright (c) 2013 Pat Example <pat@example.com>\n\nPermission is hereby granted, free of charge\n\nTHE SOFTWARE IS PROVIDED "AS IS"');
    // A README that only names the licence is no text.
    writeFileSync(path.join(readme, 'README.md'), '# made-up\n\n## License\n\nMIT, Copyright (c) 2013 Pat Example\n');
    expect(licenceTextOf(readme, pkg).startsWith('MIT License\n\nCopyright (c) Pat Example\n')).toBe(true);
  });

  it('holds the owner of the code a package was forked from, and the notices that stand only in its code', () => {
    const saxes = licenceTextOf(bare, { name: 'saxes', version: '5.0.1', license: 'ISC', author: 'Louis-Dominique Dubeau' });
    expect(saxes).toContain('Copyright (c) Isaac Z. Schlueter and Contributors');
    const of = (name: string) => {
      const at = path.join(import.meta.dirname, '..', 'node_modules', name);
      return licenceTextOf(at, JSON.parse(readFileSync(path.join(at, 'package.json'), 'utf8')) as PackageFacts);
    };
    expect(of('pako')).toMatch(/Copyright \(C\) 2014-2017 by Vitaly Puzrin[\s\S]*\(C\) 1995-2013 Jean-loup Gailly and Mark Adler\n[\s\S]*may not be removed or altered from any source distribution\.$/);
    expect(of('@fastify/deepmerge')).toMatch(/The Fastify team[\s\S]*Copyright \(c\) 2012 - 2022 James Halliday, Josh Duff, and other contributors of deepmerge$/);
    expect(of('pg-types')).toContain('Copyright (c) 2014 Brian M. Carlson');
    expect(of('pgpass')).toContain('Copyright (c) 2013-2016 Hannes Hörl');
  });

  it('stops the build when such a notice is no longer where it was', () => {
    const moved = path.join(dir, 'moved');
    mkdirSync(moved);
    writeFileSync(path.join(moved, 'LICENSE'), 'MIT');
    writeFileSync(path.join(moved, 'index.js'), "'use strict'\n\nmodule.exports = {}\n");
    expect(() => licenceTextOf(moved, { name: '@fastify/deepmerge', version: '9.0.0', license: 'MIT' })).toThrow(/No notice found/);
  });

  it('names the package when no author is given', () => {
    expect(holderOf({ name: 'made-up', version: '1.0.0' })).toBe('the authors of made-up');
  });

  it('stops the build for a package with no file and a licence without a standard text', () => {
    expect(() => licenceTextOf(bare, { name: 'made-up', version: '1.0.0', license: 'Some-Other-1.0' })).toThrow(/made-up 1\.0\.0 ships no licence file/);
    expect(() => licenceTextOf(bare, { name: 'made-up', version: '1.0.0' })).toThrow(/ships no licence file/);
  });
});
