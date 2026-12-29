import { describe, it, expect } from 'vitest';
import { INCEPTION_CONFIDENCE, extractManagerTable, extractManagersFromWindow, managerWindow, parseSeriesManagers, resolveSinceInception, tenureFromManagers, type ManagerFact } from '../src/ingest/managers.js';

const all = (text: string, filed = 2026) => extractManagersFromWindow(text, filed);
const years = (text: string, filed = 2026) => Object.fromEntries(all(text, filed).map((f) => [f.name, f.startYear]));
const starts = (text: string, filed = 2026) => Object.fromEntries(all(text, filed).map((f) => [f.name, f.sinceInception ? 'inception' : f.startYear]));

describe('"since inception (2023)" - the year in brackets after "inception"', () => {
  it('reads the year, across the line breaks of a wrapped table cell', () => {
    expect(years('Portfolio\nManagers\nPercy Denholm, CFA, CAIA\nPortfolio Manager of\nBrandywine Global and portfolio manager of the Fund since inception (2023).\nLeon Kettering\nPortfolio Manager of Brandywine Global\nand portfolio manager of the Fund since 2025.')).toEqual({ 'Percy Denholm': 2023, 'Leon Kettering': 2025 });
  });
  it('reads "since inception (October 2025)" with its month', () => {
    const got = all('Portfolio Managers\nBettina Langdon\nPortfolio Manager of\nFTIML and portfolio manager of the Fund since inception (October 2025).');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ name: 'Bettina Langdon', startYear: 2025, startMonth: 10 });
    expect(got[0]!.sinceInception).toBeUndefined();
  });
  it('reads the bracketed year when it has fallen to the next line', () => {
    expect(years('Portfolio Managers\nOpal Cresswell, CFA\nSenior Vice President of Advisers and portfolio manager of the Fund since inception\n(2023).')).toEqual({ 'Opal Cresswell': 2023 });
  });
  it('reads a name with its title straight after it and no comma ("Dora Gresham Portfolio Manager of ...")', () => {
    expect(years('Portfolio Managers\nDora Gresham Portfolio Manager of FT Institutional and portfolio manager of the Fund since 2019.\nBoris Sherwood, CFA Senior Vice President of Advisory Services and portfolio manager of the Fund since inception (2016).')).toEqual({ 'Dora Gresham': 2019, 'Boris Sherwood': 2016 });
  });
});

