import { describe, it, expect } from 'vitest';
import { extractManagersFromWindow, managerWindow, ownSummary, parseSeriesManagers, splitByFund } from '../src/ingest/managers.js';

const filler = (what: string, n = 22) => Array.from({ length: n }, (_, i) => `${what} line ${i + 1} of filler text.`);
const dated = (r: { facts: Array<{ name: string; startYear: number | null; startMonth: number | null }> }) =>
  Object.fromEntries(r.facts.map((f) => [f.name, f.startMonth ? `${f.startYear}-${f.startMonth}` : f.startYear]));

describe('a fund whose name begins another fund\'s name (Fidelity Contrafund and Contrafund K6)', () => {
  const contrafund = ['Fidelity Contrafund', 'Class /Ticker', 'Fidelity Contrafund /FCNTX', 'Fund Summary', 'Fidelity Contrafund', '/Fidelity Contrafund', 'Investment Objective', 'Fidelity Contrafund seeks capital appreciation.', ...filler('contrafund'),
    'Portfolio Manager(s)', 'Ralph Eastlake (Co-Portfolio Manager) has managed the fund since 1990.', 'Agnes Ashby (Co-Portfolio Manager) has managed the fund since 2025.', 'Purchase and Sale of Shares', ...filler('contrafund shares')];
  const k6 = ['Fund /Ticker', 'Fidelity Contrafund K6 /FLCNX', 'Fund Summary', 'Fidelity Contrafund K6', 'Investment Objective', 'Fidelity Contrafund K6 seeks capital appreciation.', ...filler('k6'),
    'Portfolio Manager(s)', 'Ralph Eastlake (Co-Portfolio Manager) has managed the fund since 2017.', 'Agnes Ashby (Co-Portfolio Manager) has managed the fund since 2025.', 'Purchase and Sale of Shares', ...filler('k6 shares')];
  const CF = { series_id: 'S000006037', name: 'Fidelity Contrafund' };
  const K6 = { series_id: 'S000057289', name: 'Fidelity Contrafund K6' };
  const cases: Array<[string, string[], typeof CF[]]> = [
    ['K6 first in the document, Contrafund first in the series list', [...k6, ...contrafund], [CF, K6]],
    ['K6 first in the document, K6 first in the series list', [...k6, ...contrafund], [K6, CF]],
    ['Contrafund first in the document, Contrafund first in the series list', [...contrafund, ...k6], [CF, K6]],
    ['Contrafund first in the document, K6 first in the series list', [...contrafund, ...k6], [K6, CF]],
  ];
  for (const [label, lines, names] of cases) {
    it(`gives each fund its own section and managers: ${label}`, () => {
      const doc = lines.join('\n');
      const sections = splitByFund(doc, names);
      expect(sections.get(CF.series_id)!.join('\n')).not.toContain('K6');
      expect(sections.get(K6.series_id)!.join('\n')).not.toContain('since 1990');
      expect(dated(parseSeriesManagers(doc, CF.series_id, names, 2026))).toEqual({ 'Ralph Eastlake': 1990, 'Agnes Ashby': 2025 });
      expect(dated(parseSeriesManagers(doc, K6.series_id, names, 2026))).toEqual({ 'Ralph Eastlake': 2017, 'Agnes Ashby': 2025 });
    });
  }
  it('does not let Contrafund claim the K6 section when K6 is not one of the filing\'s series', () => {
    const doc = [...k6, ...contrafund].join('\n');
    const sections = splitByFund(doc, [CF, { series_id: 'S9', name: 'Fidelity Series Opportunistic Insights Fund' }]);
    expect(sections.get(CF.series_id)!.join('\n')).not.toContain('since 2017');
    expect(dated(parseSeriesManagers(doc, CF.series_id, [CF, { series_id: 'S9', name: 'Fidelity Series Opportunistic Insights Fund' }], 2026))).toEqual({ 'Ralph Eastlake': 1990, 'Agnes Ashby': 2025 });
  });
  it('still starts a section at the fund\'s name followed by a ticker, a class or a page number', () => {
    const names = [{ series_id: 'S1', name: 'Alpha Growth Fund' }, { series_id: 'S2', name: 'Beta Income Fund' }];
    for (const head of ['Alpha Growth Fund /AGFX', 'Alpha Growth Fund Class K', 'Alpha Growth Fund 12', 'ALPHA GROWTH FUND®']) {
      const sections = splitByFund(['Beta Income Fund', 'beta text', head, 'alpha text'].join('\n'), names);
      expect(sections.get('S1')).toEqual([head, 'alpha text']);
    }
  });
  it('never reads a name that runs on into a share-class code or a roman numeral as the shorter name', () => {
    const names = [{ series_id: 'S1', name: 'Fidelity Freedom 2030 Fund' }, { series_id: 'S2', name: 'Other Fund Trust' }];
    const sections = splitByFund(['Other Fund Trust', 'other text', 'Fidelity Freedom 2030 Fund K6', 'k6 text', 'Fidelity Freedom 2030 Fund', 'freedom text'].join('\n'), names);
    expect(sections.get('S1')).toEqual(['Fidelity Freedom 2030 Fund', 'freedom text']);
  });
});

