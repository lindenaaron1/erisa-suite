import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { buildFundProfiles, pinMovedWhy, storeProfileReadings, PROFILE_READINGS_BUDGET_MS, type ProfileReading } from '../src/ingest/universe.js';
import { atomically, type Queryable } from '../src/db/pool.js';
import { ncenFundMarks } from '../src/ingest/ncen.js';
import { manualGroupChoice, overrideRefusal } from '../src/engine/classify.js';
import { sharesWithRules } from '../src/engine/composition-rules.js';
import * as BestFunds from '../src/lists/best-funds.js';
const unlistedRemovals = (...a: Parameters<typeof BestFunds.unlistedRemovals>) => BestFunds.unlistedRemovals(...a);
const latestBestFunds = (...a: Parameters<typeof BestFunds.latestBestFunds>) => BestFunds.latestBestFunds(...a);
const addedReason = (before: { class_id: string | null } | null, hadRun: boolean): string => (BestFunds as unknown as { addedReason: (b: typeof before, h: boolean) => string }).addedReason(before, hadRun);
import type { JobContext } from '../src/jobs/types.js';

describe('the placement reasons and log lines of the one municipal group\'s pins are in plain words', () => {
  it('a pin to the one municipal group: the reason names the group and what replaced it', () => {
    expect(pinMovedWhy('BOND_MUNI', 'BOND_MUNI_NATIONAL_LONG', 5, 36)).toBe('; the override names the one municipal group "Municipal bonds", which the municipal groups by maturity and state replaced: placed in "Municipal bonds, national, long-term" by its maturity and state (a high-yield fund by its name)');
  });
});

describe('a pick whose group is no longer in use is recorded as removed; a group new to the list is not called the first rebuild', () => {
  const prev = [
    { group_code: 'BOND_MUNI', group_name: 'Municipal bonds', class_id: 'C1', ticker: 'VTEB', series_id: 'S1', as_of_month: '2026-10-01' },
    { group_code: 'US_LARGE_BLEND', group_name: 'U.S. large company, blend', class_id: 'C2', ticker: 'VOO', series_id: 'S2', as_of_month: '2026-10-01' },
    { group_code: 'ALTERNATIVES', group_name: 'Alternatives (options-based, buffer, leveraged, long/short)', class_id: 'C3', ticker: 'QYLD', series_id: 'S3', as_of_month: '2026-10-01' },
  ];
  it('the one municipal group, retired when the run takes effect, gives a removal with its reason; a group still on the list gives none', () => {
    const rows = unlistedRemovals(prev, new Set(['US_LARGE_BLEND', 'BOND_MUNI_NATIONAL_INTERMEDIATE']));
    expect(rows.map((r) => r.group_code)).toEqual(['BOND_MUNI', 'ALTERNATIVES']);
    expect(rows[0]).toMatchObject({ class_id: null, change: 'removed', prior_class_id: 'C1', prior_ticker: 'VTEB' });
    expect(rows[0]!.change_reason).toBe('VTEB was the pick of "Municipal bonds", a peer group no longer in use, so the list no longer picks in it.');
    expect(rows[1]!.change_reason).toMatch(/a group the list no longer picks in: no picks in the alternatives groups/);
  });
  it('a pick added in a group the previous rebuild had no row for says so; only the very first rebuild says "First rebuild."', () => {
    expect(addedReason(null, true)).toBe('The group was not on the list at the previous rebuild.');
    expect(addedReason(null, false)).toBe('First rebuild.');
    expect(addedReason({ class_id: null }, true)).toBe('The group was empty on the previous rebuild.');
  });
});

