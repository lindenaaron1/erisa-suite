import { SCORE_REVIEW_FLAG, scoreReviewOf, screenActive, type ScreeningTerms } from '../src/engine/screen.js';
import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { LEVERAGED_NO_REVIEW_FLAG, screenFund, screenIndex, screeningFor, type ScreenInput } from '../src/engine/screen.js';
import { alternativeNamed, leveragedOrInverseNamed, peerGroupForIndexName } from '../src/engine/classify.js';
import { screenInputFor } from '../src/plans/screen-job.js';
import type { JobContext } from '../src/jobs/types.js';

const s = defaultSettings().screening;

const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
  classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 40, rank5y: 40, expensePercentile: 5, indexShortfallPerYear: -0.03, trackingError3y: 0.1, score: 73, hasDistributionFee: false, isLowestCostClass: true, ...o,
});
const missing: Partial<ScreenInput> = { indexProxyMissing: true, indexShortfallPerYear: null, trackingError3y: null };

describe('an ordinary index fund, and a leveraged fund that is not an index fund, are unchanged', () => {


  it('candidates (plain settings) fail above the limit as without the rule, leveraged or not', () => {
    expect(screenFund(base({ leveragedOrInverse: 'Ultra' }), s).passed).toBe(false);
    expect(screenFund(base(), s).passed).toBe(false);
    expect(screenFund(base({ leveragedOrInverse: 'Ultra' }), s).flags.some((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG))).toBe(false);
  });
});

describe('telling a leveraged or inverse fund by its name or its index', () => {
  it('a 2x, a 3x, a 1.5x and a -1x fund by name', () => {
    expect(leveragedOrInverseNamed('Direxion Daily S&P 500 Bull 2X Shares', null)).not.toBeNull();
    expect(leveragedOrInverseNamed('Direxion Daily Small Cap Bull 3X Shares', null)).not.toBeNull();
    expect(leveragedOrInverseNamed('Direxion Daily TSLA Bull 1.5X Shares', null)).not.toBeNull();
    expect(leveragedOrInverseNamed('GraniteShares 2x Long NVDA Daily ETF', null)).not.toBeNull();
    expect(leveragedOrInverseNamed('Tradr Nasdaq-100 -1x Daily ETF', null)).not.toBeNull();
    expect(leveragedOrInverseNamed('Direxion Daily S&P 500 Bear 1X Shares', null)).not.toBeNull();
  });

  it('the families\' own words: Ultra, UltraPro, UltraShort, Short, Bear, Inverse, Leveraged', () => {
    for (const n of ['ProShares Ultra S&P500', 'ProShares UltraPro QQQ', 'ProShares UltraShort 20+ Year Treasury', 'ProShares Short S&P500', 'UltraNASDAQ-100 ProFund', 'UltraBull ProFund', 'Bear ProFund', 'Rising Rates Opportunity ProFund', 'Rydex Inverse S&P 500 Strategy Fund', 'Rydex S&P 500 2x Strategy Fund', 'Direxion Daily Technology Bear 3X Shares', 'MicroSectors Gold Miners Leveraged ETF']) {
      expect(leveragedOrInverseNamed(n, null), n).not.toBeNull();
    }
  });

  it('by the index the fund\'s filings name, when the name does not say it', () => {
    expect(leveragedOrInverseNamed('Acme Nova Fund', 'S&P 500 2x Leveraged Daily Index')).not.toBeNull();
    expect(leveragedOrInverseNamed('Acme Contra Fund', 'S&P 500 Inverse Daily Index')).not.toBeNull();
    expect(leveragedOrInverseNamed('Acme Fund', 'Nasdaq-100 Index (-1x)')).not.toBeNull();
  });

  it('reads stray HTML and trademark marks out first', () => {
    expect(leveragedOrInverseNamed('ProShares Ultra<sup>®</sup> S&amp;P500', null)).not.toBeNull();
  });

  it('ordinary funds are not leveraged or inverse: short-term bonds, leveraged-loan indexes, 1x, bear in another sense, family alone', () => {
    for (const [n, i] of [
      ['Vanguard 500 Index Fund', 'S&P 500 Index'],
      ['Invesco Senior Loan ETF', 'Example US Leveraged Loan 100 Index'],
      ['SPDR Blackstone Senior Loan ETF', 'Example US Leveraged-Loan Index'],
      ['Schwab Short-Term U.S. Treasury ETF', 'Bloomberg US Treasury 1-3 Year Index'],
      ['Vanguard Short-Term Bond Index Fund', 'Bloomberg U.S. 1-5 Year Government/Credit Float Adjusted Index'],
      ['iShares Ultra Short-Term Bond ETF', null],
      ['ProShares S&P 500 Dividend Aristocrats ETF', 'S&P 500 Dividend Aristocrats Index'],
      ['Direxion NASDAQ-100 Equal Weighted Index Shares', 'NASDAQ-100 Equal Weighted Index'],
      ['iShares MSCI USA Min Vol Factor ETF', 'MSCI USA Minimum Volatility Index'],
      ['Bear Creek Value Fund', null],
      ['Xtrackers MSCI EAFE Hedged Equity ETF', 'MSCI EAFE US Dollar Hedged Index'],
      ['iShares 0-3 Month Treasury Bond ETF', 'ICE 0-3 Month US Treasury Securities Index'],
      ['Rydex Nova Fund', null],
    ] as Array<[string, string | null]>) {
      expect(leveragedOrInverseNamed(n, i), n).toBeNull();
    }
  });
});

