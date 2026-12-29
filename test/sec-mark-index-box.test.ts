import { screenIndex, screeningFor, type ScreeningTerms, type ScreenInput } from '../src/engine/screen.js';
import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { secMarkCounts } from '../src/engine/screen.js';
import { screenInputFor, SCREEN_FUND_SQL } from '../src/plans/screen-job.js';
import { POPULAR_INDEX_NOTE, popularIndexNoteOf } from '../src/lists/rule-notes.js';
import type { JobContext } from '../src/jobs/types.js';

const s = defaultSettings().screening;

describe('the pure rule: the SEC mark counts only with the same filing\'s index box, or a leverage or inverse word', () => {
  it('the Oakmark case (mark ticked, index box blank, plain name) is not marked', () => {
    expect(secMarkCounts(true, false, null)).toBe(false);
    expect(secMarkCounts(true, null, null)).toBe(false);
  });
  it('the mark with the index box ticked is marked', () => {
    expect(secMarkCounts(true, true, null)).toBe(true);
  });
  it('the mark with a leverage or inverse word (the name rule\'s own) is marked, whatever the index box', () => {
    expect(secMarkCounts(true, false, 'UltraPro')).toBe(true);
    expect(secMarkCounts(true, null, '2X')).toBe(true);
  });
  it('no mark, no count (the name rule decides alone, as without the rule)', () => {
    for (const idx of [true, false, null]) for (const w of [null, '2X']) {
      expect(secMarkCounts(false, idx, w)).toBe(false);
      expect(secMarkCounts(null, idx, w)).toBe(false);
    }
  });
});

const fundRow = (o: { name: string; index: string | null; mark: boolean | null; censusIndex: boolean | null }) => ({
  fund_name: o.name, index_tracked: o.index, is_multi_inverse_index: o.mark, is_index: o.censusIndex, net_expense_ratio: 0.009, asset_class: 'equity', classes: 1, series_id: 'S1',
  inception_date: '2010-01-01', first_return_month: '2010-02-01', fee_12b1: 0, other_distribution_fee: 0, is_lowest_cost: true, fund_inception: '2010-01-01', first_nport: '2019-10-01',
  is_manual: false, peer_group_code: 'US_LARGE_BLEND', is_money_market: false, peer_reason: null, ncen_diff: null, ncen_stddev: null, ncen_period: null, fund_launch: '2010-01-01', on_record_since: '2010-02-01',
});
const inputFor = async (row: ReturnType<typeof fundRow>, fundType: 'index' | 'active' = 'index') => {
  const seen: string[] = [];
  const db = { query: async (text: string) => { seen.push(text); return { rows: text === SCREEN_FUND_SQL ? [row] : [] }; } };
  const out = await screenInputFor({ db, settings: defaultSettings(), log: () => undefined } as unknown as JobContext, 'C1', fundType, '2026-09-30', '2026-09-01', undefined, null);
  expect(seen).toContain(SCREEN_FUND_SQL);
  return out.input;
};
const OAKMARK = { name: 'Oakmark Fund', index: null, mark: true, censusIndex: false };

describe('a plan\'s screening (screenInputFor, on a stand-in database), a line typed "index"', () => {
  it('reads the same filing\'s index box beside the mark', () => {
    expect(SCREEN_FUND_SQL).toMatch(/f\.is_index\b/);
    expect(SCREEN_FUND_SQL).toContain('f.is_multi_inverse_index');
  });
  it('the Oakmark case is not marked: not by the mark, not by the name', async () => {
    const i = await inputFor(fundRow(OAKMARK));
    expect(i.leveragedBySecMark).toBe(false);
    expect(i.leveragedOrInverse).toBeNull();
  });
  it('the mark with the index box ticked is marked', async () => {
    const i = await inputFor(fundRow({ ...OAKMARK, name: 'Acme Daily 500 Fund', censusIndex: true }));
    expect(i.leveragedBySecMark).toBe(true);
    expect(i.leveragedOrInverse).toBeNull();
  });
  it('the mark with a leverage or inverse word in the name is marked, index box blank', async () => {
    const i = await inputFor(fundRow({ name: 'ProShares UltraPro QQQ', index: null, mark: true, censusIndex: false }));
    expect(i.leveragedBySecMark).toBe(true);
    expect(i.leveragedOrInverse).toBe('ProShares UltraPro');
  });
  it('the name rule alone works as without the rule (no mark, or the mark not ticked)', async () => {
    for (const mark of [null, false]) for (const censusIndex of [true, false]) {
      const i = await inputFor(fundRow({ name: 'Direxion Daily S&P 500 Bull 3X Shares', index: 'S&P 500', mark, censusIndex }));
      expect(i.leveragedOrInverse).toBe('3X');
      expect(i.leveragedBySecMark).toBe(false);
    }
    const plain = await inputFor(fundRow({ name: 'Vanguard 500 Index Fund', index: 'S&P 500', mark: false, censusIndex: true }));
    expect(plain.leveragedOrInverse).toBeNull();
    expect(plain.leveragedBySecMark).toBe(false);
  });
  it('a line not typed "index" is never marked', async () => {
    expect((await inputFor(fundRow({ ...OAKMARK, censusIndex: true }), 'active')).leveragedBySecMark).toBe(false);
  });
});

