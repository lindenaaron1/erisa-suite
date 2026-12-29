// U.S. Treasury daily bill rates (coupon-equivalent yields). The 13-week bill is the risk-free rate for alpha and
// Sharpe. No key needed.
import { bulkInsert } from '../db/pool.js';
import { transientError } from './sec-client.js';
import { parseCsv, num, isoDate } from './tsv.js';
import { PROGRAM_ID, PROGRAM_VERSION } from '../config/names.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { intParam } from '../jobs/types.js';

const SOURCE = 'treasury-bills';

export function treasuryUrl(year: number): string {
  return `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_bill_rates&field_tdr_date_value=${year}&page&_format=csv`;
}

/** Pure: CSV text -> rows for tbill_rates. Exported for tests. */
export function parseTreasuryCsv(text: string): Array<Record<string, unknown>> {
  const rows = parseCsv(text);
  const out: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    const d = isoDate(r.Date);
    if (!d) continue;
    const pick = (weeks: string) => num(r[`${weeks} WEEKS COUPON EQUIVALENT`]);
    out.push({ rate_date: d, bill_4w: pick('4'), bill_8w: pick('8'), bill_13w: pick('13'), bill_26w: pick('26'), bill_52w: pick('52') });
  }
  return out;
}

const WAITS_MS = [2_000, 4_000, 8_000, 16_000];
const TIME_LIMIT_MS = 60_000;

/** One year's download; a connection that breaks off or gives no answer is tried again. */
export async function downloadYear(url: string, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => { setTimeout(r, ms); })): Promise<{ status: number; body: Buffer }> {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': `${PROGRAM_ID}/${PROGRAM_VERSION}` }, signal: AbortSignal.timeout(TIME_LIMIT_MS) });
      return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
    } catch (e) {
      if (i === WAITS_MS.length || !transientError(e)) throw e;
      await sleep(WAITS_MS[i]!);
    }
  }
}

/** Pure: the year has only just begun, so the Treasury may have no page and no rate for it yet. */
export const yearJustBegun = (year: number, now: Date): boolean => year === now.getUTCFullYear() && now.getUTCMonth() === 0 && now.getUTCDate() <= 10;

/** Pure: the error a run ends with when any year's download did not answer 200 or held no rate, or null when all did. */
export function treasuryFailure(failed: Array<{ year: number; status: number }>): string | null {
  if (!failed.length) return null;
  return `Treasury bill rates did not download for ${failed.map((f) => `${f.year} (${f.status === 200 ? 'no rates in the answer' : `HTTP ${f.status}`})`).join(', ')}. The years that did download were stored. Run the treasury job again before scoring.`;
}

export const treasuryJob: Job = {
  name: 'treasury',
  description: 'U.S. Treasury daily bill rates. Params: from=2019 to=<year>',
  async run(ctx: JobContext, params: JobParams) {
    const now = new Date();
    const thisYear = now.getUTCFullYear();
    const from = intParam(params, 'from', thisYear - 7);
    const to = intParam(params, 'to', thisYear);
    let total = 0;
    const failed: Array<{ year: number; status: number }> = [];
    for (let y = from; y <= to; y++) {
      const url = treasuryUrl(y);
      const res = await downloadYear(url);
      // the year before was asked for in the same run and gave its rates
      if (res.status === 404 && y > from && !failed.length && yearJustBegun(y, now)) { ctx.log(`treasury ${y}: no rates yet`); continue; }
      if (res.status !== 200) { ctx.log(`treasury ${y}: HTTP ${res.status}`); failed.push({ year: y, status: res.status }); continue; }
      const rows = parseTreasuryCsv(res.body.toString('utf8'));
      // an error page can come with the answer 200
      if (!rows.length && !yearJustBegun(y, now)) { ctx.log(`treasury ${y}: no rates in the answer`); failed.push({ year: y, status: 200 }); continue; }
      await ctx.raw.save(SOURCE, url, res.body);
      total += await bulkInsert(
        'tbill_rates',
        { rate_date: 'date', bill_4w: 'numeric', bill_8w: 'numeric', bill_13w: 'numeric', bill_26w: 'numeric', bill_52w: 'numeric' },
        rows,
        '(rate_date) DO UPDATE SET bill_4w = EXCLUDED.bill_4w, bill_8w = EXCLUDED.bill_8w, bill_13w = EXCLUDED.bill_13w, bill_26w = EXCLUDED.bill_26w, bill_52w = EXCLUDED.bill_52w',
        ctx.db,
      );
      ctx.log(`treasury ${y}: ${rows.length} days`);
    }
    const failure = treasuryFailure(failed);
    if (failure) throw new Error(failure);
    return { tbill_rates: total };
  },
};
