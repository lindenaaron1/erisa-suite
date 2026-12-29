import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { type Settings } from '../src/config/settings.js';
import * as U from '../src/ingest/universe.js';
import { buildFundProfiles, storeProfileReadings, PROFILE_READINGS_BUDGET_MS, type ProfileReading } from '../src/ingest/universe.js';
import * as JobTypes from '../src/jobs/types.js';
import * as Fresh from '../src/health/freshness.js';
import * as BestFunds from '../src/lists/best-funds.js';
import type { JobContext } from '../src/jobs/types.js';

const readingRuleOn = (key: string, s: Settings, run: Record<string, unknown> | null): string | null => (U as unknown as { readingRuleOn: (k: string, s: Settings, r: Record<string, unknown> | null) => string | null }).readingRuleOn(key, s, run);
const withPartial = (c: Record<string, number>, m: string) => (JobTypes as unknown as { withPartial: (c: Record<string, number>, m: string) => Record<string, number> }).withPartial(c, m);
const partialOf = (c: unknown): string | null => (JobTypes as unknown as { partialOf: (c: unknown) => string | null }).partialOf(c);

const KINDS: Array<{ key: string; name: RegExp; own: RegExp; keptRead: RegExp; setting: [section: 'peers' | 'scoring', name: string, value: unknown] }> = [
  { key: 'bond', name: /the bond readings/, own: /UPDATE fund_profile fp SET duration_from_filing_years = x\.duration_from_filing_years/, keptRead: /SELECT series_id, duration_from_filing_years, floating_pct, foreign_pct_by_currency, rate_deriv_count/, setting: ['peers', 'bondDurationFromFiling', true] },
  { key: 'lending', name: /the securities-lending collateral/, own: /UPDATE fund_profile fp SET lending_collateral =/, keptRead: /SELECT series_id, lending_collateral, long_value::float AS kept_long_value FROM fund_profile/, setting: ['peers', 'lendingCollateralLeftOut', true] },
  { key: 'fullMix', name: /the completed look-through/, own: /SELECT series_id, long_value::float AS long_value, direct FROM fund_profile WHERE long_value > 0/, keptRead: /SELECT series_id, full_mix FROM fund_profile/, setting: ['peers', 'lookThroughComplete', true] },
  { key: 'options', name: /the option readings/, own: /SELECT x\.\*, fp\.long_value::float AS long_value FROM \(/, keptRead: /SELECT series_id, option_reading FROM fund_profile/, setting: ['peers', 'optionFundsByHoldings', true] },
  { key: 'intl3y', name: /the international three-year positions/, own: /FROM fund_intl_style_history h JOIN fund_profile p/, keptRead: /SELECT series_id, intl_size_percentile_3y, intl_style_tilt_3y, intl_reports_3y, intl_style_reports_3y FROM fund_profile/, setting: ['peers', 'intlLongerTermPlacement', true] },
];

type Call = { sql: string; params: unknown[] };
function standIn(o: { failOn?: RegExp; settings?: Settings; runSettings?: Record<string, unknown> | null } = {}) {
  const calls: Call[] = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (o.failOn?.test(sql)) throw new Error('made-up failure of a reading');
      if (/SELECT settings FROM peer_runs WHERE id = \(SELECT MAX\(id\) FROM peer_runs WHERE finished_at IS NOT NULL\)/.test(sql)) return o.runSettings ? { rows: [{ settings: o.runSettings }], rowCount: 1 } : { rows: [], rowCount: 0 };
      for (const k of KINDS) if (k.keptRead.test(sql)) return { rows: [{ series_id: 'S_KEPT', kept: k.key }], rowCount: 1 };
      if (/FROM fund_profile WHERE us_index_equity_pct IS NOT NULL/.test(sql)) return { rows: [{ series_id: 'S_KEPT', a: 4, b: 0, t: 0 }], rowCount: 1 };
      if (/AS sb_v FROM fund_profile WHERE series_id = ANY/.test(sql)) return { rows: [{ series_id: 'S_KEPT', long_value: 1000, sb_v: 900 }], rowCount: 1 };
      return /^\s*SELECT COUNT\(\*\)/.test(sql) ? { rows: [{ funds: '0', matched: '0', weighted: null, half: '0', read: '0', n: '0', held: '0', kept: '0', no_amount: '0', unread: '0', none: '0' }], rowCount: 1 } : { rows: [], rowCount: 0 };
    },
  };
  const logs: string[] = [];
  const ctx = { db, settings: o.settings ?? defaultSettings(), log: (m: string) => logs.push(m) } as unknown as JobContext;
  return { calls, logs, ctx };
}
const settingsWith = (section: 'peers' | 'scoring', name: string, value: unknown): Settings => {
  const s = defaultSettings();
  return { ...s, [section]: { ...s[section], [name]: value } } as Settings;
};
const KEPT_WRITE = /FROM jsonb_to_recordset\(\$1::jsonb\)/;