describe('the other readers say the same', () => {
  it('the popular-index note: the Oakmark-like case keeps the note; with the index box ticked or a word, none', () => {
    expect(popularIndexNoteOf('Acme S&P 500 Fund', true, s, { secMark: true, censusIndex: false })).toBe(POPULAR_INDEX_NOTE);
    expect(popularIndexNoteOf('Acme S&P 500 Fund', true, s, { secMark: true })).toBe(POPULAR_INDEX_NOTE);
    expect(popularIndexNoteOf('Acme S&P 500 Fund', true, s, { secMark: true, censusIndex: true })).toBeNull();
    expect(popularIndexNoteOf('ProShares Ultra S&P500', true, s, { secMark: true, censusIndex: false })).toBeNull();
    expect(popularIndexNoteOf('ProShares Ultra S&P500', true, s)).toBeNull();
    expect(popularIndexNoteOf('Acme S&P 500 Fund', true, s, { secMark: false, censusIndex: true })).toBe(POPULAR_INDEX_NOTE);
  });
});

const reviewTerms: ScreeningTerms = { triggerSet: 'score_limit', scoreLimit: 25, indexScoreTreatment: 'review', popularIndexException: true };
const sr = screeningFor(s, reviewTerms);
const sf = screeningFor(s, { ...reviewTerms, indexScoreTreatment: 'fail' });
const sfOff = screeningFor({ ...s, popularIndexException: false }, { ...reviewTerms, indexScoreTreatment: 'fail', popularIndexException: false });
const scoreOf = (r: ReturnType<typeof screenIndex>) => r.tests.find((t) => t.key === 'score')!;

describe("what it changes in the screen, and that it changes nothing where the rule does not act", () => {
  const base = (o: Partial<ScreenInput> = {}): ScreenInput => ({
    classId: 'C1', fundType: 'index', yearsSinceInception: 10, rank3y: 40, rank5y: 40, expensePercentile: 5, indexShortfallPerYear: -0.03, trackingError3y: 0.1, score: 73, hasDistributionFee: false, isLowestCostClass: true, ...o,
  });
  it('under "review" terms, the Oakmark case on a line typed "index" is put to review like any index fund (before, it failed as leveraged)', async () => {
    const i = await inputFor(fundRow(OAKMARK));
    const r = screenIndex(base({ leveragedOrInverse: i.leveragedOrInverse, leveragedBySecMark: i.leveragedBySecMark }), sr);
    expect(r).toEqual(screenIndex(base(), sr));
    expect(scoreOf(r).review).toBe(true);
    expect(scoreOf(screenIndex(base({ leveragedBySecMark: true }), sr)).review).toBeFalsy();
  });
  it('with the review switched off ("fail" terms) and the popular index exception off, the screen gives the same result either way', () => {
    const popular: ScreenInput['popularIndex'] = { key: 'sp500', label: 'S&P 500' };
    const cases: Array<[typeof sf, Partial<ScreenInput>]> = [[sf, {}], [sfOff, {}], [sfOff, { popularIndex: popular }]];
    for (const [scr, o] of cases) {
      expect(screenIndex(base({ ...o, leveragedBySecMark: true }), scr)).toEqual(screenIndex(base({ ...o, leveragedBySecMark: false }), scr));
    }
  });
});
