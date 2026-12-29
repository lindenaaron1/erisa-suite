// What the program says about itself to its window program. These tests need no database.
import { afterEach, expect, it, vi } from 'vitest';
import { buildApp, type AppDeps } from '../src/api/app.js';
import { PROGRAM_NAME } from '../src/config/names.js';
import { readEnv } from '../src/config/settings.js';

let app: Awaited<ReturnType<typeof buildApp>> | null = null;
afterEach(async () => { await app?.close(); app = null; });

const health = async (state: string, busyText: string | null, waiting = false, task: string | null = null) => {
  app = await buildApp({ db: {}, env: readEnv(), load: { view: async () => ({ state }), active: () => false, waiting: () => waiting }, runner: {}, tasks: { busy: () => task }, webFolder: 'no-pages', licencesFile: 'none.txt', log: vi.fn(), ready: async () => true, busyText: async () => busyText, scheduledWork: () => null } as unknown as AppDeps);
  return (await app.inject({ url: '/api/health', headers: { host: `127.0.0.1:${readEnv().port}` } })).json() as unknown;
};

it('says that the load stopped before its end', async () => {
  expect(await health('failed', null)).toMatchObject({ ok: true, busy: false, problem: `The load stopped before its end. Open ${PROGRAM_NAME} to go on with it.` });
});

it('names no problem when the load is done, or when other work still runs', async () => {
  expect(await health('done', null)).toMatchObject({ busy: false, problem: null });
  await app!.close();
  expect(await health('failed', 'Reading prices')).toMatchObject({ busy: true, busyText: 'Reading prices', waiting: false, problem: null });
});

it('says that it only waits, so that the computer may sleep until the next try', async () => {
  expect(await health('failed', 'Loading: waiting to go on', true)).toMatchObject({ busy: true, waiting: true, problem: null });
  await app!.close();
  // Work a person started meanwhile keeps it awake.
  expect(await health('failed', 'Working: Checking for alerts', true, 'Checking for alerts')).toMatchObject({ busy: true, waiting: false });
});
