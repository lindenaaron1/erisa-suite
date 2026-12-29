import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { fundSheetData, lendingCollateralNote, type FundSheetData } from '../src/funds/fund-sheet.js';
import { runUniverse } from '../src/universe/universe.js';
import { parseFilters } from '../src/engine/universe-filters.js';
import { lastCompletedQuarterEnd } from '../src/plans/screen-job.js';
import { internationalGroup, type FundFacts } from '../src/engine/classify.js';
import { scoreGroup, type ScoreInput } from '../src/engine/score.js';
import { screenFund } from '../src/engine/screen.js';
import type { Queryable } from '../src/db/pool.js';

describe('the international placement reason explains the style tilt and names the reference funds', () => {
  const peers = defaultSettings().peers;
  const fund = (o: Partial<FundFacts>): FundFacts => ({ name: 'Acme International Equity Fund (made up)', intlSizePercentile: 38, intlSizeCoveragePct: 88, intlStyleTilt: -0.27, intlStyleCoveragePct: 82, currentGroup: null, intlLongerTerm: null, ...o } as unknown as FundFacts);
  const TILT = 'the value and growth index funds, EFV and EFG: each stock counts -1 if only EFV holds it, +1 if only EFG holds it, and in between if both hold it; blend within 0.20 of zero';
  const REFS = 'the reference index funds, ACWX, SCZ and VSS';
  it('placed on its latest report', () => {
    const g = internationalGroup(fund({}), peers);
    expect(g.code).toBe('INTL_LARGE_VALUE');
    expect(g.how).toBe(`size percentile 38 of its foreign holdings among the stocks of ${REFS} (0 is the largest company; large up to 70; 88% matched); style tilt -0.27 (${TILT}; 82% matched)`);
    expect(g.how).not.toContain('-1 the value index, +1 the growth index');
    expect(g.how).not.toContain('named in the settings');
    const v = internationalGroup(fund({ name: 'Acme International Value Fund (made up)', intlStyleTilt: 0.05 }), peers);
    expect(v.how).toContain(`; value by its own name or index, style tilt 0.05 (${TILT}; 82% matched)`);
    expect(internationalGroup(fund({ intlStyleTilt: -0.001 }), peers).how).toContain('style tilt 0.00 (');
  });
  it('placed on about three years (peers.intlLongerTermPlacement on)', () => {
    const on = { ...peers, intlLongerTermPlacement: true };
    const g = internationalGroup(fund({ intlSizePercentile: 75, intlSizeCoveragePct: 85, intlStyleTilt: 0.3, intlStyleCoveragePct: 80, intlLongerTerm: { sizePercentile: 60, styleTilt: 0.1, reports: 12, styleReports: 11 } } as Partial<FundFacts>), on);
    expect(g.how).toBe(`size percentile 60 of its foreign holdings among the stocks of ${REFS} (0 is the largest company; large up to 70), the middle reading of its 12 holdings reports over about three years (latest report 75, 85% matched); style tilt 0.10 (${TILT}), the middle reading of 11 holdings reports over about three years (latest report 0.30)`);
    expect(g.how).not.toContain('named in the settings');
    const few = internationalGroup(fund({ intlStyleTilt: 0.3, intlStyleCoveragePct: 80, intlLongerTerm: { sizePercentile: 40, styleTilt: null, reports: 6, styleReports: 2 } } as Partial<FundFacts>), on);
    expect(few.how).toContain(`style tilt 0.30 (${TILT}; 80% matched; the latest report only: 2 of its holdings reports over about three years were read for style, too few for a three-year reading)`);
  });
  it('on the three-year path too, a tilt a hair under zero prints 0.00, never -0.00', () => {
    const on = { ...peers, intlLongerTermPlacement: true };
    const g = internationalGroup(fund({ intlStyleTilt: -0.001, intlStyleCoveragePct: 80, intlLongerTerm: { sizePercentile: 40, styleTilt: 0.1, reports: 12, styleReports: 11 } } as Partial<FundFacts>), on);
    expect(g.how).toContain('(latest report 0.00)');
    expect(g.how).not.toContain('-0.00');
  });
});

