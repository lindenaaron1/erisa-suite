import { describe, it, expect } from 'vitest';
import { chooseSource, differsBeyond } from '../src/data/returns.js';
import { chooseForYear, compound, PUBLISHED_MATCH } from '../src/data/return-choice.js';
import { ownVendorPattern, OWN_VENDOR_STEADY_SHARE } from '../src/data/return-corrections.js';

const m = (y: number, mo: number) => `${y}-${String(mo).padStart(2, '0')}-01`;

describe('which monthly return wins', () => {
  it('uses the SEC figure where both exist, keeps the vendor figure beside it, and lets the vendor fill a month the SEC lacks', () => {
    const r = chooseSource([
      { month: m(2025, 1), ret: 0.02, source: 'nport' }, { month: m(2025, 1), ret: 0.05, source: 'tiingo' },
      { month: m(2025, 2), ret: 0.01, source: 'tiingo' },
    ], { preferVendor: true, secFirstWithinPct: 0.25 });
    expect(r).toEqual([{ month: m(2025, 1), ret: 0.02, source: 'nport', vendorRet: 0.05 }, { month: m(2025, 2), ret: 0.01, source: 'tiingo' }]);
  });
  it('treats an SEC placeholder zero as missing: the vendor figure stands, and with no vendor figure the month is missing', () => {
    expect(chooseSource([{ month: m(2026, 6), ret: 0, source: 'nport' }, { month: m(2026, 6), ret: -0.0598, source: 'tiingo' }], { preferVendor: true })).toEqual([{ month: m(2026, 6), ret: -0.0598, source: 'tiingo' }]);
    expect(chooseSource([{ month: m(2026, 6), ret: 0, source: 'nport' }], { preferVendor: true })).toEqual([]);
    expect(chooseSource([{ month: m(2026, 6), ret: 0, source: 'nport' }, { month: m(2026, 6), ret: 0.01, source: 'extended' }], { preferVendor: true })[0]!.source).toBe('extended');
    expect(chooseSource([{ month: m(2026, 6), ret: 0, source: 'tiingo' }], { preferVendor: true })).toEqual([{ month: m(2026, 6), ret: 0, source: 'tiingo' }]);
  });
  it('a month entered by hand and a money market filing still outrank both', () => {
    const rows = [{ month: m(2025, 1), ret: 0.02, source: 'nport' }, { month: m(2025, 1), ret: 0.05, source: 'tiingo' }];
    expect(chooseSource([...rows, { month: m(2025, 1), ret: 0.004, source: 'nmfp' }], { preferVendor: true }, undefined, new Set([m(2025, 1)]))[0]!.source).toBe('nmfp');
    expect(chooseSource([...rows, { month: m(2025, 1), ret: 0.03, source: 'manual' }], { preferVendor: true })[0]!.source).toBe('manual');
  });
  it('flags a month only beyond 0.25 point', () => {
    expect(differsBeyond(0.0100, 0.0125, 0.25)).toBe(false);
    expect(differsBeyond(0.0100, 0.0126, 0.25)).toBe(true);
  });

  const year = (secFlagged: number, vendorFlagged: number, others = 0.01) => Array.from({ length: 12 }, (_, i) => ({ month: m(2024, i + 1), base: i === 5 ? secFlagged : others, vendor: i === 5 ? vendorFlagged : others, flagged: i === 5, own: true }));
  it('the published calendar-year return decides (CAPTX 2024: used -12.84%, vendor 11.07%, published 11.07%)', () => {
    const months = year(-0.20, 0.004, 0.009);
    const vendorYear = compound(months.map((x) => (x.flagged ? x.vendor : x.base)));
    const c = chooseForYear({ months, published: [vendorYear + 0.001] });
    expect(c).toMatchObject({ used: 'vendor', basis: 'published-vendor' });
    expect(chooseForYear({ months, published: [compound(months.map((x) => x.base))] })).toMatchObject({ used: 'sec', basis: 'published-sec' });
  });
  it('when it cannot be confirmed the SEC figure wins: no published return, neither matches, or a year the class did not hold in full', () => {
    const months = year(-0.20, 0.004);
    expect(chooseForYear({ months, published: [] })).toMatchObject({ used: 'sec', basis: 'no-published' });
    expect(chooseForYear({ months, published: [0.9] })).toMatchObject({ used: 'sec', basis: 'published-neither' });
    expect(chooseForYear({ months: months.slice(1), published: [0.1] })).toMatchObject({ used: 'sec', basis: 'incomplete-year' });
    expect(chooseForYear({ months: months.map((x, i) => (i === 0 ? { ...x, own: false } : x)), published: [0.1] })).toMatchObject({ basis: 'incomplete-year' });
    const both = year(0.010, 0.012);
    const s = compound(both.map((x) => x.base));
    expect(chooseForYear({ months: both, published: [s + 0.001] })).toMatchObject({ used: 'sec', basis: 'published-sec' });
    expect(PUBLISHED_MATCH).toBe(0.005);
  });
});

