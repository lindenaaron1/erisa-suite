import { describe, it, expect } from 'vitest';
import { buildWhere, DEFAULT_FILTERS } from '../src/engine/universe-filters.js';
import { isManualMoneyMarket } from '../src/manual/manual-funds.js';
import { peerGroupForIndexName } from '../src/engine/classify.js';
import { indexProxyFor } from '../src/engine/index-proxies.js';
import { BUNDLE_BY_NAME, planSteps } from '../src/scheduler/bundles.js';

describe('the "members of a list" filter binds its list id', () => {
  it('writes a numbered placeholder, like every other filter', () => {
    const w = buildWhere({ ...DEFAULT_FILTERS, listId: 7 } as typeof DEFAULT_FILTERS, 4, '$2');
    expect(w.sql).toContain('sc.class_id = ANY (ARRAY(SELECT class_id FROM fund_list_items WHERE list_id = $4))');
    expect(w.params).toEqual([7]);
  });
});

describe('a stable value or cash trust is not a money market fund', () => {
  it('flags a hand-entered fund as a money market fund only in the money market group', () => {
    expect(isManualMoneyMarket({ fund_type: 'cash', peer_group_code: 'MONEY_MARKET', vehicle: 'cit' })).toBe(true);
    expect(isManualMoneyMarket({ fund_type: 'cash', peer_group_code: 'CASH', vehicle: 'cit' })).toBe(false);
    expect(isManualMoneyMarket({ fund_type: 'cash', peer_group_code: 'MONEY_MARKET', vehicle: 'stable_value' })).toBe(false);
    expect(isManualMoneyMarket({ fund_type: 'index', peer_group_code: 'MONEY_MARKET', vehicle: 'cit' })).toBe(false);
  });
});

describe('a world index is read as a world index', () => {
  it('does not trip on the "ex" inside "Index"', () => {
    expect(peerGroupForIndexName('MSCI ACWI Index')).toBe('GLOBAL');
    expect(peerGroupForIndexName('MSCI ACWI Net TR Index (reflects no deduction for fees)')).toBe('GLOBAL');
    expect(peerGroupForIndexName('FTSE Global All Cap Index')).toBe('GLOBAL');
    expect(peerGroupForIndexName('MSCI World Index')).toBe('GLOBAL');
  });
  it('still reads "ex USA" as international, in the run-together spellings too', () => {
    expect(peerGroupForIndexName('MSCI ACWI ex USA Index')).toBe('INTL');
    expect(peerGroupForIndexName('FTSE Global All Cap ex US Index')).toBe('INTL');
    expect(peerGroupForIndexName('MSCIACWIexUSAIndex')).toBe('INTL');
    expect(peerGroupForIndexName('F T S E Global All Capex U S Index')).toBe('INTL');
  });
  it('does not take a fund family or a bond index for a world stock index', () => {
    expect(peerGroupForIndexName('Global X U.S. Cash Flow Kings 100 Index')).not.toBe('GLOBAL');
    expect(peerGroupForIndexName('J P Morgan EMBI Global Core Index')).not.toBe('GLOBAL');
    expect(peerGroupForIndexName('Dow Jones Global Composite Yield Index')).not.toBe('GLOBAL');
  });
});