describe('PIMCO Total Return Fund among Total Return Fund II, IV and V, in PIMCO\'s layout', () => {
  const summary = (name: string, managers: string) => [`${name}`, 'Investment Objective', 'The Fund seeks maximum total return, consistent with preservation of capital and prudent investment management.', ...filler(name, 12),
    'August 1, 2026 | Prospectus 47', `${name}`, 'Investment Adviser/Portfolio Managers', managers, 'Other Important Information Regarding Fund Shares',
    'For important information about purchase and sale of Fund shares, tax information, and payments to broker-dealers and other financial intermediaries, please turn to the "Summary of Other Important Information Regarding Fund Shares" section on page 67 of this prospectus.', '48 Prospectus | PIMCO Funds'];
  const doc = [
    'Table of Contents', 'PIMCO Total Return Fund', '43', 'PIMCO Total Return Fund II', '48', 'PIMCO Total Return Fund IV', '52', 'PIMCO Total Return Fund V', '56', 'Summary of Other Important Information Regarding Fund Shares', '67',
    ...summary('PIMCO Total Return Fund', 'PIMCO serves as the investment adviser for the Fund. The Fund\'s portfolio is jointly and primarily managed by Basil J. Ibbotson, Jasper Dunwoody, Lydia Sutcliffe and Jonas Kingsley. Mr. Ibbotson is Group Chief Investment Officer, Ms. Sutcliffe is CIO Portfolio Implementation, Mr. Kingsley is CIO Core Strategies. Messrs. Ibbotson, Dunwoody and Kingsley and Ms. Sutcliffe are Managing Directors of PIMCO. Mr. Kingsley has managed the Fund since December 2019 and Ms. Sutcliffe and Mr. Ibbotson have managed the Fund since October 2022. Mr. Dunwoody has managed the Fund since November 2025.'),
    ...summary('PIMCO Total Return Fund II', 'PIMCO serves as the investment adviser for the Fund. The Fund\'s portfolio is jointly and primarily managed by Jasper Dunwoody, Jonas Kingsley and Lydia Sutcliffe. Mr. Kingsley is CIO Core Strategies and Ms. Sutcliffe is CIO Portfolio Implementation. Messrs. Dunwoody and Kingsley and Ms. Sutcliffe are Managing Directors of PIMCO. Mr. Kingsley has managed the Fund since December 2019. Mr. Dunwoody has managed the Fund since October 2022. Ms. Sutcliffe has managed the Fund since November 2025.'),
    ...summary('PIMCO Total Return Fund IV', 'PIMCO serves as the investment adviser for the Fund. The Fund\'s portfolio is jointly and primarily managed by Basil J. Ibbotson and Jasper Dunwoody. Mr. Ibbotson has managed the Fund since October 2022 and Mr. Dunwoody has managed the Fund since November 2025.'),
    ...summary('PIMCO Total Return Fund V', 'PIMCO serves as the investment adviser for the Fund. The Fund\'s portfolio is jointly and primarily managed by Jonas Kingsley, Lydia Sutcliffe, Felix Dalby and Jasper Dunwoody. Messrs. Kingsley and Dunwoody and Ms. Sutcliffe are Managing Directors of PIMCO and Mr. Dalby is an Executive Vice President of PIMCO. Messrs. Kingsley and Dalby and Ms. Sutcliffe have managed the Fund since its inception. Mr. Dunwoody has managed the Fund since November 2025.'),
    ...summary('PIMCO Other Trust Bond Fund', 'PIMCO serves as the investment adviser for the Fund. The Fund\'s portfolio is jointly and primarily managed by Mabel Carstairs and Grover Burnley. Ms. Carstairs has managed the Fund since June 2023. Mr. Burnley has managed the Fund since August 2022.'),
    'Summary of Other Important Information Regarding Fund Shares', 'Purchase and Sale of Fund Shares', ...filler('shared section'),
  ].join('\n');
  const names = [{ series_id: 'S000009707', name: 'PIMCO Total Return Fund' }, { series_id: 'S000009709', name: 'PIMCO Total Return Fund II' }, { series_id: 'S000032049', name: 'PIMCO Total Return Fund IV' }, { series_id: 'S000079898', name: 'PIMCO Total Return Fund V' }];
  it('reads PTTRX\'s own managers, each with his or her own date', () => {
    const r = parseSeriesManagers(doc, 'S000009707', names, 2026);
    expect(r).toMatchObject({ status: 'ok', anchor: 'item6' });
    expect(dated(r)).toEqual({ 'Jonas Kingsley': '2019-12', 'Basil J. Ibbotson': '2022-10', 'Lydia Sutcliffe': '2022-10', 'Jasper Dunwoody': '2025-11' });
  });
  it('gives II and IV their own sections, whatever order the series are listed in', () => {
    for (const order of [names, [...names].reverse()]) {
      expect(dated(parseSeriesManagers(doc, 'S000009709', order, 2026))).toEqual({ 'Jonas Kingsley': '2019-12', 'Jasper Dunwoody': '2022-10', 'Lydia Sutcliffe': '2025-11' });
      expect(dated(parseSeriesManagers(doc, 'S000032049', order, 2026))).toEqual({ 'Basil J. Ibbotson': '2022-10', 'Jasper Dunwoody': '2025-11' });
      expect(splitByFund(doc, order).get('S000009707')!.join('\n')).not.toMatch(/Fund (II|IV|V)\b/);
    }
  });
  it('reads Fund V from its own summary, not the next trust\'s fund its section runs on into', () => {
    const r = parseSeriesManagers(doc, 'S000079898', names, 2026);
    expect(r.facts.map((f) => [f.name, f.startYear, f.startMonth, !!f.sinceInception])).toEqual(expect.arrayContaining([['Jasper Dunwoody', 2025, 11, false], ['Jonas Kingsley', null, null, true], ['Felix Dalby', null, null, true], ['Lydia Sutcliffe', null, null, true]]));
    expect(r.facts.map((f) => f.name)).not.toContain('Mabel Carstairs');
    expect(ownSummary(splitByFund(doc, names).get('S000079898')!, 'S000079898', names)!.join('\n')).not.toContain('Bettina');
  });
  it('ends the window at "Other Important Information Regarding Fund Shares", never at the shared "Summary of ..." heading', () => {
    const w = managerWindow(['Summary of Other Important Information Regarding Fund Shares', '67', 'Investment Adviser/Portfolio Managers', 'PIMCO serves as the investment adviser for the Fund. Mr. Kingsley has managed the Fund since December 2019.', 'Other Important Information Regarding Fund Shares', 'For important information about purchase and sale of Fund shares, see page 67.'].join('\n'));
    expect(w).toMatchObject({ found: true, anchor: 'item6' });
    expect(w.text.split('\n')[0]).toBe('Investment Adviser/Portfolio Managers');
    expect(w.text).not.toContain('For important information');
  });
});

