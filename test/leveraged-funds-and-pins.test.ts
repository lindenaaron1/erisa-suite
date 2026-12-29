import { SCORE_REVIEW_FLAG, popularIndexExempt, screenIndex, screeningFor, termsLabel, type ScreeningTerms } from '../src/engine/screen.js';
import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { LEVERAGED_NO_REVIEW_FLAG, type ScreenInput } from '../src/engine/screen.js';
import { ALT_ONE_GROUP_RENAMED, PEER_GROUPS, altOneGroupName, groupActive, overrideRefusal, pinnedDecision, resolveOverride } from '../src/engine/classify.js';
import { POPULAR_INDEX_NOTE, popularIndexNoteOf } from '../src/lists/rule-notes.js';
import { ncenFundMarks } from '../src/ingest/ncen.js';
import { failsOnScoreAsLeveraged, withdrawEarlierScoreReviews, screenInputFor } from '../src/plans/screen-job.js';
import { isListedGroup } from '../src/lists/best-funds.js';
import { assignPeerGroups, mergedReason } from '../src/ingest/universe.js';
import { applyPeerRunIn } from '../src/peers/in-effect.js';
import type { JobContext } from '../src/jobs/types.js';

const s = defaultSettings().screening;

describe('the popular index exception is closed for leveraged and inverse funds', () => {



  it('the neutral popular-index note is not shown for a fund whose name reads leveraged or inverse', () => {
    expect(popularIndexNoteOf('ProShares Ultra S&P500', true, s)).toBeNull();
    expect(popularIndexNoteOf('Direxion Daily S&P 500 Bear 1X Shares', true, s)).toBeNull();
    expect(popularIndexNoteOf('Fidelity 500 Index Fund', true, s)).toBe(POPULAR_INDEX_NOTE);
  });

});

describe('Form N-CEN\'s IS_MULTI_INVERSE_INDEX mark, kept and used beside the name rule', () => {

  it('the census row is read as a checkbox, like IS_INDEX next to it', () => {
    expect(ncenFundMarks({ IS_INDEX: 'Y', IS_MULTI_INVERSE_INDEX: 'Y' })).toMatchObject({ is_index: true, is_multi_inverse_index: true });
    expect(ncenFundMarks({ IS_INDEX: 'Y', IS_MULTI_INVERSE_INDEX: '' })).toMatchObject({ is_index: true, is_multi_inverse_index: false });
    expect(ncenFundMarks({})).toMatchObject({ is_etf: false, is_index: false, is_money_market: false, is_target_date: false, is_fund_of_funds: false, is_underlying: false, is_multi_inverse_index: null });
  });



  it('screenInputFor, on a stand-in database, sets the mark for an index fund only', async () => {
    const row = (mark: boolean | null) => ({ fund_name: 'Acme Daily Fund', index_tracked: 'Acme 500 Index', is_multi_inverse_index: mark, is_index: true, net_expense_ratio: 0.009, asset_class: 'equity', classes: 1, series_id: 'S1', inception_date: '2010-01-01', first_return_month: '2010-02-01', fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, fund_inception: '2010-01-01', first_nport: '2019-10-01', is_manual: false, peer_group_code: 'US_LARGE_BLEND', is_money_market: false, peer_reason: null, ncen_diff: null, ncen_stddev: null, ncen_period: null, fund_launch: '2010-01-01', on_record_since: '2010-02-01' });
    const go = async (fundType: 'index' | 'active', mark: boolean | null) => {
      const seen: string[] = [];
      const db = { query: async (text: string) => { seen.push(text); return { rows: /FROM share_classes sc JOIN funds f ON f\.series_id = sc\.series_id WHERE sc\.class_id = \$1/.test(text) ? [row(mark)] : [] }; } };
      const out = await screenInputFor({ db, settings: defaultSettings(), log: () => undefined } as unknown as JobContext, 'C1', fundType, '2026-09-30', '2026-09-01', undefined, null);
      expect(seen.some((t) => /f\.is_multi_inverse_index/.test(t))).toBe(true);
      return out.input.leveragedBySecMark;
    };
    expect(await go('index', true)).toBe(true);
    expect(await go('index', false)).toBe(false);
    expect(await go('index', null)).toBe(false);
    expect(await go('active', true)).toBe(false);
  });
});