describe('ProFunds names with the family word first', () => {
  it('the SEC\'s series names of the insurance funds and the vendors\' "ProFunds ... Inv" names are caught', () => {
    for (const n of ['ProFund VP UltraBull', 'ProFund VP UltraNasdaq-100', 'ProFund VP UltraShort Nasdaq-100', 'ProFund VP Short Small-Cap', 'ProFunds UltraBull Inv', 'ProFunds UltraBear Inv', 'ProFunds UltraShort NASDAQ-100 Inv', 'ProFunds Short Small-Cap Inv']) {
      expect(leveragedOrInverseNamed(n, null), n).not.toBeNull();
    }
    expect(leveragedOrInverseNamed('ProFunds UltraBear Inv', null)).toBe('UltraBear');
    expect(leveragedOrInverseNamed('ProFund VP Short Small-Cap', null)).toBe('Short');
  });

  it('the ProFunds named for falling markets or more than one times the index, with no other word for it', () => {
    expect(leveragedOrInverseNamed('Falling U.S. Dollar ProFund', null)).toBe('Falling');
    expect(leveragedOrInverseNamed('U.S. Government Plus ProFund', null)).toBe('Plus');
  });

  it('the ordinary 1x ProFunds stay ordinary', () => {
    for (const n of ['Bull ProFund', 'ProFunds Bull Inv', 'ProFund VP Bull', 'Rising U.S. Dollar ProFund', 'ProFund VP Mid-Cap', 'Large-Cap Value ProFund', 'ProFunds Large Cap Growth Inv', 'Europe 30 ProFund', 'Nasdaq-100 ProFund']) {
      expect(leveragedOrInverseNamed(n, null), n).toBeNull();
    }
  });
});

const NB_HYPHEN = String.fromCharCode(0x2011);
const EN_DASH = String.fromCharCode(0x2013);
const MINUS = String.fromCharCode(0x2212);

describe('dashes and a real minus sign made plain first', () => {
  it('"Leveraged Loan" written with a non-breaking hyphen or an en dash is a loan index, not leverage', () => {
    expect(leveragedOrInverseNamed('SPDR Blackstone Senior Loan ETF', `Example US Leveraged${NB_HYPHEN}Loan Index`)).toBeNull();
    expect(leveragedOrInverseNamed('SPDR Blackstone Senior Loan ETF', `Example US Leveraged${EN_DASH}Loan Index`)).toBeNull();
  });

  it('an inverse multiple written with a minus sign or an en dash is caught', () => {
    expect(leveragedOrInverseNamed('Acme Fund', `Nasdaq-100 Index (${MINUS}1x)`)).toBe('-1x');
    expect(leveragedOrInverseNamed(`Acme ${EN_DASH}1x Daily ETF`, null)).toBe('-1x');
  });
});

