// Small, fast helpers for the SEC tab-separated data sets and DOL comma-separated files.
import { parse } from 'csv-parse/sync';

export type Row = Record<string, string>;

/** Parse a TSV buffer (header row first) into objects. Empty strings stay empty; the caller decides on nulls. */
export function parseTsv(text: string | Buffer, opts: { maxRows?: number } = {}): Row[] {
  const s = typeof text === 'string' ? text : text.toString('utf8');
  const lines = s.split(/\r?\n/);
  if (lines.length === 0 || lines[0] === '') return [];
  const header = lines[0]!.split('\t').map((h) => h.trim());
  const out: Row[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line === '') continue;
    const cells = line.split('\t');
    const row: Row = {};
    for (let j = 0; j < header.length; j++) row[header[j]!] = cells[j] ?? '';
    out.push(row);
    if (opts.maxRows && out.length >= opts.maxRows) break;
  }
  return out;
}

/** Stream a large TSV line by line without holding every row; calls `onRow` for each. */
export function forEachTsvRow(text: string | Buffer, onRow: (row: Row, index: number) => void): number {
  const s = typeof text === 'string' ? text : text.toString('utf8');
  let start = 0;
  let header: string[] | null = null;
  let n = 0;
  while (start < s.length) {
    let end = s.indexOf('\n', start);
    if (end < 0) end = s.length;
    let line = s.slice(start, end);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    start = end + 1;
    if (!header) {
      header = line.split('\t').map((h) => h.trim());
      continue;
    }
    if (line === '') continue;
    const cells = line.split('\t');
    const row: Row = {};
    for (let j = 0; j < header.length; j++) row[header[j]!] = cells[j] ?? '';
    onRow(row, n);
    n += 1;
  }
  return n;
}

/** Parse CSV (DOL files, Treasury) with quoting handled. */
export function parseCsv(text: string | Buffer): Row[] {
  return parse(typeof text === 'string' ? text : text.toString('utf8'), {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
    bom: true,
    trim: true,
  }) as Row[];
}

export function num(v: string | undefined | null): number | null {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  if (t === '' || t.toUpperCase() === 'N/A' || t === 'NULL') return null;
  const n = Number(t.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function str(v: string | undefined | null): string | null {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

export function isoDate(v: string | undefined | null): string | null {
  if (!v) return null;
  const t = v.trim();
  if (t === '') return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
  if (m) return `${m[3]}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
  m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(t);
  if (m) {
    const mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'].indexOf(m[2]!.toUpperCase());
    if (mon >= 0) return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  }
  return null;
}

/** First day of the month containing an ISO date. */
export function monthStart(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

export function addMonths(monthKey: string, n: number): string {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, '0')}-01`;
}

/** Last calendar day of the month for an ISO date (YYYY-MM-DD). */
export function monthEnd(iso: string): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${iso.slice(0, 7)}-${String(last).padStart(2, '0')}`;
}
