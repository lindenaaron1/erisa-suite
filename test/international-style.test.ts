import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { internationalGroup, type FundFacts } from '../src/engine/classify.js';
import { scoreGroup, type ScoreInput } from '../src/engine/score.js';
import { INTL_JUDGED_GROUPS, intlGroupBox, intlStyleAgainstGroup, intlStyleFor, intlStyleRuleOf, styleWithInternational, type IntlReading } from '../src/engine/intl-style.js';

const settings = defaultSettings();
const peers = settings.peers;
const off = settings.scoring;
const on = { ...settings.scoring, internationalStyleScored: true };
const rule = intlStyleRuleOf(peers, on);
const ASOF = '2026-10-01';
const reading = (size: number | null, tilt: number | null, o: Partial<IntlReading> = {}): IntlReading => ({ as_of: '2026-06-30', size_percentile: size, size_coverage_pct: 85, style_tilt: tilt, style_coverage_pct: 80, ...o });

const LARGE = ['INTL_LARGE_VALUE', 'INTL_LARGE_BLEND', 'INTL_LARGE_GROWTH'];
const NOT_JUDGED = ['INTL_SMALL_MID_VALUE', 'INTL_SMALL_MID_BLEND', 'INTL_SMALL_MID_GROWTH', 'INTL_REGION', 'EMERGING', 'GLOBAL'];
const US = ['US_LARGE_VALUE', 'US_LARGE_BLEND', 'US_LARGE_GROWTH', 'US_MID_VALUE', 'US_MID_BLEND', 'US_MID_GROWTH', 'US_SMALL_VALUE', 'US_SMALL_BLEND', 'US_SMALL_GROWTH'];
const outsideEverything = [reading(95, 0.9), reading(5, -0.9), reading(50, 0)];

describe('the setting', () => {
  it('the rule takes the lines the international placement uses and the U.S. criterion\'s age limit, the reference funds\' names and the borderline mark\'s margins', () => {
    expect(rule).toEqual({ largeMaxPct: peers.intlLargeMaxPct, neutralBand: peers.intlStyleNeutralBand, nameTolerance: peers.intlStyleNameTolerance, minCoveragePct: peers.intlMinCoveragePct, maxAgeMonths: on.styleMaxAgeMonths, refs: peers.intlReferenceFunds, borderline: { sizePoints: on.intlBorderlineSizePoints, tilt: on.intlBorderlineTilt } });
    expect(rule).toEqual({ largeMaxPct: 70, neutralBand: 0.2, nameTolerance: 0.1, minCoveragePct: 40, maxAgeMonths: 9, refs: { standard: ['ACWX'], small: ['SCZ', 'VSS'], value: ['EFV'], growth: ['EFG'] }, borderline: { sizePoints: 2, tilt: 0.04 } });
  });
  it('judges the three large-company international groups only', () => {
    expect([...INTL_JUDGED_GROUPS]).toEqual(LARGE);
  });
});