describe('a cell with two "since" years - the fund\'s, never the firm\'s', () => {
  const blackrock = 'Name\nSub-Adviser\nPositions Over Past Five Years\nIvor Marlowe, CFA\nBlackRock Investment Management, LLC\nPortfolio Manager of the portfolio since 2021;\nPortfolio Manager with BlackRock Investment\nManagement, LLC since 2015; Managing Director;\nMember of the BlackRock Portfolio Management\nGroup (PMG) Asset Allocation Team\nLucas Garrow\nBlackRock Investment Management, LLC\nPortfolio Manager of the portfolio since 2021;\nPortfolio Manager with BlackRock Investment\nManagement, LLC since 1999; Managing Director;';
  it('takes "Portfolio Manager of the portfolio since 2021", not "with BlackRock ... since 2015" or "since 1999"', () => {
    expect(years(blackrock)).toEqual({ 'Ivor Marlowe': 2021, 'Lucas Garrow': 2021 });
  });
  it('reads the table row on its own the same way', () => {
    expect(Object.fromEntries(extractManagerTable(blackrock, 2026).map((f) => [f.name, f.startYear]))).toEqual({ 'Ivor Marlowe': 2021, 'Lucas Garrow': 2021 });
  });
  it('does not take the year the person joined the firm ("Joined Milliman ... in 2013")', () => {
    expect(years('Name\nSub-Adviser\nPositions Over Past Five Years\nHugo Osgood, CFA\nMilliman Financial Risk Management LLC\nPortfolio Manager of the portfolio since 2018;\nJoined Milliman Financial Risk Management in\n2013; Director ETF Research 2017-2019;')).toEqual({ 'Hugo Osgood': 2018 });
  });
  it('takes the earlier of two years the cell ties to the fund, where the line breaks off at "since"', () => {
    expect(years('Name\nSub-Adviser\nPositions Over Past Five Years\nCelia Kestrel, CFA\nWellington Management Company LLP\nLead Portfolio Manager of the portfolio since\n2022; Portfolio Manager of the portfolio since\n2017; Senior Managing Director and Equity\nPortfolio Manager of Wellington Management\nCompany LLP; joined the firm in 2011')).toEqual({ 'Celia Kestrel': 2017 });
  });
  it('gives no year when the only year is the firm\'s', () => {
    expect(years('Name\nSub-Adviser\nPositions Over Past Five Years\nJane Doe\nAlpha Advisers LLC\nPortfolio Manager with Alpha Advisers LLC since 2015; Managing Director')).toEqual({ 'Jane Doe': null });
  });
  it('gives no year when two years stand side by side and neither is tied to the fund (the earliest is not assumed)', () => {
    expect(years('Portfolio Managers\nJane Doe, Managing Director since 2012, Portfolio Manager since 2015.')).toEqual({ 'Jane Doe': null });
  });
  it('takes the fund year when the firm year comes first in the sentence', () => {
    expect(years('Portfolio Managers\nJane Doe, Portfolio Manager, has been with Alpha Advisers since 1997 and has managed the Fund since 2016.')).toEqual({ 'Jane Doe': 2016 });
  });
  it('does not make a manager of a former employer ("employed by MacKay Shields since 2015")', () => {
    expect(years('Name\nSub-Adviser\nPositions Over Past Five Years\nKira Lockwood\nGoldman Sachs Asset Management, L.P.\nPortfolio Manager of the portfolio since 2022;\nManaging Director and Co-Chief Investment\nOfficer of the Multi-Asset Solutions Group;\nemployed with Goldman Sachs Asset Management,\nL.P. since 2021; prior to 2021, employed by\nMacKay Shields since 2015\nNolan Wu\nGoldman Sachs Asset Management, L.P.\nPortfolio Manager of the portfolio since 2022;\nManaging Director of the Multi-Asset Solutions\nGroup; employed with Goldman Sachs Asset\nManagement, L.P. since 2014')).toEqual({ 'Kira Lockwood': 2022, 'Nolan Wu': 2022 });
  });
});

