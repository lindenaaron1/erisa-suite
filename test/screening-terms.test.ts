import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { TRIGGER_SETS } from '../src/engine/screen.js';

const s = defaultSettings().screening;

describe('the trigger set and score limit', () => {
  it('has two trigger sets, the one with the score limit by default, and a limit of 25', () => {
    expect(Object.keys(TRIGGER_SETS)).toEqual(['score_limit', 'no_score_limit']);
    expect(s.defaultTriggerSet).toBe('score_limit');
    expect(s.scoreLimit).toBe(25);
    expect(TRIGGER_SETS.score_limit.scoreTest).toBe(true);
    expect(TRIGGER_SETS.no_score_limit.scoreTest).toBe(false);
  });
});