describe('which rule reads each new reading (the usual settings, or the stored settings of the peer run in effect)', () => {
  it('every setting off: no rule reads any reading', () => {
    for (const k of [...KINDS.map((x) => x.key), 'usIndex']) expect(readingRuleOn(k, defaultSettings(), null), k).toBeNull();
  });
  it('each reading names the setting that is on', () => {
    for (const k of KINDS) expect(readingRuleOn(k.key, settingsWith(k.setting[0], k.setting[1], k.setting[2]), null), k.key).toBe(`${k.setting[0]}.${k.setting[1]}`);
    expect(readingRuleOn('usIndex', settingsWith('peers', 'usByIndexFunds', true), null)).toBe('peers.usByIndexFunds');
    expect(readingRuleOn('bond', settingsWith('peers', 'securitizedByCurrency', true), null)).toBe('peers.securitizedByCurrency');
    expect(readingRuleOn('bond', settingsWith('peers', 'bondDurationLines', 'anchored'), null)).toBe('peers.bondDurationLines');
    expect(readingRuleOn('fullMix', settingsWith('peers', 'alternativesBoundary', true), null)).toBe('peers.alternativesBoundary');
    expect(readingRuleOn('intl3y', settingsWith('scoring', 'internationalStyleScored', true), null)).toBe('scoring.internationalStyleScored');
  });
  it('a rule on only in the peer run in effect (the composition criterion reads the run in effect\'s rules) counts as on', () => {
    expect(readingRuleOn('lending', defaultSettings(), { lendingCollateralLeftOut: true })).toBe('peers.lendingCollateralLeftOut (the peer run in effect)');
    expect(readingRuleOn('intl3y', defaultSettings(), { intlLongerTermPlacement: true })).toBe('peers.intlLongerTermPlacement (the peer run in effect)');
    expect(readingRuleOn('lending', defaultSettings(), { lendingCollateralLeftOut: false })).toBeNull();
  });
});