describe('off: every result as without the rule', () => {
  it('gives no verdict for any group, international or U.S., whatever the readings', () => {
    for (const code of [...LARGE, ...NOT_JUDGED, ...US]) for (const r of outsideEverything) expect(intlStyleFor(off, code, r, ASOF, rule, null)).toBeNull();
  });
  it('gives no verdict when the style criterion as a whole is off, even with the international setting on', () => {
    for (const code of LARGE) expect(intlStyleFor({ ...on, styleScored: false }, code, reading(95, 0.9), ASOF, rule, null)).toBeNull();
  });
  it('leaves the scores of an international group byte for byte as without the rule', () => {
    const today = (id: string): ScoreInput => ({ classId: id, seriesId: `S_${id}`, groupCode: 'INTL_LARGE_VALUE', isRegistered: true, historyMonths: 60, returns: Array.from({ length: 60 }, (_, i) => 0.008 + 0.002 * Math.sin(i + id.length)), benchmark: Array.from({ length: 60 }, (_, i) => 0.007 + 0.001 * Math.cos(i)), riskFree: Array(60).fill(0.003), netExpenseRatio: 0.006 + id.length / 10000, netAssets: 500e6, managerTenureYears: 10, outsideAssetClassPct: 2, styleConsistent: null, styleNote: null, styleBorderline: false });
    const ids = ['a', 'bb', 'ccc', 'dddd', 'eeeee', 'ffffff'];
    const withStep = ids.map((id) => {
      const inp = today(id);
      const v = intlStyleFor(off, inp.groupCode, reading(95, 0.9), ASOF, rule, null);
      return v ? { ...inp, styleConsistent: v.consistent, styleNote: v.note } : inp;
    });
    expect(JSON.stringify(scoreGroup(withStep, off))).toBe(JSON.stringify(scoreGroup(ids.map(today), off)));
    expect(scoreGroup(withStep, off).every((r) => r.criteria.find((c) => c.key === 'style')?.note === 'Style not measured for this group')).toBe(true);
  });
  it('the step the score run takes for each share class leaves the U.S. verdict, its note and its borderline mark as they are, and reads the reading by the fund\'s series', () => {
    const us = { styleConsistent: false, styleNote: 'made up', styleBorderline: true };
    const none = { styleConsistent: null, styleNote: null, styleBorderline: false };
    const readings = new Map<string, IntlReading>([['S_INTL', reading(30, 0.3)]]);
    for (const sc of [off, on]) for (const code of US) expect(styleWithInternational(us, sc, code, 'S_INTL', readings, ASOF, rule, 'GROWTH')).toEqual(us);
    for (const code of [...LARGE, ...NOT_JUDGED]) expect(styleWithInternational(none, off, code, 'S_INTL', readings, ASOF, rule, null)).toEqual(none);
    expect(styleWithInternational(none, on, 'INTL_LARGE_VALUE', 'S_INTL', readings, ASOF, rule, null)).toEqual({ styleConsistent: false, styleNote: intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3), ASOF, rule, null)!.note, styleBorderline: false, styleFrame: 'intl' });
    expect(styleWithInternational(none, on, 'INTL_LARGE_VALUE', 'C_INTL', readings, ASOF, rule, null)).toEqual({ styleConsistent: null, styleNote: expect.stringMatching(/^Not measured/), styleBorderline: false, styleFrame: 'not-measured' });
  });
});

