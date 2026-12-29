// Texts of the SEC's filings that a search could try to read for ever, and the limit that ends such a search.
import { describe, expect, it } from 'vitest';
import { extractManagers, htmlToText } from '../src/ingest/managers.js';
import { tookTooLong, withinTime } from '../src/jobs/time-limit.js';

const FIRST = ['Ann', 'Bob', 'Cy', 'Dan', 'Eve', 'Fay', 'Gus', 'Hal', 'Ida', 'Jon', 'Kim', 'Leo', 'May', 'Ned', 'Oda', 'Pam', 'Quin', 'Ray', 'Sue', 'Tom', 'Una', 'Val', 'Wes', 'Xia', 'Yul', 'Zoe', 'Abe', 'Bea', 'Cal', 'Dee'];
/** The limit is far above what reading takes, so a slow computer does not fail the test, and a search without an end does. */
const quickly = <T>(work: () => T): T => withinTime(work, 5_000);

describe('a long or odd text is read quickly', () => {
  it('a sentence that names 30 managers with their credentials', () => {
    const list = FIRST.map((f) => `${f} Miller CFA`);
    quickly(() => extractManagers(`The portfolio managers of the Fund are ${list.join(', ')}.`));
    const facts = quickly(() => extractManagers(`${list.slice(0, -1).join(', ')} and ${list.at(-1)} have been portfolio managers of the Fund since 2015.`));
    expect(facts.map((f) => f.name.replace(/,? CFA$/, ''))).toEqual(expect.arrayContaining(['Ann Miller', 'Dee Miller']));
    expect(facts.every((f) => f.startYear === 2015)).toBe(true);
  });
  it('credentials without an end', () => {
    quickly(() => extractManagers(`The portfolio managers are John Smith${', CFA CFA'.repeat(2_000)}.`));
  });
  it('a name with several credentials stays whole', () => {
    expect(extractManagers('John Smith III, CFA, CPA has managed the Fund since 2015. He is a portfolio manager.')).toMatchObject([{ name: 'John Smith III, CFA', startYear: 2015 }]);
  });
  it.each(['<script', '<style', '<'])('a page full of "%s" that is never closed', (sign) => {
    expect(quickly(() => htmlToText(`<p>before</p>${sign.repeat(200_000)}`))).toContain('before');
  });
  it('scripts and styles are left out, whatever the letters', () => {
    expect(htmlToText('<p>one</p><SCRIPT>two</SCRIPT><style type="x">three</Style><p>four</p>').replace(/\s+/g, ' ').trim()).toBe('one four');
  });
});

describe('the time limit', () => {
  it('breaks off a search that would not end, and says so', () => {
    let error: unknown;
    try { withinTime(() => /^(a+)+$/.test(`${'a'.repeat(60)}b`), 200); } catch (e) { error = e; }
    expect(tookTooLong(error)).toBe(true);
  });
  it('gives the result, and an error of the work itself, as they are', () => {
    expect(withinTime(() => 5)).toBe(5);
    expect(() => withinTime(() => { throw new Error('its own'); })).toThrow('its own');
    expect(tookTooLong(new Error('its own'))).toBe(false);
  });
});