describe('the Lists page counts as empty only the groups of this rebuild, never a removal row of a group no longer on it', () => {
  it('latestBestFunds marks the rows of this rebuild\'s groups (the first `groups` written) apart from the removal rows after them', async () => {
    const db = { query: async (sql: string) => {
      if (/FROM best_funds_runs/.test(sql)) return { rows: [{ id: 5, list_id: 1, groups: 2 }], rowCount: 1 };
      return { rows: [{ id: 21, group_code: 'G1', class_id: 'C1' }, { id: 23, group_code: 'BOND_MUNI', class_id: null, change: 'removed' }, { id: 22, group_code: 'G2', class_id: null, change: 'empty' }], rowCount: 3 };
    } } as unknown as Queryable;
    const r = await latestBestFunds(db);
    expect(r.picks.map((p) => [p.group_code, p.on_list])).toEqual([['G1', true], ['BOND_MUNI', false], ['G2', true]]);
  });
});

describe('sharesWithRules gives the shares exactly as given where a rule is on but moves nothing', () => {
  const p = { longValue: 1000, equityPct: 20, bondPct: 50, cashPct: 30, otherPct: 0, fundOfFundsPct: 0, usPct: 70, foreignPct: 30, emergingPct: 5, usEquityPct: 14, foreignEquityPct: 6, foreignBondPct: 0 };
  const none = { lending: null, usIndexEquityPct: null, usIndexEmergingPct: null, usIndexTerritoryPct: null };
  it('the index-fund rule on, the fund holding none of the index funds\' companies (its reading 0): the same shares, untouched', () => {
    const r = sharesWithRules(p, { ...none, usIndexEquityPct: 0, usIndexEmergingPct: 0, usIndexTerritoryPct: 0 }, { lendingCollateralLeftOut: false, usByIndexFunds: true });
    expect(r.shares).toBe(p);
    expect(r.usIndexPct).toBe(0);
  });
  it('the collateral rule on, the report read and no collateral marked (0): the same shares, untouched', () => {
    const lending = { read: true, v: 0, cashV: 0, fundV: 0, tV: 0, tEqV: 0, tBdV: 0, tCashV: 0, tUsV: 0, tFgnV: 0, tEmV: 0, tUsEqV: 0, tFgnEqV: 0, tFgnBdV: 0, keptMarked: 0, noAmount: 0 };
    const r = sharesWithRules(p, { ...none, lending }, { lendingCollateralLeftOut: true, usByIndexFunds: false });
    expect(r.shares).toBe(p);
    expect(r.lendingPct).toBe(0);
  });
  it('a rule that moves something still moves it (the index-fund rule: a territory share alone moves the shares of stocks and bonds)', () => {
    const r = sharesWithRules(p, { ...none, usIndexEquityPct: 0, usIndexEmergingPct: 0, usIndexTerritoryPct: 2 }, { lendingCollateralLeftOut: false, usByIndexFunds: true });
    expect(r.shares).not.toBe(p);
    expect(r.shares.usPct).toBeCloseTo(100 * (0.7 * 700 + 20) / 700, 9);
  });
});

describe('the SEC\'s IS_MULTI_INVERSE_INDEX mark, read as unknown where the file has no such column', () => {
  it('a census file without the column: unknown (null); with the column: blank is "not checked", Y is marked', () => {
    expect(ncenFundMarks({ IS_INDEX: 'Y' }).is_multi_inverse_index).toBeNull();
    expect(ncenFundMarks({ IS_INDEX: 'Y', IS_MULTI_INVERSE_INDEX: '' }).is_multi_inverse_index).toBe(false);
    expect(ncenFundMarks({ IS_INDEX: 'Y', IS_MULTI_INVERSE_INDEX: 'N' }).is_multi_inverse_index).toBe(false);
    expect(ncenFundMarks({ IS_INDEX: 'Y', IS_MULTI_INVERSE_INDEX: 'Y' }).is_multi_inverse_index).toBe(true);
    expect(ncenFundMarks({})).toMatchObject({ is_etf: false, is_index: false, is_money_market: false, is_target_date: false, is_fund_of_funds: false, is_underlying: false });
  });
});

