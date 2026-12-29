// The managers job when a text takes too long to read: that fund goes without, and the next one is read.
import { afterEach, describe, expect, it, vi } from 'vitest';

const slow = vi.hoisted(() => ({ calls: 0, at: 0 }));
vi.mock('../src/jobs/time-limit.js', async (original) => ({
  ...(await original<object>()),
  withinTime: <T>(work: () => T): T => { slow.calls += 1; if (slow.calls === slow.at) throw Object.assign(new Error('Script execution timed out after 20000ms'), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' }); return work(); },
}));
const { managersJob } = await import('../src/ingest/managers.js');
const { partialOf } = await import('../src/jobs/types.js');

const FUNDS = [{ series_id: 'S1', name: 'Alder Fund', manager: 'Pat Rowan' }, { series_id: 'S2', name: 'Birch Fund', manager: 'Kim Hazel' }];
const filler = Array.from({ length: 24 }, (_, i) => `<p>The fund invests mainly in stocks, line ${i} of its summary.</p>`).join('');
const page = FUNDS.map((f) => `<p>${f.name}</p>${filler}<p>Management</p><p>Portfolio Managers</p><p>${f.manager} has managed the Fund since 2015.</p><p>Purchase and Sale of Fund Shares</p><p>You may buy.</p>`).join('');

/** One filing with two funds; the statements that write are kept. `slowAt`: 1 is the document, 2 and 3 are the two funds. */
async function run(slowAt: number) {
  slow.calls = 0; slow.at = slowAt;
  const written: string[] = [];
  const db = { query: async (sql: string, params: unknown[] = []) => {
    if (/^\s*(INSERT|DELETE)/.test(sql)) { written.push(`${/(?:INTO|FROM) (\w+)/.exec(sql)![1]} ${JSON.stringify(params)}`); return { rows: [], rowCount: 1 }; }
    if (/rr_submissions/.test(sql)) return { rows: FUNDS.map((f) => ({ series_id: f.series_id, adsh: '0000000009-26-000001', cik: '9', filed: '2026-01-15' })) };
    if (/series_name AS name/.test(sql)) return { rows: FUNDS };
    return { rows: [] };
  } };
  const log: string[] = [];
  const sec = { getJson: async () => ({ directory: { item: [{ name: 'p.htm', size: '50000' }] } }), getBuffer: async () => Buffer.from(page) };
  const counts = await managersJob.run({ db, sec, log: (l: string) => { log.push(l); } } as never, {});
  return { counts, log: log.join('\n'), written: written.join('\n') };
}
afterEach(() => { slow.at = 0; });

describe('a text that takes too long', () => {
  it('nothing slow: both funds get their manager', async () => {
    expect((await run(0)).counts).toMatchObject({ ok: 2, managers: 2 });
  });
  it('one fund: it is recorded as read without managers, and the other one gets its own', async () => {
    const r = await run(2);
    expect(r.counts).toMatchObject({ ok: 1, no_managers: 1, managers: 1, not_read: 0 });
    expect(r.log).toMatch(/S1: reading its managers from .* took too long/);
    expect(r.written).toContain('Kim Hazel');
    expect(r.written).toMatch(/manager_parses \["S1".*"no_managers"/);
  });
  it('the whole document: it is not asked for again and again', async () => {
    const r = await run(1);
    expect(r.counts).toMatchObject({ no_document: 2, not_read: 0 });
    expect(partialOf(r.counts)).toBeNull();
  });
});
