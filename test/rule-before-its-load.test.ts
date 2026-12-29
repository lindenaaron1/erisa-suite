import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { type Settings } from '../src/config/settings.js';
import { buildFundProfiles } from '../src/ingest/universe.js';
import type { JobContext } from '../src/jobs/types.js';

const KINDS: Array<{ key: string; name: string; column: RegExp; setting: string; load: string }> = [
  { key: 'bond', name: 'the bond readings (duration from the filing, floating-rate share, foreign share by currency)', column: /floating_pct > 0\) AS loaded/, setting: 'bondDurationFromFiling', load: 'the coupon types, read with the holdings of the next quarter, or by the job nport with holdings=true force=true' },
  { key: 'lending', name: 'the securities-lending collateral', column: /\(lending_collateral->>'read'\)::boolean\) AS loaded/, setting: 'lendingCollateralLeftOut', load: 'the lending marks, read with the holdings of the next quarter, or by the job nport with holdings=true force=true' },
  { key: 'options', name: 'the option readings', column: /option_reading IS NOT NULL\) AS loaded/, setting: 'optionFundsByHoldings', load: 'the option terms, read with the holdings of the next quarter, or by the job nport with holdings=true force=true' },
  { key: 'intl3y', name: 'the international three-year positions', column: /intl_size_percentile_3y IS NOT NULL\) AS loaded/, setting: 'intlLongerTermPlacement', load: 'the international history, read by the second part of the first load, or by the job intl-style-history with latest=13' },
];

function standIn(o: { settings?: Settings; runSettings?: Record<string, unknown> | null; loaded?: Record<string, number>; failOn?: RegExp } = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (o.failOn?.test(sql)) throw new Error('made-up failure of a reading');
      if (/SELECT settings FROM peer_runs WHERE id = \(SELECT MAX\(id\) FROM peer_runs WHERE finished_at IS NOT NULL\)/.test(sql)) return o.runSettings ? { rows: [{ settings: o.runSettings }], rowCount: 1 } : { rows: [], rowCount: 0 };
      for (const k of KINDS) if (k.column.test(sql)) return { rows: [{ applies: '120', loaded: String(o.loaded?.[k.key] ?? 0) }], rowCount: 1 };
      return /^\s*SELECT COUNT\(\*\)/.test(sql) ? { rows: [{ funds: '0', matched: '0', weighted: null, half: '0', read: '0', n: '0', held: '0', kept: '0', no_amount: '0', unread: '0', none: '0' }], rowCount: 1 } : { rows: [], rowCount: 0 };
    },
  };
  const ctx = { db, settings: o.settings ?? defaultSettings(), log: () => undefined } as unknown as JobContext;
  return { calls, ctx };
}
const peersWith = (p: Record<string, unknown>): Settings => { const s = defaultSettings(); return { ...s, peers: { ...s.peers, ...p } } as Settings; };
const report = async (w: { ctx: JobContext }): Promise<string | null> => { let r: string | null = 'not reported'; await buildFundProfiles(w.ctx, { report: (x) => { r = x.partial; } }); return r; };
const CLOSING = /When the data is there, run the universe job again, then run the scores, the screening and the replacement searches again\.$/;

describe('a rule switched on before its load ends the universe run partial, naming the rule, the setting and the load', () => {
  for (const k of KINDS) {
    it(`${k.key}: stored empty for every fund with peers.${k.setting} on: partial, with the plain message`, async () => {
      const partial = await report(standIn({ settings: peersWith({ [k.setting]: true }) }));
      expect(partial).toContain(`The profile build stored ${k.name} empty for every fund: `);
      expect(partial).toContain('(0 of 120 funds)');
      expect(partial).toContain(`The rule that uses it (peers.${k.setting}) starts to count with this data: ${k.load}`);
      expect(partial).toMatch(CLOSING);
    });
    it(`${k.key}: with some funds read from the load: not partial`, async () => {
      expect(await report(standIn({ settings: peersWith({ [k.setting]: true }), loaded: { [k.key]: 3 } }))).toBeNull();
    });
  }
  it('every setting off: no load is checked, and the run is not partial', async () => {
    const r = standIn();
    expect(await report(r)).toBeNull();
    expect(r.calls.some((c) => /AS loaded FROM fund_profile/.test(c.sql))).toBe(false);
  });
  it('a rule on only in the peer run in effect counts too', async () => {
    expect(await report(standIn({ runSettings: { lendingCollateralLeftOut: true } }))).toContain('(peers.lendingCollateralLeftOut (the peer run in effect))');
  });
  it('the style test alone (scoring.internationalStyleScored) reads the latest report, not the history: no load is checked', async () => {
    const s = defaultSettings();
    const r = standIn({ settings: { ...s, scoring: { ...s.scoring, internationalStyleScored: true } } as Settings });
    expect(await report(r)).toBeNull();
    expect(r.calls.some((c) => /AS loaded FROM fund_profile/.test(c.sql))).toBe(false);
  });
  it('a reading not stored and another stored empty: one message holding both, with one closing', async () => {
    const partial = await report(standIn({ settings: peersWith({ lendingCollateralLeftOut: true, optionFundsByHoldings: true }), failOn: /UPDATE fund_profile fp SET lending_collateral =/ }));
    expect(partial).toMatch(/^The profile build did not store the securities-lending collateral \(made-up failure of a reading\)/);
    expect(partial).toContain('The profile build stored the option readings empty for every fund: ');
    expect(partial!.match(/then run the scores, the screening and the replacement searches again/g)).toHaveLength(1);
  });
});

