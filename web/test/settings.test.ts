import { describe, expect, it } from 'vitest';
import { SETTING_GROUPS, changeWords, listFrom, otherSettings, pathWords, plainWords, sameEntries, settingText, settingWords, shownSettings } from '../src/lib/settings';
import type { SettingRow } from '../src/lib/types';

const all = SETTING_GROUPS.flatMap((g) => g.settings);

describe('the settings a person can change', () => {
  it('are listed once, each with a name and a sentence', () => {
    expect(new Set(all.map((s) => s.path)).size).toBe(all.length);
    for (const s of all) { expect(s.label.length, s.path).toBeGreaterThan(3); expect(s.help, s.path).toMatch(/\.$/); }
  });
  it('are shown only when the server sends them, and the others stand by themselves', () => {
    const rows = [{ path: 'screening.scoreLimit', value: 50 }, { path: 'peers.intlLargeMaxPct', value: 70, default: 70 }] as unknown as SettingRow[];
    const shown = shownSettings(rows);
    expect(shown.map((g) => g.id)).toEqual(['screen']);
    expect(shown[0]!.rows.map((r) => r.path)).toEqual(['screening.scoreLimit']);
    expect(otherSettings(rows).map((r) => [r.path, r.words.label, r.words.kind])).toEqual([['peers.intlLargeMaxPct', 'International large max percent', 'number']]);
    expect(shownSettings([])).toEqual([]);
  });
});
describe('a setting without words of its own', () => {
  const kind = (path: string, value: unknown) => plainWords({ path, value, default: value } as SettingRow).kind;
  it('gets its kind from its value', () => {
    expect([kind('scoring.internationalStyleScored', true), kind('scoring.x', [1, 2]), kind('scoring.y', 'a'), kind('scoring.z', 3), kind('scoring.tieMethod', 'average')]).toEqual(['yesno', 'list', 'text', 'number', 'choice']);
    expect(pathWords('reports.internationalUsFiguresHidden')).toBe('International U.S. figures hidden');
  });
  it('reads a typed list as numbers where the standard has numbers', () => {
    expect(listFrom('0, 2.5 5', [0, 1])).toEqual([0, 2.5, 5]);
    expect(listFrom('0, x', [0, 1])).toBeNull();
    expect(listFrom('a, b', ['c'])).toEqual(['a', 'b']);
    expect([settingText({ kind: 'list' }, [0, 2.5]), settingText({ kind: 'list' }, [])]).toEqual(['0, 2.5', 'None']);
  });
  it('shows a list of peer groups by their names, never by their codes', () => {
    const names = new Map([['MONEY_MARKET', 'Money market funds'], ['US_LARGE_VALUE', 'U.S. large company, value']]);
    expect([kind('scoring.alphaNotEvaluatedGroups', ['MONEY_MARKET']), kind('peers.metalsEnergyGroups', true), kind('peers.sizeReferenceFunds.large', ['IVV', 'VOO'])]).toEqual(['groups', 'yesno', 'list']);
    expect(settingText({ kind: 'groups' }, ['MONEY_MARKET', 'US_LARGE_VALUE'], names)).toBe('Money market funds, U.S. large company, value');
    expect(settingText({ kind: 'groups' }, [], names)).toBe('None');
    // a long list takes one line, and all of it where it is asked for
    const many = Array.from({ length: 23 }, (_, i) => `G${i + 1}`);
    expect(settingText({ kind: 'groups' }, many)).toBe('G1, G2, G3 and 20 more');
    expect(settingText({ kind: 'groups' }, many, undefined, Infinity)).toBe(many.join(', '));
    // a group that is no longer there keeps its code, so that nothing is hidden
    expect(settingText({ kind: 'groups' }, ['GONE'], names)).toBe('GONE');
    expect([sameEntries(['A', 'B'], ['B', 'A']), sameEntries(['A'], ['A', 'B']), sameEntries(['A'], 'A')]).toEqual([true, false, false]);
  });
  it('writes a line of the changes list in words too', () => {
    const tie = { key: 'scoring.tieMethod', old_value: null, new_value: 'min' };
    expect([changeWords(tie).label, settingText(changeWords(tie), tie.new_value)]).toEqual(['Tie method', 'Min']);
    const back = { key: 'peers.bondDurationLines', old_value: 'anchored', new_value: null };
    expect(settingText(changeWords(back), back.old_value)).toBe('Anchored');
    const groups = { key: 'scoring.tenureAlwaysScoredGroups', old_value: null, new_value: ['MONEY_MARKET'] };
    expect(settingText(changeWords(groups), groups.new_value, new Map([['MONEY_MARKET', 'Money market funds']]))).toBe('Money market funds');
    expect(changeWords({ key: 'screening.scoreLimit', old_value: 25, new_value: 30 }).label).toBe('Highest Fund Score');
  });
});
it('writes a value with its unit', () => {
  expect(settingText({ kind: 'percent' }, 0.35)).toBe('0.35%');
  expect(settingText({ kind: 'years' }, 1)).toBe('1 year');
  expect(settingText({ kind: 'months' }, 36)).toBe('36 months');
  expect(settingText({ kind: 'percentile' }, 50)).toBe('50');
  expect(settingText({ kind: 'yesno' }, 'true')).toBe('Yes');
  expect(settingText({ kind: 'yesno' }, false)).toBe('No');
  expect(settingText(settingWords('screening.indexScoreAboveLimit'), 'review')).toBe('Take a look');
  expect(settingText(undefined, null)).toBe('Not set');
});
