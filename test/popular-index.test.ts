import { describe, it, expect } from 'vitest';
import {
  INDEX_CATEGORIES, KIND_RULES, MIN_FUND_ASSETS_USD, RUNNERS_UP, buildIndex, buyableClasses, categoryOf, cleanName, decidedBy, describeChange, ineligibleReason, isEtfClass,
  isInsuranceOrMasterFund, isLargeInstitutionOnly, measured, pickReason, pp, rankFunds, representativeClasses, trackingFromNcen, trackingSteps,
  type NcenYear, type PopularClass, type RankedFund,
} from '../src/lists/popular-index.js';

const key = (name: string) => categoryOf(name)?.key ?? null;
const cls = (over: Partial<PopularClass> = {}): PopularClass => ({ class_id: 'C1', series_id: 'S1', ticker: 'AAAAX', name: 'Acme 500 Index Fund', class_name: 'Investor Shares', family: 'Acme Advisers', registrant_name: 'Acme Funds', vehicle: 'mutual_fund', net_expense_ratio: 0.0004, has_distribution_fee: false, net_assets: 5e9, closed: false, index_tracked: null, ...over });
const yr = (period_end: string, before: number | null, after: number | null = null, sd_before: number | null = 0.05, sd_after: number | null = sd_before): NcenYear => ({ period_end, before, after, sd_before, sd_after });
const opts = { asOfMonth: '2026-10-01', maxDiff: 0.75, maxError: 1.5, singleClassExpensePct: null as number | null };
const fund = (ticker: string, tracking_diff: number, over: Partial<RankedFund> = {}): RankedFund => ({ ...cls({ ticker, class_id: ticker, series_id: `S-${ticker}` }), is_etf: false, gross_diff: tracking_diff + 0.04, tracking_diff, shortfall: tracking_diff < 0 ? -tracking_diff : 0, tracking_error: 0.05, years: 3, latest_period: '2025-12-31', notes: [], ...over });

