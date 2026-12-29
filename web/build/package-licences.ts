import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { LICENCES_FILE } from '../src/ui/build/licences.ts';
import { licenceNameOf, licenceTextOf } from '../../scripts/licence-text.mjs';

/** The folder of the package a file belongs to; null for a file of our own. */
export const packageFolder = (file: string): string | null => /^\0?(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file.replaceAll('\\', '/'))?.[1] ?? null;

/** The licences of every package whose code is in the pages go behind those of the design files. Stands after `licences()`. */
export function packageLicences(): Plugin {
  return {
    name: 'package-licences',
    apply: 'build',
    writeBundle({ dir }, bundle) {
      const files = Object.values(bundle).flatMap((part) => (part.type === 'chunk' ? Object.keys(part.modules) : []));
      const folders = [...new Set(files.map(packageFolder).filter((folder) => folder !== null))].sort();
      const texts = folders.map((folder) => {
        const pkg = JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')) as { name: string; version: string };
        return `${pkg.name} ${pkg.version} (${licenceNameOf(pkg)})\n\n${licenceTextOf(folder, pkg)}\n`;
      });
      appendFileSync(path.join(dir!, LICENCES_FILE), `\n${'-'.repeat(80)}\n\nThe pages also contain these packages.\n\n${texts.join(`\n${'-'.repeat(80)}\n\n`)}`);
    },
  };
}