describe('an undecided score review of an earlier quarter is withdrawn when the watchlist entry of such a fund opens', () => {
  it('tells a fund failed on its score as a leveraged or inverse index fund by its flag', () => {
    expect(failsOnScoreAsLeveraged([`${LEVERAGED_NO_REVIEW_FLAG} ("2X" in its name or index): the score of 73 ...`])).toBe(true);
    expect(failsOnScoreAsLeveraged(['Carries a 12b-1 or other distribution fee'])).toBe(false);
    expect(failsOnScoreAsLeveraged(null)).toBe(false);
  });

  it('withdraws only open reviews an earlier run opened on that plan fund, with a note saying why', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const db = { query: async (sql: string, params: unknown[] = []) => { calls.push({ sql, params }); return { rows: [], rowCount: 2 }; } };
    const n = await withdrawEarlierScoreReviews(db as never, { planFundId: 7, quarterEnd: '2026-12-31', runId: 41 });
    expect(n).toBe(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toMatch(/^UPDATE score_reviews SET status = 'withdrawn', decision = 'withdrawn', decision_note = \$2, decided_by = 'ERISA Suite', decided_at = now\(\) WHERE plan_fund_id = \$1 AND status = 'open' AND run_id IS DISTINCT FROM \$3$/);
    expect(calls[0]!.params).toEqual([7, 'Withdrawn by the program, not a decision of yours: the screening of the quarter ending December 31, 2026 (run 41) failed this fund on its score as a leveraged or inverse index fund, which is not given the index-fund review, and the fund is on the watchlist. The watchlist entry is where the decision is recorded now. No decision had been recorded on this review.', 41]);
  });

});

const peers = defaultSettings().peers;
const facts = (name: string, o: Record<string, unknown> = {}) => ({ name, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, highYieldHint: false, muniPct: null, tipsPct: null, sectorConcentration: null, sectorTop: null, ...o }) as never;

describe('pins', () => {
  it('a pin to a new sector or alternatives group follows its group where the group merges', () => {
    expect(resolveOverride('SECTOR_ENERGY_LP', 'SECTOR', () => 'X')).toBe('SECTOR');
    expect(resolveOverride('ALT_MACRO', 'ALTERNATIVES', () => 'X')).toBe('ALTERNATIVES');
    expect(resolveOverride('SECTOR_TECHNOLOGY', 'SECTOR_TECHNOLOGY', () => 'X')).toBe('SECTOR_TECHNOLOGY');
    expect(resolveOverride('US_LARGE_BLEND', 'SECTOR_TECHNOLOGY', () => 'X')).toBe('US_LARGE_BLEND');
  });

  it('a pin to the one sector group made before the first run with the sector groups follows the sector rules; made after, it stays', () => {
    expect(resolveOverride('SECTOR', 'SECTOR_TECHNOLOGY', () => 'X', { sectorRules: true })).toBe('SECTOR_TECHNOLOGY');
    expect(resolveOverride('SECTOR', 'SECTOR_TECHNOLOGY', () => 'X', { sectorRules: false })).toBe('SECTOR');
    expect(resolveOverride('SECTOR', 'SECTOR_TECHNOLOGY', () => 'X')).toBe('SECTOR');
  });

  it('the same for the one alternatives group, and only while the split is on', () => {
    expect(resolveOverride('ALTERNATIVES', 'ALT_DEFINED_OUTCOME', () => 'X', { altRules: true, split: true })).toBe('ALT_DEFINED_OUTCOME');
    expect(resolveOverride('ALTERNATIVES', 'ALT_DEFINED_OUTCOME', () => 'X', { altRules: true, split: false })).toBe('ALTERNATIVES');
    expect(resolveOverride('ALTERNATIVES', 'ALT_DEFINED_OUTCOME', () => 'X', { altRules: false, split: true })).toBe('ALTERNATIVES');
  });

  it('the decision a pinned fund goes into the merging with', () => {
    const d0 = { code: 'US_LARGE_BLEND', rule: 'holdings' as const, reason: 'U.S. stocks' };
    expect(pinnedDecision('SECTOR', { sectorRules: true }, d0, facts('Acme Software Fund'), peers)?.code).toBe('SECTOR_TECHNOLOGY');
    const dTech = { code: 'SECTOR_HEALTH', rule: 'name' as const, reason: 'r' };
    expect(pinnedDecision('SECTOR', { sectorRules: true }, dTech, facts('Acme Health Fund'), peers)).toBe(dTech);
    expect(pinnedDecision('SECTOR', { sectorRules: false }, d0, facts('Acme Software Fund'), peers)).toBeNull();
    expect(pinnedDecision('SECTOR_ENERGY_LP', {}, d0, facts('x'), peers)?.code).toBe('SECTOR_ENERGY_LP');
    expect(pinnedDecision('ALTERNATIVES', { altRules: true }, d0, facts('Acme U.S. Equity Buffer ETF'), { ...peers, alternativesSplit: true })?.code).toBe('ALT_DEFINED_OUTCOME');
    expect(pinnedDecision('ALTERNATIVES', { altRules: true }, d0, facts('Acme U.S. Equity Buffer ETF'), { ...peers, alternativesSplit: false })).toBeNull();
  });


});