describe('the indexes on the list', () => {
  it('covers the fourteen common indexes first, then the others with the reason for each', () => {
    expect(INDEX_CATEGORIES.slice(0, 14).map((c) => c.key)).toEqual(['sp500', 'total_us', 'us_mid', 'us_small', 'nasdaq100', 'total_intl', 'developed', 'emerging', 'total_world', 'us_agg', 'short_bond', 'short_treasury', 'tips', 'reits']);
    expect(INDEX_CATEGORIES.slice(0, 14).every((c) => !c.added)).toBe(true);
    const added = INDEX_CATEGORIES.slice(14);
    expect(added.map((c) => c.key)).toEqual(['extended', 'large_growth', 'large_value', 'intl_bond']);
    for (const c of added) expect(c.added, c.key).toMatch(/billion/);
    expect(new Set(INDEX_CATEGORIES.map((c) => c.key)).size).toBe(INDEX_CATEGORIES.length);
  });
  it('places the well-known funds by name', () => {
    const want: Record<string, string> = {
      'Fidelity 500 Index Fund': 'sp500', 'VANGUARD 500 INDEX FUND': 'sp500', 'iShares Core S&P 500 ETF': 'sp500', 'Schwab S&P 500 Index Fund': 'sp500', 'VANGUARD INSTITUTIONAL INDEX FUND': 'sp500', 'State Street(R) SPDR(R) Portfolio S&P 500(R) ETF': 'sp500',
      'VANGUARD TOTAL STOCK MARKET INDEX FUND': 'total_us', 'Fidelity Total Market Index Fund': 'total_us', 'Schwab U.S. Broad Market ETF': 'total_us', 'iShares Russell 3000 ETF': 'total_us', 'Nuveen Equity Index Fund': 'total_us',
      'VANGUARD MID-CAP INDEX FUND': 'us_mid', 'Fidelity Mid Cap Index Fund': 'us_mid', 'iShares Core S&P Mid-Cap ETF': 'us_mid',
      'VANGUARD SMALL-CAP INDEX FUND': 'us_small', 'iShares Russell 2000 ETF': 'us_small', 'Fidelity Small Cap Index Fund': 'us_small',
      'Invesco NASDAQ 100 ETF': 'nasdaq100', 'Victory Nasdaq-100 Index Fund': 'nasdaq100',
      'VANGUARD TOTAL INTERNATIONAL STOCK INDEX FUND': 'total_intl', 'Fidelity Global ex U.S. Index Fund': 'total_intl', 'VANGUARD FTSE ALL-WORLD EX-US INDEX FUND': 'total_intl', 'iShares MSCI ACWI ex U.S. ETF': 'total_intl',
      'VANGUARD DEVELOPED MARKETS INDEX FUND': 'developed', 'Fidelity International Index Fund': 'developed', 'iShares Core MSCI EAFE ETF': 'developed', 'Schwab International Equity ETF': 'developed',
      'VANGUARD EMERGING MARKETS STOCK INDEX FUND': 'emerging', 'iShares Core MSCI Emerging Markets ETF': 'emerging', 'State Street Emerging Markets Equity Index Fund': 'emerging',
      'VANGUARD TOTAL WORLD STOCK INDEX FUND': 'total_world', 'iShares MSCI ACWI ETF': 'total_world',
      'VANGUARD TOTAL BOND MARKET INDEX FUND': 'us_agg', 'Fidelity U.S. Bond Index Fund': 'us_agg', 'iShares Core U.S. Aggregate Bond ETF': 'us_agg', 'Nuveen Bond Index Fund': 'us_agg',
      'VANGUARD SHORT-TERM BOND INDEX FUND': 'short_bond', 'iShares Core 1-5 Year USD Bond ETF': 'short_bond',
      'VANGUARD SHORT-TERM TREASURY INDEX FUND': 'short_treasury', 'iShares 1-3 Year Treasury Bond ETF': 'short_treasury', 'Schwab Short-Term U.S. Treasury ETF': 'short_treasury',
      'Schwab U.S. TIPS ETF': 'tips', 'Fidelity Inflation-Protected Bond Index Fund': 'tips', 'Schwab Treasury Inflation Protected Securities Index Fund': 'tips',
      'VANGUARD REAL ESTATE INDEX FUND': 'reits', 'Schwab U.S. REIT ETF': 'reits', 'Fidelity Real Estate Index Fund': 'reits',
      'VANGUARD EXTENDED MARKET INDEX FUND': 'extended', 'Fidelity Extended Market Index Fund': 'extended',
      'VANGUARD GROWTH INDEX FUND': 'large_growth', 'iShares Russell 1000 Growth ETF': 'large_growth', 'Fidelity Large Cap Growth Index Fund': 'large_growth',
      'VANGUARD VALUE INDEX FUND': 'large_value', 'iShares Russell 1000 Value ETF': 'large_value', 'Fidelity Large Cap Value Index Fund': 'large_value',
      'VANGUARD TOTAL INTERNATIONAL BOND INDEX FUND': 'intl_bond', 'iShares Core International Aggregate Bond ETF': 'intl_bond',
    };
    for (const [name, k] of Object.entries(want)) expect(key(name), name).toBe(k);
  });
  it('keeps out funds that follow something other than the plain index', () => {
    for (const name of [
      'Invesco S&P 500 Equal Weight ETF', 'Invesco S&P 500 Momentum ETF', 'Invesco S&P 500 GARP ETF', 'SP Funds S&P 500 Sharia Industry Exclusions ETF', 'ProShares Ultra S&P500 2x',
      'Pacer US Small Cap Cash Cows 100 ETF', 'Invesco FTSE RAFI Emerging Markets ETF', 'iShares MSCI Emerging Markets ex China ETF', 'iShares MSCI India Small-Cap ETF',
      'VANGUARD TOTAL BOND MARKET II INDEX FUND', 'VANGUARD TAX-EXEMPT BOND INDEX FUND', 'iShares U.S. Securitized Bond Index Fund', 'VANGUARD INTERMEDIATE-TERM BOND INDEX FUND',
      'VANGUARD SHORT-TERM INFLATION-PROTECTED SECURITIES INDEX FUND', 'iShares 0-5 Year TIPS Bond ETF', 'State Street SPDR Bloomberg 1-10 Year TIPS ETF', 'FlexShares iBoxx 3-Year Target Duration TIPS Index Fund',
      'iShares 0-3 Month Treasury Bond ETF', 'The Real Estate Select Sector SPDR Fund', 'VANGUARD GLOBAL EX-U.S. REAL ESTATE INDEX FUND', 'iShares Mortgage Real Estate ETF',
      'VANGUARD MEGA CAP GROWTH INDEX FUND', 'VANGUARD HIGH DIVIDEND YIELD INDEX FUND', 'VANGUARD INSTITUTIONAL TOTAL STOCK MARKET INDEX FUND', 'Fidelity Contrafund',
    ]) expect(key(name), name).toBeNull();
    expect(key('iShares S&P 500 Growth ETF')).toBe('large_growth');
    expect(key('VANGUARD S&P 500 VALUE INDEX FUND')).toBe('large_value');
    expect(key('VANGUARD RUSSELL 2000 GROWTH INDEX FUND')).toBeNull();
    expect(key('Fidelity Total International Index Fund')).toBe('total_intl');
    expect(key('Fidelity International Bond Index Fund')).toBe('intl_bond');
  });
  it('reads "Index Fund" as part of a name, not as "ex-U.S."', () => {
    expect(key('Schwab Total Stock Market Index Fund')).toBe('total_us');
    expect(key('State Street Aggregate Bond Index Fund')).toBe('us_agg');
    expect(cleanName('State  Street(R) SPDR(R) Portfolio S&P 500(R) ETF')).toBe('State Street SPDR Portfolio S&P 500 ETF');
  });
});

