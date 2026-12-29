import { expect, it } from 'vitest';
import { packageFolder } from '../build/package-licences.ts';

it('a file of a package belongs to the package\'s folder, one of our own to none', () => {
  expect(packageFolder('C:\\x\\node_modules\\react\\index.js')).toBe('C:/x/node_modules/react');
  expect(packageFolder('/x/node_modules/a/node_modules/@b/c/lib/d.js?v=1')).toBe('/x/node_modules/a/node_modules/@b/c');
  expect(packageFolder('\0/x/node_modules/react/index.js?commonjs-module')).toBe('/x/node_modules/react');
  expect(packageFolder('/x/web/src/main.tsx')).toBeNull();
});
