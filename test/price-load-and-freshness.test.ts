import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { VENDOR_TARGETS_SQL, targetMonthStart, lastCompletedMonthEnd, vendorLoadFailure } from '../src/ingest/vendor-universe.js';
import { usFederalHolidays, isBusinessDay, nthBusinessDay, moneyMarketWindowEnd, localDate } from '../src/engine/business-days.js';
import { moneyMarketMonthFlag } from '../src/plans/screen-job.js';
import { evaluateFreshness, expectedMonth, listBehind, overallOf, type FreshnessFacts, type ListBuilds } from '../src/health/freshness.js';
import { guardPool } from '../src/db/pool.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

describe('the monthly price load takes every ticker that lacks the latest completed month', () => {
  it('targets the month of the last completed month end', () => {
    expect(targetMonthStart(lastCompletedMonthEnd('2026-12-03'))).toBe('2026-11-01');
    expect(targetMonthStart(lastCompletedMonthEnd('2026-12-02'))).toBe('2026-11-01');
    expect(targetMonthStart(lastCompletedMonthEnd('2027-01-01'))).toBe('2026-12-01');
  });
  it('does not skip a ticker for a recent download alone: an ok ticker is taken until its prices reach the month', () => {
    expect(VENDOR_TARGETS_SQL).not.toMatch(/v\.last_loaded IS NULL OR v\.last_loaded < CURRENT_DATE/);
    expect(VENDOR_TARGETS_SQL).toContain("v.status = 'ok' AND COALESCE(v.latest_month, DATE '1900-01-01') < $5::date");
    expect(VENDOR_TARGETS_SQL).toContain("< now() - interval '12 hours'");
    expect(VENDOR_TARGETS_SQL).toContain('v.ticker IS NULL');
    expect(VENDOR_TARGETS_SQL).toContain("NOT IN ('ok', 'none')");
    expect(VENDOR_TARGETS_SQL).toContain("v.status = 'none' AND v.last_loaded < CURRENT_DATE - ($3 || ' days')::interval");
  });
});

describe('a price load fails when no key is set or too many tickers fail', () => {
  const max = defaultSettings().data.vendorMaxErrorPct;
  it('has a 5% limit by default', () => expect(max).toBe(5));
  it('fails without a key, and above the limit, but not at it', () => {
    expect(vendorLoadFailure({ configured: false, tried: 0, errors: 0, maxErrorPct: max, job: 'vendor-universe' })).toMatch(/needs a Tiingo key/);
    expect(vendorLoadFailure({ configured: true, tried: 27_000, errors: 1_350, maxErrorPct: max, job: 'vendor-universe' })).toBeNull();
    expect(vendorLoadFailure({ configured: true, tried: 27_000, errors: 1_351, maxErrorPct: max, job: 'vendor-universe' })).toMatch(/more than the limit of 5%/);
    expect(vendorLoadFailure({ configured: true, tried: 27_000, errors: 27_000, maxErrorPct: max, job: 'vendor-universe' })).toMatch(/check the Tiingo key and plan in Settings/);
    expect(vendorLoadFailure({ configured: true, tried: 0, errors: 0, maxErrorPct: max, job: 'vendor-universe' })).toBeNull();
  });
});

describe('a few tickers that keep failing cannot stop the monthly run', () => {
  const s = defaultSettings().data;
  const fails = (tried: number, errors: number) => vendorLoadFailure({ configured: true, tried, errors, maxErrorPct: s.vendorMaxErrorPct, minErrors: s.vendorMinErrors, job: 'vendor-universe', of: 'the load expects' });
  it('needs at least 50 errors by default, unless every ticker tried failed', () => expect(s.vendorMinErrors).toBe(50));
  it('a later run retries 6 tickers that failed, and they fail again', () => {
    expect(fails(27_613, 6)).toBeNull();
    expect(vendorLoadFailure({ configured: true, tried: 40, errors: 10, maxErrorPct: s.vendorMaxErrorPct, minErrors: s.vendorMinErrors, job: 'vendor-returns' })).toBeNull();
    expect(vendorLoadFailure({ configured: true, tried: 40, errors: 40, maxErrorPct: s.vendorMaxErrorPct, minErrors: s.vendorMinErrors, job: 'vendor-returns' })).toMatch(/40 of 40 tickers/);
  });
  it('still fails a lapsed subscription on a whole-universe load, and says what it counted', () => {
    expect(fails(27_613, 27_000)).toMatch(/27000 of 27613 tickers the load expects \(97\.8%\)/);
    expect(fails(27_613, 1_381)).toMatch(/more than the limit of 5%/);
    expect(fails(27_613, 1_380)).toBeNull();
  });
});

