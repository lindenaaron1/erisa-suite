// The licence text of a package for the list that goes with the program. A package that ships no licence file gets the text
// kept in "licence-texts" or in its README; else the standard text of the licence it names, with its author as the holder, because MIT, ISC and Apache-2.0 ask for the
// text and the copyright line to go along.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const ISC = `Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`;

const read = (...file) => readFileSync(path.join(...file), 'utf8').replace(/\r\n/g, '\n').trim();
const TEXTS = path.join(import.meta.dirname, 'licence-texts');
const apache = () => read(TEXTS, 'Apache-2.0.txt');

/** The licences that packages keep only in their source code, word for word. They ship no licence file. */
const KEPT = { saxes: 'saxes.txt' };

/** Notices of others that stand only in the code of a package: the first comment of this file. */
const INSIDE = { pako: 'lib/zlib/deflate.js', '@fastify/deepmerge': 'index.js' };
function noticeInside(dir, pkg) {
  const comment = /^(?:'use strict';?\s*)?((?:\/\/.*\n)+)/.exec(`${read(dir, INSIDE[pkg.name])}\n`)?.[1] ?? '';
  if (!/\(c\) \d{4}/i.test(comment)) throw new Error(`No notice found at the start of ${INSIDE[pkg.name]} of ${pkg.name} ${pkg.version}. Look at INSIDE in scripts/licence-text.mjs.`);
  return comment.replace(/^\/\/ ?/gm, '').trim();
}

/** The licence in the README of a package, when it stands there with its copyright line and its whole text. */
function licenceInReadme(dir) {
  const file = existsSync(dir) ? readdirSync(dir).find((f) => /^readme/i.test(f)) : undefined;
  const part = file && /^#+ *licen[cs]e.*\n([\s\S]*?)(?=^#+ |(?![\s\S]))/im.exec(read(dir, file))?.[1];
  if (!part || !/copyright \(c\)/i.test(part) || !/permission (is hereby granted|to use, copy)/i.test(part) || !/as is/i.test(part)) return null;
  return part.replaceAll('&lt;', '<').replaceAll('&gt;', '>').trim();
}

/** The standard texts, by the name a package gives its licence. */
const STANDARD = {
  MIT: (holder) => `MIT License\n\nCopyright (c) ${holder}\n\n${MIT}`,
  ISC: (holder) => `ISC License\n\nCopyright (c) ${holder}\n\n${ISC}`,
  'Apache-2.0': (holder) => `Copyright ${holder}\n\n${apache()}`,
};

/** The licence a package names. */
export function licenceNameOf(pkg) {
  return typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'see its text';
}

/** The author of a package by name, without address. */
export function holderOf(pkg) {
  const name = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
  return String(name ?? '').replace(/\s*[<(].*$/, '').trim() || `the authors of ${pkg.name}`;
}

/** The licence of the package in `dir`, with the notices that stand only in its code. */
export function licenceTextOf(dir, pkg) {
  return INSIDE[pkg.name] ? `${ownLicence(dir, pkg)}\n\n${noticeInside(dir, pkg)}` : ownLicence(dir, pkg);
}

/** Its own file, the text kept here, the one in its README, else the standard text. A package with none of them stops the build. */
function ownLicence(dir, pkg) {
  const file = existsSync(dir) ? readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f)) : undefined;
  if (file) return readFileSync(path.join(dir, file), 'utf8').trim();
  if (KEPT[pkg.name]) return read(TEXTS, KEPT[pkg.name]);
  const inReadme = licenceInReadme(dir);
  if (inReadme) return inReadme;
  const standard = STANDARD[licenceNameOf(pkg)];
  if (!standard) throw new Error(`${pkg.name} ${pkg.version} ships no licence file and names a licence without a standard text here (${licenceNameOf(pkg)}). Add its text to scripts/licence-text.mjs.`);
  return standard(holderOf(pkg));
}