describe('a reading that fails, for each kind, with its switch off and on', () => {
  for (const k of KINDS) {
    it(`${k.key}, switch off: a WARNING, nothing kept from the build before is read or written, and the run is not partial`, async () => {
      const r = standIn({ failOn: k.own });
      let report: { partial: string | null } | null = null;
      await buildFundProfiles(r.ctx, { report: (x: { partial: string | null }) => { report = x; } } as never);
      expect(report, 'the build reports its readings').not.toBeNull();
      expect(report!.partial).toBeNull();
      expect(r.calls.some((c) => k.keptRead.test(c.sql))).toBe(false);
      expect(r.calls.some((c) => KEPT_WRITE.test(c.sql))).toBe(false);
      expect(r.logs.some((l) => new RegExp(`^WARNING: not stored by this profile build: .*${k.name.source}`).test(l))).toBe(true);
    });
    it(`${k.key}, switch on: the last good readings are read before the profile is emptied and written back after the rollback, and the run is partial, naming them`, async () => {
      const r = standIn({ failOn: k.own, settings: settingsWith(k.setting[0], k.setting[1], k.setting[2]) });
      let report: { partial: string | null } | null = null;
      await buildFundProfiles(r.ctx, { report: (x: { partial: string | null }) => { report = x; } } as never);
      const read = r.calls.findIndex((c) => k.keptRead.test(c.sql));
      const emptied = r.calls.findIndex((c) => /^DELETE FROM fund_profile$/.test(c.sql));
      const fail = r.calls.findIndex((c) => k.own.test(c.sql));
      expect(read).toBeGreaterThan(-1); expect(read).toBeLessThan(emptied);
      const back = r.calls.slice(fail + 1).find((c) => KEPT_WRITE.test(c.sql));
      expect(back, 'the kept readings written back').toBeTruthy();
      expect(JSON.parse(back!.params[0] as string)).toEqual([{ series_id: 'S_KEPT', kept: k.key }]);
      expect(report!.partial).toMatch(k.name);
      expect(report!.partial).toContain(`${k.setting[0]}.${k.setting[1]}`);
      expect(report!.partial).toContain('1 fund keeps its reading from the build before');
    });
  }
  it('usIndex (the index-fund rule, which always kept its readings): switch off, not partial; switch on, partial', async () => {
    const READ = /sc\.series_id, \(SELECT MAX\(h\.as_of\)::text FROM holdings h WHERE h\.series_id = sc\.series_id\) AS as_of/;
    let off: { partial: string | null } | null = null; let on: { partial: string | null } | null = null;
    await buildFundProfiles(standIn({ failOn: READ }).ctx, { report: (x: { partial: string | null }) => { off = x; } } as never);
    await buildFundProfiles(standIn({ failOn: READ, settings: settingsWith('peers', 'usByIndexFunds', true) }).ctx, { report: (x: { partial: string | null }) => { on = x; } } as never);
    expect(off!.partial).toBeNull();
    expect(on!.partial).toMatch(/the U\.S\. companies by the broad U\.S\. index funds/);
  });
  it('a rule on only in the peer run in effect makes the run partial too (the composition criterion reads that run\'s rules)', async () => {
    const r = standIn({ failOn: KINDS[1]!.own, runSettings: { lendingCollateralLeftOut: true } });
    let report: { partial: string | null } | null = null;
    await buildFundProfiles(r.ctx, { report: (x: { partial: string | null }) => { report = x; } } as never);
    expect(report!.partial).toContain('peers.lendingCollateralLeftOut (the peer run in effect)');
  });
  it('the plain message a person reads', async () => {
    const r = standIn({ failOn: KINDS[1]!.own, settings: settingsWith('peers', 'lendingCollateralLeftOut', true) });
    let report: { partial: string | null } | null = null;
    await buildFundProfiles(r.ctx, { report: (x: { partial: string | null }) => { report = x; } } as never);
    expect(report!.partial).toBe('The profile build did not store the securities-lending collateral (made-up failure of a reading), which a rule that is switched on reads (peers.lendingCollateralLeftOut): 1 fund keeps its reading from the build before, and the placement and the scores use it. The rest of the run went on. Its log says what went wrong. When that is solved, run the universe job again, then run the scores, the screening and the replacement searches again.');
  });
});