describe('no tenure sentence promises a review flag that nothing raises', () => {
  const tenureNote = (o: Partial<ScoreInput>) => {
    const input: ScoreInput = { classId: 'C1', seriesId: 'S1', groupCode: 'MONEY_MARKET', isRegistered: true, historyMonths: 60, returns: Array.from({ length: 60 }, () => 0.003), benchmark: null, riskFree: Array.from({ length: 60 }, () => 0.002), netExpenseRatio: 0.002, netAssets: 1e9, managerTenureYears: null, outsideAssetClassPct: null, styleConsistent: null, ...o };
    const c = scoreGroup([input], defaultSettings().scoring)[0]!.criteria.find((x) => x.key === 'tenure')!;
    expect(c).toMatchObject({ points: 0, pass: null });
    return c.note;
  };
  it('the score\'s three tenure notes end "; not penalized"', () => {
    expect(tenureNote({})).toBe('Manager start date not found in the prospectus; not penalized');
    expect(tenureNote({ managerTenureUnclear: true })).toBe('Unclear in the prospectus: a manager is named without a start date, so the longest tenure cannot be told; not penalized');
    expect(tenureNote({ managerTenureUnclear: true, managerTenureAllLeft: true })).toBe('Unclear: no manager the prospectus names is still on file; not penalized');
  });
  it('an index fund with no index figure passes by rule, flagged for review, and the flag is raised', () => {
    const r = screenFund({ classId: 'X', fundType: 'index', yearsSinceInception: 16, rank3y: 30, rank5y: 30, expensePercentile: 40, hasDistributionFee: false, isLowestCostClass: true, indexShortfallPerYear: null, trackingError3y: 0.1, score: 20 }, defaultSettings().screening);
    expect(r.tests.find((t) => t.key === 'shortfall')).toMatchObject({ pass: true, byRule: true, note: 'No index figure available; test passes by rule, flagged for review' });
    expect(r.flags).toContain('Index comparison incomplete; review the benchmark mapping');
  });
});