describe('each index is measured against a fund that tracks it, or none', () => {
  const cases: Array<[string, string | null]> = [
    ['S&P 500 Index', 'IVV'], ['S&P 500 Total Return Index', 'IVV'], ['S&P 500&#174; Index&#160;', 'IVV'], ['S&P 500 TR', 'IVV'], ['S&P SmallCap 600 Index', 'IJR'],
    ['CBOE S&P 500 BuyWrite Index', null], ['Cboe S&P 500 Half BuyWrite Index (net)', null], ['Cboe S&P 500 3-Month Collar 95-110 Index', null], ['Cboe S&P 500 Tail Risk Index', null],
    ['Cboe S&P 500 PutWrite Index/Volos U.S. Large Cap Target 2.5% PutWrite Spliced Index', null], ['CBOE S&P 500 Risk Managed Income Index', null], ['Cboe S&P 500 Index Buffer Protect Balanced Series', null],
    ['S&P Completion Index', 'VXF'], ['Dow Jones U.S. Completion Total Stock Market Index℠', 'VXF'], ['Dow Jones U.S. Total Stock Market Index℠', 'VTI'], ['Dow Jones U S Total Stock Market Float Adjusted Index', 'VTI'],
    ['FT Wilshire 5000 Index', 'VTI'], ['S P Total Market Index', 'VTI'], ['Fidelity U.S. Total Investable Market Index℠', 'VTI'], ['CRSP US Total Market Index', 'VTI'],
    ['CRSP US Large Cap Growth Index', 'VUG'], ['CRSP US Large Cap Value Index', 'VTV'], ['CRSP US Large Cap Index', 'VV'], ['CRSP US Mid Cap Growth Index', 'VOT'], ['CRSP US Mid Cap Value Index', 'VOE'], ['CRSP US Mid Cap Index', 'VO'],
    ['CRSP US Small Cap Growth Index', 'VBK'], ['CRSP US Small Cap Value Index', 'VBR'], ['CRSP US Small Cap Index', 'VB'],
    ['Russell 1000 Growth Index', 'IWF'], ['Russell 1000 Value Index', 'IWD'], ['Russell 1000 Index', 'IWB'], ['Russell 2000 Index', 'IWM'], ['Russell 2000&#174; Index', 'IWM'], ['Russell 3000&#174; Index', 'IWV'], ['Russell Midcap Index', 'IWR'],
    ['Cboe Russell 2000 BuyWrite Index', null], ['NASDAQ-100 Index', 'QQQ'], ['Nasdaq-100 Index', 'QQQ'], ['NASDAQ 100 Quarterly Protective Put 90 Index', null], ['Hybrid CBOE NASDAQ-100 BuyWrite V2 Index', null],
    ['MSCI EAFE Index', 'EFA'], ['MSCI EAFE Index Net', 'EFA'], ['MSCI EAFE Local Currency Index', null], ['MSCI EAFE Small Cap Index', 'SCZ'],
    ['MSCI Emerging Markets Index', 'EEM'], ['MSCI Emerging Markets Index Net', 'EEM'], ['MSCI Emerging Markets IMI Index', 'IEMG'], ['MSCI Emerging Markets ex-China Index', null],
    ['MSCI ACWI Index', 'ACWI'], ['MSCI ACWI Net TR Index', 'ACWI'], ['MSCI ACWI ex USA Index', 'ACWX'], ['MSCI ACWI ex USA IMI Index', 'IXUS'], ['MSCI ACWI IMI Index', null],
    ['MSCI World Index', 'URTH'], ['Dow Jones Global ex-U.S. Select Real Estate Securities/MSCI World Real Estate Investment Trusts USD Spliced Index', null],
    ['FTSE All-World ex US Index', 'VEU'], ['FTSE Developed All Cap ex US Index', 'VEA'], ['FTSE Global All Cap ex US Index', 'VXUS'], ['Fidelity Global ex U.S. Index℠', 'VXUS'], ['FTSE Emerging Markets All Cap China A Inclusion Index', 'VWO'],
    ['MSCI US Investable Market Real Estate 25/50 Index', 'VNQ'], ['MSCI US IMI Real Estate 25/50 Index', 'VNQ'], ['MSCI US REIT Gross Index', null], ['Dow Jones U.S. Real Estate Index', 'IYR'],
    ['Bloomberg U.S. Aggregate Bond Index', 'AGG'], ['Bloomberg US Aggregate Bond Index', 'AGG'], ['Bloomberg U.S. Aggregate Enhanced Yield Index', null],
    ['Bloomberg U.S. 1-5 Year Government/Credit Bond Index', 'BSV'], ['Bloomberg US Government/Credit 1-5 Year Index', 'BSV'],
    ['Bloomberg US Treasury Inflation-Linked Bond Index (Series-L)SM', 'SCHP'], ['Bloomberg U.S. Treasury Inflation-Protected Securities (TIPS) 0-5 Year Index', 'VTIP'], ['ICE US Treasury 0-5 Year Inflation Linked Bond Index', 'STIP'], ['ICE BofA 1-5 Year US Inflation-Linked Treasury Index', null],
    ['Bloomberg US Treasury Index', 'GOVT'], ['Bloomberg US Treasury 7 Year Duration Index', null], ['Bloomberg U.S. Treasury Floating Rate Bond Index', null], ['Bloomberg U.S. Treasury 3-10 Year Index', null],
    ['Bloomberg U.S. Treasury 1-3 Year Index', 'SHY'], ['ICE U.S. Treasury 1-3 Year Bond Index', 'SHY'], ['Bloomberg U.S. 1-3 Year Treasury Bond Index', 'SHY'],
    ['Bloomberg Municipal Bond Index', 'MUB'], ['Bloomberg U.S. Corporate Bond Index', 'LQD'], ['Bloomberg U.S. Intermediate Corporate Bond Total Return Index', null],
  ];
  it(`maps ${cases.length} index names to the fund that tracks the same index, or to none`, () => {
    const wrong = cases.map(([name, want]) => ({ name, want, got: indexProxyFor(name)?.ticker ?? null })).filter((c) => c.got !== c.want);
    expect(wrong).toEqual([]);
  });
  it('puts a completion or extended-market index fund with mid-cap blend funds, not large blend', () => {
    expect(peerGroupForIndexName('Dow Jones U.S. Completion Total Stock Market Index')).toBe('US_MID_BLEND');
    expect(peerGroupForIndexName('S&P Completion Index')).toBe('US_MID_BLEND');
    expect(peerGroupForIndexName('Dow Jones U.S. Total Stock Market Index')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('S&P 500 Index')).toBe('US_LARGE_BLEND');
  });
});

describe('the scheduled runs', () => {
  it('stops the steps that build on a failed step, and still runs the health check', () => {
    const p = planSteps(BUNDLE_BY_NAME.monthly.steps, (j) => j === 'nport');
    expect(p.ok).toBe(false);
    expect(p.stoppedBy).toBe('nport');
    expect(p.steps.filter((s) => s.action === 'run').map((s) => s.job)).toEqual(['tickers', 'treasury', 'nport', 'freshness']);
    for (const j of ['vendor-universe', 'universe', 'score', 'screen']) expect(p.steps.find((s) => s.job === j)!.action).toBe('skip');
  });
  it('does not screen or draft reports after a failed load in the quarterly bundle', () => {
    const p = planSteps(BUNDLE_BY_NAME.quarterly.steps, (j) => j === 'universe');
    for (const j of ['score', 'screen', 'replacements']) expect(p.steps.find((s) => s.job === j)!.action).toBe('skip');
    expect(planSteps(BUNDLE_BY_NAME.quarterly.steps, () => false)).toMatchObject({ ok: true, stoppedBy: null });
  });
});
