// Tiingo: daily prices of funds and ETFs with the person's own key. The key goes to api.tiingo.com and nowhere else.
import { BudgetReached } from './budget.js';
import { NotConfiguredError, type DailyPrice, type PriceProvider } from './types.js';

export const TIINGO_HOST = 'https://api.tiingo.com';

export class TiingoProvider implements PriceProvider {
  readonly name = 'tiingo';
  constructor(private readonly apiKey: string | null, private readonly budget: { take(symbol: string): Promise<void> } | null = null, private readonly fetchImpl: typeof fetch = fetch) {}

  configured(): boolean {
    return !!this.apiKey;
  }

  dailyPrices(ticker: string, from: string, to: string): Promise<DailyPrice[]> {
    return this.prices(ticker, from, to, 'daily');
  }

  monthlyPrices(ticker: string, from: string, to: string): Promise<DailyPrice[]> {
    return this.prices(ticker, from, to, 'monthly');
  }

  private async prices(ticker: string, from: string, to: string, freq: 'daily' | 'monthly'): Promise<DailyPrice[]> {
    if (!this.apiKey) throw new NotConfiguredError('Tiingo');
    await this.budget?.take(ticker);
    const url = `${TIINGO_HOST}/tiingo/daily/${encodeURIComponent(ticker.toLowerCase())}/prices?startDate=${from}&endDate=${to}&format=json&resampleFreq=${freq}`;
    // a redirect could lead to another address, so none is followed
    const res = await this.fetchImpl(url, { headers: { Authorization: `Token ${this.apiKey}`, 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) return [];
    // Tiingo counts more than this program does (another program may use the same key)
    if (res.status === 429) throw new BudgetReached('hour', new Date(Date.now() + 60 * 60_000));
    if (res.status === 401 || res.status === 403) throw new KeyRefused();
    if (!res.ok) throw new Error(`Tiingo ${ticker}: HTTP ${res.status}`);
    return parseTiingoPrices((await res.json()) as TiingoRow[]);
  }
}

export class KeyRefused extends Error {
  constructor() { super('Tiingo does not accept the key. Check it in Settings.'); this.name = 'KeyRefused'; }
}

interface TiingoRow { date: string; close: number; adjClose: number; volume?: number }

/** Pure: Tiingo's rows as DailyPrice. */
export function parseTiingoPrices(rows: TiingoRow[]): DailyPrice[] {
  return rows
    .filter((r) => r && typeof r.adjClose === 'number' && r.adjClose > 0)
    .map((r) => ({ date: String(r.date).slice(0, 10), close: Number(r.close), adjClose: Number(r.adjClose), volume: r.volume == null ? null : Number(r.volume) }));
}

export interface KeyTest { ok: boolean; result: 'works' | 'bad-key' | 'limit' | 'no-connection'; message: string }

/**
 * One small request that says whether a key works. It asks for the name of one well-known fund, because Tiingo's own
 * test address (/api/test) answers 200 to every key, also to a wrong one.
 */
export async function testTiingoKey(key: string, fetchImpl: typeof fetch = fetch): Promise<KeyTest> {
  let res: Response;
  try {
    res = await fetchImpl(`${TIINGO_HOST}/tiingo/daily/spy`, { headers: { Authorization: `Token ${key}`, 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  } catch {
    return { ok: false, result: 'no-connection', message: 'Tiingo did not answer. Check your internet connection and try again.' };
  }
  if (res.ok) {
    const fund = (await res.json().catch(() => null)) as { ticker?: unknown } | null;
    if (String(fund?.ticker).toUpperCase() === 'SPY') return { ok: true, result: 'works', message: 'The key works.' };
    return { ok: false, result: 'no-connection', message: 'Tiingo gave an answer this program does not know. Try again later.' };
  }
  if (res.status === 429) return { ok: false, result: 'limit', message: 'Tiingo knows the key, but its limit is reached for now. Try again in an hour.' };
  if (res.status === 401 || res.status === 403) return { ok: false, result: 'bad-key', message: 'Tiingo does not accept this key. Copy it again from your Tiingo account.' };
  return { ok: false, result: 'no-connection', message: `Tiingo answered with an error (${res.status}). Try again later.` };
}

/** Pure: the problem with what was typed as a key; null when it can be a key. */
export function keyProblem(key: unknown): string | null {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(key.trim())) return 'This does not look like a Tiingo key. It is a row of letters and digits from your Tiingo account.';
  return null;
}
