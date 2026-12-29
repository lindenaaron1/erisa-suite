import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSettings, listSettingPaths, readEnv } from '../src/config/settings.js';

const s = buildSettings({});
const switches = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => typeof v === 'boolean');

describe('the settings a new installation starts with', () => {
  it('has every on/off rule of the peer groups on', () => {
    const all = switches(s.peers);
    expect(all.length).toBeGreaterThan(25);
    expect(all.filter(([, v]) => v !== true)).toEqual([]);
    expect(s.peers.optionIncomeMinCoverPct).toBe(30);
  });
  it('scores the style of international funds on three years of reports, and hides U.S. figures for them', () => {
    expect(s.scoring.internationalStyleScored).toBe(true);
    expect(s.scoring.intlStyleOnThreeYearReading).toBe(true);
    expect(s.reports.internationalUsFiguresHidden).toBe(true);
  });
  it('has these off', () => {
    const off = (['scoring', 'screening', 'data', 'reports'] as const).flatMap((g) => switches(s[g]).filter(([, v]) => v === false).map(([k]) => `${g}.${k}`));
    expect(off.sort()).toEqual(['data.expenseGrossLessWaiver', 'data.expenseWaiverEndDropped', 'data.secTickerClass', 'scoring.alphaPublishedBenchmarks', 'scoring.outOfLineMonthSiblingMiddle', 'scoring.styleNameReadsTrackedIndex', 'screening.launchFromPublishedYear']);
  });
  it('fails a fund with a Fund Score above 25, and asks the SEC for at most 8 files a second', () => {
    expect(s.screening).toMatchObject({ scoreLimit: 25, defaultTriggerSet: 'score_limit', indexScoreAboveLimit: 'review', popularIndexException: true });
    expect(s.data.secMaxRps).toBe(8);
  });
  it('has no setting that no part of the program reads', () => {
    const code = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/^config[\\/](?:settings|setting-ranges)\.ts$/.test(f)).map((f) => readFileSync(path.join('src', f), 'utf8')).join('\n');
    expect(listSettingPaths().map((x) => x.path).filter((x) => !new RegExp(`\\b${x.split('.')[1]}\\b`).test(code))).toEqual([]);
  });
  it('answers only on this computer', () => {
    expect(readEnv({}).host).toBe('127.0.0.1');
  });
  it('turns every rule on without a note or a second step', () => {
    for (const [k] of switches(s.peers)) expect(() => buildSettings({ peers: { [k]: true } }), k).not.toThrow();
  });
});
