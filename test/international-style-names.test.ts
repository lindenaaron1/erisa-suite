import { describe, it, expect } from 'vitest';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { buildSettings } from '../src/config/settings.js';
import { resetRefusal } from '../src/config/settings-store.js';
import { styleNamed } from '../src/engine/classify.js';
import { namedStyleOf } from '../src/engine/style-consistency.js';
import { scoreGroup, type ScoreInput } from '../src/engine/score.js';
import { intlStyleFor, intlStyleRuleOf, styleWithInternational, type IntlReading } from '../src/engine/intl-style.js';
import { usFiguresHiddenFor } from '../src/funds/fund-sheet.js';

const settings = defaultSettings();
const peers = settings.peers;
const on = { ...settings.scoring, internationalStyleScored: true };
const rule = intlStyleRuleOf(peers, on);
const ASOF = '2026-10-01';
const reading = (size: number | null, tilt: number | null, o: Partial<IntlReading> = {}): IntlReading => ({ as_of: '2026-06-30', size_percentile: size, size_coverage_pct: 85, style_tilt: tilt, style_coverage_pct: 80, ...o });

describe('the guard on the switches', () => {
  it('the international switch is refused while the three-year placement is off, and the placement is refused off while the switch is on', () => {
    expect(() => buildSettings({ scoring: { internationalStyleScored: true }, peers: { intlLongerTermPlacement: false } })).toThrow(/switch the three-year placement on first/);
    expect(resetRefusal({ scoring: { internationalStyleScored: true }, peers: { intlLongerTermPlacement: true } }, 'scoring.internationalStyleScored')).toBeNull();
    expect(buildSettings({ peers: { intlLongerTermPlacement: true } }).peers.intlLongerTermPlacement).toBe(true);
  });
});

describe('the name rule reads an index fund\'s tracked index, as the placement does', () => {
  it('without a tracked index, exactly the name rule without the setting', () => {
    for (const [name, narrow] of [['Test International Value Fund', null], ['Test Fund', 'MSCI EAFE Growth Index'], ['Test Growth and Income Fund', null], ['Test Fund', null]] as const)
      expect(namedStyleOf(name, narrow, null)).toBe(styleNamed(name, narrow));
  });
  it('an index fund\'s tracked index is read first, as the placement reads an index fund\'s own index first', () => {
    expect(namedStyleOf('iShares MSCI EAFE ETF', null, 'MSCI EAFE Value Index')).toBe('VALUE');
    expect(namedStyleOf('Test International Value Fund', null, 'MSCI EAFE Growth Index')).toBe('GROWTH');
    expect(namedStyleOf('Test International Value Fund', null, 'MSCI EAFE Index')).toBe('VALUE');
  });
});

describe('a "borderline style" mark for international funds, information only', () => {
  it('the margins are settings and the rule carries them', () => {
    expect(settings.scoring.intlBorderlineSizePoints).toBe(2);
    expect(settings.scoring.intlBorderlineTilt).toBe(0.04);
    expect(rule.borderline).toEqual({ sizePoints: 2, tilt: 0.04 });
  });
  it('a reading near the size line or a style line is marked, whether it passes or fails; a reading away from them is not', () => {
    const nearSize = intlStyleFor(on, 'INTL_LARGE_VALUE', reading(69, -0.3), ASOF, rule, null)!;
    expect(nearSize.consistent).toBe(true);
    expect(nearSize.borderline).toBe(true);
    expect(nearSize.note).toMatch(/\. Borderline style, for information only: size 69\.0 is within 2 points of the large-company line at 70$/);
    const nearTilt = intlStyleFor(on, 'INTL_LARGE_BLEND', reading(40, -0.22), ASOF, rule, null)!;
    expect(nearTilt.consistent).toBe(false);
    expect(nearTilt.note).toMatch(/\. Borderline style, for information only: style tilt -0\.22 is within 0\.04 of the value and blend line at -0\.20$/);
    expect(intlStyleFor(on, 'INTL_LARGE_GROWTH', reading(40, 0.17), ASOF, rule, null)!.note).toMatch(/style tilt 0\.17 is within 0\.04 of the blend and growth line at 0\.20$/);
    const away = intlStyleFor(on, 'INTL_LARGE_VALUE', reading(40, -0.3), ASOF, rule, null)!;
    expect(away.borderline).toBe(false);
    expect(away.note).not.toMatch(/Borderline/);
  });
  it('the score run\'s step carries the mark, and it costs nothing', () => {
    const readings = new Map<string, IntlReading>([['S_I', reading(69, -0.3)]]);
    const st = styleWithInternational({ styleConsistent: null, styleNote: null, styleBorderline: false }, on, 'INTL_LARGE_VALUE', 'S_I', readings, ASOF, rule, null);
    expect(st.styleBorderline).toBe(true);
    const inp = (o: Partial<ScoreInput>): ScoreInput => ({ classId: 'x', seriesId: 'S_I', groupCode: 'INTL_LARGE_VALUE', isRegistered: true, historyMonths: 60, returns: Array.from({ length: 60 }, (_, i) => 0.008 + 0.002 * Math.sin(i)), benchmark: Array.from({ length: 60 }, (_, i) => 0.007 + 0.001 * Math.cos(i)), riskFree: Array(60).fill(0.003), netExpenseRatio: 0.005, netAssets: 500e6, managerTenureYears: 10, outsideAssetClassPct: 2, styleConsistent: true, styleBorderline: false, ...o });
    const marked = scoreGroup([inp(st)], on)[0]!; const plain = scoreGroup([inp({ styleNote: st.styleNote })], on)[0]!;
    expect(marked.criteria.find((c) => c.key === 'style')!.borderline).toBe(true);
    expect(marked.points).toBe(plain.points);
  });
  it('switched off by setting a margin to 0', () => {
    const none = intlStyleRuleOf(peers, { ...on, intlBorderlineSizePoints: 0, intlBorderlineTilt: 0 });
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(69, -0.3), ASOF, none, null)!.borderline).toBe(false);
  });
});

