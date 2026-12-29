// Pure return statistics used by the screening tests and the score. Returns are monthly decimal fractions; rates are
// annual decimal fractions unless stated.

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

export function stdev(xs: number[]): number {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

/** Cumulative growth of a monthly series: product of (1 + r) minus 1. */
export function cumulative(rets: number[]): number {
  return rets.reduce((g, r) => g * (1 + r), 1) - 1;
}

/** Annualized return of a monthly series. */
export function annualized(rets: number[]): number | null {
  if (rets.length === 0) return null;
  const g = cumulative(rets) + 1;
  if (g <= 0) return -1;
  return Math.pow(g, 12 / rets.length) - 1;
}

/** Annualized Sharpe ratio using monthly risk-free rates (same length as rets). */
export function sharpe(rets: number[], rf: number[]): number | null {
  if (rets.length < 12 || rets.length !== rf.length) return null;
  const ex = rets.map((r, i) => r - rf[i]!);
  const sd = stdev(ex);
  if (!Number.isFinite(sd) || sd < 1e-9) return null; // constant series: no meaningful ratio
  return (mean(ex) / sd) * Math.sqrt(12);
}

/** Beta and annualized Jensen's alpha of a fund versus a benchmark, both in excess of the risk-free rate. */
export function alphaBeta(rets: number[], bench: number[], rf: number[]): { alpha: number; beta: number } | null {
  if (rets.length < 12 || rets.length !== bench.length || rets.length !== rf.length) return null;
  const fx = rets.map((r, i) => r - rf[i]!);
  const bx = bench.map((r, i) => r - rf[i]!);
  const mf = mean(fx);
  const mb = mean(bx);
  let cov = 0;
  let varB = 0;
  for (let i = 0; i < fx.length; i++) {
    cov += (fx[i]! - mf) * (bx[i]! - mb);
    varB += (bx[i]! - mb) ** 2;
  }
  if (varB < 1e-18) return null;
  const beta = cov / varB;
  const alphaMonthly = mf - beta * mb;
  return { alpha: alphaMonthly * 12, beta };
}

/** Annualized tracking error: standard deviation of monthly (fund minus benchmark) times sqrt(12), in percent. */
export function trackingErrorPct(rets: number[], bench: number[]): number | null {
  if (rets.length < 12 || rets.length !== bench.length) return null;
  const d = rets.map((r, i) => r - bench[i]!);
  const sd = stdev(d);
  return Number.isFinite(sd) ? sd * Math.sqrt(12) * 100 : null;
}

export type PercentileMethod = 'rank-fraction' | 'rank-fraction-up' | 'rank-min';

/**
 * Pure: a rank among n turned into a percentile, 1 = best, 100 = worst. rank-fraction (the documented method): (rank −
 * 0.5) ÷ n. The middle fund of an odd-sized group is percentile 50, five funds read 10/30/50/70/90, and a lone fund
 * reads 50. rank-fraction-up: the same fraction, rounded UP to the whole number.
 */
export function rankToPercentile(rank: number, n: number, method: PercentileMethod = 'rank-fraction'): number {
  if (n <= 0) return 100;
  // (the small allowance keeps a fraction that is a whole number in exact arithmetic, 75.00000000001 in floating point,
  // from rounding up)
  const p = method === 'rank-min' ? Math.ceil((rank / n) * 100) : method === 'rank-fraction-up' ? Math.ceil(((rank - 0.5) / n) * 100 - 1e-9) : Math.round(((rank - 0.5) / n) * 100);
  return Math.max(1, Math.min(100, p));
}

/**
 * Percentile rank from the top, 1 = best, 100 = worst, for a value among peers. `higherIsBetter` decides direction. Ties
 * take the best (lowest) rank available ("min").
 */
export function percentileRank(value: number, peers: number[], higherIsBetter: boolean, tie: 'min' | 'max' | 'average' = 'min', method: PercentileMethod = 'rank-fraction-up'): number {
  const n = peers.length;
  if (n === 0) return 100;
  const better = peers.filter((p) => (higherIsBetter ? p > value : p < value)).length;
  const equal = peers.filter((p) => p === value).length; // includes the value itself when present
  let rank: number;
  if (tie === 'min') rank = better + 1;
  else if (tie === 'max') rank = better + Math.max(1, equal);
  else rank = better + (Math.max(1, equal) + 1) / 2;
  return rankToPercentile(rank, n, method);
}

/** Median of a numeric array (null when empty). */
export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Percentile (0..100) of a sorted-or-not sample by linear interpolation (type 7). */
export function percentile(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const idx = (p / 100) * (s.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return s[lo]!;
  return s[lo]! + (s[hi]! - s[lo]!) * (idx - lo);
}