describe('date wordings', () => {
  const read = (t: string) => Object.fromEntries(extractManagersFromWindow(t, 2026).map((f) => [f.name, f.startMonth ? `${f.startYear}-${f.startMonth}` : f.startYear]));
  it('pairs "since 2025, 2013 and 2025, respectively" with the managers in order (iShares, with the spaced quotes of flattened HTML)', () => {
    expect(read('Management\nInvestment Adviser. BlackRock Fund Advisors.\nPortfolio Managers. Gilbert Foxton, Elena Kendrick and Howard Stanwick (the " Portfolio Managers " ) are primarily responsible for the day-to-day management of the Fund. Each Portfolio Manager supervises a portfolio management team. Mr. Foxton, Mr. Kendrick and Mr. Stanwick have been Portfolio Managers of the Fund since 2025, 2013 and 2025, respectively.'))
      .toEqual({ 'Gilbert Foxton': 2025, 'Elena Kendrick': 2013, 'Howard Stanwick': 2025 });
  });
  it('reads "Mr. Kingsley has managed the Fund since December 2019" after the managers are named', () => {
    expect(read('Investment Adviser/Portfolio Managers\nPIMCO serves as the investment adviser for the Fund. The Fund\'s portfolio is jointly and primarily managed by Jonas Kingsley. Mr. Kingsley is CIO Core Strategies and a Managing Director of PIMCO. Mr. Kingsley has managed the Fund since December 2019.'))
      .toEqual({ 'Jonas Kingsley': '2019-12' });
  });
  it('dates each "<Title> <Surname> has/have managed the Fund since <Month> <Year>" clause of one sentence by itself', () => {
    expect(read('Investment Adviser/Portfolio Managers\nThe Fund\'s portfolio is jointly and primarily managed by Hilda Penhallow, Basil J. Ibbotson and Jonas Kingsley. Mr. Penhallow has managed the Fund since January 2015, Mr. Ibbotson has managed the Fund since September 2014 and Mr. Kingsley has managed the Fund since December 2019.'))
      .toEqual({ 'Hilda Penhallow': '2015-1', 'Basil J. Ibbotson': '2014-9', 'Jonas Kingsley': '2019-12' });
    expect(read('Investment Adviser/Portfolio Managers\nThe Fund\'s portfolio is jointly and primarily managed by Jasper Dunwoody and Basil He. Mr. Dunwoody is a Managing Director of PIMCO. Mr. He is an Executive Vice President of PIMCO. Messrs. Dunwoody and He have managed the Fund since June 2025.'))
      .toEqual({ 'Jasper Dunwoody': '2025-6', 'Basil He': '2025-6' });
  });
  it('does not date someone from a clause about another person ("Mr. Lee joined PIMCO in 2010 and Ms. Park has managed the Fund since 2015")', () => {
    const got = read('Portfolio Managers\nThe Fund\'s portfolio is jointly and primarily managed by Alan Lee and Mina Park. Mr. Lee joined PIMCO in 2010 and Ms. Park has managed the Fund since 2015, and Mr. Lee has managed the Fund since March 2021.');
    expect(got).toEqual({ 'Alan Lee': '2021-3', 'Mina Park': 2015 });
  });
  it('leaves a list of years to the "respectively" reader: four people and three years date nobody', () => {
    const got = read('Portfolio Managers. Ann Lee, Bo Chan, Cy Diaz and Di Evans are the Fund\'s portfolio managers. Ms. Lee, Mr. Chan, Mr. Diaz and Ms. Evans have been Portfolio Managers of the Fund since 2025, 2011 and 2024, respectively.');
    expect(Object.values(got).every((y) => y === null)).toBe(true);
  });
});

