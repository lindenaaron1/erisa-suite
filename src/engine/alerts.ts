// Pure alert rules: classify a filing's likely event from its text, and price checks against a benchmark ETF. No
// database or web code.
import { businessDaysAfter } from './business-days.js';
import { stdev } from './stats.js';

export type LikelyEvent = 'manager change' | 'fee change' | 'merger' | 'liquidation' | 'name change' | 'other';

const PATTERNS: Array<{ event: LikelyEvent; re: RegExp; weight: number }> = [
  { event: 'liquidation', re: /\b(liquidat(e|ion|ed)|terminat(e|ion|ed) the fund|wind(ing)? down|cease operations|dissolution)\b/i, weight: 3 },
  { event: 'merger', re: /\b(reorganiz(ation|ed|e)|merg(er|ed|e) (of|into|with)|acquiring fund|target fund|plan of reorganization|combination of the fund)\b/i, weight: 3 },
  { event: 'manager change', re: /\b(portfolio manager|portfolio management team|sub-?adviser)\b[^.]{0,200}\b(no longer|replac(e|ed|ing)|appoint(ed|ment)|added|removed|retire(d|ment)|resign(ed|ation)|depart(ed|ure)|join(ed|s)|effective (immediately|as of|on))/i, weight: 2 },
  { event: 'manager change', re: /\b(change (in|to|of) (the )?(portfolio manager|sub-?adviser|investment adviser|management))\b/i, weight: 3 },
  { event: 'manager change', re: /\b(no longer|replac(e|ed|ing)|appoint(ed|ment)|added|removed|retire(d|ment)|resign(ed|ation)|depart(ed|ure)|join(ed|s))\b[^.]{0,120}\b(portfolio manager|portfolio management team|sub-?adviser)\b/i, weight: 2 },
  { event: 'fee change', re: /\b(expense (limitation|cap|reimbursement)|fee waiver|management fee|advisory fee|12b-1|expense ratio|total annual fund operating expenses)\b[^.]{0,200}\b(increase|decrease|reduc(e|ed|tion)|lower|raise|terminate|expire|extend|amend|revised|new)/i, weight: 2 },
  { event: 'fee change', re: /\b(fee table|annual fund operating expenses)\b[^.]{0,100}\b(replaced|amended|restated|supplemented)/i, weight: 2 },
  { event: 'name change', re: /\b(renam(e|ed|ing)|name change|change(d|s)? (its|the fund'?s) name|will be known as|formerly known as|new name)\b/i, weight: 3 },
];

const EVENT_WORDS: Record<Exclude<LikelyEvent, 'other'>, string> = { 'manager change': 'a change of managers', 'fee change': 'a change of costs', merger: 'a merger', liquidation: 'the closing of a fund', 'name change': 'a new name' };

/** Pure: the title of an alert about a filing, in plain words. */
export const filingTitle = (company: string, form: string, event: LikelyEvent): string => `New filing by ${company} (form ${form})${event === 'other' ? '' : `, likely about ${EVENT_WORDS[event]}`}`;

/** Pure: what the alert says about the filing. `read` false: its text could not be read, so nothing is known about it. */
export function filingDetail(f: { fund: string; named: boolean; read: boolean; phrase: string | null }): string {
  if (!f.read) return `The program could not read this filing, so it does not know whether it is about ${f.fund}. Please read it yourself.`;
  const about = f.named ? `${f.fund} is named in the filing.` : `The filing is for the whole fund family and does not name ${f.fund}.`;
  return `${about} ${f.phrase ? `It says: "${f.phrase}"` : 'The program could not tell what it is about. Please read it.'}`;
}

export interface EventClassification { event: LikelyEvent; confidence: number; phrases: string[] }

/** Pure: the most likely event described by a filing's text. Exported for tests. */
export function classifyFilingText(text: string, formType: string): EventClassification {
  const scores = new Map<LikelyEvent, { score: number; phrases: string[] }>();
  const t = text.replace(/\s+/g, ' ');
  for (const p of PATTERNS) {
    const m = p.re.exec(t);
    if (!m) continue;
    const cur = scores.get(p.event) ?? { score: 0, phrases: [] };
    cur.score += p.weight;
    cur.phrases.push(m[0].slice(0, 160));
    scores.set(p.event, cur);
  }
  if (scores.size === 0) {
    const base: LikelyEvent = /^N-CSR/i.test(formType) ? 'other' : 'other';
    return { event: base, confidence: 0.2, phrases: [] };
  }
  const [event, best] = [...scores.entries()].sort((a, b) => b[1].score - a[1].score)[0]!;
  const conf = Math.min(0.95, 0.4 + best.score * 0.15);
  return { event, confidence: Number(conf.toFixed(2)), phrases: best.phrases };
}

/** What the price checks compare a fund with, and why. */
export interface BenchmarkChoice { ticker: string | null; basis: 'fund index (manual)' | 'fund index (filing)' | 'peer-group benchmark' | 'none'; index: string | null }

export interface BenchmarkRefs {
  isIndex: boolean | null;
  indexTracked: string | null;          // the index the fund follows, as recorded on the fund
  indexSource: string | null;
  fundProxyTicker: string | null;       // ETF that tracks that index (funds.index_proxy_ticker)
  groupBenchmarkEtf: string | null;     // the peer group's benchmark ETF
}

/**
 * Pure: the ETF a fund's daily prices are checked against. An index fund is compared with the ETF that tracks its own
 * index whenever one is known (one set by hand first, then the index named in its filings); otherwise, as every active
 * fund, with the peer group's benchmark.
 */
export function chooseAlertBenchmark(r: BenchmarkRefs): BenchmarkChoice {
  if (r.isIndex) {
    if (r.fundProxyTicker) return { ticker: r.fundProxyTicker, basis: r.indexSource === 'manual' ? 'fund index (manual)' : 'fund index (filing)', index: r.indexTracked };
  }
  if (r.groupBenchmarkEtf) return { ticker: r.groupBenchmarkEtf, basis: 'peer-group benchmark', index: r.indexTracked };
  return { ticker: null, basis: 'none', index: r.indexTracked };
}

export interface PriceCheckInput {
  ticker: string;
  fundPrices: Array<{ date: string; adjClose: number }>;
  benchPrices: Array<{ date: string; adjClose: number }>;
  asOf: string; // the day being checked (YYYY-MM-DD)
  trail1dPct: number;
  trail1mPct: number;
  trackingRiseThreshold: number; // percentage points of annualized tracking error
  staleDays: number; // business days
}

export interface PriceAlert { kind: 'price_trail_1d' | 'price_trail_1m' | 'tracking_error_rising' | 'price_missing' | 'price_stale'; title: string; detail: string; value: number | null }

function pctChange(prices: Array<{ date: string; adjClose: number }>, from: string, to: string): number | null {
  const a = [...prices].reverse().find((p) => p.date <= from);
  const b = [...prices].reverse().find((p) => p.date <= to);
  if (!a || !b || a.adjClose <= 0 || a.date === b.date) return null;
  return (b.adjClose / a.adjClose - 1) * 100;
}

function daysBefore(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/**
 * Pure: daily price checks for one fund against its benchmark ETF. The two are compared only over days on which both
 * have a price, up to the newest such day: a benchmark whose price comes a day later than the fund's says nothing about
 * the fund. When that day is itself too old, the comparison is left out.
 */
export function priceChecks(inp: PriceCheckInput): PriceAlert[] {
  const out: PriceAlert[] = [];
  const last = inp.fundPrices[inp.fundPrices.length - 1];
  if (!last) return [{ kind: 'price_missing', title: `${inp.ticker}: no prices`, detail: 'No daily prices available from the vendor', value: null }];
  const age = businessDaysAfter(last.date, inp.asOf);
  if (age > inp.staleDays) {
    out.push({ kind: 'price_stale', title: `${inp.ticker}: price is ${age} business days old`, detail: `Last price ${last.date}; expected within ${inp.staleDays} business days`, value: age });
    return out;
  }
  const benchDays = new Set(inp.benchPrices.map((p) => p.date));
  const fundPrices = inp.fundPrices.filter((p) => benchDays.has(p.date));
  const both = new Set(fundPrices.map((p) => p.date));
  const benchPrices = inp.benchPrices.filter((p) => both.has(p.date));
  const end = fundPrices[fundPrices.length - 1]?.date;
  if (!end || businessDaysAfter(end, inp.asOf) > inp.staleDays) return out;
  // one day: the fund's price before that day, when the benchmark has one for it too
  const prevDay = inp.fundPrices[inp.fundPrices.findIndex((p) => p.date === end) - 1]?.date ?? null;
  if (prevDay && both.has(prevDay)) {
    const f1 = pctChange(fundPrices, prevDay, end);
    const b1 = pctChange(benchPrices, prevDay, end);
    if (f1 !== null && b1 !== null && f1 - b1 < -inp.trail1dPct) out.push({ kind: 'price_trail_1d', title: `${inp.ticker}: trailed its benchmark by ${(b1 - f1).toFixed(2)}% in one day`, detail: `Fund ${f1.toFixed(2)}% versus benchmark ${b1.toFixed(2)}% on ${end}`, value: Number((f1 - b1).toFixed(3)) });
  }
  const monthAgo = daysBefore(end, 30);
  const fm = pctChange(fundPrices, monthAgo, end);
  const bm = pctChange(benchPrices, monthAgo, end);
  if (fm !== null && bm !== null && fm - bm < -inp.trail1mPct) out.push({ kind: 'price_trail_1m', title: `${inp.ticker}: trailed its benchmark by ${(bm - fm).toFixed(2)}% over one month`, detail: `Fund ${fm.toFixed(2)}% versus benchmark ${bm.toFixed(2)}% since ${monthAgo}`, value: Number((fm - bm).toFixed(3)) });
  // tracking error: last 20 trading days versus the prior 60, annualized
  const fr = dailyReturns(fundPrices);
  const br = new Map(dailyReturns(benchPrices).map((r) => [r.date, r.ret]));
  const paired = fr.filter((r) => br.has(r.date)).map((r) => ({ date: r.date, d: r.ret - br.get(r.date)! }));
  if (paired.length >= 80) {
    const recent = paired.slice(-20).map((p) => p.d);
    const prior = paired.slice(-80, -20).map((p) => p.d);
    const teRecent = stdev(recent) * Math.sqrt(252) * 100;
    const tePrior = stdev(prior) * Math.sqrt(252) * 100;
    if (Number.isFinite(teRecent) && Number.isFinite(tePrior) && teRecent - tePrior > inp.trackingRiseThreshold) {
      out.push({ kind: 'tracking_error_rising', title: `${inp.ticker}: tracking error rising (${tePrior.toFixed(2)} to ${teRecent.toFixed(2)} percentage points)`, detail: `Annualized tracking error over the last 20 trading days versus the prior 60`, value: Number((teRecent - tePrior).toFixed(3)) });
    }
  }
  return out;
}

function dailyReturns(prices: Array<{ date: string; adjClose: number }>): Array<{ date: string; ret: number }> {
  const arr: Array<{ date: string; ret: number }> = [];
  for (let i = 1; i < prices.length; i++) {
    const a = prices[i - 1]!.adjClose;
    const b = prices[i]!.adjClose;
    if (a > 0 && b > 0) arr.push({ date: prices[i]!.date, ret: b / a - 1 });
  }
  return arr;
}