describe('date cells and wordings the reader did not know', () => {
  it('a footnote mark after the date ("October 2020*")', () => {
    const got = all('Portfolio Managers:\nName:\nJoined Fund Management Team In:\nTitle:\nIrene Brown Radcliffe\nOctober 2020*\nSenior Director and Chief Investment Officer, Mellon\nBettina Fairley, CFA\nOctober 2020*\nSenior Vice President and Senior Portfolio Manager, Mellon');
    expect(got.map((f) => [f.name, f.startYear, f.startMonth])).toEqual(expect.arrayContaining([['Irene Brown Radcliffe', 2020, 10], ['Bettina Fairley', 2020, 10]]));
    expect(years('Portfolio Managers\nPortfolio Manager\nCompany Title\nExperience with Fund\nBruno J. Milburn\nco-Portfolio Manager\nSince January 2004*')).toEqual({ 'Bruno J. Milburn': 2004 });
  });
  it('the cell "Managed the fund since 2024"', () => {
    expect(years('Portfolio management\nThe following individual is primarily responsible for the day-to-day management of the fund\'s portfolio.\nBettina Islay\nPortfolio Manager\nManaged the fund since 2024')).toEqual({ 'Bettina Islay': 2024 });
  });
  it('a row of names over a row of cells - each name takes its own cell, in order', () => {
    expect(years('Portfolio management\nThe following individuals are jointly and primarily responsible for the day-to-day management of the fund\'s portfolio.\nBettina Ivers, CFA\nMilena E. Redfern, CFA\nKermit W. Selwyn, CFA\nPortfolio Manager\nManaged the fund since 2023\nSenior Portfolio Manager and Head of Asset Allocation\nManaged the fund since 2018\nChief Investment Officer, Senior Portfolio Manager\nManaged the fund since 2013')).toEqual({ 'Bettina Ivers': 2023, 'Milena E. Redfern': 2018, 'Kermit W. Selwyn': 2013 });
  });
  it('with fewer date cells than names, the last name does not take the first cell', () => {
    const got = years('Portfolio management\nBettina Ivers, CFA\nMilena E. Redfern, CFA\nKermit W. Selwyn, CFA\nPortfolio Manager\nManaged the fund since 2023\nSenior Portfolio Manager and Head of Asset Allocation\nManaged the fund since 2018');
    expect(got['Kermit W. Selwyn']).toBeNull();
    expect(got['Milena E. Redfern'] ?? null).toBeNull();
  });
  it('a title cell wrapped over five lines, with "Since 2020" on the sixth', () => {
    expect(years('Portfolio Managers\nPortfolio Manager\nTitle\nLength of Service\nGreta N. Abbotsford\nPartner Capital\nWorld Investors, a\ndivision of Capital\nResearch\nSince 2020\nLeon R. Birchall\nPartner Capital\nWorld Investors, a\ndivision of Capital\nResearch\nSince 2018')).toEqual({ 'Greta N. Abbotsford': 2020, 'Leon R. Birchall': 2018 });
  });
  it('a bare year that far down the row is not taken (it may be anything)', () => {
    expect(years('Portfolio Managers\nGreta N. Abbotsford\nPartner Capital\nWorld Investors, a\ndivision of Capital\nResearch\n2020')).toEqual({ 'Greta N. Abbotsford': null });
  });
  it('"Since 2025 (Fund Inception)"', () => {
    expect(years('Portfolio Manager and Primary Title with\nSub-Adviser\nExperience\nwith Fund\nBettina R. Fenwick, CFA, Portfolio Manager\nSince 2025 (Fund Inception)\nJasper Quillan, Co-Portfolio Manager\nSince 2025 (Fund Inception)')).toEqual({ 'Bettina R. Fenwick': 2025, 'Jasper Quillan': 2025 });
  });
  it('a comma after the month ("since October, 2024")', () => {
    const got = all('Management\nThe Fund is advised by ProFund Advisors. Ivor Linwood, Senior Portfolio Manager, and Olive Ellery , Portfolio Manager, have jointly and primarily managed the Fund since October, 2024.');
    expect(got.map((f) => [f.name, f.startYear, f.startMonth])).toEqual(expect.arrayContaining([['Ivor Linwood', 2024, 10], ['Olive Ellery', 2024, 10]]));
  });
});

