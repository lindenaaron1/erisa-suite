// The file of a backup, without a database: what fits into it, and what is refused before anything is changed.
import { describe, expect, it } from 'vitest';
import { MAX_BYTES, openBackup, packBackup, restoreBackup, type BackupContent } from '../src/backup/backup.js';
import { zipOne } from '../src/backup/zip.js';

const now = new Date('2026-06-30T12:00:00');
const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const fund = (i: number) => ({ class_id: `C${String(i).padStart(9, '0')}`, series_id: `S${String(i).padStart(9, '0')}` });
const at = '2026-06-30 12:00:00+00';
const words = (n: number) => 'We looked at the fund again. '.repeat(Math.ceil(n / 29)).slice(0, n);

const empty: BackupContent = {
  app: 'erisa-suite', format: 1, version: '1.0.0', madeAt: now.toISOString(), plan: { name: 'My plan', notes: null, funds: [] }, lists: [], watchlist: { entries: [], funds: [] }, manualFunds: [],
  notes: { scoreReviews: [], alerts: [], indexes: [], platforms: [], peerGroups: [] }, settings: { values: [], searches: [] },
};
/** Far more than one employer enters: 100 funds, ten years of notes on each, long lists and many funds typed by hand. */
const large: BackupContent = {
  ...empty,
  plan: { name: 'My plan', notes: words(10_000), funds: many(100, (i) => ({ ...fund(i), fund_type: 'active', suite: null, vintage: null, from_date: '2016-01-01', to_date: null, note: words(500), earlier: [{ from_date: '2014-01-01', to_date: '2015-01-01' }] })) },
  lists: many(50, (l) => ({ name: `List ${l}`, purpose: words(200), description: null, monitored: true, created_at: at, updated_at: at, items: many(200, (i) => ({ ...fund(i), ticker: 'ABCDX', fund_type: null, note: null, added_at: at })) })),
  watchlist: {
    entries: many(100, (i) => ({ ...fund(i), opened_at: at, opened_quarter: '2016-03-31', reason_opened: words(300), status: 'watch', closed_at: null, closed_quarter: null, closed_reason: null, notes: many(40, () => ({ created_at: at, quarter_end: '2026-03-31', decision: 'monitor', note: words(1_000), author: null, replacement_class_id: null })) })),
    funds: many(200, (i) => ({ ...fund(i), enabled: true, note: null })),
  },
  manualFunds: many(50, (i) => ({ id: i + 1, series_id: `MS${String(i + 1).padStart(6, '0')}`, class_id: `MC${String(i + 1).padStart(6, '0')}`, input: { name: `Trust ${i}`, monthly_returns: many(240, () => ({ month: '2026-01-01', ret: 0.0123 })) } })),
};

describe('the size of a backup', () => {
  it('a very large plan with ten years of notes takes less than half of what is allowed, and is read again', async () => {
    expect(Buffer.byteLength(JSON.stringify(large, null, 1))).toBeLessThan(MAX_BYTES / 2);
    expect(await openBackup(packBackup(large, now))).toEqual(large);
  });
  it('a small file that unpacks into a very large one is refused before it is read', async () => {
    const file = zipOne('backup.json', Buffer.alloc(MAX_BYTES + 1, ' '), now);
    expect(file.length).toBeLessThan(100_000);
    await expect(openBackup(file)).rejects.toMatchObject({ statusCode: 413, message: 'This backup is too large.' });
  });
  it('a backup that could not be put back is not made', () => {
    expect(() => packBackup({ ...empty, plan: { ...empty.plan, notes: 'x'.repeat(MAX_BYTES) } }, now)).toThrow(/too large to be put back/);
  });
});

describe('the settings of a backup', () => {
  it.each([['screening.activeMinYears', -50], ['screening.activeMinYears', 5000]])('%s = %d, which the page refuses, is refused here too', async (key, value) => {
    const file = packBackup({ ...empty, settings: { ...empty.settings, values: [{ key, value, note: null }] } }, now);
    await expect(restoreBackup(await openBackup(file))).rejects.toThrow('The settings in this backup are not valid. Nothing was changed.');
  });
});