describe('ordinary index names that only look leveraged', () => {
  it('"Non-Leveraged" is not leveraged', () => {
    expect(leveragedOrInverseNamed('Acme Index Fund', 'Acme Non-Leveraged Closed-End Fund Index')).toBeNull();
    expect(leveragedOrInverseNamed('Acme Index Fund', 'Acme Non Leveraged Closed-End Fund Index')).toBeNull();
  });

  it('"Inverse Volatility Weighted" is a way of weighting an ordinary index', () => {
    expect(leveragedOrInverseNamed('Acme Index Fund', 'Acme 500 Inverse Volatility Weighted Index')).toBeNull();
    expect(leveragedOrInverseNamed('Acme Index Fund', 'Acme 500 Inverse-Volatility Wtd Index')).toBeNull();
  });

  it('without "Weighted" or "Wtd" after it, "Inverse Volatility" is a short-volatility fund and is caught', () => {
    expect(leveragedOrInverseNamed('Acme Daily Inverse Volatility ETF', null)).toBe('Daily Inverse');
    expect(leveragedOrInverseNamed('Acme Index Fund', 'Acme 500 Inverse-Volatility Index')).toBe('Inverse');
  });

  it('"Ultra Long-Term" and "Ultra Long Duration" are bond maturities', () => {
    expect(leveragedOrInverseNamed('Acme Ultra Long-Term Treasury Index Fund', null)).toBeNull();
    expect(leveragedOrInverseNamed('Acme Index Fund', 'Acme Ultra Long Duration Treasury Index')).toBeNull();
  });
});

describe('"Leveraged-Loan" with any dash is a loan index for the peer groups too', () => {
  it('alternativeNamed does not read a hyphenated "Leveraged-Loan" as an alternative strategy', () => {
    expect(alternativeNamed('SPDR Blackstone Senior Loan ETF', 'Example US Leveraged-Loan Index')).toBeNull();
    expect(alternativeNamed('SPDR Blackstone Senior Loan ETF', `Example US Leveraged${NB_HYPHEN}Loan Index`)).toBeNull();
    expect(alternativeNamed('SPDR Blackstone Senior Loan ETF', 'Example US Leveraged Loan Index')).toBeNull();
  });

  it('the index name places the fund as the same name with a space does', () => {
    const spaced = peerGroupForIndexName('Example US Leveraged Loan 100 Index');
    expect(spaced).toBe('BOND_HIGH_YIELD');
    expect(peerGroupForIndexName('Example US Leveraged-Loan 100 Index')).toBe(spaced);
    expect(peerGroupForIndexName(`Example US Leveraged${EN_DASH}Loan 100 Index`)).toBe(spaced);
  });

  it('every spelling the strip takes is placed as high yield too (one pattern for both halves)', () => {
    const spaced = peerGroupForIndexName('Example US Leveraged Loan 100 Index');
    for (const ix of ['Example US Leveraged - Loan 100 Index', 'Example US Leveraged/Loan 100 Index', `Example US Leveraged${MINUS}Loan 100 Index`, 'Example US Leveraged--Loan 100 Index']) {
      expect(alternativeNamed(null, ix), ix).toBeNull();
      expect(peerGroupForIndexName(ix), ix).toBe(spaced);
    }
  });

  it('the strip applies to a fund\'s own name as well as its index', () => {
    expect(alternativeNamed('Acme Leveraged-Loan Fund', null)).toBeNull();
    expect(alternativeNamed('Acme Leveraged Loan Fund', null)).toBeNull();
  });
});