const fundRow = (id: string, name: string, group = 'SECTOR', o: Record<string, unknown> = {}) => ({
  series_id: id, current_group: group, name, is_target_date: false, is_index: false, is_money_market: false, is_fund_of_funds: false,
  index_tracked: null, narrow_index: null, broad_index: null, history_months: 60,
  equity_pct: 97, bond_pct: 0, cash_pct: 3, other_pct: 0, fund_of_funds_pct: 0, us_pct: 98, foreign_pct: 2, emerging_pct: 0, real_estate_pct: 0,
  muni_pct: null, tips_pct: null, high_yield_hint: false, avg_years_to_maturity: null, size_percentile: 20, style_score: 0,
  size_percentile_3y: null, style_score_3y: null, style_reports_3y: null, equity_share_3y: null, foreign_pct_3y: null, mix_reports_3y: null,
  duration_years: null, hy_proxy_pct: null, deriv_count: 0, equity_deriv_count: 0, commodity_deriv_count: 0, short_deriv_count: 0, holdings_count: 60,
  sector_top: null, sector_top_pct: null, intl_size_percentile: null, intl_size_coverage_pct: null, intl_style_tilt: null, intl_style_coverage_pct: null,
  top_country: null, top_country_pct: null, europe_pct: null, asia_pacific_pct: null, govt_pct: null, corp_pct: null, plus_sector_pct: null, ...o,
});
const some = (n: number, prefix: string, name: string, group?: string) => Array.from({ length: n }, (_, i) => fundRow(`${prefix}_${i}`, `${name} ${i} (made up)`, group));
type Pin = { series_id: string; group_code: string; reason: string; before_sector?: boolean; before_alt?: boolean };
async function universe(funds: ReturnType<typeof fundRow>[], pins: Pin[], split = false) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const logs: string[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const t = sql.trim();
      if (/^SELECT f\.series_id, f\.peer_group_code AS current_group/.test(t)) return { rows: funds, rowCount: funds.length };
      if (/FROM peer_overrides o WHERE o\.active/.test(t) || /FROM peer_overrides WHERE active/.test(t)) return { rows: pins, rowCount: pins.length };
      if (/^SELECT bool_or\(a\.group_code ~ '\^BOND_MUNI_'\) AS muni/.test(t)) return { rows: [{ muni: true, sector: true }], rowCount: 1 };
      if (/^INSERT INTO peer_runs/.test(t)) return { rows: [{ id: 79 }], rowCount: 1 };
      if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const settings = defaultSettings();
  const ctx = { db, settings: { ...settings, peers: { ...settings.peers, sizeScale: 'fixed' as const, alternativesSplit: split } }, log: (m: string) => logs.push(m) } as unknown as JobContext;
  await assignPeerGroups(ctx, '2026-11-30');
  const a = calls.find((c) => /INSERT INTO peer_assignments/.test(c.sql))!;
  const ids = a.params[1] as string[]; const groups = a.params[3] as string[]; const reasons = a.params[6] as string[];
  const of = (id: string) => { const i = ids.indexOf(id); return { group: groups[i], reason: reasons[i] }; };
  const seed = calls.find((c) => /INSERT INTO peer_groups/.test(c.sql))!;
  return { logs, of, calls, seed };
}