describe('the sales-charge pattern when every share class carries a load', () => {
  const madison = Array.from({ length: 36 }, (_, i) => ({ month: m(2023 + Math.floor(i / 12), (i % 12) + 1), vendor: i % 3 === 0 ? -0.02 : 0.015, reported: (i % 3 === 0 ? -0.02 : 0.015) - 0.058 }));
  it('uses the class own vendor figure in every month of a steady pattern', () => {
    const out = ownVendorPattern(madison);
    expect(out.size).toBe(36);
    expect(out.get(m(2023, 2))).toBe(0.015);
  });
  it('leaves an ETF whose market price swings around its net asset value in both directions alone', () => {
    const etf = Array.from({ length: 36 }, (_, i) => ({ month: m(2023 + Math.floor(i / 12), (i % 12) + 1), vendor: 0.01 + (i % 2 === 0 ? 0.008 : -0.008), reported: 0.01 }));
    expect(ownVendorPattern(etf).size).toBe(0);
    expect(OWN_VENDOR_STEADY_SHARE).toBe(0.75);
  });
  it('needs at least three months of the pattern, ignores placeholder zeros, and never takes a gap above seven points', () => {
    expect(ownVendorPattern(madison.slice(0, 2)).size).toBe(0);
    const withZero = [...madison.slice(0, 5), { month: m(2026, 1), vendor: 0.01, reported: 0 }];
    expect(ownVendorPattern(withZero).has(m(2026, 1))).toBe(false);
    const big = [...madison.slice(0, 5), { month: m(2026, 2), vendor: 0.09, reported: 0.0 + 0.001 }];
    expect(ownVendorPattern(big).has(m(2026, 2))).toBe(false);
  });
});

