import { describe, it, expect } from 'vitest';
import { dateProblem, latestDate, listLimit } from '../src/api/limits.js';
import { SETTING_RANGES, settingRangeProblem } from '../src/config/setting-ranges.js';
import { listSettingPaths } from '../src/config/settings.js';

describe('list limits', () => {
  it('a whole number from 1 to the maximum; anything else is the default', () => {
    expect(listLimit(undefined, 50, 500)).toBe(50);
    expect(listLimit('25', 50, 500)).toBe(25);
    expect(listLimit('1', 50, 500)).toBe(1);
    expect(listLimit('0', 50, 500)).toBe(50);
    expect(listLimit('-5', 50, 500)).toBe(50);
    expect(listLimit('1.5', 50, 500)).toBe(50);
    expect(listLimit('abc', 50, 500)).toBe(50);
    expect(listLimit('99999', 50, 500)).toBe(500);
  });
});

describe('dates', () => {
  const today = '2026-12-01';
  it('a real date in the span passes; left out passes; the span ends three years ahead', () => {
    expect(latestDate(today)).toBe('2029-12-31');
    for (const ok of [undefined, null, '', '1980-01-01', '2026-09-30', '2028-02-29', '2029-12-31']) expect(dateProblem(ok, 'The date', today), String(ok)).toBeNull();
  });
  it('anything else is refused, in plain words', () => {
    for (const bad of ['1979-12-31', '2030-01-01', '9999-01-01', '2027-02-29', '2026-13-45', '2026-9-30', 'tomorrow', 20261201, '2026-09-30T00:00:00Z']) expect(dateProblem(bad, 'The date', today), String(bad)).toBe('The date: enter a real date as YYYY-MM-DD, from 1980-01-01 to 2029-12-31.');
  });
});

describe('setting ranges', () => {
  it('every default setting passes its range', () => {
    for (const { path, value } of listSettingPaths()) expect(settingRangeProblem(path, value), path).toBeNull();
  });
  it('a range never refuses a value their own schema allows', () => {
    expect(settingRangeProblem('peers.muniMaturityMarginYears', 0)).toBeNull();
    expect(settingRangeProblem('peers.muniMaturityMarginYears', 2)).toBeNull();
    expect(settingRangeProblem('peers.muniMaturityMarginYears', -1)).toMatch(/from 0/);
    expect(settingRangeProblem('peers.optionIncomeMaxCoverPct', 1000)).toBeNull();
    expect(settingRangeProblem('peers.optionIncomeMaxCoverPct', 1001)).toMatch(/1,000/);
  });
  it('slips are refused; a value that is not a number is left to the schema', () => {
    expect(settingRangeProblem('screening.activeRank3yMax', 500)).toBe('it must be a number from 0 to 100.');
    expect(settingRangeProblem('screening.activeMinYears', 0)).toBe('it must be a number above 0 and at most 1,200.');
    expect(settingRangeProblem('screening.scoreLimit', -1)).toMatch(/0 to 100/);
    expect(settingRangeProblem('peers.countryMinPct', 170)).toMatch(/percentage/);
    expect(settingRangeProblem('scoring.minCoverage', 95)).toMatch(/share from 0 to 1/);
    expect(settingRangeProblem('data.secMaxRps', 50)).toBe('it must be a number above 0 and at most 8.');
    expect(settingRangeProblem('scoring.assetsThreshold50m', -100)).toMatch(/dollars/);
    expect(settingRangeProblem('screening.activeRank3yMax', '500')).toBeNull();
    expect(settingRangeProblem('peers.styleBlendCentres.mid', -0.12)).toBeNull();
  });
  it('every rule covers at least one setting that exists (no rule for a name nobody has)', () => {
    const paths = listSettingPaths().filter((x) => typeof x.value === 'number').map((x) => x.path);
    for (const [re] of SETTING_RANGES) expect(paths.some((x) => re.test(x)), String(re)).toBe(true);
  });
});

