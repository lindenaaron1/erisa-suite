// EDGAR daily filing index (form.YYYYMMDD.idx). Feeds the daily alerts: which of the plan's funds filed a 497, 485BPOS or N-CSR
// today.
import { bulkInsert } from '../db/pool.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';

const SOURCE = 'sec-daily-index';
const EXTRA_FORMS = ['485APOS', 'N-CSRS', 'N-1A', 'NPORT-P', 'N-CEN', '497J', '497AD'];

export function dailyIndexUrl(iso: string): string {
  const y = iso.slice(0, 4);
  const q = Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1;
  return `https://www.sec.gov/Archives/edgar/daily-index/${y}/QTR${q}/form.${iso.replace(/-/g, '')}.idx`;
}

export interface IndexRow { form_type: string; company_name: string; cik: string; filed: string; file_name: string; accession: string }

/** Pure: parse a form.idx file. Exported for tests. */
export function parseFormIndex(text: string): IndexRow[] {
  const lines = text.split(/\r?\n/);
  let start = lines.findIndex((l) => /^-{10,}/.test(l));
  if (start < 0) start = lines.findIndex((l) => /^Form Type/i.test(l));
  const out: IndexRow[] = [];
  const re = /^(\S+)\s+(.+?)\s+(\d+)\s+(\d{8})\s+(\S+)\s*$/;
  for (let i = start + 1; i < lines.length; i++) {
    const m = re.exec(lines[i]!);
    if (!m) continue;
    const file = m[5]!;
    const acc = file.split('/').pop()!.replace(/\.txt$/i, '');
    out.push({ form_type: m[1]!, company_name: m[2]!.trim(), cik: String(Number(m[3])), filed: `${m[4]!.slice(0, 4)}-${m[4]!.slice(4, 6)}-${m[4]!.slice(6, 8)}`, file_name: file, accession: acc });
  }
  return out;
}

function* eachDay(from: string, to: string): Generator<string> {
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) yield d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 1);
  }
}

export const dailyIndexJob: Job = {
  name: 'daily-index',
  description: 'EDGAR daily form index for the alert forms. Params: from=YYYY-MM-DD to=YYYY-MM-DD (default: last 7 days)',
  async run(ctx: JobContext, params: JobParams) {
    // EDGAR's day is the day in New York
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const from = params.from ?? weekAgo;
    const to = params.to ?? today;
    const forms = new Set([...ctx.settings.alerts.filingForms, ...EXTRA_FORMS].map((f) => f.toUpperCase()));
    let total = 0;
    let days = 0;
    const unread: string[] = [];
    for (const day of eachDay(from, to)) {
      const url = dailyIndexUrl(day);
      const res = await ctx.sec.request(url, {}, 0);
      if (res.status === 404) { ctx.log(`daily index ${day}: not published (holiday or not yet)`); continue; }
      if (!res.ok) {
        ctx.log(`daily index ${day}: HTTP ${res.status}`);
        // blocked: every further question would wait ten minutes and get the same answer
        if (res.status === 403 || res.status === 429) throw new Error(`GET ${url} -> ${res.status}`);
        unread.push(day);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      await ctx.raw.save(SOURCE, url, buf);
      const rows = parseFormIndex(buf.toString('latin1')).filter((r) => forms.has(r.form_type.toUpperCase()));
      total += await bulkInsert(
        'filings_daily',
        { accession: 'text', cik: 'text', company_name: 'text', form_type: 'text', filed: 'date', file_name: 'text' },
        rows.map(({ accession, cik, company_name, form_type, filed, file_name }) => ({ accession, cik, company_name, form_type, filed, file_name })),
        '(accession) DO NOTHING',
        ctx.db,
      );
      days += 1;
    }
    // failed, so that the next run reaches back to these days again
    if (unread.length) throw new Error(`The SEC did not give the list of filings of ${unread.length === 1 ? unread[0]! : `${unread.length} days, the first ${unread[0]!}`}. The next daily work asks again.`);
    return { days, filings_daily: total };
  },
};