describe('the universe job ends "partial" with that message, and a person sees it', () => {
  it('a job\'s counts can carry a partial message that the run record takes, without changing the counts', () => {
    const c = withPartial({ fund_profiles: 3 }, 'a message');
    expect(partialOf(c)).toBe('a message');
    expect(JSON.stringify(c)).toBe('{"fund_profiles":3}');
    expect(partialOf({ fund_profiles: 3 })).toBeNull();
  });
  it('the universe job, through its real start (profiles only), returns its counts marked partial', async () => {
    const r = standIn({ failOn: KINDS[1]!.own, settings: settingsWith('peers', 'lendingCollateralLeftOut', true) });
    const out = await U.universeJob.run(r.ctx, { tickers: 'false', extend: 'false', peers: 'false' });
    expect(partialOf(out)).toMatch(/^The profile build did not store the securities-lending collateral/);
    const off = await U.universeJob.run(standIn({ failOn: KINDS[1]!.own }).ctx, { tickers: 'false', extend: 'false', peers: 'false' });
    expect(partialOf(off)).toBeNull();
  });
  it('the freshness check shows it, only when the last universe run was partial', () => {
    const base = { today: '2026-12-02', scoringMonth: null, prices: null, tbillLatest: null, moneyMarketLatest: null, nportLatest: null, ncenLatest: null, peerRunLatest: null };
    const ev = Fresh.evaluateFreshness as unknown as (f: Record<string, unknown>) => Array<{ key: string; status: string; value: string | null; detail: string; notify?: boolean }>;
    expect(ev(base).some((i) => i.key === 'profile_readings')).toBe(false);
    expect(ev({ ...base, universePartial: null }).some((i) => i.key === 'profile_readings')).toBe(false);
    const item = ev({ ...base, universePartial: { finished: '2026-12-02T08:10:00Z', message: 'The profile build did not store X.' } }).find((i) => i.key === 'profile_readings')!;
    expect(item).toMatchObject({ status: 'warning', value: '2026-12-02' });
    expect(item.detail).toMatch(/^The profile build did not store X\. The next quarterly run builds them again\.$/);
  });
});

describe('each statement\'s limit is the smaller of 10 minutes and the time the readings have left', () => {
  it('a reading started at minute 39 may send a statement for one minute at most, and none after the 40 minutes are up', async () => {
    const r = standIn();
    let t = 0;
    const seen: string[] = [];
    const readings: ProfileReading[] = [
      { name: 'first', run: async () => { t = 39 * 60_000; } },
      { name: 'second', run: async (c) => { await c.db.query('SELECT 1 AS a'); seen.push('a'); t += 2 * 60_000; await c.db.query('SELECT 2 AS b'); seen.push('b'); } },
    ];
    const out = await storeProfileReadings(r.ctx, readings, () => t);
    expect(seen).toEqual(['a']);
    expect(out.failed).toEqual(['second']);
    const limits = r.calls.filter((c) => /set_config\('statement_timeout'/.test(c.sql)).map((c) => String(c.params[0]));
    const a = r.calls.findIndex((c) => c.sql === 'SELECT 1 AS a');
    const before = r.calls.slice(0, a).reverse().find((c) => /set_config\('statement_timeout'/.test(c.sql))!;
    expect(before.params[0]).toBe('60000ms');
    expect(limits.every((l) => /^\d+ms$|^10min$/.test(l))).toBe(true);
    expect(r.calls.some((c) => c.sql === 'SELECT 2 AS b')).toBe(false);
    expect(r.logs.some((l) => /^WARNING: not stored by this profile build: second \(the new readings had used their 40 minutes\)/.test(l))).toBe(true);
    expect(PROFILE_READINGS_BUDGET_MS).toBe(40 * 60_000);
  });
});

describe('a pick added in a group whose only earlier row was a removal row of a group no longer on the list', () => {
  it('says the group was not on the list, not that it was empty', () => {
    const addedReason = (BestFunds as unknown as { addedReason: (b: { class_id: string | null; on_list?: boolean } | null, h: boolean) => string }).addedReason;
    expect(addedReason({ class_id: null, on_list: false }, true)).toBe('The group was not on the list at the previous rebuild.');
    expect(addedReason({ class_id: null, on_list: true }, true)).toBe('The group was empty on the previous rebuild.');
    expect(addedReason({ class_id: null }, true)).toBe('The group was empty on the previous rebuild.');
  });
  it('the rebuild marks the previous rebuild\'s rows as latestBestFunds does (its own groups first, as many as it had)', () => {
    const onList = (BestFunds as unknown as { onListIds: (rows: Array<{ id: number | string }>, groups: number | null | undefined) => Set<number> }).onListIds;
    expect([...onList([{ id: 30 }, { id: 12 }, { id: 11 }], 2)].sort()).toEqual([11, 12]);
    expect([...onList([{ id: 3 }, { id: 4 }], null)].sort()).toEqual([3, 4]);
  });
});
