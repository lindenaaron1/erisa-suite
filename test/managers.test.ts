import { describe, it, expect } from 'vitest';
import { cleanName, extractManagers, htmlToText, splitByFund } from '../src/ingest/managers.js';

describe('portfolio manager extraction', () => {
  it('reads "has managed the fund since" sentences', () => {
    const facts = extractManagers('Jane Q. Doe has managed the Fund since March 2015. She is a Senior Vice President of the Adviser.');
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ name: 'Jane Q. Doe', startYear: 2015, startMonth: 3 });
    expect(facts[0]!.confidence).toBeGreaterThanOrEqual(0.85);
  });
  it('reads co-managers with an inception phrase', () => {
    const text = "Norman Lathrop and Adele Halloway are the fund's primary portfolio managers. Each portfolio manager has been a primary portfolio manager of the fund since its inception in August 2021. Mr. Lathrop is Senior Vice President and Senior Portfolio Manager at MIC.";
    const facts = extractManagers(text);
    const names = facts.map((f) => f.name).sort();
    expect(names).toEqual(['Adele Halloway', 'Norman Lathrop']);
    for (const f of facts) expect(f.startYear === 2021 || f.startYear === null).toBe(true);
  });
  it('reads table-style "Name, Portfolio Manager since 2018"', () => {
    const facts = extractManagers('Portfolio Managers: John A. Smith, Portfolio Manager since 2018; Maria Lopez-Garcia, Portfolio Manager since January 2022.');
    expect(facts.map((f) => [f.name, f.startYear])).toEqual(expect.arrayContaining([['John A. Smith', 2018], ['Maria Lopez-Garcia', 2022]]));
  });
  it('does not treat headings as names', () => {
    const facts = extractManagers('Portfolio Managers The Fund is managed by a team. Investment Adviser has served since 2001.');
    expect(facts.find((f) => /Investment Adviser|Portfolio Managers/.test(f.name))).toBeUndefined();
  });
  it('converts html to text and splits by fund name', () => {
    const html = '<html><body><p>Growth Fund</p><p>Jane Doe has managed the Fund since 2010.</p><p>Income Fund</p><p>Bob Ray has managed the Fund since 2020.</p></body></html>';
    const text = htmlToText(html);
    const sections = splitByFund(text, [{ series_id: 'S1', name: 'Growth Fund' }, { series_id: 'S2', name: 'Income Fund' }]);
    expect(extractManagers(sections.get('S1')!.join('\n'))[0]).toMatchObject({ name: 'Jane Doe', startYear: 2010 });
    expect(extractManagers(sections.get('S2')!.join('\n'))[0]).toMatchObject({ name: 'Bob Ray', startYear: 2020 });
  });
});

describe('titles and nicknames beside a name', () => {
  it('a title in front of a name goes, a title or a month alone is nobody', () => {
    for (const [found, name] of [['Officer Dana Kimball', 'Dana Kimball'], ['Partner Robin Alder', 'Robin Alder'], ['CFA Officer Dana J. Kimball', 'Dana J. Kimball'], ['Dana Kimball', 'Dana Kimball'], ['Jonas Head', 'Jonas Head'], ['Dana May', 'Dana May']] as const) expect(cleanName(found), found).toBe(name);
    for (const found of ['CFA Director', 'CFA Partner', 'Quantitative Analyst', 'Strategist December', 'Head Trader', 'Founding Member', 'Analyst March', 'Kimball July']) expect(cleanName(found), found).toBeNull();
  });
  it('a nickname in quotation marks is left out, however the marks are written', () => {
    for (const marks of [['&#8220;', '&#8221;'], ['\u201c', '\u201d'], ['"', '"']]) expect(htmlToText(`<p>Dana ${marks[0]}Kim${marks[1]} Kimball has managed the Fund since 2018.</p>`)).toMatch(/Dana (Kim )?Kimball has managed/);
    expect(htmlToText('<p>Dana J. "Kim" Kimball</p>')).toContain('Dana J. Kimball');
    expect(extractManagers('The Fund is managed as follows. ' + htmlToText('Dana \u201cKim\u201d Kimball has managed the Fund since 2018.')).map((m) => [m.name, m.startYear])).toEqual([['Dana Kimball', 2018]]);
    // a term that a sentence defines stays
    expect(htmlToText('Acme Advisers LLC ("Acme") manages the Fund')).toContain('("Acme")');
  });
});

describe('a list of more than three managers', () => {
  it.each([
    ['John A. Smith, Mary Jones, Peter Miller, Anna Brown and Carl White have managed the fund since 2015.', 5],
    ['John A. Smith, Mary Jones, Peter Miller, and Anna Brown have been portfolio managers of the Fund since 2015.', 4],
    ['John A. Smith, Mary Jones and Peter Miller have managed the fund since 2015.', 3],
  ])('keeps every name: %s', (text, n) => {
    const names = ['John A. Smith', 'Mary Jones', 'Peter Miller', 'Anna Brown', 'Carl White'].slice(0, n);
    const found = extractManagers(text);
    expect(found.map((f) => f.name).sort()).toEqual([...names].sort());
    expect(new Set(found.map((f) => f.startYear))).toEqual(new Set([2015]));
  });
});
