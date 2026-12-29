import { describe, it, expect } from 'vitest';
import { extractManagerTable, extractManagersFromWindow, managerWindow, mergeSamePerson, parseSeriesManagers, plainName, tenureFromManagers } from '../src/ingest/managers.js';
import { scoreGroup, type ScoreInput } from '../src/engine/score.js';
import { plainSettings as defaultSettings } from './helpers/settings.js';

const facts = (text: string, filed = 2026) => Object.fromEntries(extractManagersFromWindow(text, filed).map((f) => [f.name, f.startYear]));

describe('the manager window: the fund\'s own "Management" section, never the contents page', () => {
  const summary = ['Alpha Growth Fund', 'Fees and Expenses', 'Management fees', '0.50%', 'Management', 'Investment Adviser. Alpha Advisers LLC is the Fund\'s investment adviser.', 'Portfolio Managers. Jane Q. Doe has managed the Fund since March 2015.', 'Purchase and Sale of Fund Shares', 'You may purchase shares on any business day.'];
  it('takes the lines between the management heading and "Purchase and Sale of Fund Shares"', () => {
    const w = managerWindow(summary.join('\n'));
    expect(w).toMatchObject({ found: true, anchor: 'item6' });
    expect(w.text.split('\n')[0]).toBe('Management');
    expect(w.text).toContain('Jane Q. Doe has managed the Fund since March 2015.');
    expect(w.text).not.toContain('Management fees');
    expect(w.text).not.toContain('You may purchase');
  });
  it('skips a contents page, where only page numbers stand under the headings', () => {
    const toc = ['Alpha Growth Fund', 'Investment Adviser', '4', 'Portfolio Managers', '4', 'Purchase and Sale of Fund Shares', '4', 'Tax Information', '5'];
    expect(managerWindow(toc.join('\n')).found).toBe(false);
    const w = managerWindow([...toc, ...summary].join('\n'));
    expect(w.found).toBe(true);
    expect(w.text).toContain('Jane Q. Doe');
  });
  it('falls back to a "Portfolio Managers" heading, and says so when there is nothing', () => {
    expect(managerWindow('Portfolio Managers\nJane Q. Doe, Partner, has managed the Fund since 2019.\nMore text').anchor).toBe('heading');
    expect(managerWindow('Nothing about who runs the fund here.')).toMatchObject({ found: false, anchor: 'none' });
  });
});