describe('business days and the money market filing window', () => {
  it('knows the federal holidays, observed on a weekday', () => {
    const h26 = usFederalHolidays(2026);
    for (const d of ['2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-10-12', '2026-11-11', '2026-11-26', '2026-12-25']) expect(h26.has(d)).toBe(true);
    expect(h26.has('2026-07-04')).toBe(false);
    expect(usFederalHolidays(2027).has('2027-12-31')).toBe(true);
    expect(isBusinessDay('2026-11-11')).toBe(false);
    expect(isBusinessDay('2026-11-14')).toBe(false);
    expect(isBusinessDay('2026-11-13')).toBe(true);
  });
  it('closes November 2026 on December 14, October on November 16, and December on January 15, 2027', () => {
    expect(nthBusinessDay('2026-12-01', 1)).toBe('2026-12-01');
    expect(moneyMarketWindowEnd('2026-11-01', 10)).toBe('2026-12-14');
    expect(moneyMarketWindowEnd('2026-10-01', 10)).toBe('2026-11-16');
    expect(moneyMarketWindowEnd('2026-12-01', 10)).toBe('2027-01-15');
  });
  it('dates an evening run on its own day, not the next day in UTC', () => {
    const before = process.env.TZ;
    process.env.TZ = 'America/Chicago';
    try {
      expect(localDate(new Date('2026-12-15T01:00:00Z'))).toBe('2026-12-14');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

describe('screening judges a money market fund on its latest filed month, labeled', () => {
  it('labels the result when the month differs, and only then', () => {
    const row = { class_id: 'C1', series_id: 'S1', group_code: 'MONEY_MARKET', scored: true, score: 40, criteria: [], measures: { ret3y: null, ret5y: null }, as_of: '2026-11-01' };
    expect(moneyMarketMonthFlag(row, '2026-12-01')).toBe('Money market fund judged on its latest filed month, November 2026 (Form N-MFP); its December 2026 filing was not yet on file');
    expect(moneyMarketMonthFlag({ ...row, as_of: '2026-12-01' }, '2026-12-01')).toBeNull();
    expect(moneyMarketMonthFlag(undefined, '2026-12-01')).toBeNull();
  });
});

describe('the daily data-freshness check', () => {
  const ok: FreshnessFacts = {
    today: '2026-12-08', scoringMonth: '2026-11-01', prices: { month: '2026-11-01', expected: 27_100, loaded: 26_900, no_data: 150, errors: 5, never_loaded: 45 },
    tbillLatest: '2026-12-01', moneyMarketLatest: '2026-11-01', nportLatest: '2026-09-01', ncenLatest: '2026-06-30', peerRunLatest: '2026-12-03T01:40:00',
  };
  it('expects the last completed month from the 4th, the month before until then', () => {
    expect(expectedMonth('2026-12-02')).toBe('2026-10-01');
    expect(expectedMonth('2026-12-03')).toBe('2026-10-01');
    expect(expectedMonth('2026-12-04')).toBe('2026-11-01');
  });
  it('passes when every source is within its limit', () => {
    const items = evaluateFreshness(ok);
    expect(items.map((i) => i.key)).toEqual(['scores', 'prices', 'tbill', 'moneymarket', 'nport', 'ncen', 'peers']);
    expect(overallOf(items)).toBe('pass');
  });
  it('fails when November is not scored or priced by December 4', () => {
    const items = evaluateFreshness({ ...ok, today: '2026-12-04', scoringMonth: '2026-10-01', prices: { ...ok.prices!, loaded: 1_800 } });
    expect(items.find((i) => i.key === 'scores')!.status).toBe('fail');
    expect(items.find((i) => i.key === 'prices')!.status).toBe('warning');
    expect(overallOf(items)).toBe('fail');
  });
  it('without prices for every fund the scores are judged against the months the funds have reported', () => {
    // December 27: the reports on file reach July, most funds have reported through May, and May is scored
    const reports: FreshnessFacts = { ...ok, today: '2026-12-27', prices: null, pricesForEveryFund: false, nportLatest: '2026-07-01', scoringMonth: '2026-05-01', tbillLatest: '2026-12-24', moneyMarketLatest: '2026-11-01' };
    const scores = (f: FreshnessFacts) => evaluateFreshness(f).find((i) => i.key === 'scores')!;
    expect(scores(reports)).toMatchObject({ status: 'pass', value: 'May 2026' });
    expect(scores(reports).detail).toBe('Scored through May 2026. The returns the funds report to the SEC are on file through July 2026, the newest two months for a part of the funds only; a month\'s reports arrive two to five months after it ends. With Tiingo\'s business plan, prices fill the months after that.');
    expect(overallOf(evaluateFreshness(reports))).toBe('pass');
    expect(scores({ ...reports, scoringMonth: '2026-04-01' }).status).toBe('pass');
    // the scores stand further behind the reports than the reports explain
    const behind = scores({ ...reports, scoringMonth: '2026-03-01' });
    expect(behind.status).toBe('fail');
    expect(behind.detail).toBe('The returns the funds report to the SEC are on file through July 2026, so scores for April 2026 or later were expected; the latest scored month is March 2026. Look at the monthly run on the Jobs page.');
    expect(scores({ ...reports, scoringMonth: null }).detail).toContain('nothing is scored');
    expect(scores({ ...reports, scoringMonth: null, nportLatest: null })).toMatchObject({ status: 'fail', detail: 'No returns the funds report to the SEC are on file; nothing is scored. Look at the monthly run on the Jobs page.' });
    // with prices for every fund the same state fails as before: November was expected
    expect(scores({ ...reports, pricesForEveryFund: true }).status).toBe('fail');
    expect(scores({ ...reports, pricesForEveryFund: undefined }).detail).toContain('Expected November 2026 by the 4th');
  });
  it('fails on a stale Treasury rate or money market month; only warns on N-PORT, N-CEN and peer groups', () => {
    const items = evaluateFreshness({ ...ok, today: '2026-12-20', tbillLatest: '2026-10-30', moneyMarketLatest: '2026-10-01', nportLatest: '2026-05-01', ncenLatest: '2025-06-30', peerRunLatest: '2026-11-01T00:00:00' });
    const st = Object.fromEntries(items.map((i) => [i.key, i.status]));
    expect(st).toMatchObject({ tbill: 'fail', moneymarket: 'fail', nport: 'warning', ncen: 'warning', peers: 'warning' });
  });

  const scored = { finished: '2026-12-03T02:00:00Z', bestFundsFailed: false, popularIndexFailed: false };
  const built = { month: '2026-11-01', finished: '2026-12-03T02:05:00Z' };
  /** built before the last scoring ended */
  const builtBefore = { month: '2026-11-01', finished: '2026-12-03T01:00:00Z' };
  const builds: ListBuilds = { month: '2026-11-01', lastScore: scored, bestFunds: built, popularIndex: built };
  it('a list is behind when it was never built, or was last built for an earlier month than the scores', () => {
    expect(listBehind(builds, built, false)).toBeNull();
    expect(listBehind(builds, null, false)).toBe('it has never been built');
    expect(listBehind(builds, { month: '2026-10-01', finished: '2026-11-03T02:05:00Z' }, false)).toBe('it was last built for October 2026, the scores are for November 2026');
    expect(listBehind(builds, { month: null, finished: '2026-11-03T02:05:00Z' }, false)).toBe('it was last built for no month, the scores are for November 2026');
    // nothing is scored yet: there is nothing to be behind
    expect(listBehind({ ...builds, month: null }, null, false)).toBeNull();
  });
  it('a list is behind when its build after the last scoring failed and none has finished since', () => {
    expect(listBehind(builds, builtBefore, true)).toBe('the build after the scoring of December 3, 2026 failed, and it was last built on December 3, 2026');
    // a build that finished after the scoring makes up for the failed one; a build before it is fine when none failed
    expect(listBehind(builds, built, true)).toBeNull();
    expect(listBehind(builds, builtBefore, false)).toBeNull();
    expect(listBehind({ ...builds, lastScore: null }, builtBefore, true)).toBeNull();
  });
  it('judges both lists, each by its own build, warns for the one that is behind and says how to mend it', () => {
    const items = evaluateFreshness({ ...ok, listBuilds: { ...builds, lastScore: { ...scored, popularIndexFailed: true }, bestFunds: built, popularIndex: builtBefore } });
    expect(items.map((i) => i.key)).toEqual(['scores', 'prices', 'tbill', 'moneymarket', 'nport', 'ncen', 'peers', 'best_funds', 'popular_index']);
    expect(items.find((i) => i.key === 'best_funds')).toEqual({ key: 'best_funds', label: 'Best Funds list', value: 'November 2026, built December 3, 2026', status: 'pass', detail: 'Built from the latest scores' });
    expect(items.find((i) => i.key === 'popular_index')).toMatchObject({ label: 'Popular Index Funds list', status: 'warning', detail: 'Behind the scores: the build after the scoring of December 3, 2026 failed, and it was last built on December 3, 2026. Build it again on the Lists page.' });
    expect(overallOf(items)).toBe('warning');
    const never = evaluateFreshness({ ...ok, listBuilds: { ...builds, bestFunds: null } });
    expect(never.find((i) => i.key === 'best_funds')).toMatchObject({ value: null, status: 'warning', detail: 'Behind the scores: it has never been built. Build it again on the Lists page.' });
  });
  it('shows a build of the fund profiles that could not store every reading, as a warning', () => {
    const items = evaluateFreshness({ ...ok, universePartial: { finished: '2026-12-05 01:00:00+00', message: 'The option readings were not stored.' } });
    expect(items.at(-1)).toEqual({ key: 'profile_readings', label: 'Fund profiles', value: '2026-12-05', status: 'warning', detail: 'The option readings were not stored. The next quarterly run builds them again.' });
    expect(evaluateFreshness({ ...ok, universePartial: null }).some((i) => i.key === 'profile_readings')).toBe(false);
  });
});

describe('a dropped database connection does not end the process', () => {
  it('logs an error on the pool or on a connection instead of crashing', () => {
    const fakePool = new EventEmitter() as unknown as Parameters<typeof guardPool>[0];
    const lines: string[] = [];
    guardPool(fakePool, (l) => lines.push(l));
    expect(() => (fakePool as unknown as EventEmitter).emit('error', new Error('Connection terminated unexpectedly'))).not.toThrow();
    const client = new EventEmitter();
    (fakePool as unknown as EventEmitter).emit('connect', client);
    expect(() => client.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/idle connection was dropped/);
    expect(lines[1]).toMatch(/connection in use was dropped/);
  });
});

