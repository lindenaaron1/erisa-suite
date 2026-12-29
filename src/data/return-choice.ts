import type { Queryable } from '../db/pool.js';
import { bulkInsert, query, withTransaction } from '../db/pool.js';
import type { Settings } from '../config/settings.js';
import { chooseSource, differsBeyond, type ReturnRow, type SourcePolicy } from './returns.js';
import { noFigureSql, zeroCountsSql } from './filed-zero.js';
import { secFirstMonths } from './return-disagreements.js';
import { loadSiblingMiddle } from './sibling-middle.js';

/** A compounded year return within this of a published one matches it. */
export const PUBLISHED_MATCH = 0.005;

export type ChoiceBasis = 'published-vendor' | 'published-sec' | 'published-neither' | 'no-published' | 'incomplete-year';

/** Pure: a compounded return. */
export function compound(rets: number[]): number {
  return rets.reduce((g, r) => g * (1 + r), 1) - 1;
}

export interface YearInput {
  /**
   * the class's own months of one calendar year: the figure used when nothing is flagged (the SEC's where there is one),
   * the vendor's, and whether the month is flagged
   */
  months: Array<{ month: string; base: number; vendor: number | null; flagged: boolean; own: boolean }>;
  /** the year's published calendar-year returns on file */
  published: number[];
}

export interface YearChoice { used: 'sec' | 'vendor'; basis: ChoiceBasis; secYear: number | null; vendorYear: number | null; published: number | null }

/** Pure: which figure a class uses in the flagged months of one calendar year. */
export function chooseForYear(y: YearInput, tol = PUBLISHED_MATCH): YearChoice {
  if (y.months.length !== 12 || y.months.some((m) => !m.own)) return { used: 'sec', basis: 'incomplete-year', secYear: null, vendorYear: null, published: null };
  const secYear = compound(y.months.map((m) => m.base));
  const vendorYear = compound(y.months.map((m) => (m.flagged && m.vendor !== null ? m.vendor : m.base)));
  const pub = y.published.filter((p) => Number.isFinite(p));
  if (pub.length === 0) return { used: 'sec', basis: 'no-published', secYear, vendorYear, published: null };
  const nearest = (x: number) => pub.reduce((best, p) => (Math.abs(x - p) < Math.abs(x - best) ? p : best), pub[0]!);
  const pS = nearest(secYear); const pV = nearest(vendorYear);
  const dS = Math.abs(secYear - pS); const dV = Math.abs(vendorYear - pV);
  if (dV <= tol + 1e-12 && dV < dS) return { used: 'vendor', basis: 'published-vendor', secYear, vendorYear, published: pV };
  if (dS <= tol + 1e-12) return { used: 'sec', basis: 'published-sec', secYear, vendorYear, published: pS };
  return { used: 'sec', basis: 'published-neither', secYear, vendorYear, published: pS };
}

export interface ChoiceRow { class_id: string; month: string; sec_ret: number; vendor_ret: number; gap_pp: number; used: 'sec' | 'vendor'; basis: ChoiceBasis; year: number; published_ret: number | null; sec_year_ret: number | null; vendor_year_ret: number | null }

/**
 * Pure: the flagged months of one share class and the figure used in each, from all its rows and its published returns.
 * Only months from..to are returned.
 */
export function choicesForClass(
  classId: string,
  rows: ReturnRow[],
  published: Map<number, number[]>,
  linePct: number,
  fromMonth: string,
  toMonth: string,
): ChoiceRow[] {
  const base = chooseSource(rows, { preferVendor: true });
  const flaggedYears = new Set<number>();
  for (const p of base) {
    if (p.month < fromMonth || p.month > toMonth) continue;
    if ((p.source === 'nport' || p.source === 'corrected') && p.vendorRet !== undefined && differsBeyond(p.ret, p.vendorRet, linePct)) flaggedYears.add(Number(p.month.slice(0, 4)));
  }
  const out: ChoiceRow[] = [];
  for (const year of [...flaggedYears].sort()) {
    const months = base.filter((p) => Number(p.month.slice(0, 4)) === year).map((p) => ({
      month: p.month, base: p.ret, vendor: p.vendorRet ?? null, own: p.source !== 'extended',
      flagged: (p.source === 'nport' || p.source === 'corrected') && p.vendorRet !== undefined && differsBeyond(p.ret, p.vendorRet, linePct),
    }));
    const c = chooseForYear({ months, published: published.get(year) ?? [] });
    for (const m of months) {
      if (!m.flagged || m.month < fromMonth || m.month > toMonth) continue;
      out.push({ class_id: classId, month: m.month, sec_ret: m.base, vendor_ret: m.vendor!, gap_pp: Number((Math.abs(m.vendor! - m.base) * 100).toFixed(4)), used: c.used, basis: c.basis, year, published_ret: c.published, sec_year_ret: c.secYear, vendor_year_ret: c.vendorYear });
    }
  }
  return out;
}

export interface ChoiceSummary { flagged: number; classes: number; vendor_used: number; published_sec: number; published_neither: number; no_published: number; incomplete_year: number }