describe('pins through the universe run', () => {
  const techs = some(6, 'S_TECH', 'Acme Software Fund');
  it('reads whether each pin was made before the first run with the sector groups, and with the alternatives groups (no values)', async () => {
    const r = await universe(techs, []);
    const q = r.calls.find((c) => /FROM peer_overrides o WHERE o\.active/.test(c.sql))!;
    expect(q.params).toEqual([]);
    expect(q.sql).toContain("a.group_code ~ '^SECTOR_'");
    expect(q.sql).toContain("a.group_code ~ '^ALT_'");
    expect(q.sql).toMatch(/AS before_sector/);
    expect(q.sql).toMatch(/AS before_alt/);
  });
  it('an earlier pin to "Sector and specialty stocks" is placed by the sector rules, with a reason that says so; a later one stays', async () => {
    const pins: Pin[] = [{ series_id: 'S_OLD', group_code: 'SECTOR', reason: 'by hand (made up)', before_sector: true }, { series_id: 'S_NEW', group_code: 'SECTOR', reason: 'by hand (made up)', before_sector: false }];
    const r = await universe([...techs, fundRow('S_OLD', 'Acme Software Leaders Fund (made up)'), fundRow('S_NEW', 'Acme Software Leaders Fund N (made up)')], pins);
    expect(r.of('S_OLD').group).toBe('SECTOR_TECHNOLOGY');
    expect(r.of('S_OLD').reason).toBe('Override: by hand (made up); the override names "Sector and specialty stocks" and was set before the sector groups, so the sector rules place the fund: "Sector stocks, technology"');
    expect(r.of('S_NEW').group).toBe('SECTOR');
    expect(r.of('S_NEW').reason).toBe('Override: by hand (made up)');
  });
  it('a pin to a sector group too small to stand follows it into "Sector and specialty stocks"', async () => {
    const pins: Pin[] = [{ series_id: 'S_LP', group_code: 'SECTOR_ENERGY_LP', reason: 'by hand (made up)' }];
    const r = await universe([...techs, ...some(5, 'S_MIX', 'Acme Health Care and Technology Fund'), fundRow('S_LP', 'Acme Midstream Fund (made up)')], pins);
    expect(r.of('S_MIX_0').group).toBe('SECTOR');
    expect(r.of('S_LP').group).toBe('SECTOR');
    expect(r.of('S_LP').reason).toBe('Override: by hand (made up); its group "Sector stocks, energy limited partnerships" has fewer than 5 funds with 36 months of history, so the fund follows it into "Sector and specialty stocks"');
  });
  it('with the split off an earlier pin to the one alternatives group stays; with it on, it follows the alternatives rules', async () => {
    const alts = some(5, 'S_BUF', 'Acme U.S. Equity Buffer ETF', 'ALTERNATIVES').map((f) => ({ ...f, is_index: true }));
    const pins: Pin[] = [{ series_id: 'S_ALT', group_code: 'ALTERNATIVES', reason: 'by hand (made up)', before_alt: true }];
    const pinned = fundRow('S_ALT', 'Acme U.S. Equity Buffer ETF P (made up)', 'ALTERNATIVES', { is_index: true });
    expect((await universe([...alts, pinned], pins, false)).of('S_ALT').group).toBe('ALTERNATIVES');
    const on = await universe([...alts, pinned], pins, true);
    expect(on.of('S_ALT').group).toBe('ALT_DEFINED_OUTCOME');
    expect(on.of('S_ALT').reason).toBe('Override: by hand (made up); the override names "Alternatives (options-based, buffer, leveraged, long/short)" and was set before the alternatives groups, so the alternatives rules place the fund: "Alternatives, buffer and defined-outcome funds"');
  });
  it('the group table\'s upsert keeps the one alternatives group\'s name as it stands (it changes only when a run takes effect)', async () => {
    const r = await universe(techs, []);
    expect(r.seed.sql).toContain("name = CASE WHEN peer_groups.code = 'ALTERNATIVES' THEN peer_groups.name ELSE EXCLUDED.name END");
  });
});

