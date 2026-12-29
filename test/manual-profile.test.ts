import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/db/pool.js';
import { manualProfileFigures, restoreManualProfiles } from '../src/manual/manual-profile.js';

function fakeDb(manual: Array<{ series_id: string; fact_sheet_date: string | null; holdings_mix: unknown }>) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: /FROM manual_funds/.test(sql) ? manual : [], rowCount: 0 };
    },
  } as unknown as Queryable;
  return { db, calls };
}

describe('the profile row of a fund entered by hand', () => {
  it('reads the mix as the save always did: other and foreign filled in, emerging 0 when not typed', () => {
    expect(manualProfileFigures({ equity_pct: 60, bond_pct: 35, cash_pct: 5, us_pct: 80 })).toEqual({ equity: 60, bond: 35, cash: 5, other: 0, us: 80, foreign: 20, emerging: 0 });
    expect(manualProfileFigures({ equity_pct: 90, foreign_pct: 30, emerging_pct: 4 })).toEqual({ equity: 90, bond: 0, cash: 0, other: 10, us: 70, foreign: 30, emerging: 4 });
    expect(manualProfileFigures({ equity_pct: 100 })).toMatchObject({ us: null, foreign: null });
  });

  it('writes no row for a mix without equity, bond or cash, or no mix at all', () => {
    expect(manualProfileFigures(null)).toBeNull();
    expect(manualProfileFigures({ us_pct: 100 })).toBeNull();
    expect(manualProfileFigures({ equity_pct: null, bond_pct: undefined })).toBeNull();
  });

  it('the build writes every hand-entered fund\'s row again, replacing any row it had, and counts the rows written', async () => {
    const { db, calls } = fakeDb([
      { series_id: 'MS000001', fact_sheet_date: '2026-09-30', holdings_mix: { equity_pct: 55, bond_pct: 40, cash_pct: 5 } },
      { series_id: 'MS000002', fact_sheet_date: null, holdings_mix: null },
    ]);
    expect(await restoreManualProfiles(db)).toBe(1);
    expect(calls[0].sql).toMatch(/FROM manual_funds WHERE archived_at IS NULL/);
    const deletes = calls.filter((c) => /^DELETE FROM fund_profile WHERE series_id = \$1/.test(c.sql)).map((c) => c.params[0]);
    expect(deletes).toEqual(['MS000001', 'MS000002']);
    const inserts = calls.filter((c) => /INSERT INTO fund_profile/.test(c.sql));
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params).toEqual(['MS000001', '2026-09-30', 55, 40, 5, 0, null, null, 0]);
  });

});