describe('on: the latest report\'s box against the group\'s box', () => {
  it('a fund whose holdings read outside its group\'s style fails; one inside passes', () => {
    const fails = intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3), ASOF, rule, null)!;
    expect(fails.consistent).toBe(false);
    const FIG = (size: string, tilt: string) => `size ${size} (0 is the largest company; large companies run up to 70, on a scale made from the stocks of the index funds ACWX, SCZ and VSS) and style tilt ${tilt} (each stock counts -1 if only the value index fund EFV holds it, +1 if only the growth index fund EFG holds it, and in between if both hold it; blend within 0.20 of zero); 85% of its foreign stock value matched for size and 80% for style`;
    expect(fails.note).toBe(`Holdings for June 2026 read international large-company growth; the fund's peer group is international large-company value: ${FIG('30.0', '0.30')}`);
    const passes = intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.3), ASOF, rule, null)!;
    expect(passes.consistent).toBe(true);
    expect(passes.note).toBe(`Holdings for June 2026 read international large-company value, the box of the fund's peer group: ${FIG('30.0', '-0.30')}`);
    expect(intlStyleFor(on, 'INTL_LARGE_GROWTH', reading(40, 0.35), ASOF, rule, null)!.consistent).toBe(true);
    expect(intlStyleFor(on, 'INTL_LARGE_GROWTH', reading(40, 0.1), ASOF, rule, null)!.consistent).toBe(false);
    expect(intlStyleFor(on, 'INTL_LARGE_BLEND', reading(40, 0), ASOF, rule, null)!.consistent).toBe(true);
    expect(intlStyleFor(on, 'INTL_LARGE_BLEND', reading(40, -0.25), ASOF, rule, null)!.consistent).toBe(false);
  });
  it('a large-company fund whose holdings read small and mid-size fails on size', () => {
    const v = intlStyleFor(on, 'INTL_LARGE_BLEND', reading(85, 0), ASOF, rule, null)!;
    expect(v.consistent).toBe(false);
    expect(v.note).toContain('read international small and mid-size company blend');
    expect(v.note).toContain("the fund's peer group is international large-company blend");
  });
  it('uses the placement\'s own lines, with no tolerance: for each reading, the group the placement gives passes and every other large group fails', () => {
    for (const size of [5, 40, 69.9, 70, 70.1, 95]) for (const tilt of [-0.6, -0.2, -0.1999, 0, 0.1999, 0.2, 0.2001, 0.6]) {
      const f = { name: 'Test International Equity Fund', intlSizePercentile: size, intlSizeCoveragePct: 85, intlStyleTilt: tilt, intlStyleCoveragePct: 80 } as unknown as FundFacts;
      const placed = internationalGroup(f, peers).code;
      for (const code of LARGE) expect(intlStyleFor(on, code, reading(size, tilt), ASOF, rule, null)!.consistent, `${size} ${tilt} in ${code} (placed ${placed})`).toBe(code === placed);
    }
  });
  it('a fund named value or growth passes in the group the placement gives it from the same report, and fails in the group of the other style', () => {
    for (const [name, named, other] of [['Test International Value Fund', 'VALUE', 'INTL_LARGE_GROWTH'], ['Test International Growth Fund', 'GROWTH', 'INTL_LARGE_VALUE']] as const)
      for (const size of [5, 40, 69.9, 70]) for (const tilt of [-0.6, -0.2001, -0.2, -0.1001, -0.1, -0.05, 0, 0.05, 0.1, 0.1001, 0.2, 0.2001, 0.6]) {
        const f = { name, intlSizePercentile: size, intlSizeCoveragePct: 85, intlStyleTilt: tilt, intlStyleCoveragePct: 80 } as unknown as FundFacts;
        const placed = internationalGroup(f, peers).code;
        expect(intlStyleFor(on, placed, reading(size, tilt), ASOF, rule, named)!.consistent, `${name} ${size} ${tilt} placed ${placed}`).toBe(true);
        if (placed !== other) expect(intlStyleFor(on, other, reading(size, tilt), ASOF, rule, named)!.consistent, `${name} ${size} ${tilt} in ${other}`).toBe(false);
      }
  });
  it('costs the style points through the score, as for a U.S. fund', () => {
    const v = intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3), ASOF, rule, null)!;
    const inp: ScoreInput = { classId: 'x', seriesId: 'S_x', groupCode: 'INTL_LARGE_VALUE', isRegistered: true, historyMonths: 60, returns: Array(60).fill(0.008).map((r, i) => r + 0.002 * Math.sin(i)), benchmark: Array(60).fill(0.007).map((r, i) => r + 0.001 * Math.cos(i)), riskFree: Array(60).fill(0.003), netExpenseRatio: 0.005, netAssets: 500e6, managerTenureYears: 10, outsideAssetClassPct: 2, styleConsistent: v.consistent, styleNote: v.note };
    const c = scoreGroup([inp], on)[0]!.criteria.find((k) => k.key === 'style')!;
    expect(c).toMatchObject({ points: 10, pass: false, note: v.note });
  });
});

describe('on: a fund without enough holdings data is not judged', () => {
  const notJudged = (r: IntlReading | null, why: RegExp) => {
    const v = intlStyleFor(on, 'INTL_LARGE_VALUE', r, ASOF, rule, null)!;
    expect(v.consistent).toBeNull();
    expect(v.note).toMatch(why);
  };
  it('no reading, or no report date', () => {
    notJudged(null, /^Not measured: no holdings report on file/);
    notJudged(reading(30, 0.3, { as_of: null }), /^Not measured: no holdings report on file/);
  });
  it('too little of the foreign stocks matched to the reference index funds, for size or for style', () => {
    notJudged(reading(30, 0.3, { size_coverage_pct: 39.9 }), /^Not measured: too few of the foreign stock holdings in the report for June 2026 were matched to the reference index funds ACWX, SCZ, VSS, EFV and EFG \(39\.9% for size, 80\.0% for style; 40% needed\)/);
    notJudged(reading(30, 0.3, { style_coverage_pct: 20 }), /\(85\.0% for size, 20\.0% for style; 40% needed\)/);
    notJudged(reading(30, 0.3, { size_coverage_pct: null }), /^Not measured: too few/);
    notJudged(reading(null, 0.3), /^Not measured: too few/);
    notJudged(reading(30, null), /^Not measured: too few/);
  });
  it('exactly 40% matched, for size and for style, is judged, as the placement measures at 40%', () => {
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3, { size_coverage_pct: 40 }), ASOF, rule, null)!.consistent).toBe(false);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3, { style_coverage_pct: 40 }), ASOF, rule, null)!.consistent).toBe(false);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.3, { size_coverage_pct: 40, style_coverage_pct: 40 }), ASOF, rule, null)!.consistent).toBe(true);
  });
  it('a report older than nine months at the scoring month, or after it', () => {
    notJudged(reading(30, 0.3, { as_of: '2025-12-31' }), /^Not measured: the latest holdings report on file is for December 2025/);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3, { as_of: '2026-01-31' }), ASOF, rule, null)!.consistent).toBe(false);
    notJudged(reading(30, 0.3, { as_of: '2026-11-30' }), /^Not measured: the latest holdings report on file, for November 2026, is after the scoring month/);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3, { as_of: '2026-10-31' }), ASOF, rule, null)!.consistent).toBe(false);
  });
});

