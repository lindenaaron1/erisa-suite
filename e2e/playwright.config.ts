import { defineConfig } from '@playwright/test';

// Every test runs twice: against the made-up server, and against the program's real server with made-up rows in its
// database. The second needs a PostgreSQL 16 server: TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:5432/postgres
const MADE_UP = 4691;
const REAL = 4692;
const database = process.env.TEST_DATABASE_URL;
const at = (port: number) => ({ baseURL: `http://127.0.0.1:${port}` });

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results/pages',
  timeout: 45_000,
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  reporter: [['list']],
  use: { channel: process.env.CI ? undefined : 'chrome', viewport: { width: 1280, height: 800 }, acceptDownloads: true },
  // the real server has one database, and each test starts it over, so its tests run one after the other
  projects: [
    { name: 'made-up', use: at(MADE_UP) },
    ...(database ? [{ name: 'real', use: at(REAL), workers: 1, timeout: 90_000 }] : []),
  ],
  webServer: [
    { command: `node made-up-server.mjs ${MADE_UP}`, url: `http://127.0.0.1:${MADE_UP}/api/health`, reuseExistingServer: process.env.KEEP_SERVERS === '1' },
    ...(database ? [{ command: `node real-server.mjs ${REAL}`, url: `http://127.0.0.1:${REAL}/api/health`, reuseExistingServer: process.env.KEEP_SERVERS === '1', timeout: 300_000 }] : []),
  ],
});
