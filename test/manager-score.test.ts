import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { scoreGroup, type ScoreInput } from '../src/engine/score.js';

describe('what the score reads, with the switch on', () => {
  it('the tenure note gives the longest tenure in years', () => {
    const s = defaultSettings().scoring;
    const input = (o: Partial<ScoreInput>): ScoreInput => ({ classId: 'C1', seriesId: 'S1', groupCode: 'MONEY_MARKET', isRegistered: true, historyMonths: 60, returns: Array.from({ length: 60 }, () => 0.003), benchmark: null, riskFree: Array.from({ length: 60 }, () => 0.002), netExpenseRatio: 0.002, netAssets: 1e9, managerTenureYears: 12.4, outsideAssetClassPct: null, styleConsistent: null, ...o });
    const note = (o: Partial<ScoreInput>) => scoreGroup([input(o)], s)[0]!.criteria.find((c) => c.key === 'tenure')!.note;
    expect(note({})).toBe('12.4 years');
  });
});