describe('on: the name rule of the international placement', () => {
  it('a fund in a value or growth group by its own name or index passes up to 0.10 on the other side of zero', () => {
    const v = intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.05), ASOF, rule, 'VALUE')!;
    expect(v.consistent).toBe(true);
    expect(v.note).toContain('value by its own name or index: its style tilt, -0.05, is within the blend range on the value side of zero, and the international placement takes such a name at its word, so it counts as value');
    for (const t of [0, 0.05, 0.1]) expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, t), ASOF, rule, 'VALUE')!.consistent, `value ${t}`).toBe(true);
    for (const t of [0, -0.05, -0.1, 0.15]) expect(intlStyleFor(on, 'INTL_LARGE_GROWTH', reading(30, t), ASOF, rule, 'GROWTH')!.consistent, `growth ${t}`).toBe(true);
  });
  it('past 0.10 on the other side, without the name, or with the other name, it fails', () => {
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.1001), ASOF, rule, 'VALUE')!.consistent).toBe(false);
    expect(intlStyleFor(on, 'INTL_LARGE_GROWTH', reading(30, -0.1001), ASOF, rule, 'GROWTH')!.consistent).toBe(false);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.05), ASOF, rule, null)!.consistent).toBe(false);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.05), ASOF, rule, 'GROWTH')!.consistent).toBe(false);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(85, -0.05), ASOF, rule, 'VALUE')!.consistent).toBe(false);
  });
});

describe('on: groups this step does not judge, and the U.S. groups, are unchanged', () => {
  it('small and mid-size, single country or region, emerging markets and global: no verdict, as without the rule', () => {
    for (const code of NOT_JUDGED) for (const r of outsideEverything) expect(intlStyleFor(on, code, r, ASOF, rule, 'VALUE')).toBeNull();
  });
  it('a fund merged into a large-company group because its own group was too small is not judged', () => {
    for (const from of ['INTL_REGION', 'EMERGING', 'INTL_SMALL_MID_BLEND', 'INTL_LARGE_VALUE', 'INTL_LARGE_GROWTH']) {
      const v = intlStyleFor(on, 'INTL_LARGE_BLEND', reading(95, 0.9, { merged_from: from }), ASOF, rule, null);
      expect(v, from).toMatchObject({ consistent: null, frame: 'not-measured' });
      expect(v!.note, from).toMatch(/^Not measured: the fund is in this peer group only because its own group, ".+", has too few funds; it is not judged against a group of another size or style$/);
    }
    expect(intlStyleFor(on, 'INTL_LARGE_BLEND', reading(95, 0.9, { merged_from: null }), ASOF, rule, null)!.consistent).toBe(false);
  });
  it('the nine U.S. groups: no verdict from this step, either way', () => {
    for (const code of US) for (const sc of [off, on]) expect(intlStyleFor(sc, code, reading(95, 0.9), ASOF, rule, 'GROWTH')).toBeNull();
  });
  it('the box of each international group, and none for the others', () => {
    expect(intlGroupBox('INTL_LARGE_GROWTH')).toEqual({ size: 'LARGE', style: 'GROWTH' });
    expect(intlGroupBox('INTL_SMALL_MID_VALUE')).toEqual({ size: 'SMALL_MID', style: 'VALUE' });
    for (const code of ['INTL_REGION', 'EMERGING', 'GLOBAL', 'US_LARGE_VALUE', '', null]) expect(intlGroupBox(code)).toBeNull();
  });
  it('the pure rule itself leaves a small and mid-size group not measured (no public value and growth index funds cover those companies)', () => {
    const v = intlStyleAgainstGroup(reading(85, 0.5), ASOF, 'INTL_SMALL_MID_GROWTH', rule, null);
    expect(v.consistent).toBeNull();
    expect(v.note).toBe('Style not measured for this group');
  });
});