export async function decideReturnSources(db: Queryable, fromMonth: string, toMonth: string, linePct: number, batchSize = 1500): Promise<ChoiceSummary> {
  const line = linePct / 100;
  // the classes with at least one flagged month in the range (the same test as choicesForClass, in SQL, to find them)
  const classes = (await query<{ class_id: string }>(
    `WITH sec AS (
       SELECT DISTINCT ON (r.class_id, r.month) r.class_id, r.month, r.ret FROM class_monthly_returns r
       WHERE r.source IN ('corrected','nport') AND NOT ${noFigureSql('r')} AND r.extended_from IS NULL AND r.month >= $1::date AND r.month <= $2::date
       ORDER BY r.class_id, r.month, (r.source = 'corrected') DESC)
     SELECT DISTINCT s.class_id FROM sec s JOIN class_monthly_returns v ON v.class_id = s.class_id AND v.month = s.month AND v.source = 'tiingo'
     WHERE abs(v.ret - s.ret) > $3 ORDER BY 1`, [fromMonth, toMonth, line + 1e-12], db)).map((r) => r.class_id);
  const yearStart = `${fromMonth.slice(0, 4)}-01-01`;
  const all: ChoiceRow[] = [];
  for (let i = 0; i < classes.length; i += batchSize) {
    const ids = classes.slice(i, i + batchSize);
    const rows = await query<{ class_id: string; month: string; ret: string; source: string; zeroCounts: boolean }>(
      `SELECT r.class_id, r.month::text AS month, r.ret, r.source, ${zeroCountsSql('r')} AS "zeroCounts" FROM class_monthly_returns r WHERE r.class_id = ANY($1) AND r.month >= $2::date AND r.month <= $3::date`, [ids, yearStart, toMonth], db);
    const pubs = await query<{ class_id: string; year: number; ret: string }>(
      `SELECT DISTINCT class_id, year, ret FROM annual_returns WHERE class_id = ANY($1) AND year >= $2 AND year <= $3`, [ids, Number(fromMonth.slice(0, 4)), Number(toMonth.slice(0, 4))], db);
    const byClass = new Map<string, ReturnRow[]>();
    for (const r of rows) { let l = byClass.get(r.class_id); if (!l) { l = []; byClass.set(r.class_id, l); } l.push({ month: r.month, ret: Number(r.ret), source: r.source, zeroCounts: r.zeroCounts }); }
    const pubBy = new Map<string, Map<number, number[]>>();
    for (const p of pubs) { let m = pubBy.get(p.class_id); if (!m) { m = new Map(); pubBy.set(p.class_id, m); } const l = m.get(p.year) ?? []; l.push(Number(p.ret)); m.set(p.year, l); }
    for (const id of ids) all.push(...choicesForClass(id, byClass.get(id) ?? [], pubBy.get(id) ?? new Map(), linePct, fromMonth, toMonth));
  }
  await withTransaction(async (tx) => {
    await query('DELETE FROM return_source_choices WHERE month >= $1::date AND month <= $2::date', [fromMonth, toMonth], tx);
    for (let i = 0; i < all.length; i += 20000) {
      await bulkInsert('return_source_choices', { class_id: 'text', month: 'date', sec_ret: 'numeric', vendor_ret: 'numeric', gap_pp: 'numeric', used: 'text', basis: 'text', year: 'int', published_ret: 'numeric', sec_year_ret: 'numeric', vendor_year_ret: 'numeric' },
        all.slice(i, i + 20000) as unknown as Array<Record<string, unknown>>, '(class_id, month) DO NOTHING', tx);
    }
  });
  const count = (b: ChoiceBasis) => all.filter((r) => r.basis === b).length;
  return { flagged: all.length, classes: new Set(all.map((r) => r.class_id)).size, vendor_used: count('published-vendor'), published_sec: count('published-sec'), published_neither: count('published-neither'), no_published: count('no-published'), incomplete_year: count('incomplete-year') };
}

/** Pure: the one line a job logs after bringing the record up to date. */
export function choicesLine(s: ChoiceSummary, linePct: number): string {
  if (!s.flagged) return `SEC and vendor monthly returns: none differ by more than ${linePct} point`;
  return `SEC and vendor monthly returns that differ by more than ${linePct} point: ${s.flagged} class-months in ${s.classes} share classes; the vendor's figure is used in ${s.vendor_used} (the published calendar-year return confirms it), the SEC figure in the rest (${s.published_sec} confirmed by the published return, ${s.published_neither} matching neither, ${s.no_published} with no published return to check, ${s.incomplete_year} in a year the class did not hold in full)`;
}

/** For each share class, the months in which the vendor's figure is used. Null class list = every class. */
export async function vendorConfirmedMonths(db: Queryable, classIds: string[] | null = null): Promise<Map<string, Set<string>>> {
  const rows = await query<{ class_id: string; month: string }>(
    `SELECT class_id, month::text AS month FROM return_source_choices WHERE used = 'vendor' AND ($1::text[] IS NULL OR class_id = ANY($1))`, [classIds], db);
  const out = new Map<string, Set<string>>();
  for (const r of rows) { let s = out.get(r.class_id); if (!s) { s = new Set(); out.set(r.class_id, s); } s.add(r.month); }
  return out;
}

export async function loadSourcePolicy(db: Queryable, settings: Settings, classIds: string[] | null = null, withSiblingMiddle = true): Promise<SourcePolicy> {
  const policy: SourcePolicy = {
    preferVendor: settings.data.preferVendorReturns,
    secFirstWithinPct: settings.data.secFirstWithinPct,
    secFirst: await secFirstMonths(db, classIds),
    vendorFirst: await vendorConfirmedMonths(db, classIds),
  };
  if (withSiblingMiddle && settings.scoring.outOfLineMonthSiblingMiddle === true)
    policy.siblingMiddle = await loadSiblingMiddle(db, settings.scoring.outOfLineMonthLinePct, classIds);
  return policy;
}