describe('the name the "since" belongs to', () => {
  it('finds the person behind heading words and a firm\'s name ("Investment Advisor / American Century Investment Management, Inc.")', () => {
    const got = starts('Portfolio Management\nInvestment Advisor\nAmerican Century Investment Management, Inc.\nPortfolio Managers\nRhoda Barrow, M.D., CFA, Portfolio Manager and Senior Investment Analyst, has been a member of the team that manages the fund since 2021.\nKarin Trevane, Vice President and Senior Portfolio Manager, has been a member of the team that manages the fund since its inception.');
    expect(got).toEqual({ 'Rhoda Barrow': 2021, 'Karin Trevane': 'inception' });
  });
  it('does not take a heading, a firm or a title for a person', () => {
    const names = (t: string) => all(t).map((f) => f.name);
    expect(names('Portfolio Management\nInvestment Advisor\nAmerican Century Investment Management, Inc.\nPortfolio Managers\nRhoda Barrow, M.D., CFA, Portfolio Manager and Senior Investment Analyst, has been a member of the team that manages the fund since 2021.')).toEqual(['Rhoda Barrow']);
    expect(names('Portfolio Managers\nIngrid S. Jarrold\nDeputy\nCIO and Portfolio Manager of Western Asset and portfolio manager of the Fund since inception (2023).')).toEqual(['Ingrid S. Jarrold']);
    expect(names('Investment Adviser/Portfolio Managers\nThe Fund\'s portfolio is managed by Cyrus Pickering. Dr. Pickering is an Executive Vice President of PIMCO and has managed the Fund since December 2019.')).toEqual(['Cyrus Pickering']);
  });
  it('does not cut a name short behind heading words, or begin it with the credentials of the person before', () => {
    expect(years('Investment Manager\nFranklin Advisers, Inc. (Advisers or investment manager)\nPortfolio Managers\nCora\nD. Merriton, CFA\nPresident and Director of Advisers and portfolio manager of the Fund since inception\n(2023).')).toEqual({ 'Cora D. Merriton': 2023 });
    expect(Object.keys(years('Portfolio management\nDesmond Ingham, CFA\nBettina Ivers, CFA\nSenior Portfolio Manager\nManaged the fund since 2025\nPortfolio Manager\nManaged the fund since 2025')).sort()).toEqual(['Bettina Ivers', 'Desmond Ingham']);
  });
  it('reads "Name (Title) has managed the fund since" under a "Portfolio Manager(s)" heading', () => {
    expect(years('Portfolio Manager(s)\nRalph Eastlake (Co-Portfolio Manager) has managed the fund since 1990.\nAgnes Ashby (Co-Portfolio Manager) has managed the fund since 2025.')).toEqual({ 'Ralph Eastlake': 1990, 'Agnes Ashby': 2025 });
  });
  it('keeps a name that begins with an initial ("M. Joyce Ashdown")', () => {
    expect(years('Investment Advisor\nPRIMECAP Management Company (PRIMECAP)\nPortfolio Managers\nFrank P. Farnham, Chairman of PRIMECAP. He has co-managed the Fund since 1993.\nM. Joyce Ashdown, Vice Chairman of PRIMECAP. He has co-managed the Fund since 2007.')).toEqual({ 'Frank P. Farnham': 1993, 'Joyce Ashdown': 2007 });
  });
  it('dates each manager from the sentence that names him or her ("Mr. Goodwin ... since 2015. Mr. Dunmore ... since 2023.")', () => {
    expect(years('Investment Adviser/Portfolio Managers\nPIMCO serves as the investment adviser for the Fund. The Fund\'s portfolio is jointly and primarily managed by Bettina Goodwin and Harris Dunmore. Mr. Goodwin is a Managing Director of PIMCO, and he has managed the Fund since August 2015. Mr. Dunmore is an Executive Vice President of PIMCO, and he has managed the Fund since April 2023.')).toEqual({ 'Bettina Goodwin': 2015, 'Harris Dunmore': 2023 });
    const got = years('Portfolio Managers. Flora Hartwell, Colin Sandbury, Lionel Prescott and Odette Tennant (the "Portfolio Managers") are primarily responsible for the day-to-day management of the Fund. Ms. Hartwell has been a Portfolio Manager of the Fund since 2022. Mr. Sandbury, Mr. Prescott and Mr. Tennant have been Portfolio Managers of the Fund since 2025.');
    expect(got).toMatchObject({ 'Flora Hartwell': 2022, 'Lionel Prescott': 2025, 'Odette Tennant': 2025 });
  });
  it('still means everyone when the sentence names nobody ("Each portfolio manager has ...")', () => {
    expect(years('Portfolio Managers. Norman Lathrop and Adele Halloway are the fund\'s primary portfolio managers. Each portfolio manager has been a primary portfolio manager of the fund since its inception in August 2021.')).toEqual({ 'Norman Lathrop': 2021, 'Adele Halloway': 2021 });
  });
});