describe('a fund heading broken over two lines (iShares)', () => {
  const fund = (l1: string, l2: string, ticker: string, year: number) => [l1, l2, `Ticker: ${ticker} Stock Exchange: NYSE Arca`, 'Investment Objective', `The ${l1} ${l2} seeks to track the investment results of an index.`, ...filler(ticker, 20),
    'Management', 'Investment Adviser. BlackRock Fund Advisors.', `Portfolio Managers. Gilbert Foxton, Elena Kendrick and Howard Stanwick (the " Portfolio Managers " ) are primarily responsible for the day-to-day management of the Fund. Each Portfolio Manager supervises a portfolio management team. Mr. Foxton, Mr. Kendrick and Mr. Stanwick have been Portfolio Managers of the Fund since 2025, ${year} and 2025, respectively.`, 'Purchase and Sale of Fund Shares', ...filler(`${ticker} shares`, 5)];
  const names = [{ series_id: 'S000042353', name: 'iShares 0-5 Year High Yield Corporate Bond ETF' }, { series_id: 'S000035915', name: 'iShares GNMA Bond ETF' }, { series_id: 'S000042354', name: 'iShares 0-5 Year Investment Grade Corporate Bond ETF' }];
  const doc = ['Prospectus', 'iShares Trust', 'iShares 0-5 Year High Yield Corporate Bond ETF | SHYG | NYSE Arca', 'iShares GNMA Bond ETF | GNMA | Nasdaq', 'Table of Contents', 'iShares 0-5 Year High Yield Corporate Bond ETF', 'S - 1', 'iShares GNMA Bond ETF', 'S - 61', 'Management of the Funds', '20',
    ...fund('iSHARES 0-5 YEAR HIGH YIELD', 'CORPORATE BOND ETF', 'SHYG', 2013), ...fund('iSHARES 0-5 YEAR INVESTMENT', 'GRADE CORPORATE BOND ETF', 'SLQD', 2014), ...fund('iSHARES GNMA', 'BOND ETF', 'GNMA', 2012)].join('\n');
  it('reads SHYG from its own summary, and GNMA does not take it', () => {
    expect(dated(parseSeriesManagers(doc, 'S000042353', names, 2026))).toEqual({ 'Gilbert Foxton': 2025, 'Elena Kendrick': 2013, 'Howard Stanwick': 2025 });
    expect(dated(parseSeriesManagers(doc, 'S000042354', names, 2026))).toEqual({ 'Gilbert Foxton': 2025, 'Elena Kendrick': 2014, 'Howard Stanwick': 2025 });
    expect(dated(parseSeriesManagers(doc, 'S000035915', names, 2026))).toEqual({ 'Gilbert Foxton': 2025, 'Elena Kendrick': 2012, 'Howard Stanwick': 2025 });
  });
  it('joins short lines only when together they are exactly a fund\'s name', () => {
    const sections = splitByFund(['iShares GNMA Bond ETF', 'gnma text', 'iSHARES 0-5 YEAR HIGH YIELD', 'BONDS ARE RISKY', 'more gnma text'].join('\n'), names);
    expect(sections.has('S000042353')).toBe(false);
  });
});
