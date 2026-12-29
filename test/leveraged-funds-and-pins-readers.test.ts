
import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { reviewScoreWords } from '../src/engine/screen.js';
import { pinnedDecision } from '../src/engine/classify.js';
import { POPULAR_INDEX_NOTE, popularIndexNoteOf } from '../src/lists/rule-notes.js';
import { withdrawForLeveraged } from '../src/plans/screen-job.js';
import { manualGroupKept } from '../src/manual/manual-funds.js';
import { unlistedRemovals } from '../src/lists/best-funds.js';

const s = defaultSettings().screening;
const peers = defaultSettings().peers;
const facts = (name: string, o: Record<string, unknown> = {}) => ({ name, isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, highYieldHint: false, muniPct: null, tipsPct: null, sectorConcentration: null, sectorTop: null, ...o }) as never;

describe('the earlier review is withdrawn whenever such a fund sits on the watchlist after the screening, under either treatment, and on a rerun', () => {
  type Call = { sql: string; params: unknown[] };
  const standIn = (openEntry: Set<number>) => {
    const calls: Call[] = [];
    const db = { query: async (sql: string, params: unknown[] = []) => { calls.push({ sql, params }); if (/^SELECT id FROM watchlist WHERE plan_fund_id = \$1 AND status = 'watch'/.test(sql)) return { rows: openEntry.has(Number(params[0])) ? [{ id: 1 }] : [], rowCount: 0 }; return { rows: [], rowCount: 1 }; } };
    return { db, calls };
  };
  it('an entry already open (opened by an earlier quarter): the review is withdrawn all the same', async () => {
    const { db, calls } = standIn(new Set([7]));
    const n = await withdrawForLeveraged(db as never, { rows: [{ plan_fund_id: 7, passed: false }], leveraged: new Set([7]), gone: new Set(), quarterEnd: '2026-12-31', runId: 41 });
    expect(n).toBe(1);
    const u = calls.find((c) => /^UPDATE score_reviews/.test(c.sql))!;
    expect(u.sql).toContain("WHERE plan_fund_id = $1 AND status = 'open' AND run_id IS DISTINCT FROM $3");
    expect(u.sql).not.toContain('quarter_end <');
    expect(u.params[0]).toBe(7); expect(u.params[2]).toBe(41);
    expect(u.params).toHaveLength(3);
  });
  it('no entry open (a fund no longer held), a fund that passed, or one not marked: nothing is withdrawn', async () => {
    const { db, calls } = standIn(new Set());
    expect(await withdrawForLeveraged(db as never, { rows: [{ plan_fund_id: 7, passed: false }, { plan_fund_id: 8, passed: true }, { plan_fund_id: 9, passed: false }], leveraged: new Set([7, 8]), gone: new Set([9]), quarterEnd: '2026-12-31', runId: 41 })).toBe(0);
    expect(calls.some((c) => /^UPDATE score_reviews/.test(c.sql))).toBe(false);
  });
});

describe('the fund sheet, the Best Funds picks and the hand-entry list read the tracked index and the SEC\'s mark too', () => {
  it('no note for a fund leveraged by its tracked index or by the SEC\'s mark alone', () => {
    expect(popularIndexNoteOf('Acme S&P 500 Fund', true, s, { indexTracked: 'S&P 500 2x Leveraged Daily Index' })).toBeNull();
    expect(popularIndexNoteOf('Acme S&P 500 Fund', true, s, { secMark: true, censusIndex: true })).toBeNull();
    expect(popularIndexNoteOf('Acme S&P 500 Fund', true, s, { indexTracked: 'S&P 500', secMark: false })).toBe(POPULAR_INDEX_NOTE);
  });
});

describe('a review\'s rounded score never reads "score 25, above the limit of 25"', () => {
  it('the words', () => {
    expect(reviewScoreWords(25, 25)).toBe('score 25 (above 25 before rounding)');
    expect(reviewScoreWords(31, 25)).toBe('score 31');
  });
});

describe('a hand-entered fund the rules placed is not put back in the one group by a save that keeps its stored group', () => {
  it('manualGroupKept', () => {
    expect(manualGroupKept('SECTOR', 'SECTOR', 'SECTOR_TECHNOLOGY')).toBe('SECTOR_TECHNOLOGY');
    expect(manualGroupKept('ALTERNATIVES', 'ALTERNATIVES', 'ALT_MACRO')).toBe('ALT_MACRO');
    expect(manualGroupKept('ALTERNATIVES', 'ALTERNATIVES', 'ALTERNATIVES')).toBe('ALTERNATIVES');
    expect(manualGroupKept('SECTOR', 'SECTOR_HEALTH', 'SECTOR_HEALTH')).toBe('SECTOR');
    expect(manualGroupKept('SECTOR', 'SECTOR', 'US_LARGE_BLEND')).toBe('SECTOR');
    expect(manualGroupKept('US_LARGE_BLEND', 'US_LARGE_BLEND', 'SECTOR_TECHNOLOGY')).toBe('US_LARGE_BLEND');
    expect(manualGroupKept('SECTOR', 'SECTOR', null)).toBe('SECTOR');
  });
});

describe('an earlier pin to the one sector group, with the split on, goes to a trading group only, never to a strategy group', () => {
  it('a covered-call technology fund pinned as a sector fund is placed by the sector rules', () => {
    const on = { ...peers, alternativesSplit: true };
    expect(pinnedDecision('SECTOR', { sectorRules: true }, { code: 'ALT_DERIVATIVE_INCOME', rule: 'name', reason: 'r' }, facts('Acme Technology Covered Call Fund'), on)?.code).toBe('SECTOR_TECHNOLOGY');
    const lev = { code: 'ALT_LEVERAGED_EQUITY', rule: 'name' as const, reason: 'r' };
    expect(pinnedDecision('SECTOR', { sectorRules: true }, lev, facts('Acme Technology 3X Fund'), on)).toBe(lev);
  });
});

describe('a pick whose group is no longer listed is recorded as removed, with its reason', () => {
  it('unlistedRemovals', () => {
    const rows = unlistedRemovals([
      { group_code: 'ALTERNATIVES', group_name: 'Alternatives (options-based, buffer, leveraged, long/short)', class_id: 'C1', ticker: 'QYLD', series_id: 'S1', as_of_month: '2026-10-01' },
      { group_code: 'US_LARGE_BLEND', group_name: 'U.S. large company, blend', class_id: 'C2', ticker: 'VOO', series_id: 'S2', as_of_month: '2026-10-01' },
      { group_code: 'SECTOR_DIGITAL_ASSETS', group_name: 'Sector stocks, digital-asset companies', class_id: null, ticker: null, series_id: null, as_of_month: '2026-10-01' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ group_code: 'ALTERNATIVES', class_id: null, change: 'removed', prior_class_id: 'C1', prior_ticker: 'QYLD' });
    expect(rows[0]!.change_reason).toBe('QYLD was the pick of "Alternatives (options-based, buffer, leveraged, long/short)", a group the list no longer picks in: no picks in the alternatives groups, or in the digital-asset and energy-partnership sector groups.');
  });
});