describe('pins and names when the run takes effect', () => {
  async function accept() {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const tx = { query: async (sql: string, params: unknown[] = []) => { calls.push({ sql, params }); const t = sql.trim(); if (/^SELECT COUNT\(\*\)::int AS n FROM/.test(t)) return { rows: [{ n: 1 }], rowCount: 1 }; if (/^SELECT COUNT/.test(t)) return { rows: [{ n: 0 }], rowCount: 1 }; return { rows: [], rowCount: 0 }; } };
    await applyPeerRunIn(tx as never, 80);
    return calls;
  }
  it('an override the run placed as it stands now is not put back to the pinned group (its sector or alternatives placement stands)', async () => {
    const calls = await accept();
    const u = calls.find((c) => /^UPDATE funds f SET peer_group_code = o\.group_code/.test(c.sql.trim()))!;
    expect(u.sql).toContain("NOT EXISTS (SELECT 1 FROM peer_assignments a JOIN peer_runs r ON r.id = a.run_id WHERE a.run_id = $2 AND a.series_id = o.series_id AND a.is_override AND o.created_at <= COALESCE((r.summary->>'pins_read_at')::timestamptz, r.started_at) AND (o.group_code IN ('SECTOR', 'ALTERNATIVES', 'PREFERRED', 'ALLOC_TACTICAL') OR o.group_code ~ '^(SECTOR|ALT|BOND_MUNI)_'))");
    expect(u.params).toEqual([['BOND_MUNI'], 80]);
  });
  it('the one alternatives group is named "Alternatives, other strategies" exactly when the run in effect holds an alternatives group of the split', async () => {
    const calls = await accept();
    const u = calls.find((c) => /^UPDATE peer_groups SET name = CASE/.test(c.sql.trim()))!;
    expect(u.sql).toContain("WHEN EXISTS (SELECT 1 FROM peer_assignments a WHERE a.run_id = $1 AND a.group_code ~ '^ALT_') THEN $2 ELSE $3 END WHERE code = 'ALTERNATIVES'");
    expect(u.params).toEqual([80, 'Alternatives, other strategies', 'Alternatives (options-based, buffer, leveraged, long/short)']);
  });
  it('the name the program prints for the one group follows the same rule', () => {
    expect(ALT_ONE_GROUP_RENAMED).toBe('Alternatives, other strategies');
    expect(altOneGroupName(false)).toBe(PEER_GROUPS.find((g) => g.code === 'ALTERNATIVES')!.name);
    expect(altOneGroupName(true)).toBe('Alternatives, other strategies');
    expect(overrideRefusal('ALT_MACRO', new Set(['ALTERNATIVES', 'ALT_DEFINED_OUTCOME']))).toContain('choose "Alternatives, other strategies"');
    expect(overrideRefusal('ALT_MACRO', new Set(['ALTERNATIVES']))).toContain('choose "Alternatives (options-based, buffer, leveraged, long/short)"');
  });
});