describe('a pin to a municipal or sector group that is not switched on is refused, as the alternatives groups refuse it', () => {
  const before = new Set(['BOND_CORE', 'BOND_MUNI', 'SECTOR']);
  const after = new Set(['BOND_CORE', 'BOND_MUNI_NATIONAL_INTERMEDIATE', 'SECTOR', 'SECTOR_TECHNOLOGY']);
  it('before the run takes effect: refused, pointing to the one group, which the next run places by the rules', () => {
    expect(overrideRefusal('BOND_MUNI_OH', before, before)).toBe('The peer group "Municipal bonds, Ohio" is not in use (no peer run has used it yet, or it has too few funds): choose "Municipal bonds", which the next peer run places by maturity and state.');
    expect(overrideRefusal('SECTOR_TECHNOLOGY', before, before)).toBe('The peer group "Sector stocks, technology" is not in use (no peer run has used it yet, or it has too few funds): choose "Sector and specialty stocks".');
  });
  it('after it: a group too small to be in use is refused, pointing to the groups in use; a group in use takes the pin', () => {
    expect(overrideRefusal('BOND_MUNI_OH', after, after)).toBe('The peer group "Municipal bonds, Ohio" is not in use (no peer run has used it yet, or it has too few funds): choose one of the municipal groups in use.');
    expect(overrideRefusal('SECTOR_ENERGY_LP', after, after)).toMatch(/^The peer group "Sector stocks, energy limited partnerships" is not in use .*choose "Sector and specialty stocks"\.$/);
    expect(overrideRefusal('BOND_MUNI_NATIONAL_INTERMEDIATE', after, after)).toBeNull();
    expect(overrideRefusal('SECTOR_TECHNOLOGY', after, after)).toBeNull();
    expect(overrideRefusal('TDF_2075', after, after)).toBeNull();
  });
  it('the hand-entry form refuses the same, except an edit that keeps the fund\'s stored group', () => {
    expect(manualGroupChoice('SECTOR_TECHNOLOGY', { known: before, active: before, inEffect: null })).toMatchObject({ error: expect.stringMatching(/is not in use/) });
    expect(manualGroupChoice('BOND_MUNI_OH', { known: after, active: after, inEffect: 'BOND_MUNI_OH', stored: 'BOND_MUNI_OH' })).toEqual({ code: 'BOND_MUNI_OH' });
  });
});