describe('"since inception" with no year - flagged, never given a year by the reader', () => {
  const flagged = (text: string) => all(text).filter((f) => f.sinceInception).map((f) => f.name).sort();
  it('flags both managers of "... have been Portfolio Managers of the Fund since the Fund\'s inception."', () => {
    const got = all('FUND MANAGEMENT\nInvestment Adviser: Global X Management Company LLC.\nPortfolio Managers: The professionals primarily responsible for the day-to-day management of the Fund are Pierce Thornbury and Petra Tillery, CFA ("Portfolio Managers"). Mr. Thornbury and Ms. Tillery have been Portfolio Managers of the Fund since the Fund\'s inception.');
    expect(got.map((f) => [f.name, f.startYear, f.sinceInception]).sort()).toEqual([['Petra Tillery', null, true], ['Pierce Thornbury', null, true]]);
    expect(got.every((f) => f.confidence < 0.7)).toBe(true);
  });
  it('flags "Messrs. Marsh and Orr have been Portfolio Managers of the Fund since its inception."', () => {
    expect(flagged('FUND MANAGEMENT\nInvestment Adviser: Global X Management Company LLC.\nPortfolio Managers: The professionals primarily responsible for the day-to-day management of each Fund are Kelly Marsh, CFA and Nigel Orr, CFA ("Portfolio Managers"). Messrs. Marsh and Orr have been Portfolio Managers of the Fund since its inception.')).toEqual(['Kelly Marsh', 'Nigel Orr']);
  });
  it('flags each "Name, Title, has been a member of the team that manages the fund since its inception." (a line of more than 130 characters too)', () => {
    expect(flagged('Portfolio Managers\nClara Norcross, Chief Investment Officer of Avantis Investors, has been a member of the team that manages the fund since its inception.\nJerome Everard, Senior Portfolio Manager, has been a member of the team that manages the fund since its inception.')).toEqual(['Clara Norcross', 'Jerome Everard']);
  });
  it('flags the table cell "Since Inception"', () => {
    const got = all('Portfolio Managers. The following members of Rafferty\'s investment team are jointly and primarily responsible for the day-to-day management of the Fund:\nPortfolio Manager\nYears of Service with the Fund\nPrimary Title\nLeon Corwin\nSince Inception\nPortfolio Manager\nOscar Ng\nSince Inception\nPortfolio Manager');
    expect(got.map((f) => [f.name, f.startYear, f.sinceInception]).sort()).toEqual([['Leon Corwin', null, true], ['Oscar Ng', null, true]]);
  });
  it('flags "have jointly and primarily managed the Fund since inception."', () => {
    expect(flagged('Management\nThe Fund is advised by ProShare Advisors. Abner Hollis, Senior Portfolio Manager, and Dexter Benning, Portfolio Manager, have jointly and primarily managed the Fund since inception.')).toEqual(['Abner Hollis', 'Dexter Benning']);
  });
  it('flags only the manager the sentence names; the other keeps the year his own sentence gives', () => {
    expect(starts('FUND MANAGEMENT\nInvestment Adviser: Global X Management Company LLC.\nPortfolio Managers: The professionals primarily responsible for the day-to-day management of the Fund are Kelly Marsh, CFA and Pierce Thornbury ("Portfolio Managers"). Mr. Thornbury has been a Portfolio Manager of the Fund since the Fund\'s inception. Mr. Marsh has been a Portfolio Manager of the Fund since April 1, 2026.')).toEqual({ 'Pierce Thornbury': 'inception', 'Kelly Marsh': 2026 });
  });
  it('does not flag a manager whose year the prospectus states ("since its inception in August 2021", "Since Inception in / March 2017")', () => {
    expect(flagged('Portfolio Managers. Norman Lathrop and Adele Halloway are the fund\'s primary portfolio managers. Each portfolio manager has been a primary portfolio manager of the fund since its inception in August 2021.')).toEqual([]);
    expect(extractManagerTable('Ned Hadley\nVice President\nSince Inception in\nMarch 2017', 2026).map((f) => [f.name, f.startYear, f.sinceInception])).toEqual([['Ned Hadley', 2017, undefined]]);
  });
});

