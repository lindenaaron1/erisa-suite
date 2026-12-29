import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { alertTitle, began, beganOn, behind, classBeyond, date, dateTime, dayWords, duration, feeWords, fundNameOf, fundTitle, money, moneyOn, month, num, parseStamp, pct, plainDates, plural, points, sentence, share, sureWords, today, whole } from '../src/lib/show';

const DENVER = 'America/Denver';

describe('when a fund began, in the table that compares funds', () => {
  const years = (y: number | null) => ({ yearsSinceInception: y });
  it('is the date on file with the years', () => {
    expect(began('1986-06-30', { inception_used: '1986-06-30', inception_at_least: false, input: years(40.25) })).toBe('Jun 30, 1986 (40.3 years)');
    expect(began(null, { inception_used: '2019-03-01', input: years(7.58) })).toBe('Mar 1, 2019 (7.6 years)');
    expect(began('1986-06-30', null)).toBe('Jun 30, 1986');
  });
  it('says "at the latest" and "at least" when the date is only the latest day the fund can have begun', () => {
    // another share class's date: the fund page shows it as the fund's
    expect(began('2016-06-24', { inception_used: '2016-06-24', inception_at_least: true, input: years(10.27) })).toBe('At the latest Jun 24, 2016 (at least 10.3 years)');
    // the class has a later date of its own: the years are counted from the fund's
    expect(began('2018-03-05', { inception_used: '2016-06-24', inception_at_least: true, input: years(10.27) })).toBe('At the latest Jun 24, 2016 (at least 10.3 years)');
    // no date on file: the first month with data
    expect(began(null, { inception_used: '2021-04-01', inception_at_least: true, input: years(5.5) })).toBe('At the latest Apr 1, 2021 (at least 5.5 years)');
  });
  it('marks the day on the fund\'s own page and in the list of all funds the same way', () => {
    expect([beganOn('2016-06-24', true), beganOn('2016-06-24', false), beganOn('2016-06-24', undefined), beganOn(null, true)]).toEqual(['At the latest Jun 24, 2016', 'Jun 24, 2016', 'Jun 24, 2016', '—']);
  });
  it('is a dash when nothing is on file', () => {
    expect(began(null, { inception_used: null, inception_at_least: false, input: years(null) })).toBe('—');
    expect(began(undefined, undefined)).toBe('—');
  });
});

describe('dates', () => {
  it('writes a day without moving it to another time zone', () => {
    expect(dayWords('2026-01-01')).toBe('Jan 1, 2026');
    expect(date('2026-01-01', DENVER)).toBe('Jan 1, 2026');
  });
  it('writes a moment in the zone of this computer', () => {
    expect(date('2026-01-01T03:00:00Z', DENVER)).toBe('Dec 31, 2025');
    expect(dateTime('2026-07-04 18:05:09.123+00', DENVER)).toBe('Jul 4, 2026, 12:05 PM');
    expect(today(DENVER, new Date('2026-03-01T05:00:00Z'))).toBe('2026-02-28');
  });
  it('reads each form of a zone', () => {
    for (const v of ['2026-07-04T18:05:00Z', '2026-07-04 20:05+02', '2026-07-04 14:05:00-0400', '2026-07-04T13:05:00-05:00']) expect(parseStamp(v)?.toISOString()).toBe('2026-07-04T18:05:00.000Z');
    expect(parseStamp('2026-07-04')).toBeNull();
  });
  it('writes a time of the local clock as it is, in every zone', () => {
    expect(parseStamp('2026-07-02T19:00')).toBeNull();
    for (const zone of [DENVER, 'Asia/Tokyo', 'UTC']) expect(dateTime('2026-07-02T19:00', zone)).toBe('Jul 2, 2026, 7:00 PM');
    expect([dateTime('2026-07-02T00:05'), dateTime('2026-07-02 12:30')]).toEqual(['Jul 2, 2026, 12:05 AM', 'Jul 2, 2026, 12:30 PM']);
    expect(date('2026-07-02T19:00', 'Asia/Tokyo')).toBe('Jul 2, 2026');
  });
  it('shows a dash for nothing and leaves other text alone', () => {
    expect([date(null), dateTime(undefined), month('')]).toEqual(['—', '—', '—']);
    expect(date('soon')).toBe('soon');
    expect(month('2026-12-31')).toBe('Dec 2026');
  });
});

