import { describe, it, expect } from 'vitest';
import { RULE_NOTE_COLUMNS } from '../src/lists/rule-notes.js';

describe('the exports carry two columns at the end', () => {
  it('named "Score limit note" and "Tracking limit applied"', () => {
    expect(RULE_NOTE_COLUMNS.map((c) => c.header)).toEqual(['Score limit note', 'Tracking limit applied']);
    expect(RULE_NOTE_COLUMNS.map((c) => c.key)).toEqual(['score_limit_note', 'tracking_limit_applied']);
  });
});