describe('the traps - a year that is not when the person began managing this fund', () => {
  it('"has served on teams ... since joining the advisor in 2018": no year, no flag', () => {
    const got = all('Portfolio Managers\nAlma Rothwell, Senior Vice President and Co-Chief Investment Officer, Global Fixed Income, has served on teams managing fixed-income investments since joining the advisor in 2018.\nEsther Glendon, Vice President and Senior Portfolio Manager, has served on teams managing fixed-income investments since joining the advisor in 2019.');
    expect(got.map((f) => [f.name, f.startYear, f.sinceInception ?? false]).sort()).toEqual([['Alma Rothwell', null, false], ['Esther Glendon', null, false]]);
  });
  it('"He joined the Adviser in 1997": no year, no flag', () => {
    const got = all('Portfolio Managers\nThe professionals primarily responsible for the day-to-day management of the Fund are Gwen Pemberton, Ned Harrowgate and Anselmo Whitcombe.\nGwen Pemberton, CAIA, is a Managing Director of the Adviser and Co-Head of the Systematic Equity Team in the Americas. He joined the Adviser in 1997.\nNed Harrowgate, CFA, is a Vice President of the Adviser and a Senior Portfolio Manager in the Systematic Equity Team. He joined the Adviser in 2005.');
    expect(got.length).toBeGreaterThanOrEqual(3);
    expect(got.every((f) => f.startYear === null && !f.sinceInception)).toBe(true);
  });
  it('"with the firm since its inception" is the firm\'s inception: no flag', () => {
    const got = all('Portfolio Managers\nJane Doe, Chief Investment Officer, is the Fund\'s portfolio manager. She has been with the firm since its inception.');
    expect(got.map((f) => [f.name, f.startYear, f.sinceInception ?? false])).toEqual([['Jane Doe', null, false]]);
  });
  it('a past job ("at Dimensional Fund Advisors (DFA) from 2005 to 2019") gives no year and no manager', () => {
    expect(all('Portfolio Managers\nJerome Everard\nMr. Everard, Senior Portfolio Manager, joined Avantis Investors in 2019. Prior to joining Avantis Investors, he served in investment management roles at Dimensional Fund Advisors (DFA) from 2005 to 2019, including as a senior portfolio manager and vice president in 2019 and as a portfolio manager from 2014 to 2018.').filter((f) => f.startYear !== null)).toEqual([]);
  });
  it('titles at the firm ("Vice President of T. Rowe Price since 2002", "Senior Portfolio Manager since October 2013") give no year', () => {
    expect(all('Portfolio Managers\nBettina R. Fenwick, CFA\nVice President of T. Rowe Price Group, Inc. since 2002, Vice President of T. Rowe Price since 2002, and Co-Portfolio Manager in T. Rowe Price\'s capital appreciation strategy since 2006. He began his investment career in 1998.').filter((f) => f.startYear !== null)).toEqual([]);
    expect(all('Portfolio Managers\nAbner Hollis, ProShare Advisors: Senior Portfolio Manager since October 2013 and Portfolio Manager from November 2009 through September 2013.').filter((f) => f.startYear !== null)).toEqual([]);
  });
  it('of "joined the Advisor in 2011, a portfolio manager since 2013, responsible for the Portfolio since 2020", the fund year is 2020', () => {
    expect(years('Portfolio Managers\nFrank P. Pemberton is Deputy Head of Portfolio Management.\nMr. Pemberton joined the Advisor in 2011, has been a portfolio manager since 2013, and has been responsible for the Portfolio since 2020.')).toEqual({ 'Frank P. Pemberton': 2020 });
  });
  it('still takes the earliest when one manager has two years tied to the fund', () => {
    expect(years('Portfolio Managers\nGloria C. Bexley, CFA, Principal of Vanguard. He has managed the Fund since its inception in 2009 (co-managed since June 2025).\nEdith Northcote, CFA, Portfolio Manager at Vanguard. He has co-managed the Fund since June 2025.')).toEqual({ 'Gloria C. Bexley': 2009, 'Edith Northcote': 2025 });
  });
});