describe('only share classes a plan can buy, with no 12b-1 fee', () => {
  it('says why a class is out', () => {
    expect(ineligibleReason(cls())).toBeNull();
    expect(ineligibleReason(cls({ ticker: null }))).toBe('no ticker');
    expect(ineligibleReason(cls({ ticker: 'QCEQFX' }))).toBe('no ticker');
    expect(ineligibleReason(cls({ has_distribution_fee: true }))).toMatch(/12b-1/);
    expect(ineligibleReason(cls({ net_expense_ratio: 0 }))).toBe('an internal share class');
    expect(ineligibleReason(cls({ name: 'Fidelity Series Total Market Index Fund' }))).toBe('an internal share class');
    expect(ineligibleReason(cls({ name: 'VIP INDEX 500 PORTFOLIO' }))).toMatch(/insurance contracts or to other funds/);
    expect(ineligibleReason(cls({ name: 'Nasdaq-100 Index Fund', family: 'Variable Annuity Life Insurance Co' }))).toMatch(/insurance contracts/);
    expect(ineligibleReason(cls({ class_name: 'Institutional Plus Shares' }))).toMatch(/very large institutions/);
    expect(ineligibleReason(cls({ class_name: 'Institutional Select Shares' }))).toMatch(/very large institutions/);
    expect(ineligibleReason(cls({ name: 'ProShares Ultra S&P500', family: 'ProShare Advisors' }))).toBe('leveraged or inverse');
    expect(ineligibleReason(cls({ closed: true }))).toBe('closed to new investors');
    expect(ineligibleReason(cls({ net_assets: MIN_FUND_ASSETS_USD - 1 }))).toBe('fund assets under $1 billion');
    expect(ineligibleReason(cls({ class_name: 'Institutional Shares' }))).toBeNull();
    expect(isLargeInstitutionOnly('Institutional Shares')).toBe(false);
    expect(isInsuranceOrMasterFund('S&P 500 Index Master Portfolio', null)).toBe(true);
    expect(isInsuranceOrMasterFund('Fidelity 500 Index Fund', 'Fidelity Concord Street Trust', 'Fidelity Management & Research')).toBe(false);
  });
  it('lets the cheapest buyable class stand for the fund; at the same expense a mutual fund class, then the ETF class, then an Institutional class', () => {
    const classes = [
      cls({ class_id: 'adm', ticker: 'VIMAX', class_name: 'Admiral Shares', net_expense_ratio: 0.0005, vehicle: 'etf' }),
      cls({ class_id: 'etf', ticker: 'VO', class_name: 'ETF Shares', net_expense_ratio: 0.0003, vehicle: 'etf' }),
      cls({ class_id: 'ins', ticker: 'VMCIX', class_name: 'Institutional Shares', net_expense_ratio: 0.0003, vehicle: 'etf' }),
      cls({ class_id: 'plus', ticker: 'VMCPX', class_name: 'Institutional Plus Shares', net_expense_ratio: 0.0002, vehicle: 'etf' }),
      cls({ class_id: 'inv', ticker: 'VIMSX', class_name: 'Investor Shares', net_expense_ratio: 0.0017, vehicle: 'etf' }),
    ];
    expect(representativeClasses(classes).map((c) => c.ticker)).toEqual(['VO']);
    expect(buyableClasses(classes).get('S1')!.map((c) => c.ticker)).toEqual(['VO', 'VMCIX', 'VIMAX', 'VIMSX']);
    expect(representativeClasses([...classes, cls({ class_id: 'x', ticker: 'VIMZX', class_name: 'Advantage Shares', net_expense_ratio: 0.0003, vehicle: 'etf' })]).map((c) => c.ticker)).toEqual(['VIMZX']);
    expect(isEtfClass('etf', 'Admiral Shares', 'VIMAX')).toBe(false);
    expect(isEtfClass('etf', 'ETF Shares', 'VO')).toBe(true);
    expect(isEtfClass('etf', null, 'IVV')).toBe(true);
    expect(isEtfClass('mutual_fund', 'Class K', 'WFSPX')).toBe(false);
  });
});