describe('the best funds list picks in the ordinary sector groups only, and in no alternatives group', () => {
  it('no row for the digital-asset or energy-partnership group, or for any alternatives group, the one group included', () => {
    for (const c of ['SECTOR_DIGITAL_ASSETS', 'SECTOR_ENERGY_LP', 'ALTERNATIVES', 'ALT_DEFINED_OUTCOME', 'ALT_LEVERAGED_EQUITY', 'ALT_MACRO']) expect(isListedGroup(c), c).toBe(false);
    for (const c of ['SECTOR', 'SECTOR_TECHNOLOGY', 'SECTOR_HEALTH', 'SECTOR_ENERGY', 'US_LARGE_BLEND', 'COMMODITIES', 'BOND_MUNI_NATIONAL_SHORT']) expect(isListedGroup(c), c).toBe(true);
  });
});

describe('the municipal groups get the sector groups\' two fixes', () => {
  it('a new municipal group goes off when the run takes effect that leaves no fund in it; a run not finished never switches it off', () => {
    expect(groupActive('BOND_MUNI_NATIONAL_LONG', true, false, 'run')).toBe(false);
    expect(groupActive('BOND_MUNI_NATIONAL_LONG', true, false, 'save')).toBe(true);
    expect(groupActive('BOND_MUNI_NATIONAL_LONG', false, true, 'run')).toBe(true);
    expect(groupActive('BOND_MUNI', true, false, 'run')).toBe(false);
  });
  it('a merged municipal fund\'s reason names the groups in words, not codes; so does a new group merged into Other', () => {
    expect(mergedReason('x', 'BOND_MUNI_CA_LONG', 'BOND_MUNI_STATE_LONG', 5, 36)).toBe('x; ranked with the funds of "Municipal bonds, single state, long-term" because its own group, "Municipal bonds, California, long-term", has fewer than 5 funds with 36 months of history');
    expect(mergedReason('x', 'ALTERNATIVES', 'OTHER', 5, 36)).toBe('x; ranked with the funds of "Other and unclassified" because its own group, "Alternatives (options-based, buffer, leveraged, long/short)", has fewer than 5 funds with 36 months of history');
    expect(mergedReason('x', 'ALT_MACRO', 'OTHER', 5, 36)).toBe('x; ranked with the funds of "Other and unclassified" because its own group, "Alternatives, macro strategies", has fewer than 5 funds with 36 months of history');
    expect(mergedReason('x', 'SECTOR_ENERGY_LP', 'SECTOR', 5, 36)).toBe('x; ranked with the sector and specialty funds because its own group, "Sector stocks, energy limited partnerships", has fewer than 5 funds with 36 months of history');
    expect(mergedReason('x', 'TDF_2012', 'TDF', 5, 36)).toBe('x; merged into TDF (group under 5 funds)');
  });
});

const reviewTerms: ScreeningTerms = { triggerSet: 'score_limit', scoreLimit: 25, indexScoreTreatment: 'review', popularIndexException: true };
const failTerms: ScreeningTerms = { ...reviewTerms, indexScoreTreatment: 'fail' };
const sr = screeningFor(s, reviewTerms);
const sf = screeningFor(s, failTerms);
const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
  classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 40, rank5y: 40, expensePercentile: 5, indexShortfallPerYear: -0.03, trackingError3y: 0.1, score: 73, hasDistributionFee: false, isLowestCostClass: true, ...o,
});
const scoreOf = (r: ReturnType<typeof screenIndex>) => r.tests.find((t) => t.key === 'score')!;
const WORDS = 'other than a leveraged or inverse investment';
const SEC_WHY = 'its Form N-CEN report marks it as seeking a multiple or the inverse of its index\'s return';

