import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { packageLicences } from './build/package-licences.ts';
import { scopeCss } from './build/scope-css.ts';
import { licences } from './src/ui/build/licences.ts';

const SERVER = process.env.ERISA_SERVER ?? 'http://127.0.0.1:4610';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), licences(), packageLicences()],
  css: { postcss: { plugins: [scopeCss([{ fileEndsWith: 'src/ui/styles/index.css', wrapper: '.sf-area' }])] } },
  build: { outDir: path.resolve(import.meta.dirname, '../dist/web'), emptyOutDir: true, target: 'es2022', sourcemap: false, assetsDir: 'assets', chunkSizeWarningLimit: 1500 },
  server: { port: 5173, proxy: { '/api': SERVER } },
});
