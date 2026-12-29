import type { Queryable } from '../db/pool.js';
import { readTiingoKey } from '../setup/secrets.js';
import { RequestBudget, TIINGO_LIMITS, type TiingoPlan } from './budget.js';
import { TiingoProvider } from './tiingo.js';
import type { PriceProvider } from './types.js';

/** The price source with the stored key, inside the limits of the person's plan. */
export function priceProvider(db: Queryable, dataFolder: string, plan: TiingoPlan, log?: (m: string) => void): PriceProvider {
  return new TiingoProvider(readTiingoKey(dataFolder), new RequestBudget(db, 'tiingo', TIINGO_LIMITS[plan], { log }));
}