describe('tracking, from the funds\' own Form N-CEN reports', () => {
  it('averages the before-expense difference and the tracking error over the three latest fiscal years', () => {
    const t = trackingFromNcen([yr('2023-02-28', -0.005, -0.018, 0.048), yr('2024-02-29', 0.0172, -0.0025, 0.063), yr('2025-02-28', -0.0019, -0.0197, 0.035), yr('2026-02-28', 0.0033, -0.0142, 0.028)], opts);
    expect(t.years).toBe(3);
    expect(t.periods).toEqual(['2026-02-28', '2025-02-28', '2024-02-29']);
    expect(t.gross).toBeCloseTo((0.0172 - 0.0019 + 0.0033) / 3, 4);
    expect(t.error).toBeCloseTo((0.063 + 0.035 + 0.028) / 3, 4);
    expect(t.notes).toEqual([]);
  });
  it('gives a share class the fund\'s before-expense difference less its own expense ratio, and never a negative shortfall', () => {
    const t = trackingFromNcen([yr('2023-12-31', 0.09), yr('2024-12-31', 0.01), yr('2025-12-31', 0.02)], opts);
    const m = measured(cls({ net_expense_ratio: 0.0003 }), t)!;
    expect(m.gross_diff).toBeCloseTo(0.04, 4);
    expect(m.tracking_diff).toBeCloseTo(0.01, 4);
    expect(m.shortfall).toBe(0);
    expect(measured(cls({ net_expense_ratio: 0.0017 }), t)!.tracking_diff).toBeCloseTo(-0.13, 4);
    expect(measured(cls({ net_expense_ratio: 0.0017 }), t)!.shortfall).toBeCloseTo(0.13, 4);
  });
  it('adds the expense ratio back when a one-class fund reported the same figure before and after expenses', () => {
    const t = trackingFromNcen([yr('2024-03-31', 0.03, -0.03), yr('2025-03-31', -0.04, -0.04), yr('2026-03-31', -0.02, -0.02)], { ...opts, singleClassExpensePct: 0.03 });
    expect(t.gross).toBeCloseTo((0.03 - 0.01 + 0.01) / 3, 4);
    expect(t.notes.join(' ')).toMatch(/for 2026-03 and 2025-03 the fund reported the same figure before and after expenses/);
    expect(trackingFromNcen([yr('2024-03-31', 0.03, -0.03), yr('2025-03-31', -0.04, -0.04), yr('2026-03-31', -0.02, -0.02)], opts).gross).toBeCloseTo(-0.01, 4);
  });
  it('leaves out a year that is not believable, and needs two usable years of three', () => {
    const t = trackingFromNcen([yr('2023-12-31', -0.03), yr('2024-12-31', 1.65, 1.55, 18, 18), yr('2025-12-31', -0.23)], opts);
    expect(t.years).toBe(2);
    expect(t.gross).toBeCloseTo(-0.13, 4);
    expect(t.notes.join(' ')).toMatch(/the reported difference for 2024-12 \(1\.65\) was not believable and was left out/);
    const bad = trackingFromNcen([yr('2023-12-31', -0.03), yr('2024-12-31', 1.65), yr('2025-12-31', -2.2)], opts);
    expect(bad.gross).toBeNull();
    expect(bad.unmeasured).toMatch(/not believable in two of the three latest years/);
    const fixed = trackingFromNcen([yr('2023-03-31', -0.13, -0.03, 11.9, 0.067), yr('2024-03-31', 0.0, -0.03), yr('2025-03-31', 0.01, -0.02)], { ...opts, asOfMonth: '2025-10-01', singleClassExpensePct: 0.03 });
    expect(fixed.years).toBe(3);
    expect(fixed.gross).toBeCloseTo((0 + 0 + 0.01) / 3, 4);
    expect(fixed.notes.join(' ')).toMatch(/for 2023-03 the before-expense figures were not believable/);
  });
  it('leaves out a tracking error that is not believable but keeps the year, and lets a reported zero stand', () => {
    const t = trackingFromNcen([yr('2023-06-30', 0.02, -0.01, 0.04), yr('2024-06-30', -0.02, -0.05, 11.07), yr('2025-06-30', 0.01, -0.02, 0.05)], { ...opts, asOfMonth: '2025-10-01' });
    expect(t.years).toBe(3);
    expect(t.error).toBeCloseTo(0.045, 4);
    expect(t.notes.join(' ')).toMatch(/tracking error for 2024-06 \(11\.07\) was not believable/);
    expect(trackingFromNcen([yr('2023-10-31', -0.01, null, 0), yr('2024-10-31', -0.04, null, 0), yr('2025-10-31', 0.01, null, 0)], opts).error).toBe(0);
    expect(trackingFromNcen([yr('2023-10-31', -0.01, null, null), yr('2024-10-31', -0.04, null, null), yr('2025-10-31', 0.01, null, null)], opts).error).toBeNull();
  });
  it('does not measure a fund with fewer than three fiscal years, or with stale reports', () => {
    expect(trackingFromNcen([], opts).unmeasured).toMatch(/no index tracking figures/);
    expect(trackingFromNcen([yr('2024-12-31', 0.01), yr('2025-12-31', 0.02)], opts).unmeasured).toMatch(/fewer than three fiscal years/);
    expect(trackingFromNcen([yr('2021-12-31', 0.01), yr('2022-12-31', 0.01), yr('2023-12-31', 0.02)], opts).unmeasured).toMatch(/latest Form N-CEN tracking figures are for the year ended 2023-12-31/);
    expect(trackingFromNcen([yr('2025-12-31', 0.02), yr('2025-12-31', 0.03), yr('2024-12-31', 0.01)], opts).unmeasured).toMatch(/fewer than three/);
  });
  it('allows foreign stock funds the wide yearly swings that fair-value pricing causes', () => {
    const vanguardEmerging = [yr('2023-10-31', -0.043, -0.3646, 9.6), yr('2024-10-31', -1.5311, -1.8948, 8.36), yr('2025-10-31', 0.5606, 0.2073, 12.33)];
    const rules = KIND_RULES.foreign_stock;
    const t = trackingFromNcen(vanguardEmerging, { asOfMonth: '2026-10-01', maxDiff: rules.maxDiff, maxError: rules.maxError, singleClassExpensePct: null });
    expect(t.years).toBe(3);
    expect(t.gross).toBeCloseTo(-0.3378, 3);
    const asUs = trackingFromNcen(vanguardEmerging, opts);
    expect(asUs.years).toBe(2);
    expect(asUs.error).toBeNull();
    expect(asUs.notes.join(' ')).toMatch(/difference for 2024-10 \(-1\.53\) was not believable/);
  });
});

