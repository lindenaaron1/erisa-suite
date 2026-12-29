import path from 'node:path';
import { defineConfig } from '@playwright/test';

// Opens the development gallery of the screen parts (src/ui/gallery). No data.
const PORT = 5287;

export default defineConfig({
  testDir: './e2e/ui',
  outputDir: path.resolve(import.meta.dirname, '../node_modules/.cache/playwright-ui'),
  fullyParallel: true,
  workers: 3,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, channel: process.env.CI ? undefined : 'chrome', viewport: { width: 1440, height: 900 }, trace: 'off' },
  webServer: { command: 'npx vite -c src/ui/gallery/vite.config.ts', cwd: import.meta.dirname, url: `http://localhost:${PORT}/src/ui/gallery/index.html`, reuseExistingServer: false, timeout: 60_000 },
});