describe('no score on a copy of another class history', () => {
  const base = { seriesId: 'S1', groupCode: 'US_LARGE_BLEND', isRegistered: true, benchmark: null, riskFree: [] as number[], netExpenseRatio: 0.005, netAssets: 1e9, managerTenureYears: 10, outsideAssetClassPct: 0, styleConsistent: true };
  const rets = Array.from({ length: 60 }, (_, i) => 0.01 + (i % 7) * 0.001);
  const peers = Array.from({ length: 6 }, (_, k) => ({ ...base, classId: `P${k}`, historyMonths: 60, returns: rets.map((r) => r + k * 0.0001), riskFree: rets.map(() => 0) }));
  it('a class with no return of its own is unscored with the reason, and is no one\'s peer', async () => {
    const { scoreGroup, NO_OWN_RETURNS } = await import('../src/engine/score.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const s = defaultSettings().scoring;
    const copy = { ...base, classId: 'COPY', historyMonths: 60, returns: rets, riskFree: rets.map(() => 0), hasOwnReturns: false };
    const r = scoreGroup([...peers, copy], s);
    expect(r.find((x) => x.classId === 'COPY')).toMatchObject({ scored: false, unscoredReason: NO_OWN_RETURNS });
    expect(NO_OWN_RETURNS).toBe('No returns of its own on file');
    const without = scoreGroup(peers, s);
    expect(r.filter((x) => x.classId !== 'COPY').map((x) => x.score)).toEqual(without.map((x) => x.score));
  });
  it('a class whose inception date is after the scoring month is not scored', async () => {
    const { scoreGroup } = await import('../src/engine/score.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const r = scoreGroup([...peers, { ...base, classId: 'ACOR', historyMonths: 60, returns: rets, riskFree: rets.map(() => 0), inceptionAfterMonth: '2026-12-09' }], defaultSettings().scoring);
    expect(r.find((x) => x.classId === 'ACOR')).toMatchObject({ scored: false, unscoredReason: 'Not yet launched in the scoring month (inception December 9, 2026)' });
  });
});

describe('missing months, the five-year gap, the launch date', () => {
  it('names the missing month instead of "not yet reported"', async () => {
    const { missingInWindow } = await import('../src/scoring/score-job.js');
    const { missingMonthsReason, MISSING_MONTH_REASON } = await import('../src/engine/score.js');
    const months = Array.from({ length: 40 }, (_, i) => ({ month: m(2023 + Math.floor((i + 6) / 12), ((i + 6) % 12) + 1) })).filter((p) => p.month !== m(2026, 9));
    expect(months.at(-1)!.month).toBe(m(2026, 10));
    expect(missingInWindow(months, m(2026, 10), 36)).toEqual([m(2026, 9)]);
    expect(missingInWindow(months.filter((p) => p.month !== m(2026, 10)), m(2026, 10), 36)).toEqual([]);
    expect(missingInWindow([{ month: m(2026, 9) }, { month: m(2026, 10) }], m(2026, 10), 36)).toEqual([]);
    expect(missingMonthsReason([m(2026, 9)])).toBe(`${MISSING_MONTH_REASON} for September 2026 within the 36 months to the scoring month (neither the SEC nor the price vendor has it)`);
    expect(missingMonthsReason([m(2023, 11), m(2023, 12), m(2024, 1), m(2024, 2)])).toContain('November 2023, December 2023, January 2024 and 1 more');
  });
  it('a scored fund more than five years old with a gap: the 5-year test is not evaluated, does not count, and is flagged', async () => {
    const { screenFund, FIVE_YEAR_GAP_FLAG } = await import('../src/engine/screen.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const s = defaultSettings().screening;
    const base = { classId: 'X', fundType: 'active' as const, yearsSinceInception: 16, rank3y: 30, rank5y: null, expensePercentile: 40, hasDistributionFee: false, isLowestCostClass: true, indexShortfallPerYear: null, trackingError3y: null, score: 20 };
    const r = screenFund({ ...base, fiveYearRecordGap: true }, s);
    const t = r.tests.find((x) => x.key === 'rank5y')!;
    expect(t).toMatchObject({ pass: true, informational: true, gapReview: true });
    expect(t.note).toContain('Not evaluated: the fund is 16.0 years old, but its 5-year record has a gap');
    expect(r.flags.some((f) => f.startsWith(FIVE_YEAR_GAP_FLAG))).toBe(true);
    const young = screenFund({ ...base, yearsSinceInception: 3.5, rank3y: 70 }, s).tests.find((x) => x.key === 'rank5y')!;
    expect(young).toMatchObject({ pass: false, value: 70 });
    expect(young.note).toContain('Under 5 years of history; judged on the 3-year record');
  });
  it('with no prospectus date the first month on record makes the fund "at least" that old', async () => {
    const { screenFund } = await import('../src/engine/screen.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const r = screenFund({ classId: 'X', fundType: 'active', yearsSinceInception: 7.08, inceptionOnRecordSince: '2019-08-01', rank3y: 30, rank5y: 30, expensePercentile: 40, hasDistributionFee: false, isLowestCostClass: true, indexShortfallPerYear: null, trackingError3y: null, score: 20 }, defaultSettings().screening);
    expect(r.tests.find((x) => x.key === 'history')!.note).toBe('At least 7.1 years (on record since August 2019; inception date not on file)');
  });
  it('the score criterion note says the 5-year record has a gap for a fund with five years of history', async () => {
    const { scoreGroup, FIVE_YEAR_GAP_NOTE } = await import('../src/engine/score.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const rets = Array.from({ length: 40 }, (_, i) => 0.01 + (i % 5) * 0.001);
    const mk = (id: string, history: number, k: number) => ({ classId: id, seriesId: id, groupCode: 'US_LARGE_BLEND', isRegistered: true, historyMonths: history, returns: rets.map((r) => r + k * 0.0002), benchmark: null, riskFree: rets.map(() => 0), netExpenseRatio: 0.005, netAssets: 1e9, managerTenureYears: 10, outsideAssetClassPct: 0, styleConsistent: true });
    // KIND has every month since it began, which counted to today is over 60
    const r = scoreGroup([{ ...mk('OLD', 90, 1), fiveYearGap: true }, mk('NEW', 40, 2), { ...mk('KIND', 62, 6), fiveYearGap: false }, mk('A', 40, 3), mk('B', 40, 4), mk('C', 40, 5)], defaultSettings().scoring);
    expect(r.find((x) => x.classId === 'OLD')!.criteria.find((c) => c.key === 'ret5y')!.note).toContain(FIVE_YEAR_GAP_NOTE);
    for (const id of ['NEW', 'KIND']) expect(r.find((x) => x.classId === id)!.criteria.find((c) => c.key === 'ret5y')!.note).toContain('under 5 years of history');
  });
});

describe('size and style', () => {
  it('a company measured from market value alone must be located in the U.S.', async () => {
    const { locatedInUs } = await import('../src/ingest/company-facts.js');
    expect(locatedInUs('US-TX')).toBe(true);
    expect(locatedInUs('IE-')).toBe(false);
    expect(locatedInUs('CH-')).toBe(false);
    expect(locatedInUs(null)).toBe(false);
    // the kind of filer decides; the place only for a company with no periodic report on file yet
    const { isUsCompany } = await import('../src/ingest/company-facts.js');
    expect(isUsCompany('foreign', 'US-CA')).toBe(false);
    expect(isUsCompany('domestic', 'IE-')).toBe(true);
    expect(isUsCompany(null, 'US-TX')).toBe(true);
    expect(isUsCompany(null, 'CL-')).toBe(false);
    expect(isUsCompany(null, null)).toBe(false);
  });
  it('sets aside impossible sizes: a depositary-share price on an ordinary share count, and figures filed at the wrong scale', async () => {
    const { plausibleSize } = await import('../src/ingest/company-facts.js');
    expect(plausibleSize({ publicFloat: 2e7, marketCap: 1.3715e12, revenue: null })).toMatchObject({ keep: true, marketCap: null, publicFloat: 2e7 });
    expect(plausibleSize({ publicFloat: 14.7e9, marketCap: 604.3e9, revenue: 5.34e9 }).marketCap).toBeNull();
    expect(plausibleSize({ publicFloat: 9.02e9, marketCap: 141.2e9, revenue: 13.42e9 })).toMatchObject({ keep: true, marketCap: 141.2e9, note: null });
    expect(plausibleSize({ publicFloat: 3.9e9, marketCap: 51.2e9, revenue: 2.02e9 }).marketCap).toBe(51.2e9);
    expect(plausibleSize({ publicFloat: 837.4e9, marketCap: null, revenue: 1.41e9 }).keep).toBe(false);
    expect(plausibleSize({ publicFloat: 3647e9, marketCap: 4975e9, revenue: 416e9 })).toEqual({ publicFloat: 3647e9, marketCap: 4975e9, keep: true, note: null });
  });
  it('reads every anchor in one calendar quarter, each at its last report in it', async () => {
    const { commonQuarterReadings } = await import('../src/scoring/size-scale.js');
    const sets = { large: ['IVV', 'VOO'], mid: ['IJH', 'IVOO'], small600: ['IJR', 'VIOO'], small2000: ['IWM', 'VTWO'] };
    const rows = [
      ...['IVV', 'IJH', 'IJR', 'IWM'].flatMap((t, i) => [{ ticker: t, as_of: '2026-06-30', size: 10 + i, style: 0 }, { ticker: t, as_of: '2026-09-30', size: 20 + i, style: 0.01 }]),
      ...['VOO', 'IVOO', 'VIOO', 'VTWO'].flatMap((t, i) => [{ ticker: t, as_of: '2026-05-31', size: 30 + i, style: 0.09 }, { ticker: t, as_of: '2026-08-31', size: 40 + i, style: -0.02 }]),
      { ticker: 'IWM', as_of: '2026-10-31', size: 99, style: 0.5 },
    ];
    const c = commonQuarterReadings(rows, sets)!;
    expect(c.quarter).toBe('2026Q4'.replace('4', '3'));
    expect(c.readings.small2000.map((r) => [r.ticker, r.as_of])).toEqual([['IWM', '2026-09-30'], ['VTWO', '2026-08-31']]);
  });
  it('reads the newest report as it stands when it is from the current quarter or later', async () => {
    const { styleAgainstGroup } = await import('../src/engine/style-consistency.js');
    const rule = { sizeCutoffsPct: [70.8, 24.8, 4.4], neutralBand: 0.05, styleCentres: { large: 0, mid: -0.12, small: -0.058 }, maxAgeMonths: 9, minCoveragePct: 50 };
    const pooled = new Map([['2026Q2', { size: [10, 50, 97], style: [0.2, 0.3, 0.4] }], ['2026Q3', { size: [10, 50, 97.8], style: [-0.2, -0.1, -0.039] }]]);
    const pts = [{ as_of: '2026-07-31', size_percentile: 97.8, style_score: -0.039, cap_coverage_pct: 95 }];
    const v = styleAgainstGroup(pts as never, '2026-10-01', 'US_SMALL_BLEND', rule, pooled, '2026Q2');
    expect(v.consistent).toBe(true);
    expect(v.note).toContain('style score -0.039');
  });
  it('a growth-named fund in a growth group passes with holdings on the growth side of the blend range', async () => {
    const { styleAgainstGroup } = await import('../src/engine/style-consistency.js');
    const rule = { sizeCutoffsPct: [70, 20, 10], neutralBand: 0.05, styleCentres: { large: 0, mid: -0.12, small: -0.03 }, maxAgeMonths: 9, minCoveragePct: 50 };
    const pts = [{ as_of: '2026-09-30', size_percentile: 30, style_score: 0.02, cap_coverage_pct: 95 }];
    expect(styleAgainstGroup(pts as never, '2026-10-01', 'US_LARGE_GROWTH', rule, new Map(), null, 'GROWTH').consistent).toBe(true);
    expect(styleAgainstGroup(pts as never, '2026-10-01', 'US_LARGE_GROWTH', rule, new Map(), null, null).consistent).toBe(false);
    expect(styleAgainstGroup([{ ...pts[0]!, style_score: -0.01 }] as never, '2026-10-01', 'US_LARGE_GROWTH', rule, new Map(), null, 'GROWTH').consistent).toBe(false);
  });
  it('keeps a fund in its group until it is more than 1 percentile point (or 0.01 of style) past the line', async () => {
    const { sizeWithMargin, styleWithMargin, usBoxOf } = await import('../src/engine/classify.js');
    const cut = [70, 20, 10];
    expect(sizeWithMargin(70.6, cut, 'LARGE', 1)).toBe('LARGE');
    expect(sizeWithMargin(71.1, cut, 'LARGE', 1)).toBe('MID');
    expect(sizeWithMargin(69.5, cut, 'MID', 1)).toBe('MID');
    expect(sizeWithMargin(68.9, cut, 'MID', 1)).toBe('LARGE');
    expect(sizeWithMargin(70.6, cut, null, 1)).toBe('MID');
    expect(styleWithMargin(0.055, 0.05, 0, 'BLEND', 0.01)).toBe('BLEND');
    expect(styleWithMargin(0.061, 0.05, 0, 'BLEND', 0.01)).toBe('GROWTH');
    expect(styleWithMargin(0.045, 0.05, 0, 'GROWTH', 0.01)).toBe('GROWTH');
    expect(styleWithMargin(0.039, 0.05, 0, 'GROWTH', 0.01)).toBe('BLEND');
    expect(usBoxOf('US_MID_GROWTH')).toEqual({ size: 'MID', style: 'GROWTH' });
    expect(usBoxOf('BOND_SHORT')).toBeNull();
    const { defaultSettings } = await import('../src/config/settings.js');
    expect(defaultSettings().peers.peerChangeMarginPoints).toBe(1);
    expect(defaultSettings().peers.peerChangeStyleMargin).toBe(0.01);
  });
});

describe('inverse and leveraged funds go to Alternatives', () => {
  const names: Array<[string, string]> = [
    ['SH', 'ProShares Short S&P500'], ['SDS', 'ProShares UltraShort S&P500'], ['SCC', 'ProShares UltraShort Consumer Discretionary'],
    ['TBT', 'ProShares UltraShort 20+ Year Treasury'], ['PST', 'ProShares UltraShort 7-10 Year Treasury'], ['TBF', 'ProShares Short 20+ Year Treasury'],
    ['SPDN', 'Direxion Daily S&P 500® Bear 1X Shares'], ['BRPIX', 'Bear ProFund'], ['UltraShort', 'UltraShort Dow 30 ProFund'], ['RRPIX', 'Rising Rates Opportunity ProFund'],
    ['Short', 'Short Small-Cap ProFund'], ['AXS', 'AXS 1.25X NVDA Bear Daily ETF'],
  ];
  it('by name, before the ultra-short bond words', async () => {
    const { alternativeNamed } = await import('../src/engine/classify.js');
    for (const [t, n] of names) expect(alternativeNamed(n), t).not.toBeNull();
  });
  it('leaves ordinary short-term and ultra-short bond funds, and low-volatility funds, alone', async () => {
    const { alternativeNamed } = await import('../src/engine/classify.js');
    for (const n of ['Vanguard Short-Term Bond Index Fund', 'PIMCO Short-Term Fund', 'JPMorgan Ultra-Short Income ETF', 'ProShares Short Term USD Emerging Markets Bond ETF', 'Invesco S&P 500 Low Volatility ETF', 'Bear Creek Value Fund', 'Fidelity Short Duration High Income Fund']) expect(alternativeNamed(n), n).toBeNull();
  });
  it('by holdings: cash held against short equity derivatives is an inverse fund', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const s = defaultSettings().peers;
    const base = { name: 'Some Strategy Trust', isTargetDate: false, isIndex: true, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, sizePercentile: null, styleScore: null,
      mix: { equityPct: 0, bondPct: 0, cashPct: 100, otherPct: 0, usPct: 0, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 } };
    expect(assignPeerGroup({ ...base, shortDerivCount: 3, equityDerivCount: 3 } as never, s).code).toBe('ALTERNATIVES');
    expect(assignPeerGroup({ ...base, shortDerivCount: 0, equityDerivCount: 0 } as never, s).code).toBe('CASH');
  });
});

describe('a loan fund whose index says "Leveraged Loan" is not a leveraged strategy', () => {
  it('a loan fund on a "Leveraged Loan" index is not taken to Alternatives by name', async () => {
    const { alternativeNamed } = await import('../src/engine/classify.js');
    expect(alternativeNamed('Invesco Senior Loan ETF', 'Example US Leveraged Loan 100 Index (USD)')).toBeNull();
    expect(alternativeNamed('Direxion Daily S&P 500 Bull 2X Shares')).not.toBeNull();
  });
});

describe('separately managed account classes stay off the best funds list', () => {
  it('finds the SMA and wrap-program classes', async () => {
    const { isInternalClass } = await import('../src/lists/best-funds.js');
    expect(isInternalClass('PIMCO Fixed Income SHares: Series C', 'FISH: Series C', 0.001)).toBe(true);
    expect(isInternalClass('Fixed Income SHares: Series M', 'Series M', 0.0009)).toBe(true);
    expect(isInternalClass('Fixed Income SHares: Series R', 'Series R', 0.001)).toBe(true);
    expect(isInternalClass('BlackRock Allocation Target Shares: Series I Portfolio', 'BATS: Series I', 0.0001)).toBe(true);
    expect(isInternalClass('AMG GW&K Municipal Enhanced Yield Fund', 'SMA Shares', 0.0005)).toBe(true);
    expect(isInternalClass('Nuveen Managed Accounts Portfolios Trust', 'Municipal Total Return Managed Accounts Portfolio', 0.0001)).toBe(true);
    expect(isInternalClass('Invesco V.I. Core Equity Fund', 'Series II', 0.0105)).toBe(true);
  });
  it('leaves ordinary classes alone', async () => {
    const { isInternalClass } = await import('../src/lists/best-funds.js');
    for (const [n, c] of [['Vanguard 500 Index Fund', 'Admiral Shares'], ['Dodge & Cox Income Fund', 'Class I'], ['American Funds Fundamental Investors', 'Class R-6'], ['PIMCO Total Return Fund', 'Institutional Class'], ['Fidelity 500 Index Fund', 'Fidelity 500 Index Fund']]) expect(isInternalClass(n, c, 0.001), `${n} ${c}`).toBe(false);
  });
});

describe('Strategy Inc is a real company', () => {
  it('a $105 billion float on $0.48 billion of revenue (about 220 times) is kept; 575 times is not', async () => {
    const { plausibleSize, VALUE_TO_REVENUE_MAX } = await import('../src/ingest/company-facts.js');
    expect(VALUE_TO_REVENUE_MAX).toBe(400);
    expect(plausibleSize({ publicFloat: 105.45e9, marketCap: null, revenue: 0.48e9 }).keep).toBe(true);
    expect(plausibleSize({ publicFloat: 603.6e9, marketCap: null, revenue: 1.05e9 }).keep).toBe(false);
  });
});

describe('the kind of filer decides, and glitch prices are set aside', () => {
  it('reads the filer type from the form of the latest periodic report', async () => {
    const { filerTypeOfForm } = await import('../src/ingest/issuers.js');
    expect(filerTypeOfForm('10-K')).toBe('domestic');
    expect(filerTypeOfForm('10-Q/A')).toBe('domestic');
    expect(filerTypeOfForm('20-F')).toBe('foreign');
    expect(filerTypeOfForm('40-F')).toBe('foreign');
    expect(filerTypeOfForm('6-K')).toBe('foreign');
    expect(filerTypeOfForm('8-K')).toBeNull();
  });
});

describe('a mostly-foreign bond index fund is not placed in a U.S. bond group by its name', () => {
  const mix = (foreignPct: number) => ({ equityPct: 0, bondPct: 98, cashPct: 2, otherPct: 0, usPct: 100 - foreignPct, foreignPct, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 });
  const base = { isTargetDate: false, isIndex: true, isMoneyMarket: false, isFundOfFunds: false, narrowIndex: null, broadIndex: null, sizePercentile: null, styleScore: null };
  it('IGOV: "iShares International Treasury Bond ETF", index on file "FtseIndexFour", 100% foreign issuers: international and global bonds', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const d = assignPeerGroup({ ...base, name: 'iShares International Treasury Bond ETF', indexTracked: 'FtseIndexFour', mix: mix(100) } as never, defaultSettings().peers);
    expect(d.code).toBe('BOND_INTL');
    expect(d.reason).toContain('100% of its holdings are foreign issuers: international and global bonds');
  });
  it('BWX, WIP, BWZ and the emerging-market USD bond index funds go the same way; a high-yield name goes to high yield', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const s = defaultSettings().peers;
    expect(assignPeerGroup({ ...base, name: 'SPDR Bloomberg International Treasury Bond ETF', indexTracked: 'Bloomberg Global Treasury Ex-US Capped Index', mix: mix(100) } as never, s).code).toBe('BOND_INTL');
    expect(assignPeerGroup({ ...base, name: 'SPDR FTSE International Government Inflation-Protected Bond ETF', indexTracked: 'FTSE International Inflation-Linked Securities Select Index', mix: mix(100) } as never, s).code).toBe('BOND_INTL');
    expect(assignPeerGroup({ ...base, name: 'iShares J.P. Morgan USD Emerging Markets Bond ETF', indexTracked: 'J P Morgan EMBI Global Core Index', mix: mix(100) } as never, s).code).toBe('BOND_INTL');
    expect(assignPeerGroup({ ...base, name: 'iShares Euro High Yield Corporate Bond USD Hedged ETF', indexTracked: 'iBoxx Global Government Index', highYieldHint: true, mix: mix(92) } as never, s).code).toBe('BOND_HIGH_YIELD');
  });
  it('a U.S. Treasury fund whose sponsor is "Global X", and a mostly-U.S. bond index fund, stay where they were', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const s = defaultSettings().peers;
    expect(assignPeerGroup({ ...base, name: 'Global X Intermediate-Term Treasury Ladder ETF', indexTracked: null, mix: mix(0) } as never, s).code).not.toBe('BOND_INTL');
    expect(assignPeerGroup({ ...base, name: 'Fidelity Flex U.S. Bond Index Fund', indexTracked: 'Bloomberg U.S. Aggregate Bond Index', mix: mix(5) } as never, s).code).toBe('BOND_CORE');
  });
});

describe('U.S.-dollar floating-rate funds of foreign banks stay', () => {
  it('FLOT and FLRN (62% and 61% foreign issuers, no foreign word in the name or index) are not moved', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const s = defaultSettings().peers;
    const m = { equityPct: 0, bondPct: 98, cashPct: 2, otherPct: 0, usPct: 38, foreignPct: 62, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 };
    const base = { isTargetDate: false, isIndex: true, isMoneyMarket: false, isFundOfFunds: false, narrowIndex: null, broadIndex: null, sizePercentile: null, styleScore: null, highYieldHint: true, mix: m };
    expect(assignPeerGroup({ ...base, name: 'iShares Floating Rate Bond ETF', indexTracked: null } as never, s).code).not.toMatch(/BOND_INTL|BOND_HIGH_YIELD/);
    expect(assignPeerGroup({ ...base, name: 'SPDR Bloomberg Investment Grade Floating Rate ETF', indexTracked: 'Bloomberg U.S. Aggregate Bond Index' } as never, s).code).toBe('BOND_CORE');
  });
});