describe('what the first tests did not hold', () => {


  it('a trigger set with no score limit: no score test, no flag, nothing changes', () => {
    const noLimit = screeningFor(s, { triggerSet: 'no_score_limit', scoreLimit: null, indexScoreTreatment: 'review', popularIndexException: true });
    const lev = screenIndex(base({ ...missing, leveragedOrInverse: 'ProShares Ultra' }), noLimit);
    expect(lev.tests.some((t) => t.key === 'score')).toBe(false);
    expect(lev).toEqual(screenIndex(base({ ...missing }), noLimit));
  });

  it('the multiple: above one and at most five, or with a minus sign; written as the name writes it', () => {
    expect(leveragedOrInverseNamed('Vanguard Target Retirement 2050 X', null)).toBeNull();
    expect(leveragedOrInverseNamed('Acme S&P 500 Index Fund (1x)', null)).toBeNull();
    expect(leveragedOrInverseNamed('Acme 0.5x Fund', null)).toBeNull();
    expect(leveragedOrInverseNamed('Acme 5x Daily Fund', null)).toBe('5x');
    expect(leveragedOrInverseNamed('Acme 5.5x Daily Fund', null)).toBeNull();
    expect(leveragedOrInverseNamed('Acme 10x Fund', null)).toBeNull();
    expect(leveragedOrInverseNamed('Direxion Daily S&P 500 Bull 2X Shares', null)).toBe('2X');
    expect(leveragedOrInverseNamed('Direxion Daily TSLA Bull 1.5X Shares', null)).toBe('1.5X');
  });

  it('bear in other senses, short-term bonds, plain ProFunds, plural loans, ultra-short bonds', () => {
    for (const [n, i] of [
      ['Bear Stearns Index Fund', null], ['Acme Bear Market Neutral Fund', null], ['Bull ProFund', null],
      ['ProShares Short Term USD Emerging Markets Bond ETF', null], ['Acme Senior Loan Fund', 'Acme Leveraged Loans Index'],
      ['Vanguard Ultra-Short Treasury ETF', null], ['Vanguard Ultra-Short Bond ETF', 'Bloomberg US Treasury Bill Index'],
    ] as Array<[string, string | null]>) {
      expect(leveragedOrInverseNamed(n, i), n).toBeNull();
    }
  });

  it('the words each rule returns, which the flag and the note print', () => {
    for (const [n, i, w] of [
      ['ProShares Ultra S&P500', null, 'ProShares Ultra'],
      ['ProShares Short S&P500', null, 'ProShares Short'],
      ['Direxion Daily S&P 500 Bear 1X Shares', null, 'Bear 1X'],
      ['Short Small-Cap ProFund', null, 'Short Small-Cap ProFund'],
      ['MicroSectors Gold Miners Leveraged ETF', null, 'Leveraged'],
      ['Acme Contra Fund', 'S&P 500 Inverse Daily Index', 'Inverse'],
      ['Tradr Nasdaq-100 -1x Daily ETF', null, '-1x'],
      ['UltraBull ProFund', null, 'UltraBull ProFund'],
      ['Acme Grizzly Bear Index Fund', null, 'Bear'],
      ['ProFunds UltraBull Inv', null, 'UltraBull'],
    ] as Array<[string, string | null, string]>) {
      expect(leveragedOrInverseNamed(n, i), n).toBe(w);
    }
  });

  it('screenInputFor, run on a stand-in database, sets the field from the fund\'s name and the index it tracks', async () => {
    const row = (fund_name: string, index_tracked: string | null) => ({ fund_name, index_tracked, net_expense_ratio: 0.009, asset_class: 'other', classes: 1, series_id: 'S1', inception_date: '2010-01-01', first_return_month: '2010-02-01', fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, fund_inception: '2010-01-01', first_nport: '2019-10-01', is_manual: false, peer_group_code: 'ALTERNATIVES', is_money_market: false, peer_reason: null, ncen_diff: null, ncen_stddev: null, ncen_period: null, fund_launch: '2010-01-01', on_record_since: '2010-02-01' });
    const ctxFor = (r: Record<string, unknown>) => {
      const seen: string[] = [];
      const db = { query: async (text: string) => { seen.push(text); return { rows: /FROM share_classes sc JOIN funds f ON f\.series_id = sc\.series_id WHERE sc\.class_id = \$1/.test(text) ? [r] : [] }; } };
      return { ctx: { db, settings: defaultSettings(), log: () => undefined } as unknown as JobContext, seen };
    };
    const run = async (fundType: 'index' | 'active', name: string, index: string | null) => {
      const { ctx, seen } = ctxFor(row(name, index));
      const out = await screenInputFor(ctx, 'C1', fundType, '2026-09-30', '2026-09-01', undefined, null);
      expect(seen.some((t) => /ncen_facts|share_classes/.test(t))).toBe(true);
      return out.input.leveragedOrInverse;
    };
    expect(await run('index', 'ProShares Ultra S&P500', 'S&P 500 Index')).toBe('ProShares Ultra');
    expect(await run('index', 'Acme Contra Fund', 'S&P 500 Inverse Daily Index')).toBe('Inverse');
    expect(await run('index', 'Vanguard 500 Index Fund', 'S&P 500 Index')).toBeNull();
    expect(await run('active', 'ProShares Ultra S&P500', 'S&P 500 Index')).toBeNull();
  });

});

