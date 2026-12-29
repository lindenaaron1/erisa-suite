import { readEnv } from '../config/settings.js';
import { loadSettings } from '../config/settings-store.js';
import { getPool } from '../db/pool.js';
import { RawStore } from '../ingest/raw-store.js';
import { SecClient } from '../ingest/sec-client.js';
import { contactOf, tiingoPlanOf } from '../setup/store.js';
import { priceProvider } from '../vendors/index.js';
import type { JobContext } from './types.js';

/** What a job works with: the settings, the database, and the two sources with their limits. */
export async function createContext(log: (m: string) => void = (m) => console.log(`${new Date().toISOString()} ${m}`), onWait?: (until: Date) => void): Promise<JobContext> {
  const env = readEnv();
  const db = getPool();
  const settings = await loadSettings(db);
  const tiingoPlan = await tiingoPlanOf(db);
  return {
    env, settings, db, log, tiingoPlan,
    sec: new SecClient({ contact: await contactOf(db), maxRps: Math.min(env.secMaxRps, settings.data.secMaxRps), log, onWait, testAddress: env.secTestAddress ?? null }),
    raw: new RawStore(db),
    prices: priceProvider(db, env.dataFolder, tiingoPlan, log),
  };
}
