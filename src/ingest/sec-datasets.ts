// The SEC publishes its structured data sets as zip files linked from one page per data set. We read the page, take
// every .zip link, and label each by its file name. Newest first.
import { NO_FILE_LIST } from '../jobs/plain-reason.js';
import type { SecClient } from './sec-client.js';

export interface DatasetZip {
  url: string;
  label: string; // file name without .zip
  year: number;
  /** sort key within the year: quarter end month (3, 6, 9, 12) or the month for monthly files */
  month: number;
}

export const SEC_PAGES = {
  nport: 'https://www.sec.gov/data-research/sec-markets-data/form-n-port-data-sets',
  rr: 'https://www.sec.gov/data-research/sec-markets-data/mutual-fund-prospectus-riskreturn-summary-data-sets',
  ncen: 'https://www.sec.gov/data-research/sec-markets-data/form-n-cen-data-sets',
  fsds: 'https://www.sec.gov/data-research/sec-markets-data/financial-statement-data-sets',
};

/** Pure: pull zip links out of page HTML. Exported for tests. */
export function extractZipLinks(html: string, base = 'https://www.sec.gov'): DatasetZip[] {
  const out: DatasetZip[] = [];
  const seen = new Set<string>();
  const re = /href="([^"]+\.zip)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = m[1]!;
    const url = href.startsWith('http') ? href : `${base}${href.startsWith('/') ? '' : '/'}${href}`;
    if (seen.has(url)) continue;
    seen.add(url);
    const file = url.split('/').pop()!.replace(/\.zip$/i, '');
    const q = /^(\d{4})q([1-4])/i.exec(file);
    const mo = /^(\d{4})-(\d{2})/i.exec(file);
    const yr = /^(\d{4})_/i.exec(file);
    let year = 0;
    let month = 0;
    if (q) { year = Number(q[1]); month = Number(q[2]) * 3; }
    else if (mo) { year = Number(mo[1]); month = Number(mo[2]); }
    else if (yr) { year = Number(yr[1]); month = 12; }
    out.push({ url, label: file, year, month });
  }
  out.sort((a, b) => b.year - a.year || b.month - a.month || b.label.localeCompare(a.label));
  return out;
}

/** Does a user-supplied label (for example '2026q3' or '2026q3_nport') name this data set? */
export function labelMatches(z: DatasetZip, wanted: string[]): boolean {
  const l = z.label.toLowerCase();
  return wanted.some((w) => { const x = w.toLowerCase(); return l === x || l.startsWith(`${x}_`); });
}

/** The files a page of the SEC lists; a page without any is a fault of the page, never "nothing to load". */
export function listed(files: DatasetZip[]): DatasetZip[] {
  if (!files.length) throw new Error(NO_FILE_LIST);
  return files;
}

export async function listDatasetZips(sec: SecClient, pageUrl: string, labelPattern: RegExp): Promise<DatasetZip[]> {
  return listed(extractZipLinks(await sec.getText(pageUrl)).filter((z) => labelPattern.test(z.label)));
}

/** Quarter label for a date: '2026q3'. */
export function quarterLabel(iso: string): string {
  const y = iso.slice(0, 4);
  const q = Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1;
  return `${y}q${q}`;
}