describe('the manager window: not the statement of additional information', () => {
  it('passes over "Portfolio Manager Compensation", "Other Accounts Managed", "Other Managed Accounts" and a "Benchmarks" table', () => {
    expect(managerWindow('Portfolio Manager Compensation Structure\nPPM\'s compensation and incentive programs are designed to engage and retain high-quality professionals and reward them according to competitive industry benchmarks in 2025.\nOther Accounts Managed by the Portfolio Managers and Potential Conflicts of Interest').found).toBe(false);
    expect(managerWindow('PORTFOLIO MANAGERS\nIn accordance with the team approach used to manage the Portfolios, the portfolio managers and portfolio traders implement the policies and procedures established by the Investment Committee.\nAbel S. Norcross, Edgar F. Tillman and Owen Ng coordinate the efforts of all other portfolio managers.\nOther Managed Accounts\nIn addition to the Portfolios, each portfolio manager manages other accounts.').found).toBe(false);
    expect(managerWindow('Portfolio Managers and Other Accounts Managed\nThe following table shows the portfolio managers at the subadvisor who are jointly and primarily responsible for the day-to-day management of the stated fund\'s portfolio.\nCore Bond Fund\nMilo Brightwell, CFA and Jorah Velasco').found).toBe(false);
    expect(managerWindow('Portfolio Manager\nBenchmarks\nElena Kendrick\nA combination of market-based indices (e.g., Bloomberg U.S. Aggregate Bond Index), certain customized indices and certain fund industry peer groups.').found).toBe(false);
  });
  it('goes on to the fund\'s own "Portfolio Managers" heading further down', () => {
    const w = managerWindow('Portfolio Manager Compensation Structure\nCompensation is a base salary and a bonus, reviewed in 2025 against industry benchmarks for the role.\nOther Accounts Managed by the Portfolio Managers and Potential Conflicts of Interest\n' + Array(40).fill('x').join('\n') + '\nPortfolio Managers\nJane Q. Doe, Partner, has managed the Fund since 2019.\nMore text');
    expect(w).toMatchObject({ found: true, anchor: 'heading' });
    expect(w.text).toContain('Jane Q. Doe');
  });
  it('reads a table from its top when the only "Portfolio Manager" line is a title cell in the middle of it', () => {
    const section = ['Capital Appreciation Value Fund', 'T. Rowe Price Associates, Inc. (T. Rowe Price) was founded in 1937. As of September 30, 2025, T. Rowe Price and its affiliates managed over $1.77 trillion for individual and institutional investor accounts.',
      'Bettina R. Fenwick, CFA', 'Vice President', 'Joined T. Rowe Price in 1998', 'Managed the fund since 2011', '120', 'Fund details',
      'Phoebe Norbury', 'Portfolio Manager', 'Joined T. Rowe Price in 2012', 'Managed the fund since 2025',
      'Jasper Quillan', 'Portfolio Manager', 'Originally joined T. Rowe Price in 2015 and returned to T. Rowe Price in 2020', 'Managed the fund since 2025'].join('\n');
    const w = managerWindow(section);
    expect(w).toMatchObject({ found: true, anchor: 'heading' });
    expect(w.text.split('\n')[0]).toBe('Bettina R. Fenwick, CFA');
    expect(years(w.text)).toEqual({ 'Bettina R. Fenwick': 2011, 'Phoebe Norbury': 2025, 'Jasper Quillan': 2025 });
  });
  it('still takes a "Portfolio Managers" heading whose text only mentions the SAI in a sentence', () => {
    expect(managerWindow('Portfolio Managers\nJane Q. Doe, Partner, has managed the Fund since 2019. The SAI provides additional information about the portfolio managers\' compensation, other accounts managed by the portfolio managers and potential conflicts of interest.\nMore text')).toMatchObject({ found: true, anchor: 'heading' });
  });
});