describe('figures', () => {
  it('writes shares, counts and points', () => {
    expect(pct(0.0045)).toBe('0.45%');
    expect(pct(0)).toBe('0.00%');
    expect(pct(null)).toBe('—');
    expect(pct(Number.NaN)).toBe('—');
    expect(share(45.2, 1)).toBe('45.2%');
    expect(num(12345)).toBe('12,345');
    expect(whole(12.5)).toBe('13');
    expect([points(15), points(12.5), points(null)]).toEqual(['15', '12.5', '—']);
  });
  it('writes percentage points as they are', () => {
    expect([behind(-0.04), behind(0.02), behind(-0.001), behind(0), behind(-1.236), behind(null)]).toEqual(['-0.04%', '+0.02%', '0.00%', '0.00%', '-1.24%', '—']);
  });
  it('does not make a statement out of a missing value', () => {
    expect([feeWords(0), feeWords(0.0025), feeWords(null)]).toEqual(['None', '0.25%', '—']);
    expect([moneyOn(832_160_000, '2026-09-30'), moneyOn(832_160_000, null), moneyOn(null, '2026-09-30')]).toEqual(['$832.2M on Sep 30, 2026', '$832.2M', '—']);
    expect([sureWords(0.6), sureWords(0.9), sureWords(null)]).toEqual(['read with 60% certainty', '', '']);
  });
  it('shortens money and never writes 1,000.0M', () => {
    expect([money(950), money(832_160_000), money(999_949_000), money(999_960_000), money(15_800_000_000), money(-2_500_000), money(null)]).toEqual(['$950', '$832.2M', '$999.9M', '$1.0B', '$15.8B', '-$2.5M', '—']);
  });
  it('counts in words', () => {
    expect([plural(1, 'fund'), plural(1200, 'fund'), plural(2, 'share class', 'share classes')]).toEqual(['1 fund', '1,200 funds', '2 share classes']);
    expect([duration(40), duration(200), duration(3600), duration(7500), duration(-1), duration(null)]).toEqual(['40 sec', '3 min', '1 hr', '2 hr 5 min', '—', '—']);
  });
});

describe('names', () => {
  it('says only what the fund name does not say', () => {
    expect(classBeyond('Alder Creek Bond Fund', 'Alder Creek Bond Fund Class A')).toBe('Class A');
    expect(classBeyond('Alder Creek Bond Fund', 'Institutional')).toBe('Institutional');
    expect(classBeyond('Alder Creek Bond Fund Investor', 'Investor')).toBe('');
    expect(classBeyond('Alder Creek Bond Fund', null)).toBe('');
  });
  it('stands for a name that is not there yet', () => {
    expect([fundNameOf('Alder Creek', 'ZALIX'), fundNameOf(null, 'ZALIX'), fundNameOf(' ', null)]).toEqual(['Alder Creek', 'Unnamed fund (ZALIX)', 'Unnamed fund']);
    expect(classBeyond(null, 'Class A')).toBe('Class A');
    expect(classBeyond(null, null)).toBe('');
    expect(fundTitle('ZALIX', null)).toContain('ZALIX');
  });
  it('makes a sentence of a reason', () => expect([sentence('it has 20 months of returns'), sentence('Not a fund.'), sentence(' ')]).toEqual(['It has 20 months of returns.', 'Not a fund.', '']));
  it('takes the ticker out of the title of an alert', () => {
    expect(alertTitle({ ticker: 'ZARUX', title: 'ZARUX: trailed its benchmark by 1.2%' })).toBe('Trailed its benchmark by 1.2%');
    expect(alertTitle({ ticker: null, title: 'new filing' })).toBe('New filing');
  });
});

it('writes the dates inside a sentence of the server', () => {
  expect(plainDates('Failed in the quarter ending 2026-09-30: no return for 2025-01.')).toBe('Failed in the quarter ending Sep 30, 2026: no return for Jan 2025.');
  expect(plainDates('Filing 0001234567-26-000012, score 2026-1, id 12026-09-30')).toBe('Filing 0001234567-26-000012, score 2026-1, id 12026-09-30');
  expect(plainDates(null)).toBe('');
  expect(plainDates('2026-09-30 and 2026-10-31, then 2026-11')).toBe('Sep 30, 2026 and Oct 31, 2026, then Nov 2026');
  expect(plainDates('(2025-01)')).toBe('(Jan 2025)');
});
it('uses no pattern that looks behind, which browsers before 2023 cannot read', () => {
  const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(folder, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(folder, e.name)] : []));
  const src = path.resolve(import.meta.dirname, '../src');
  expect(files(src).filter((f) => /\(\?<[!=]/.test(readFileSync(f, 'utf8'))).map((f) => path.relative(src, f))).toEqual([]);
});