describe('reading the managers and when each began', () => {
  it('reads "Name, Title, has been a member of the team that manages the fund since 2022"', () => {
    expect(facts('Portfolio Managers\nQuentin Elmhurst , Portfolio Manager, has been a member of the team that manages the fund since 2022.\nNorman Nettleton , Senior Vice President, CIO of Disciplined Equity and Head of Global Analytics, has been a member of the team that manages the fund since 2025.')).toEqual({ 'Quentin Elmhurst': 2022, 'Norman Nettleton': 2025 });
  });
  it('pairs names and years in a "respectively" sentence, by surname', () => {
    const text = 'Portfolio Managers. Gilbert Foxton, Elena Kendrick and Howard Stanwick (the "Portfolio Managers") are primarily responsible for the day-to-day management of the Fund. Each Portfolio Manager supervises a portfolio management team. Mr. Foxton, Mr. Kendrick and Mr. Stanwick have been Portfolio Managers of the Fund since 2025, 2011 and 2025, respectively.';
    expect(facts(text)).toEqual({ 'Gilbert Foxton': 2025, 'Elena Kendrick': 2011, 'Howard Stanwick': 2025 });
  });
  it('never hands the first year of a several-year sentence to everyone named', () => {
    const text = 'Portfolio Managers. Ann Lee, Bo Chan, Cy Diaz and Di Evans are the Fund\'s portfolio managers. Ms. Lee, Mr. Chan, Mr. Diaz and Ms. Evans have been Portfolio Managers of the Fund since 2025, 2011 and 2024, respectively.';
    const got = facts(text);
    expect(Object.values(got).every((y) => y === null)).toBe(true);
    expect(Object.keys(got).length).toBeGreaterThanOrEqual(3);
  });
  it('takes the earliest year when one manager has two ("since its inception in 2009 (co-managed since June 2025)")', () => {
    const text = 'Portfolio Managers\nGloria C. Bexley, CFA, Principal of Vanguard. He has managed the Fund since its inception in 2009 (co-managed since June 2025).\nEdith Northcote, CFA, Portfolio Manager at Vanguard. He has co-managed the Fund since June 2025.';
    expect(facts(text)).toEqual({ 'Gloria C. Bexley': 2009, 'Edith Northcote': 2025 });
  });
  it('does not read the year someone joined the firm as fund tenure', () => {
    expect(facts('Portfolio Managers\nPat Quinn, Managing Director, is the Fund\'s portfolio manager. He joined the Adviser in 1998.')).toEqual({ 'Pat Quinn': null });
  });
  it('reads a table: a "since" column, a "years with the fund" column, a name with its title on one line', () => {
    expect(Object.fromEntries(extractManagerTable('Portfolio Manager\nManaged Fund Since\nFloyd Jessop\nChair of Investment Advisory Committee\n2020\n1998\nNed Hadley\nVice President\nSince Inception in\nMarch 2017', 2026).map((f) => [f.name, f.startYear]))).toEqual({ 'Floyd Jessop': 2020, 'Ned Hadley': 2017 });
    expect(Object.fromEntries(extractManagerTable('Donald D. O\'Neal\nPartner\n32 years\nIris Orwin\nPartner\nLess than 1 year', 2026).map((f) => [f.name, f.startYear]))).toEqual({ 'Donald D. O\'Neal': 1994, 'Iris Orwin': 2026 });
    expect(Object.fromEntries(extractManagerTable('Dario Calder, Investment Officer and Portfolio Manager\nSince 2016\nBasil Jellicoe, CFA, Investment Officer and Portfolio Manager*\nSince 2009', 2026).map((f) => [f.name, f.startYear]))).toEqual({ 'Dario Calder': 2016, 'Basil Jellicoe': 2009 });
  });
  it('does not take headings or company names for people', () => {
    const got = extractManagerTable('Principal Risks\n5\nManagement and Organization\n7\nPricing of Fund Shares\n8\nWellington Management Company\nSub-Adviser\n2015', 2026);
    expect(got).toEqual([]);
    expect(Object.keys(facts('Portfolio Manager Years of Service with the Fund Primary Title and Company\nLeon Corwin\nSince Inception in\nJune 2023\nManaging Director'))).toEqual(['Leon Corwin']);
  });
  it('keeps one row per person: credentials dropped, a name cut short at an initial merged into the full one', () => {
    expect(plainName('Edith Northcote, CFA')).toBe('Edith Northcote');
    expect(plainName('Muriel A. Amberson, Ph.D.')).toBe('Muriel A. Amberson');
    const merged = mergeSamePerson([
      { name: 'Ivor R. Oakley, CFA', startYear: 2023, startMonth: null, title: null, confidence: 0.85, evidence: 'a' },
      { name: 'Ivor R. Oakley', startYear: null, startMonth: null, title: null, confidence: 0.5, evidence: 'b' },
      { name: 'Muriel A.', startYear: 2023, startMonth: null, title: null, confidence: 0.85, evidence: 'c' },
      { name: 'Muriel A. Amberson', startYear: null, startMonth: null, title: null, confidence: 0.5, evidence: 'd' },
    ]);
    expect(merged.map((m) => [m.name, m.startYear])).toEqual([['Muriel A. Amberson', 2023], ['Ivor R. Oakley', 2023]]);
  });
});

describe('one fund out of a prospectus that covers several', () => {
  const doc = ['Alpha Growth Fund', 'Management', 'Portfolio Managers. Jane Q. Doe has managed the Fund since March 2015 and is a Senior Vice President of the Adviser.', 'Purchase and Sale of Fund Shares', 'x', ...Array(20).fill('filler line about the fund'),
    'Beta Income Fund', 'Management', 'Portfolio Managers. Marta Ravensdale has managed the Fund since 2024 and is a Vice President of the Adviser.', 'Purchase and Sale of Fund Shares', 'y', ...Array(20).fill('filler line about the fund')].join('\n');
  const names = [{ series_id: 'S1', name: 'Alpha Growth Fund' }, { series_id: 'S2', name: 'Beta Income Fund' }, { series_id: 'S3', name: 'Gamma Value Fund' }];
  it('reads each fund from its own section', () => {
    expect(parseSeriesManagers(doc, 'S1', names, 2026).facts.map((f) => [f.name, f.startYear])).toEqual([['Jane Q. Doe', 2015]]);
    expect(parseSeriesManagers(doc, 'S2', names, 2026).facts.map((f) => [f.name, f.startYear])).toEqual([['Marta Ravensdale', 2024]]);
    expect(parseSeriesManagers(doc, 'S1', names, 2026)).toMatchObject({ status: 'ok', anchor: 'item6' });
  });
  it('takes nothing for a fund whose section is not found, rather than the other funds\' managers', () => {
    expect(parseSeriesManagers(doc, 'S3', names, 2026)).toMatchObject({ status: 'no_section', facts: [] });
  });
  it('matches a fund name written with registered-mark signs', () => {
    const d = ['State Street® SPDR® Portfolio S&P 500® ETF', 'Portfolio Management', 'Portfolio Managers', 'The professionals primarily responsible for the day-to-day management of the Fund are Gwen Pemberton and Ada Scoville, who have managed the Fund since 2018.', 'Purchase and Sale of Fund Shares', ...Array(20).fill('filler line')].join('\n');
    const r = parseSeriesManagers(d, 'S9', [{ series_id: 'S9', name: 'State Street(R) SPDR(R) Portfolio S&P 500(R) ETF' }, { series_id: 'S8', name: 'Another Fund Entirely' }], 2026);
    expect(r.status).toBe('ok');
  });
});