describe('the holdings block names the lending collateral apart (behind the run in effect\'s peers.lendingCollateralLeftOut)', () => {
  it('the line, from the composition note of the score shown, with that note\'s own share', () => {
    expect(lendingCollateralNote(scoreWith(COMP_5B))).toBe('15% of the fund\'s holdings, as its filing marks it: cash it holds as security for securities it has lent. The mix above includes it; the composition test leaves it out.');
    expect(lendingCollateralNote(scoreWith(COMP_5B.replace('15%', '0.4%')))).toMatch(/^0\.4% of the fund's holdings/);
    expect(lendingCollateralNote(scoreWith(COMP_5B.replace('15%', 'under 0.1%'), false))).toMatch(/^under 0\.1% of the fund's holdings/);
  });
  it('none for a score made without the collateral rule, a fund with no score, or a group the composition test does not apply to', () => {
    expect(lendingCollateralNote(scoreWith('12% outside U.S. stocks: cash 6%, bonds 0%, foreign stocks 6%, other holdings 0%'))).toBeNull();
    expect(lendingCollateralNote(null)).toBeNull();
    expect(lendingCollateralNote(scoreWith(`Not used for this peer group (${COMP_5B}, for information)`, null))).toBeNull();
    expect(lendingCollateralNote(scoreWith('Holdings not available', null))).toBeNull();
  });
});

const COMP_5B = '12% outside U.S. stocks: cash 6%, bonds 0%, foreign stocks 6%, other holdings 0%; securities-lending collateral, 15%, left out as its filing marks it';
function scoreWith(compositionNote: string, pass: boolean | null = true): FundSheetData['score'] {
  return { as_of: '2026-09-01', score: 20, points: 20, scored: true, unscored_reason: null, measures: {}, criteria: [{ key: 'composition', label: 'Composition', points: pass === false ? 10 : 0, pass, value: null, rank: null, note: compositionNote }] };
}

const MANAGERS = [{ name: 'Emil Ormond', start_year: null, confidence: 0.5 }, { name: 'David Lee', start_year: 2025, confidence: 0.9 }];
function standIn(o: { overrides?: Array<{ key: string; value: unknown }>; runSettings?: unknown; lending?: unknown; score?: FundSheetData['score'] } = {}): { db: Queryable; sent: string[] } {
  const sent: string[] = [];
  const answer = (text: string): unknown[] => {
    const t = text.replace(/\s+/g, ' ');
    if (t.startsWith('SELECT as_of::text, score, points, scored') && o.score) return [o.score];
    if (t.startsWith('SELECT series_id, class_name, ticker')) return [{ series_id: 'S1', class_name: 'Institutional', ticker: 'ACMEX', net_expense_ratio: 0.005, gross_expense_ratio: 0.006, fee_12b1: null, inception_date: '2010-01-04' }];
    if (t.includes('FROM funds f LEFT JOIN peer_groups g')) return [{ name: 'Acme Growth Fund (made up)', adviser_name: 'Acme', inception_date: '2010-01-04', is_index: false, is_etf: false, index_tracked: null, broad_index: null, narrow_index: null, latest_net_assets: 1e9, latest_net_assets_date: '2026-09-30', peer_group_code: 'US_LARGE_GROWTH', peer_reason: 'U.S. stocks', group_name: 'U.S. large growth', is_target_date: false, is_money_market: false, vehicle: null, manual_fund_type: null, is_multi_inverse_index: null }];
    if (t.includes('FROM fund_scores WHERE class_id')) return [];
    if (t.includes('FROM fund_profile WHERE series_id') && t.includes('lending_collateral')) return [{ long_value: 1000e6, lending_collateral: o.lending ?? null }];
    if (t.includes('FROM fund_profile WHERE series_id')) return [{ equity_pct: 80, bond_pct: 0, cash_pct: 20, other_pct: 0, us_pct: 99, foreign_pct: 1, emerging_pct: 0, size_percentile: 20, style_score: 0.1, avg_years_to_maturity: null, holdings_count: 500, cap_coverage_pct: 95 }];
    if (t.startsWith('SELECT name, start_year, confidence FROM managers')) return MANAGERS;
    if (t.includes('FROM settings')) return o.overrides ?? [];
    if (t.includes('FROM peer_runs r WHERE r.id = (SELECT MAX(id) FROM peer_runs WHERE finished_at IS NOT NULL)')) return o.runSettings === undefined ? [] : [{ settings: o.runSettings }];
    return [];
  };
  return { db: { query: async (text: string) => { sent.push(text); return { rows: answer(text) }; } } as unknown as Queryable, sent };
}

describe('the fund sheet\'s data (fundSheetData, the real start of the fund sheet, fund page, comparison and compare page)', () => {
  it('every setting off: the managers as without the rule, no collateral line', async () => {
    const { db } = standIn({ runSettings: { lendingCollateralLeftOut: false }, lending: L0, score: scoreWith('12% outside U.S. stocks: cash 6%, bonds 0%, foreign stocks 6%, other holdings 0%') });
    const d = await fundSheetData(db, 'C1', null);
    expect(d.managers).toEqual(MANAGERS);
    expect('lending_collateral_note' in d).toBe(false);
  });
  it('the newest run in effect made with the collateral rule on, but the score shown made without it, or no score: no line', async () => {
    const before = standIn({ runSettings: { lendingCollateralLeftOut: true }, lending: L0, score: scoreWith('12% outside U.S. stocks: cash 6%, bonds 0%, foreign stocks 6%, other holdings 0%') });
    expect('lending_collateral_note' in (await fundSheetData(before.db, 'C1', null))).toBe(false);
    const none = standIn({ runSettings: { lendingCollateralLeftOut: true }, lending: L0 });
    expect('lending_collateral_note' in (await fundSheetData(none.db, 'C1', null))).toBe(false);
  });
  it('the score shown made with the collateral rule on: the line, with that score\'s own share (not the profile\'s of now)', async () => {
    const { db } = standIn({ runSettings: { lendingCollateralLeftOut: true }, lending: { ...L0, v: 140e6 }, score: scoreWith(COMP_5B) });
    expect((await fundSheetData(db, 'C1', null)).lending_collateral_note).toBe('15% of the fund\'s holdings, as its filing marks it: cash it holds as security for securities it has lent. The mix above includes it; the composition test leaves it out.');
  });
});

function uniDb(answer: (t: string) => unknown[] | undefined): { db: Queryable; sent: string[] } {
  const sent: string[] = [];
  const db = { query: async (text: string) => {
    sent.push(text);
    const t = text.replace(/\s+/g, ' ');
    const own = answer(t);
    if (own) return { rows: own };
    return { rows: [] };
  } } as unknown as Queryable;
  return { db, sent };
}

describe('the Universe page and its export, manager names and tenure (runUniverse, which the page\'s and the export\'s routes call)', () => {
  const ref = lastCompletedQuarterEnd();
  const nowY = Number(ref.slice(0, 4)) + Number(ref.slice(5, 7)) / 12;
  const uniRow = (o: Record<string, unknown>) => ({ class_id: 'C1', series_id: 'S1', name: 'Acme Growth Fund (made up)', class_name: null, ticker: 'AAAX', family: 'Acme', vehicle: null, is_etf: false, is_index: false, is_money_market: false, is_target_date: false, is_manual: false, status: 'active', peer_group_code: 'US_LARGE_GROWTH', group_name: 'U.S. large growth', net_expense_ratio: 0.005, gross_expense_ratio: 0.006, fee_12b1: null, other_distribution_fee: null, is_lowest_cost: true, inception_date: '2010-01-04', latest_net_assets: 1e9, history_months: 190, score: 20, score_exact: 20, scored: true, unscored_reason: null, as_of: '2026-09-01', ret1y: 0.1, ret3y: 0.08, ret5y: 0.09, alpha3y: 0.01, sharpe3y: 0.5, rank1y: 30, rank3y: 30, rank5y: 30, expense_rank: 40, expense_median: 0.007, avg_36: 22, index_tracked: null, index_proxy_ticker: null, is_multi_inverse_index: null, manager_since_year: 2025, manager_names: 'Emil Ormond; David Lee', ...o });
  const rows = () => [uniRow({}), uniRow({ class_id: 'C2', series_id: 'S2', name: 'Bolt Value Fund (made up)', ticker: 'BBBX', manager_since_year: 2010, manager_names: 'Pat Poe' })];
  const db = (overrides: unknown[]) => uniDb((t) => {
    if (t.includes('FROM settings')) return overrides;
    if (t.includes('mg.since_year AS manager_since_year')) return rows();
    if (t.includes('FROM fund_scores GROUP BY as_of')) return [{ as_of: '2026-09-01' }];
    return undefined;
  });
  const base = (sent: string[]) => sent.find((s) => s.includes('mg.since_year AS manager_since_year'))!;
  it('setting off: names and tenure exactly as the statement gives them, the tenure filter in the statement', async () => {
    const { db: d } = db([]);
    const r = await runUniverse(d, parseFilters({}), 'name', 'asc', 50);
    const c1 = r.rows.find((x) => x.class_id === 'C1')!;
    expect(c1.manager_names).toBe('Emil Ormond; David Lee');
    expect(c1.manager_tenure_years).toBe(Number((nowY - 2025.5).toFixed(1)));
    const { db: d2, sent: sent2 } = db([]);
    await runUniverse(d2, parseFilters({ tenureMin: '5' }), 'name', 'asc', 50);
    expect(base(sent2)).toContain('(mg.since_year + 0.5)) >=');
  });
});

const L0 = { read: true, v: 150e6, cashV: 150e6, fundV: 0 };