const MAIN_STEPS: Array<[string, RegExp]> = [
  ['the insert', /INSERT INTO fund_profile \(series_id, as_of, accession/],
  ['the look-through', /look_through_pct = 100 \* a\.m_v/],
  ['the composition shares', /SET direct = fp\.direct \|\| jsonb_build_object\('us_eq_v'/],
  ['the country shares', /SET top_country = top\.c/],
  ['the international measures', /sc\.series_id FROM share_classes sc JOIN funds f ON f\.series_id = sc\.series_id WHERE sc\.ticker = ANY\(\$1\)/],
  ['the sector', /SET sector_top = top\.sector/],
  ['the size and style', /SET size_percentile = med\.size_percentile/],
  ['the high-yield hint', /SET high_yield_hint =/],
  ['the three-year positions', /FROM fund_style_history h\s+WHERE h\.as_of >= \(SELECT MAX\(as_of\) FROM fund_style_history\)/],
];
const US_INDEX_READ = /sc\.series_id, \(SELECT MAX\(h\.as_of\)::text FROM holdings h WHERE h\.series_id = sc\.series_id\) AS as_of/;
const NEW_READING = new RegExp(`duration_from_filing_years|fgn_c_v|lending_collateral|us_index_equity_pct = x\\.a|${US_INDEX_READ.source}|full_mix|option_reading|intl_size_percentile_3y|FROM fund_intl_style_history|is_cash_collateral|written_calls`);

type Call = { sql: string; params: unknown[] };
function standIn(opts: { failOn?: RegExp; timeoutOn?: RegExp; previousUsIndex?: boolean } = {}) {
  const calls: Call[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (opts.failOn?.test(sql)) throw new Error('made-up failure of a reading');
      if (opts.timeoutOn?.test(sql)) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      if (opts.previousUsIndex && /FROM fund_profile WHERE us_index_equity_pct IS NOT NULL/.test(sql)) return { rows: [{ series_id: 'S_PREV', a: 4, b: 0, t: 1 }], rowCount: 1 };
      return /^\s*SELECT COUNT\(\*\)/.test(sql) ? { rows: [{ funds: '0', matched: '0', weighted: null, half: '0', read: '0', n: '0', held: '0', kept: '0', no_amount: '0', unread: '0', none: '0' }], rowCount: 1 } : { rows: [], rowCount: 0 };
    },
  };
  const logs: string[] = [];
  const ctx = { db, settings: defaultSettings(), log: (m: string) => logs.push(m) } as unknown as JobContext;
  return { calls, logs, ctx };
}
function outsideSteps(calls: Call[]): string[] {
  const out: string[] = []; let depth = 0;
  for (const c of calls) {
    if (/^SAVEPOINT\b/.test(c.sql)) { depth++; continue; }
    if (/^RELEASE SAVEPOINT\b/.test(c.sql)) { depth--; continue; }
    if (/^ROLLBACK TO SAVEPOINT\b/.test(c.sql)) continue;
    if (depth === 0) out.push(c.sql);
  }
  return out;
}

describe('the profile build runs its own steps first, and each new reading after them, all or nothing', () => {
  const OPTION_READ = /SELECT x\.\*, fp\.long_value::float AS long_value FROM \(/;
  const BOND_READ = /UPDATE fund_profile fp SET duration_from_filing_years = x\.duration_from_filing_years/;

  it('a reading that throws (the option reading) does not stop the build, and the profile\'s own steps all ran', async () => {
    const r = standIn({ failOn: OPTION_READ });
    await expect(buildFundProfiles(r.ctx)).resolves.toBe(0);
    const at = (re: RegExp) => r.calls.findIndex((c) => re.test(c.sql));
    const firstNew = r.calls.findIndex((c) => NEW_READING.test(c.sql) && !/FROM fund_profile WHERE us_index_equity_pct IS NOT NULL/.test(c.sql));
    for (const [name, re] of MAIN_STEPS) { expect(at(re), name).toBeGreaterThan(-1); expect(at(re), `${name} before the first new reading`).toBeLessThan(firstNew); }
    expect(r.calls.find((c) => /look_through_pct = 100 \* a\.m_v/.test(c.sql))!.sql).not.toMatch(/foreign_pct_by_currency|fgn_c_v/);
    const fail = at(OPTION_READ);
    expect(r.calls.slice(fail + 1).findIndex((c) => /^ROLLBACK TO SAVEPOINT\b/.test(c.sql))).toBeGreaterThan(-1);
    expect(r.calls.slice(fail + 1).some((c) => /UPDATE fund_profile p SET intl_size_percentile_3y = x\.s/.test(c.sql))).toBe(true);
    expect(r.logs.some((l) => /^WARNING: .*option readings.*rolled back/.test(l))).toBe(true);
  });

  it('every new reading runs inside its own all-or-nothing step, under a statement time limit', async () => {
    const r = standIn();
    await buildFundProfiles(r.ctx);
    let depth = 0; let limited = false;
    for (const c of r.calls) {
      if (/^SAVEPOINT\b/.test(c.sql)) { depth++; limited = false; continue; }
      if (/^RELEASE SAVEPOINT\b|^ROLLBACK TO SAVEPOINT\b/.test(c.sql)) { if (/^RELEASE/.test(c.sql)) depth--; continue; }
      if (/set_config\('statement_timeout'/.test(c.sql)) { if (depth > 0) limited = true; continue; }
      if (NEW_READING.test(c.sql) && !/FROM fund_profile WHERE us_index_equity_pct IS NOT NULL/.test(c.sql)) { expect(depth, c.sql.slice(0, 80)).toBeGreaterThan(0); expect(limited, c.sql.slice(0, 80)).toBe(true); }
    }
    expect(depth).toBe(0);
  });

  it('what the profile\'s own steps send is the same whether a reading throws, times out or succeeds', async () => {
    const ok = standIn(); await buildFundProfiles(ok.ctx);
    const thrown = standIn({ failOn: OPTION_READ }); await buildFundProfiles(thrown.ctx);
    const timedOut = standIn({ timeoutOn: BOND_READ }); await buildFundProfiles(timedOut.ctx);
    const own = outsideSteps(ok.calls);
    expect(outsideSteps(thrown.calls)).toEqual(own);
    expect(outsideSteps(timedOut.calls)).toEqual(own);
    expect(own.filter((s) => NEW_READING.test(s))).toEqual([]);
    expect(timedOut.logs.some((l) => /^WARNING: .*bond readings.*statement timeout.*rolled back/.test(l))).toBe(true);
  });

  it('a reading that fails leaves the last good build\'s readings in place', async () => {
    const r = standIn({ failOn: US_INDEX_READ, previousUsIndex: true });
    await buildFundProfiles(r.ctx);
    const fail = r.calls.findIndex((c) => US_INDEX_READ.test(c.sql));
    const back = r.calls.slice(fail + 1).find((c) => /UPDATE fund_profile p SET us_index_equity_pct = x\.a/.test(c.sql));
    expect(back, 'the kept readings written back after the rollback').toBeTruthy();
    expect(back!.params[0]).toEqual(['S_PREV']);
  });

  it('once the readings have used their time, the rest are not started, and the index-fund rule\'s kept readings are put back', async () => {
    const r = standIn();
    const ran: string[] = []; const kept: string[] = [];
    let t = 0;
    const readings: ProfileReading[] = [
      { name: 'first', run: async () => { ran.push('first'); t += PROFILE_READINGS_BUDGET_MS + 1; } },
      { name: 'second', run: async () => { ran.push('second'); } },
      { name: 'third', run: async () => { ran.push('third'); }, ifNotStored: async () => { kept.push('third'); } },
    ];
    const out = await storeProfileReadings(r.ctx, readings, () => t);
    expect(ran).toEqual(['first']); expect(kept).toEqual(['third']);
    expect(out).toMatchObject({ stored: ['first'], failed: [], skipped: ['second', 'third'] });
    expect(out.notStored.map((n) => n.why)).toEqual(['not started: the new readings had used their 40 minutes', 'not started: the new readings had used their 40 minutes']);
    expect(r.logs.filter((l) => /^WARNING: not started by this profile build: (second|third);/.test(l))).toHaveLength(2);
  });

  it('on a pool (the job\'s database), each step is a transaction of its own on its own connection, rolled back on failure', async () => {
    const sent: string[] = []; let released = 0;
    const client = { query: async (sql: string) => { sent.push(sql); if (/boom/.test(sql)) throw new Error('made-up failure'); return { rows: [], rowCount: 0 }; }, release: () => { released++; } };
    const pool = { connect: async () => client, query: async () => { throw new Error('a step must not use the pool itself'); } } as unknown as Queryable;
    await atomically(pool, async (db) => { await db.query('UPDATE ok'); }, { statementTimeout: '10min' });
    await expect(atomically(pool, async (db) => { await db.query('UPDATE boom'); })).rejects.toThrow('made-up failure');
    expect(sent).toEqual(['BEGIN', "SELECT set_config('statement_timeout', $1, true)", 'UPDATE ok', 'COMMIT', 'BEGIN', 'UPDATE boom', 'ROLLBACK']);
    expect(released).toBe(2);
  });
});
