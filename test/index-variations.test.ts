// An index built on another one (its momentum stocks, its energy companies, its version hedged to the dollar) is another
// index. A fund on it isn't measured against the plain index's ETF, and where no fund on file follows the same index, the
// screening says so instead of failing the fund.
import { describe, expect, it } from 'vitest';
import * as proxies from '../src/engine/index-proxies.js';
import { screenIndex, type ScreenInput } from '../src/engine/screen.js';
import { indexProxyClassFor, screenInputFor } from '../src/plans/screen-job.js';
import type { JobContext } from '../src/jobs/types.js';
import { plainSettings } from './helpers/settings.js';

const etf = (name: string) => proxies.indexProxyFor(name)?.ticker ?? null;
const ofFund = (index: string | null, name: string | null) => proxies.indexProxyOfFund({ index, name })?.ticker ?? null;
const wrong = (cases: Array<[string, string | null]>, got: (n: string) => string | null) => cases.map(([n, want]) => ({ n, want, got: got(n) })).filter((c) => c.got !== c.want);

describe('the ETF on the same index', () => {
  it('is none for a variation of an index', () => {
    expect(wrong([
      'S&P 500 Momentum Index', 'S&P 500 Quality Index', 'S&P 500 Revenue-Weighted Index', 'Blended - S&P 500 Top 50 Index', 'S&P 500 Ex-Energy Index', 'S&P 500 Minimum Volatility Index', 'S&P 500 Scored & Screened Index',
      'S&P 500 and S&P CME Bitcoin Futures Index 75/25 Blend Index', 'S&P MidCap 400 Pure Value Index', 'S&P MidCap 400 Dividend Aristocrats Index', 'S&P SmallCap 600 Capped Energy Index', 'S&P SmallCap 600 Quality, Value & Momentum Top 90% Multi-Factor Index',
      'Russell 1000 Technology Index', 'Russell 1000 Invesco Dynamic Multifactor Index', 'Russell 3000 Dividend Elite Index', 'Nasdaq-100 Technology SectorTM Index', 'Nasdaq-100 Ex-Tech SectorTM Index', 'Pacer NASDAQ-100 Trendpilot Index',
      'MSCI EAFE 100% Hedged to USD Index', 'MSCI EAFE Index (USD Hedged)', 'MSCI Emerging Markets Factor Mix A-Series Index', 'MSCI ACWI (All Country World Index) ex USA ESG Leaders Index', 'MSCI World Commodity Producers (Net) Index',
      'FTSE All-World ex US High Dividend Yield Index', 'FTSE Global All Cap ex US Choice Index', 'Bloomberg 1-3 Year Global Treasury ex-U.S. Capped Index', 'Bloomberg Global Aggregate ex-USD >$1B: Corporate Bond Index', 'Bloomberg Global Aggregate ex-USD Index (Unhedged)',
    ].map((n) => [n, null]), etf)).toEqual([]);
  });
  it('is still found for the index itself, in all the words the filings use', () => {
    expect(wrong([
      ['S&P 500 Index (USD) (TR)', 'IVV'], ['S&P 500 Index (reflects no deduction for fees, expenses, or taxes)', 'IVV'], ['S&P 500 Index/SSGA Large Cap Index/Russell 1000 Index', 'IVV'], ['S&P 400 MidCap TR', 'IJH'],
      ['Russell 1000 Growth 40 Act Daily Capped Index (Total Return, USD, Unhedged)', 'IWF'], ['Russell Midcap&#174; Growth Index', 'IWP'], ['Russell Midcap&#174; Index', 'IWR'], ['MSCI Emerging Markets IndexSM&#160;', 'EEM'], ['MSCI EAFE Index NTR', 'EFA'],
      ['MSCI ACWI (All Country World Index) ex USA Index', 'ACWX'], ['MSCI ACWI (All Country World Index) ex USA Investable Market Index', 'IXUS'], ['Bloomberg U.S. Aggregate Float Adjusted Index', 'AGG'], ['Bloomberg US Aggregate Index 330', 'AGG'],
      ['Bloomberg Global Aggregate ex-USD Float Adjusted RIC Capped Index Hedged', 'BNDX'], ['Bloomberg Global Aggregate ex\u2011USD Index (Hedged)', 'BNDX'], ['Bloomberg US MBS Float Adjusted Total Return Index', 'MBB'],
      ['Bloomberg U.S. Mortgage Backed Securities Index (USD)', 'MBB'], ['Solactive US 1-3 Year Treasury Bond Index', 'SHY'], ['Bloomberg 1-3 Month U.S. Treasury Bill Index', 'BIL'], ['ICE BofA 0-5 Year US Inflation-Linked Treasury Index', 'STIP'], ['FTSE Emerging Index (Net)', 'VWO'],
    ], etf)).toEqual([]);
  });
  it("isn't taken from a former index of the fund", () => {
    expect(etf('S&P Composite 1500 Index/SSGA Total Stock Market Index/Russell 3000 Index')).toBeNull();
  });
});

