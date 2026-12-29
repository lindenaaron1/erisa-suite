import { expect, it } from 'vitest';
import { SAFE_SENTENCE, TERMS, noteProblem, readable, styleWords } from '../src/lib/words';

it('says who is responsible, word for word', () => {
  expect(SAFE_SENTENCE).toBe('This is a research tool, not investment advice. The employer who chooses the funds stays responsible as a fiduciary.');
});
it('explains each term in short sentences', () => {
  for (const [name, text] of Object.values(TERMS)) { expect(text, name).toMatch(/^[A-Z].*\.$/); expect(text.length, name).toBeLessThan(130); }
});
it('says what is wrong with a note', () => {
  expect(noteProblem('   ', 10)).toBe('Write a note of at least 10 characters.');
  expect(noteProblem(' short ', 10)).toBe('The note needs at least 10 characters. It has 5.');
  expect(noteProblem('long enough', 10)).toBeNull();
});
it('does not call a fund active when nobody has said so', () => expect([styleWords(true), styleWords(false), styleWords(null)]).toEqual(['Index fund', 'Active fund', 'Not known']));
it('makes words of a code', () => expect([readable('price_missing'), readable(null)]).toEqual(['Price missing', '']));