describe('holdings decide before an index name, for high yield and for allocation', () => {
  const base = { isTargetDate: false, isIndex: true, isMoneyMarket: false, isFundOfFunds: false, narrowIndex: null, broadIndex: null, sizePercentile: null, styleScore: null };
  const bonds = (foreignPct: number) => ({ equityPct: 0, bondPct: 97, cashPct: 3, otherPct: 0, usPct: 100 - foreignPct, foreignPct, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 });
  it('GHYG: "iShares US & Intl High Yield Corp Bond ETF" with a government index on file goes to high yield', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const d = assignPeerGroup({ ...base, name: 'iShares US & Intl High Yield Corp Bond ETF', indexTracked: 'iBoxx Global Government Index', mix: bonds(36) } as never, defaultSettings().peers);
    expect(d.code).toBe('BOND_HIGH_YIELD');
    expect(d.reason).toContain('its name says high yield: high-yield bonds');
  });
  it('high yield by holdings too; a high-yield municipal fund stays municipal; a high-yield dividend stock fund is untouched', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const s = defaultSettings().peers;
    expect(assignPeerGroup({ ...base, name: 'Some Credit Index ETF', indexTracked: 'Bloomberg U.S. Treasury Index', highYieldPct: 70, mix: bonds(0) } as never, s).code).toBe('BOND_HIGH_YIELD');
    expect(assignPeerGroup({ ...base, name: 'Some High Yield Municipal Index Fund', indexTracked: 'Bloomberg Municipal Bond Index', muniPct: 95, mix: bonds(0) } as never, s).code).toBe('BOND_MUNI_HIGH_YIELD');
    const stocks = { equityPct: 99, bondPct: 0, cashPct: 1, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 };
    expect(assignPeerGroup({ ...base, name: 'SPDR S&P High Yield Dividend Aristocrats ETF', indexTracked: 'S&P High Yield Dividend Aristocrats Index', mix: stocks } as never, s).code).not.toBe('BOND_HIGH_YIELD');
  });
  it('PCY: a bond fund is not placed in an allocation group by "Balanced" in its index name; it goes to international and global bonds', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const d = assignPeerGroup({ ...base, name: 'Invesco Emerging Markets Sovereign Debt ETF', indexTracked: 'DBIQ Emerging Markets USD Liquid Balanced Index', mix: bonds(100) } as never, defaultSettings().peers);
    expect(d.code).toBe('BOND_INTL');
  });
  it('a real conservative allocation index fund (about 30% stocks) keeps its allocation group', async () => {
    const { assignPeerGroup } = await import('../src/engine/classify.js');
    const { defaultSettings } = await import('../src/config/settings.js');
    const mix = { equityPct: 30, bondPct: 68, cashPct: 2, otherPct: 0, usPct: 70, foreignPct: 30, emergingPct: 3, realEstatePct: 0, fundOfFundsPct: 0 };
    expect(assignPeerGroup({ ...base, name: 'iShares Core Conservative Allocation ETF', indexTracked: 'S&P Target Risk Conservative Index', mix } as never, defaultSettings().peers).code).toMatch(/^ALLOC_/);
  });
});