describe("the ETF by a fund's own name", () => {
  it('is found only when the name is that of a plain fund on the index', () => {
    expect(wrong([
      ['iShares Core S&P 500 ETF', 'IVV'], ['College Retirement Equities Fund - S&P 500 Index Account', 'IVV'], ['iShares Russell Mid-Cap Growth ETF', 'IWP'], ['Fidelity Series 0-5 Year Inflation-Protected Bond Index Fund', 'STIP'], ['PIMCO Broad U.S. TIPS Index Exchange-Traded Fund', 'SCHP'],
      ['Invesco Equally-Weighted S&P 500 Fund', null], ['iShares Currency Hedged MSCI EAFE ETF', null], ['iShares iBonds Oct 2030 Term TIPS ETF', null], ['iShares Short-Term TIPS Bond Index Fund', null], ['ProShares S&P 500 Bond ETF', null],
      ['ProShares Nasdaq-100 High Income ETF', null], ['ULTRASHORT NASDAQ-100 PROFUND', null], ['iShares 1-3 Year International Treasury Bond ETF', null], ['Xtrackers S&P 500 Growth Scored & Screened ETF', null],
    ], (n) => ofFund(null, n))).toEqual([]);
  });
  it('does not stand against the index on file', () => {
    expect(ofFund('S&P 500 Equal Weight Index', 'CYBER HORNET S&P 500')).toBeNull();
    expect(ofFund('S&P 500 Quality Index', 'Acme S&P 500 ETF')).toBeNull();
    // an index the table doesn't know at all leaves the name to speak
    expect(ofFund('MSCI All Country World ex USA Index', 'State Street SPDR MSCI ACWI ex-US ETF')).toBe('ACWX');
  });
});

/** A database with these funds, that answers only what these two functions ask. */
function files(o: { own?: Record<string, unknown>; fund?: Record<string, unknown>; tickers?: string[] }): JobContext {
  const db = { query: async (sql: string, params: unknown[] = []) => {
    const rows = /FROM share_classes sc JOIN funds x/.test(sql) ? (o.tickers ?? ['IVV', 'IVW']).filter((t) => t === params[0]).map((t) => ({ class_id: `C-${t}`, series_id: `S-${t}` }))
      : /AS by_hand FROM funds/.test(sql) ? [{ name: 'Acme Fund', by_hand: false, ...o.own }]
      : /WHERE sc\.class_id = \$1$/.test(sql.trim()) ? [{ series_id: 'S1', fund_name: 'Acme Fund', classes: 1, net_expense_ratio: 0.001, is_index: true, ...o.fund }] : [];
    return { rows, rowCount: rows.length };
  } };
  return { db, settings: plainSettings(), log: () => undefined } as unknown as JobContext;
}

describe('the fund an index fund is measured against', () => {
  const against = async (index: string, stored: string | null, own?: Record<string, unknown>) => (await indexProxyClassFor(files({ own }), { index_tracked: index, fund_proxy: stored }, 'S1')).label;
  it("isn't the plain index's ETF for a variation, also when an earlier load stored that one", async () => {
    expect(await against('S&P 500 Momentum Index', 'IVV')).toBeNull();
    expect(await against('S&P 500 Index', 'IVV')).toBe('IVV');
    expect(await against('S&P 500 Index', null)).toBe('IVV');
  });
  it('is the one a person entered, before the one the program knows', async () => {
    expect(await against('S&P 500 Momentum Index', 'IVW', { by_hand: true })).toBe('IVW');
    expect(await against('S&P 500 Index', 'IVW', { by_hand: true })).toBe('IVW');
    expect(await against('S&P 500 Index', null, { by_hand: true })).toBe('IVV');
  });
});

describe('an index fund without a fund on the same index', () => {
  const s = plainSettings().screening;
  const input = (o: Partial<ScreenInput>): ScreenInput => ({ classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 30, rank5y: 40, expensePercentile: 20, indexShortfallPerYear: -0.1, trackingError3y: null, score: 10, hasDistributionFee: false, isLowestCostClass: true, ...o });
  const why = 'No other fund on file follows the same index (S&P 500 Momentum Index)';

  it('is told so, by the name of its index', async () => {
    const read = async (index_tracked: string | null) => (await screenInputFor(files({ fund: { index_tracked } }), 'C1', 'index', '2026-09-30', '2026-09-01', undefined, null)).input.noIndexFund;
    expect(await read('S&P 500&#174; Momentum Index (reflects no deduction for fees)')).toBe(why);
    expect(await read(null)).toBe('No other fund on file is known to follow the same index');
  });
  it('passes on its own figures: the missing comparison decides nothing', () => {
    const r = screenIndex(input({ noIndexFund: why }), s);
    expect(r.passed).toBe(true);
    expect(r.tests.find((t) => t.key === 'tracking')).toMatchObject({ pass: true, informational: true, value: null, note: 'Not measured: no other fund on file follows the same index (S&P 500 Momentum Index). This decides nothing' });
    expect(r.flags.some((f) => f.startsWith(`${why}, so the three-year tracking error isn't measured.`))).toBe(true);
    expect(r.flags.join()).not.toMatch(/Not evaluated|benchmark mapping/);
  });
  it('shows the yearly report of the fund itself where there is one', () => {
    const t = screenIndex(input({ noIndexFund: why, ncenTrackingStddev: 0.05, ncenPeriodEnd: '2025-12-31' }), s).tests.find((x) => x.key === 'tracking')!;
    expect(t).toMatchObject({ pass: true, informational: true, value: 0.05 });
    expect(t.note).toMatch(/^No other fund on file follows the same index \(S&P 500 Momentum Index\), so the three-year tracking error isn't measured\. Information only/);
  });
  it('still fails when it stays behind its index, and a missing figure still counts where there is a fund to compare with', () => {
    expect(screenIndex(input({ noIndexFund: why, indexShortfallPerYear: -3 }), s).passed).toBe(false);
    expect(screenIndex(input({}), s).tests.find((t) => t.key === 'tracking')).toMatchObject({ pass: false, dataMissing: true });
  });
});