const review: ScreeningTerms = { triggerSet: 'score_limit', scoreLimit: 25, indexScoreTreatment: 'review', popularIndexException: true };
const fail: ScreeningTerms = { ...review, indexScoreTreatment: 'fail' };
const sr = screeningFor(s, review);
const sf = screeningFor(s, fail);
const missingNoProxyFlag: Partial<ScreenInput> = { indexShortfallPerYear: null, trackingError3y: null };
const poor: Partial<ScreenInput> = { indexShortfallPerYear: -6.5, trackingError3y: 9.2 };
const failing = (r: ReturnType<typeof screenIndex>) => r.tests.filter((t) => !t.pass && !t.informational).map((t) => t.key);
const scoreOf = (r: ReturnType<typeof screenIndex>) => r.tests.find((t) => t.key === 'score')!;
function expectNoReview(r: ReturnType<typeof screenIndex>) {
  expect(r.passed).toBe(false);
  expect(failing(r)).toContain('score');
  expect(scoreOf(r)).toMatchObject({ pass: false, value: 73, limit: 25 });
  expect(scoreOf(r).review).toBeFalsy();
  expect(scoreOf(r).informational).toBeFalsy();
  expect(scoreReviewOf(r.tests)).toBeNull();
  expect(r.flags.some((f) => f.startsWith(SCORE_REVIEW_FLAG))).toBe(false);
  expect(r.flags.filter((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG))).toHaveLength(1);
}

describe("a leveraged or inverse index fund above the score limit is never put to review", () => {
  it('leveraged, tracking figures missing (no independent fund): fails on the score, no review', () => {
    const r = screenIndex(base({ ...missing, leveragedOrInverse: 'Ultra' }), sr);
    expectNoReview(r);
    expect(failing(r)).toEqual(['score']);
  });
  it('leveraged, tracking figures missing (an independent fund on file, no comparison): no review', () => {
    expectNoReview(screenIndex(base({ ...missingNoProxyFlag, leveragedOrInverse: '2X' }), sr));
  });
  it('leveraged, tracking figures present and poor: fails on tracking and on the score, no review', () => {
    const r = screenIndex(base({ ...poor, leveragedOrInverse: 'leveraged' }), sr);
    expectNoReview(r);
    expect(failing(r)).toEqual(expect.arrayContaining(['shortfall', 'tracking', 'score']));
  });
  it('leveraged, tracking figures present and good: still no review', () => {
    const r = screenIndex(base({ leveragedOrInverse: 'Ultra' }), sr);
    expectNoReview(r);
    expect(failing(r)).toEqual(['score']);
  });
  it('inverse, tracking figures missing: no review', () => {
    expectNoReview(screenIndex(base({ ...missing, leveragedOrInverse: 'inverse' }), sr));
    expectNoReview(screenIndex(base({ ...missingNoProxyFlag, leveragedOrInverse: '-1x' }), sr));
  });
  it('inverse, tracking figures present and poor: no review', () => {
    expectNoReview(screenIndex(base({ ...poor, leveragedOrInverse: 'Bear 1X' }), sr));
  });
  it('the universe screen path (tracking not measured) gives no review either', () => {
    expectNoReview(screenIndex(base({ indexTestsNotRun: true, indexShortfallPerYear: null, trackingError3y: null, leveragedOrInverse: 'Ultra' }), sr));
  });
  it('the score note says why, and the result is the same as under the "fail" treatment', () => {
    const lev = screenIndex(base({ ...missing, leveragedOrInverse: 'Ultra' }), sr);
    expect(scoreOf(lev).note).toContain('leveraged or inverse');
    expect(lev.flags.find((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG))).toContain('"Ultra"');
    const asFail = screenIndex(base({ ...missing }), sf);
    expect(lev.passed).toBe(asFail.passed);
    expect(failing(lev)).toEqual(failing(asFail));
  });
  it('at or under the limit, or unscored, nothing changes for a leveraged fund', () => {
    for (const o of [{ score: 25 }, { score: 10 }, { score: null }]) {
      const lev = screenIndex(base({ ...missing, ...o, leveragedOrInverse: 'Ultra' }), sr);
      const plain = screenIndex(base({ ...missing, ...o }), sr);
      expect(lev.passed).toBe(plain.passed);
      expect(lev.tests).toEqual(plain.tests);
      expect(lev.flags.some((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG))).toBe(false);
    }
  });
  it('under the "fail" treatment the result is unchanged by the leverage', () => {
    const lev = screenIndex(base({ ...missing, leveragedOrInverse: 'Ultra' }), sf);
    const plain = screenIndex(base({ ...missing }), sf);
    expect(lev.passed).toBe(false);
    expect(lev.tests).toEqual(plain.tests);
    expect(lev.flags).toEqual(plain.flags);
  });
});

