// The price source. Without a key, callers use the free public filings.

export interface DailyPrice {
  date: string;
  close: number;
  adjClose: number;
  volume: number | null;
}

export interface MonthlyReturn {
  month: string;
  ret: number;
}

export interface PriceProvider {
  readonly name: string;
  configured(): boolean;
  dailyPrices(ticker: string, from: string, to: string): Promise<DailyPrice[]>;
  /**
   * One bar per month (the month's last trading day, adjusted close), for month-end returns without storing daily
   * prices.
   */
  monthlyPrices(ticker: string, from: string, to: string): Promise<DailyPrice[]>;
}

export class NotConfiguredError extends Error {
  constructor(vendor: string) {
    super(`${vendor} is not configured (no key)`);
    this.name = 'NotConfiguredError';
  }
}

/** Pure: month-end total returns from a daily adjusted-close series (sorted ascending by date). */
export function monthlyReturnsFromPrices(prices: DailyPrice[]): MonthlyReturn[] {
  const sorted = [...prices].filter((p) => p.adjClose > 0).sort((a, b) => a.date.localeCompare(b.date));
  // last adjusted close of each month
  const lastOfMonth = new Map<string, number>();
  for (const p of sorted) lastOfMonth.set(p.date.slice(0, 7), p.adjClose);
  const months = [...lastOfMonth.keys()].sort();
  const out: MonthlyReturn[] = [];
  for (let i = 1; i < months.length; i++) {
    const prev = lastOfMonth.get(months[i - 1]!)!;
    const cur = lastOfMonth.get(months[i]!)!;
    const [py, pm] = months[i - 1]!.split('-').map(Number);
    const [cy, cm] = months[i]!.split('-').map(Number);
    const consecutive = (cy === py && cm === pm! + 1) || (cy === py! + 1 && pm === 12 && cm === 1);
    if (!consecutive) continue;
    out.push({ month: `${months[i]}-01`, ret: Number((cur / prev - 1).toFixed(10)) });
  }
  return out;
}