describe('the loader: "since inception" is resolved from the fund\'s own inception date, and from nothing else', () => {
  const fact = (o: Partial<ManagerFact> = {}): ManagerFact => ({ name: 'Pierce Thornbury', startYear: null, startMonth: null, title: null, confidence: 0.5, evidence: 'Mr. Thornbury has been a Portfolio Manager of the Fund since the Fund\'s inception.', ...o });
  it('dates a flagged manager from the inception date, at a confidence below any stated year, and says so in the evidence', () => {
    const [r] = resolveSinceInception([fact({ sinceInception: true, inceptionConfidence: 0.9 })], '2019-04-17', 2026);
    expect(r).toMatchObject({ startYear: 2019, startMonth: 4, confidence: 0.75, sinceInception: true });
    expect(INCEPTION_CONFIDENCE).toBe(0.75);
    expect(r!.evidence).toMatch(/^Start date is the fund's inception date \(2019-04-17\): the prospectus says "since inception" and gives no year\. Mr\. Thornbury/);
    expect(r!.evidence.length).toBeLessThanOrEqual(400);
  });
  it('counts for the score at 0.75 (the bar is 0.7), and never above what a stated year in the same place would have scored', () => {
    const [r] = resolveSinceInception([fact({ sinceInception: true, inceptionConfidence: 0.9 })], '2019-04-17', 2026);
    expect(tenureFromManagers([{ start_year: r!.startYear, start_month: r!.startMonth, confidence: r!.confidence }], '2026-10-01', 2)).toEqual({ years: 7.5, unclear: false });
    expect(resolveSinceInception([fact({ sinceInception: true, inceptionConfidence: 0.65 })], '2019-04-17', 2026)[0]!.confidence).toBe(0.65);
  });
  it('leaves the manager undated when the fund has no inception date, or one later than the filing', () => {
    const f = fact({ sinceInception: true, inceptionConfidence: 0.9 });
    expect(resolveSinceInception([f], null, 2026)).toEqual([f]);
    expect(resolveSinceInception([f], '2027-01-05', 2026)).toEqual([f]);
    expect(resolveSinceInception([f], '', 2026)).toEqual([f]);
  });
  it('touches no manager the reader did not flag, whatever the manager\'s dates', () => {
    const plain = [fact({ name: 'Gwen Pemberton' }), fact({ name: 'Kelly Marsh', startYear: 2026, startMonth: 4, confidence: 0.75 })];
    expect(resolveSinceInception(plain, '2019-04-17', 2026)).toEqual(plain);
  });
  it('reads a fund as "undated" until then: the reader itself never turns "since inception" into a year', () => {
    const doc = ['Alpha Growth Fund', 'Management', 'Portfolio Managers. Jane Q. Doe and Marta Ravensdale are the Fund\'s portfolio managers. Each has managed the Fund since its inception.', 'Purchase and Sale of Fund Shares', 'x', ...Array(20).fill('filler line about the fund'), 'Beta Income Fund', ...Array(25).fill('filler line about the other fund')].join('\n');
    const r = parseSeriesManagers(doc, 'S1', [{ series_id: 'S1', name: 'Alpha Growth Fund' }, { series_id: 'S2', name: 'Beta Income Fund' }], 2026);
    expect(r.status).toBe('undated');
    expect(r.facts.map((f) => [f.name, f.startYear, f.sinceInception, f.inceptionConfidence])).toEqual([['Marta Ravensdale', null, true, 0.75], ['Jane Q. Doe', null, true, 0.75]]);
    expect(resolveSinceInception(r.facts, '2012-03-01', 2026).map((f) => [f.name, f.startYear, f.confidence])).toEqual([['Marta Ravensdale', 2012, 0.75], ['Jane Q. Doe', 2012, 0.75]]);
  });
});