describe("an ordinary index fund, and a leveraged fund that is not an index fund, are unchanged", () => {
  it('an ordinary index fund above the limit still gets "review", tracking figures missing or present', () => {
    for (const o of [{}, missing, missingNoProxyFlag, poor, { leveragedOrInverse: null }]) {
      const r = screenIndex(base(o), sr);
      expect(scoreOf(r)).toMatchObject({ pass: false, informational: true, review: true });
      expect(scoreReviewOf(r.tests)).toEqual({ score: 73, limit: 25 });
      expect(r.flags.filter((f) => f.startsWith(SCORE_REVIEW_FLAG))).toHaveLength(1);
      expect(r.flags.some((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG))).toBe(false);
    }
    expect(screenIndex(base(), sr).passed).toBe(true);
  });
  it('a leveraged fund that is not an index fund is judged exactly as without the rule', () => {
    for (const sx of [sr, sf, s]) {
      const lev = screenActive(base({ fundType: 'active', leveragedOrInverse: 'Ultra' }), sx);
      const plain = screenActive(base({ fundType: 'active' }), sx);
      expect(lev).toEqual(plain);
      expect(screenFund(base({ fundType: 'active', leveragedOrInverse: 'Ultra' }), sx)).toEqual(plain);
    }
  });
});

describe("the note and the flag claim nothing about the plan's terms", () => {
  it('the score note says the rule in plain words, and names no plan terms', () => {
    const r = screenIndex(base({ ...missing, leveragedOrInverse: 'ProShares Ultra' }), sr);
    const note = scoreOf(r).note;
    expect(note).not.toMatch(/plan'?s? terms|this plan|under the plan/i);
    expect(note).toContain('A leveraged or inverse fund ("ProShares Ultra" in its name or index) is not given the index-fund review; the score limit counts against it as for any other fund');
  });
  it('the flag says the same, and names no plan terms', () => {
    const r = screenIndex(base({ ...missing, leveragedOrInverse: 'ProShares Ultra' }), sr);
    const flag = r.flags.find((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG))!;
    expect(flag).not.toMatch(/plan'?s? terms|this plan|the plan's review/i);
    expect(flag).toBe('Leveraged or inverse fund ("ProShares Ultra" in its name or index): the score of 73 is above the limit of 25. A leveraged or inverse fund is not given the index-fund review; the score limit counts against it as for any other fund');
  });
});

describe("the flag prints the score as the note does", () => {
  it('a score shown as 25 that is 25.4 before rounding never reads "25 above the limit of 25"', () => {
    const r = screenIndex(base({ ...missing, score: 25, scoreExact: 25.4, leveragedOrInverse: 'ProShares Ultra' }), sr);
    const flag = r.flags.find((f) => f.startsWith(LEVERAGED_NO_REVIEW_FLAG))!;
    expect(flag).toContain('the score of 25 (25.40 before rounding) is above the limit of 25');
    expect(scoreOf(r).note).toContain('25 (25.40 before rounding)');
  });
});
