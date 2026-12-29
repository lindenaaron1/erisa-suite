// Pure company-level measures: size percentile by cumulative capitalization (market capitalization from SEC shares
// outstanding and a Tiingo closing price, else the SEC-reported public float), and a value/growth style score from
// public company financials (SEC XBRL frames). No database code.
import { zScores } from './classify.js';

export interface CompanyInput {
  cik: string;
  publicFloat: number | null;
  /** shares outstanding times the latest closing price; preferred over the public float when present */
  marketCap?: number | null;
  revenue: number | null;
  revenuePrior: number | null;
  netIncome: number | null;
  netIncomePrior: number | null;
  equity: number | null;
}

/** The capitalization a company is sized and valued on. */
export const capOf = (r: { publicFloat: number | null; marketCap?: number | null }): number | null => (r.marketCap !== null && r.marketCap !== undefined && r.marketCap > 0 ? r.marketCap : r.publicFloat);

export interface CompanyMeasures {
  cik: string;
  capPercentile: number | null;
  valueZ: number | null;
  growthZ: number | null;
  styleScore: number | null;
}

/**
 * Cumulative-cap percentile: sort by capitalization descending; a company's percentile is the share of total
 * capitalization held by it and all larger companies, in percent (0 = largest).
 */
export function capPercentiles(rows: Array<{ cik: string; publicFloat: number | null; marketCap?: number | null }>): Map<string, number> {
  const valid = rows.map((r) => ({ cik: r.cik, cap: capOf(r) })).filter((r): r is { cik: string; cap: number } => r.cap !== null && r.cap > 0).sort((a, b) => b.cap - a.cap);
  const total = valid.reduce((s, r) => s + r.cap, 0);
  const out = new Map<string, number>();
  let acc = 0;
  for (const r of valid) {
    // percentile at the midpoint of the company's own slice keeps the largest company near 0
    const pct = ((acc + r.cap / 2) / total) * 100;
    acc += r.cap;
    out.set(r.cik, pct);
  }
  return out;
}

function ratio(a: number | null, b: number | null): number | null {
  if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return null;
  return a / b;
}
function growth(cur: number | null, prior: number | null): number | null {
  if (cur === null || prior === null || !Number.isFinite(cur) || !Number.isFinite(prior) || prior <= 0) return null;
  return Math.max(-1, Math.min(3, cur / prior - 1)); // cap extreme growth
}

/** Value and growth standardized across the given companies; style = growth minus value. */
export function companyMeasures(rows: CompanyInput[]): CompanyMeasures[] {
  const caps = capPercentiles(rows);
  const bookToCap = rows.map((r) => ratio(r.equity, capOf(r)));
  const earningsYield = rows.map((r) => { const cap = capOf(r); return r.netIncome === null || cap === null || cap <= 0 ? null : Math.max(-1, Math.min(1, r.netIncome / cap)); });
  const salesToCap = rows.map((r) => ratio(r.revenue, capOf(r)));
  const revGrowth = rows.map((r) => growth(r.revenue, r.revenuePrior));
  const niGrowth = rows.map((r) => (r.netIncome !== null && r.netIncomePrior !== null && r.netIncomePrior > 0 ? growth(r.netIncome, r.netIncomePrior) : null));
  const zv = [zScores(bookToCap), zScores(earningsYield), zScores(salesToCap)];
  const zg = [zScores(revGrowth), zScores(niGrowth)];
  return rows.map((r, i) => {
    const v = zv.map((z) => z[i]).filter((x): x is number => x !== null);
    const g = zg.map((z) => z[i]).filter((x): x is number => x !== null);
    const valueZ = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    const growthZ = g.length ? g.reduce((a, b) => a + b, 0) / g.length : null;
    const style = valueZ === null && growthZ === null ? null : (growthZ ?? 0) - (valueZ ?? 0);
    return { cik: r.cik, capPercentile: caps.get(r.cik) ?? null, valueZ, growthZ, styleScore: style };
  });
}