describe("\"other than a leveraged or inverse investment\" wherever an index fund above the limit is said to be referred", () => {
  it('the terms label, the plan page\'s sentence (INDEX_SCORE_TREATMENTS) and the review note of an ordinary index fund', () => {
    expect(termsLabel(reviewTerms)).toContain(`an index fund above it, ${WORDS}, is reviewed, not failed`);
    expect(termsLabel(failTerms)).toContain('an index fund above it fails');
    const r = screenIndex(base(), sr);
    expect(scoreOf(r).note).toBe(`Score 73, above the limit of 25. With your settings, an index fund above the limit, other than a leveraged or inverse one, does not fail for its score alone: you decide, and write down why`);
  });
});

describe("the popular index exception is closed for leveraged and inverse funds", () => {
  const popular = { key: 'sp500', label: 'S&P 500' };
  const universe: Partial<ScreenInput> = { indexTestsNotRun: true, indexShortfallPerYear: null, trackingError3y: null };
  it('a leveraged or inverse fund named for a popular index is never exempt: in a plan under "review" and "fail", and in the universe screen', () => {
    for (const o of [{}, universe] as Array<Partial<ScreenInput>>) {
      for (const scr of [sr, sf, s]) {
        const lev = screenIndex(base({ ...o, popularIndex: popular, leveragedOrInverse: 'ProShares Ultra' }), scr);
        expect(scoreOf(lev).exempt).toBeFalsy();
        expect(scoreOf(lev)).toMatchObject({ pass: false, value: 73 });
        expect(lev.flags.some((f) => f.startsWith('Score limit does not apply'))).toBe(false);
        expect(scoreOf(screenIndex(base({ ...o, popularIndex: popular }), scr))).toMatchObject({ pass: true, exempt: true });
      }
    }
    expect(popularIndexExempt(base({ popularIndex: popular, leveragedBySecMark: true }), [{ key: 'expense', label: 'e', pass: true, value: 1, limit: 50, note: '' }, { key: 'shortfall', label: 's', pass: true, value: 0, limit: -0.35, note: '' }, { key: 'tracking', label: 't', pass: true, value: 0.1, limit: 2, note: '' }], s)).toBe(false);
  });
});

describe("Form N-CEN's IS_MULTI_INVERSE_INDEX mark, kept and used beside the name rule", () => {
  it('a fund the SEC marks, with nothing in its name, is not given the review and the words say why', () => {
    const r = screenIndex(base({ leveragedBySecMark: true }), sr);
    expect(r.passed).toBe(false);
    expect(scoreOf(r)).toMatchObject({ pass: false });
    expect(scoreOf(r).review).toBeFalsy();
    expect(scoreOf(r).note).toBe(`Score 73, above the limit of 25. A leveraged or inverse fund (${SEC_WHY}) is not given the index-fund review; the score limit counts against it as for any other fund`);
    expect(r.flags).toContain(`${LEVERAGED_NO_REVIEW_FLAG} (${SEC_WHY}): the score of 73 is above the limit of 25. A leveraged or inverse fund is not given the index-fund review; the score limit counts against it as for any other fund`);
    expect(scoreOf(screenIndex(base({ leveragedBySecMark: true, leveragedOrInverse: 'ProShares Ultra' }), sr)).note).toContain('("ProShares Ultra" in its name or index)');
  });
});

describe("the older \"Score review\" flag prints the score as the note does", () => {
  it('never reads "the score of 25 is above the limit of 25"', () => {
    const r = screenIndex(base({ score: 25, scoreExact: 25.4 }), sr);
    const f = r.flags.find((x) => x.startsWith(SCORE_REVIEW_FLAG))!;
    expect(f).toContain('the score of 25 (25.40 before rounding) is above the limit of 25');
    expect(f).toBe(`${SCORE_REVIEW_FLAG}: the score of 25 (25.40 before rounding) is above the limit of 25. This is an index fund, ${WORDS}, so that is for your written decision, not an automatic failure`);
    expect(screenIndex(base(), sr).flags.find((x) => x.startsWith(SCORE_REVIEW_FLAG))).toContain('the score of 73 is above the limit of 25');
  });
});