describe('tenure for the score: settled only on clear evidence', () => {
  const row = (start_year: number | null, confidence = 0.9, start_month: number | null = null) => ({ start_year, start_month, confidence });
  it('is the longest-serving dated manager', () => {
    expect(tenureFromManagers([row(2012), row(2019), row(2025)], '2026-10-01', 2)).toEqual({ years: 14.33, unclear: false });
  });
  it('passes on one long-serving manager even when others have no date', () => {
    expect(tenureFromManagers([row(2021), row(null, 0.4), row(null, 0.4)], '2026-10-01', 2)).toMatchObject({ unclear: false });
    expect(tenureFromManagers([row(2021), row(null, 0.4)], '2026-10-01', 2).years).toBeGreaterThan(5);
  });
  it('counts a short tenure only when no manager is left without a date', () => {
    expect(tenureFromManagers([row(2025, 0.85, 9)], '2026-10-01', 2)).toEqual({ years: 1.08, unclear: false });
    expect(tenureFromManagers([row(2025), row(null, 0.4)], '2026-10-01', 2)).toEqual({ years: null, unclear: true });
    expect(tenureFromManagers([row(2025), row(2010, 0.4)], '2026-10-01', 2)).toEqual({ years: null, unclear: true });
  });
  it('is unknown with no rows, unclear with names and no dates', () => {
    expect(tenureFromManagers([], '2026-10-01', 2)).toEqual({ years: null, unclear: false });
    expect(tenureFromManagers([row(null, 0.4)], '2026-10-01', 2)).toEqual({ years: null, unclear: true });
  });
});

describe('the score: tenure counts again, the unclear are flagged, the bar is two funds in five', () => {
  const s = defaultSettings().scoring;
  const series = (n: number, r: number) => Array.from({ length: n }, () => r);
  const input = (id: string, o: Partial<ScoreInput> = {}): ScoreInput => ({ classId: id, seriesId: `S${id}`, groupCode: 'G', isRegistered: true, historyMonths: 80, returns: series(60, 0.008), benchmark: series(60, 0.007), riskFree: series(60, 0.003), netExpenseRatio: 0.005, netAssets: 500e6, managerTenureYears: 10, outsideAssetClassPct: 2, styleConsistent: true, ...o });
  it('scores tenure in a group where two funds in five or more have a clear answer, and not below that', () => {
    expect(s.tenureMinCoveragePct).toBe(40);
    const known = (n: number, of: number) => scoreGroup(Array.from({ length: of }, (_, i) => input(`k${i}`, { managerTenureYears: i < n ? 0.5 : null })), s)[0]!.criteria.find((x) => x.key === 'tenure')!;
    expect(known(4, 10).points).toBe(10);
    expect(known(3, 10)).toMatchObject({ points: 0 });
    expect(known(3, 10).note).toMatch(/manager data on file for 3 of 10 funds in the group \(30%\); the criterion costs points only at 40% or more/);
    const r = scoreGroup([input('a', { managerTenureYears: 0.5 }), input('b', { managerTenureYears: 8 }), input('c', { managerTenureYears: null }), input('d', { managerTenureYears: null, managerTenureUnclear: true })], s);
    const c = (id: string) => r.find((x) => x.classId === id)!.criteria.find((x) => x.key === 'tenure')!;
    expect(c('a').points).toBe(10);
    expect(c('b').points).toBe(0);
    expect(c('c')).toMatchObject({ points: 0, pass: null });
    expect(c('c').note).toMatch(/^Manager start date not found in the prospectus/);
    expect(c('d').note).toMatch(/^Unclear in the prospectus: a manager is named without a start date/);
  });
});