describe('the sentences rewritten', () => {
  const FIG = (size: string, tilt: string) => `size ${size} (0 is the largest company; large companies run up to 70, on a scale made from the stocks of the index funds ACWX, SCZ and VSS) and style tilt ${tilt} (each stock counts -1 if only the value index fund EFV holds it, +1 if only the growth index fund EFG holds it, and in between if both hold it; blend within 0.20 of zero); 85% of its foreign stock value matched for size and 80% for style`;
  it('the tilt is explained and the reference funds are named, passing and failing', () => {
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.3), ASOF, rule, null)!.note).toBe(`Holdings for June 2026 read international large-company value, the box of the fund's peer group: ${FIG('30.0', '-0.30')}`);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.3), ASOF, rule, null)!.note).toBe(`Holdings for June 2026 read international large-company growth; the fund's peer group is international large-company value: ${FIG('30.0', '0.30')}`);
  });
  it('a fund passed by its name says on which side of zero its tilt is', () => {
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.05), ASOF, rule, 'VALUE')!.note).toBe(`Holdings for June 2026 read international large-company value, the box of the fund's peer group: ${FIG('30.0', '-0.05')}; value by its own name or index: its style tilt, -0.05, is within the blend range on the value side of zero, and the international placement takes such a name at its word, so it counts as value`);
    expect(intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, 0.05), ASOF, rule, 'VALUE')!.note).toMatch(/; value by its own name or index: its style tilt, 0\.05, is on the growth side of zero by no more than 0\.10, which the international placement allows a fund so named, so it counts as value$/);
    expect(intlStyleFor(on, 'INTL_LARGE_GROWTH', reading(30, 0), ASOF, rule, 'GROWTH')!.note).toMatch(/; growth by its own name or index: its style tilt, 0\.00, is within the blend range, and the international placement takes such a name at its word, so it counts as growth$/);
    const hair = intlStyleFor(on, 'INTL_LARGE_VALUE', reading(30, -0.003), ASOF, rule, 'VALUE')!.note;
    expect(hair).not.toMatch(/-0\.00/);
    expect(hair).toMatch(/its style tilt, 0\.00, is within the blend range, and/);
  });
  it('a fund merged into one of the three groups says why it is not judged, not "not measured for this group"', () => {
    const v = intlStyleFor(on, 'INTL_LARGE_BLEND', reading(95, 0.9, { merged_from: 'INTL_REGION' }), ASOF, rule, null)!;
    expect(v).toMatchObject({ consistent: null, frame: 'not-measured', note: 'Not measured: the fund is in this peer group only because its own group, "International stocks, single country or region", has too few funds; it is not judged against a group of another size or style' });
  });
});

describe('the holdings block stops printing U.S. size and style figures for international funds (its own setting, off)', () => {
  it('the setting is off; the international stock groups and emerging markets are the funds it covers', () => {
    expect(settings.reports.internationalUsFiguresHidden).toBe(false);
    for (const g of ['INTL_LARGE_VALUE', 'INTL_SMALL_MID_BLEND', 'INTL_REGION', 'EMERGING']) { expect(usFiguresHiddenFor(g, true), g).toBe(true); expect(usFiguresHiddenFor(g, false), g).toBe(false); }
    for (const g of ['US_LARGE_BLEND', 'GLOBAL', 'BOND_CORE', null]) expect(usFiguresHiddenFor(g, true), String(g)).toBe(false);
  });
});