describe('ranking: tracking, then net expense ratio, then fund assets', () => {
  it('compares shortfalls in whole steps, so funds a few hundredths apart are level and the cheaper one wins', () => {
    const cheap = fund('FXAIX', -0.004, { net_expense_ratio: 0.0001, net_assets: 832e9 });
    const big = fund('VOO', -0.032, { net_expense_ratio: 0.0003, net_assets: 1671e9, is_etf: true });
    const mid = fund('SPYM', -0.027, { net_expense_ratio: 0.0002, net_assets: 154e9, is_etf: true });
    const lag = fund('WFSPX', -0.16, { net_expense_ratio: 0.0001, net_assets: 59e9 });
    expect(trackingSteps(cheap, 'us_stock')).toEqual(trackingSteps(big, 'us_stock'));
    const ranked = rankFunds([lag, big, mid, cheap], 'us_stock');
    expect(ranked.map((f) => f.ticker)).toEqual(['FXAIX', 'SPYM', 'VOO', 'WFSPX']);
    expect(decidedBy(ranked[0]!, ranked[1]!, 'us_stock')).toBe('a lower net expense ratio (0.01% against 0.02% for SPYM)');
    expect(decidedBy(ranked[2]!, ranked[3]!, 'us_stock')).toBe('closer to its index (-0.03% a year against -0.16% for WFSPX)');
  });
  it('then compares tracking error in wide steps, then expense, then assets, then ticker', () => {
    const steady = fund('AAAAX', -0.01, { tracking_error: 0.1 }); const shaky = fund('BBBBX', -0.01, { tracking_error: 0.72, net_expense_ratio: 0.0001 });
    expect(rankFunds([shaky, steady], 'us_stock').map((f) => f.ticker)).toEqual(['AAAAX', 'BBBBX']);
    expect(decidedBy(steady, shaky, 'us_stock')).toMatch(/steadier tracking \(tracking error 0\.10 percentage points against 0\.72 for BBBBX\)/);
    const unknown = fund('CCCCX', -0.01, { tracking_error: null, net_expense_ratio: 0.0001 });
    expect(rankFunds([unknown, steady], 'us_stock')[0]!.ticker).toBe('AAAAX');
    expect(decidedBy(steady, unknown, 'us_stock')).toMatch(/where CCCCX reported none/);
    expect(trackingSteps(fund('X', -0.01, { tracking_error: 0.35 }), 'us_stock')[1]).toBe(0);
    const small = fund('DDDDX', -0.01, { net_assets: 2e9 }); const large = fund('EEEEX', -0.02, { net_assets: 90e9 });
    expect(rankFunds([small, large], 'us_stock')[0]!.ticker).toBe('EEEEX');
    expect(decidedBy(large, small, 'us_stock')).toBe('the larger fund ($90 billion against $2.0 billion for DDDDX)');
    expect(rankFunds([fund('ZZZZX', -0.01), fund('MMMMX', -0.01)], 'us_stock')[0]!.ticker).toBe('MMMMX');
  });
  it('gives no credit for beating the index, and does not compare tracking error for foreign stock funds', () => {
    const ahead = fund('SPEM', 0.2, { net_expense_ratio: 0.0007, tracking_error: 2.1 }); const behind = fund('VWO', -0.4, { net_expense_ratio: 0.0006, tracking_error: 10.1 });
    expect(rankFunds([ahead, behind], 'foreign_stock')[0]!.ticker).toBe('VWO');
    expect(trackingSteps(behind, 'foreign_stock')).toEqual([0, 0]);
    expect(trackingSteps(fund('PXH', -1.06), 'foreign_stock')[0]).toBe(2);
    expect(KIND_RULES.foreign_stock.errorBand).toBeNull();
    expect(KIND_RULES.us_stock).toMatchObject({ shortfallBand: 0.05, errorBand: 0.5 });
    expect(KIND_RULES.bond).toMatchObject({ shortfallBand: 0.05, errorBand: 2 });
  });
  it('explains the pick in a sentence', () => {
    const ranked = rankFunds([fund('FXAIX', -0.004, { net_expense_ratio: 0.0001, net_assets: 832e9, gross_diff: 0.006 }), fund('SPYM', -0.027, { net_expense_ratio: 0.0002 })], 'us_stock');
    const why = pickReason(ranked, 'us_stock');
    expect(why).toMatch(/^Returned 0\.00% a year against its index after expenses over its three latest fiscal years \(through December 2025; \+0\.01% before expenses, as reported on Form N-CEN\), tracking error 0\.05 percentage points, net expense 0\.01%, fund assets \$832 billion\./);
    expect(why).toMatch(/Level with SPYM on tracking \(shortfalls within the same 0\.05-point step\); ahead of SPYM on a lower net expense ratio/);
    expect(pickReason([fund('VEA', -0.04), fund('IEFA', -0.26, { net_expense_ratio: 0.0007 })], 'foreign_stock')).toMatch(/shown, not compared: it mostly reflects fair-value pricing[\s\S]*fair-value pricing moves a foreign stock fund's yearly figure by more than that/);
    expect(pickReason([fund('ONLYX', -0.02)], 'bond')).toMatch(/The only fund measured for this index\.$/);
    expect(pp(-0.004)).toBe('0.00%'); expect(pp(0.2)).toBe('+0.20%'); expect(pp(-0.398)).toBe('-0.40%');
  });
});

describe('one index, built from its share classes and their funds\' reports', () => {
  const sp = INDEX_CATEGORIES[0]!;
  const three = (b: number): NcenYear[] => [yr('2023-12-31', b), yr('2024-12-31', b), yr('2025-12-31', b)];
  const classes = [
    cls({ class_id: 'a1', series_id: 'A', ticker: 'AAAAX', net_expense_ratio: 0.0002, net_assets: 50e9 }), cls({ class_id: 'a2', series_id: 'A', ticker: 'AAA', class_name: 'ETF Shares', net_expense_ratio: 0.0003, net_assets: 50e9 }),
    cls({ class_id: 'b1', series_id: 'B', ticker: 'BBBBX', net_expense_ratio: 0.0002, net_assets: 80e9 }),
    cls({ class_id: 'c1', series_id: 'C', ticker: 'CCCCX', net_expense_ratio: 0.0001, net_assets: 9e9 }),
    cls({ class_id: 'd1', series_id: 'D', ticker: 'DDDDX', net_expense_ratio: 0.0001, has_distribution_fee: true }),
    cls({ class_id: 'e1', series_id: 'E', ticker: 'EEEEX', net_expense_ratio: 0.0005 }),
  ];
  const ncen = new Map<string, NcenYear[]>([['A', three(0.0)], ['B', three(0.01)], ['C', three(-0.2)], ['E', [yr('2025-12-31', 0)]]]);
  const count = new Map([['A', 2], ['B', 1], ['C', 1], ['D', 1], ['E', 1]]);
  it('ranks the funds a plan can buy, counts the rest, and lists each fund\'s other classes', () => {
    const r = buildIndex(sp, classes, ncen, count, '2026-10-01');
    expect(r).toMatchObject({ classes: 6, funds: 4, measured: 3 });
    expect(r.ranked.map((f) => f.ticker)).toEqual(['BBBBX', 'AAAAX', 'CCCCX']);
    expect(r.ranked[1]!.other_classes).toBe('AAA (ETF shares, 0.03%)');
    expect(r.unmeasured).toEqual([{ ticker: 'EEEEX', series_id: 'E', why: 'fewer than three fiscal years of Form N-CEN tracking figures' }]);
    expect(r.reason).toMatch(/Level with AAAAX on tracking[\s\S]*the larger fund/);
    expect(RUNNERS_UP).toBe(3);
  });
  it('says why an index has no pick', () => {
    expect(buildIndex(sp, [], ncen, count, '2026-10-01').reason).toBe('No index fund in the database follows this index by name.');
    expect(buildIndex(sp, [classes[4]!], ncen, count, '2026-10-01').reason).toMatch(/^None of the 1 share classes that follow this index is one a plan can buy/);
    expect(buildIndex(sp, [classes[5]!], ncen, count, '2026-10-01').reason).toBe('None of the 1 fund a plan can buy could be measured: EEEEX: fewer than three fiscal years of Form N-CEN tracking figures.');
  });
  it('records what changed since the previous rebuild, and why', () => {
    const r = buildIndex(sp, classes, ncen, count, '2026-10-01');
    expect(describeChange(r, null, false, classes)).toEqual({ change: 'added', reason: 'First rebuild.' });
    expect(describeChange(r, null, true, classes)).toEqual({ change: 'added', reason: 'The index had no pick on the previous rebuild.' });
    expect(describeChange(r, { class_id: 'b1', ticker: 'BBBBX' }, true, classes)).toEqual({ change: 'kept', reason: null });
    expect(describeChange(r, { class_id: 'a1', ticker: 'AAAAX' }, true, classes)).toEqual({ change: 'replaced', reason: 'BBBBX now ranks ahead of AAAAX on the larger fund ($80 billion against $50 billion for AAAAX).' });
    expect(describeChange(r, { class_id: 'd1', ticker: 'DDDDX' }, true, classes)).toEqual({ change: 'replaced', reason: 'DDDDX dropped out: carries a 12b-1 or other distribution fee.' });
    expect(describeChange(r, { class_id: 'e1', ticker: 'EEEEX' }, true, classes).reason).toBe('EEEEX dropped out: fewer than three fiscal years of Form N-CEN tracking figures.');
    expect(describeChange(r, { class_id: 'gone', ticker: 'GONEX' }, true, classes).reason).toBe('GONEX dropped out: is no longer an active index fund in the database.');
    const dearer = classes.map((c) => (c.class_id === 'a1' ? { ...c, net_expense_ratio: 0.0009 } : c));
    const onlyA = buildIndex(sp, dearer.filter((c) => c.series_id === 'A'), ncen, count, '2026-10-01');
    expect(onlyA.ranked[0]!.ticker).toBe('AAA');
    expect(describeChange(onlyA, { class_id: 'a1', ticker: 'AAAAX' }, true, dearer).reason).toBe('AAA is now the cheapest share class of the same fund a plan can buy.');
    const withB = buildIndex(sp, dearer, ncen, count, '2026-10-01');
    expect(describeChange(withB, { class_id: 'a1', ticker: 'AAAAX' }, true, dearer).reason).toBe('BBBBX now ranks ahead of AAA (the same fund as AAAAX) on a lower net expense ratio (0.02% against 0.03% for AAA).');
    const empty = buildIndex(sp, [], ncen, count, '2026-10-01');
    expect(describeChange(empty, { class_id: 'b1', ticker: 'BBBBX' }, true, classes)).toMatchObject({ change: 'removed' });
    expect(describeChange(empty, null, true, classes)).toEqual({ change: 'empty', reason: null });
  });
});

