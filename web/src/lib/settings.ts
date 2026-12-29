// The settings a person can change, with plain words. A setting the server does not send is left out, one that is not listed here stands under "Other settings".
import type { SettingRow } from './types';
import { readable } from './words';

/** `groups`: a list of peer groups, kept as their codes and shown and chosen by their names. */
export type SettingKind = 'percent' | 'percentile' | 'years' | 'months' | 'days' | 'points' | 'count' | 'yesno' | 'choice' | 'number' | 'text' | 'list' | 'groups';
export interface SettingWords { readonly path: string; readonly label: string; readonly help: string; readonly kind: SettingKind; readonly choices?: ReadonlyArray<{ readonly value: string; readonly label: string }> }
export interface SettingGroup { readonly id: string; readonly title: string; readonly intro: string; readonly settings: readonly SettingWords[] }

const s = (path: string, kind: SettingKind, label: string, help = '', choices?: SettingWords['choices']): SettingWords => ({ path, kind, label, help, ...(choices ? { choices } : {}) });

export const SETTING_GROUPS: readonly SettingGroup[] = [
  {
    id: 'screen', title: 'Screen: all funds', intro: 'The tests that every fund gets.', settings: [
      s('screening.scoreLimit', 'percentile', 'Highest Fund Score', 'A fund with a higher Fund Score than this fails.'),
      s('screening.expenseRatioPeerPercentileMax', 'percentile', 'Highest cost percentile', '50 means: not more expensive than the middle fund of its peer group.'),
      s('screening.flagDistributionFees', 'yesno', 'Point out 12b-1 fees', 'Shows a note on funds with a yearly fee for selling them.'),
      s('screening.fiveYearTestMinYears', 'years', 'Years before the 5-year test counts', 'A younger fund is judged on its 3-year record.'),
    ],
  },
  {
    id: 'active', title: 'Screen: active funds', intro: 'For funds whose managers choose the investments.', settings: [
      s('screening.activeRank3yMax', 'percentile', 'Highest 3-year return percentile', '50 means: at least as good as the middle fund of its peer group.'),
      s('screening.activeRank5yMax', 'percentile', 'Highest 5-year return percentile', '50 means: at least as good as the middle fund of its peer group.'),
      s('screening.activeMinYears', 'years', 'Fewest years since the fund began', 'A younger fund fails this test.'),
    ],
  },
  {
    id: 'index', title: 'Screen: index funds', intro: 'For funds that copy a market index.', settings: [
      s('screening.indexScoreAboveLimit', 'choice', 'Index fund above the highest Fund Score', 'What the screen says about it.', [{ value: 'review', label: 'Take a look' }, { value: 'fail', label: 'Fail' }]),
      s('screening.popularIndexException', 'yesno', 'Leave out the score test for popular indexes', 'An index fund on a well-known index passes on its cost and on how closely it follows the index.'),
      s('screening.indexTrailingMaxPctPerYear', 'percent', 'Most it may trail its index: U.S. stocks and bonds', 'Each year, over 3 years.'),
      s('screening.indexTrailingMaxPctPerYearInternational', 'percent', 'Most it may trail its index: foreign stocks', 'Each year, over 3 years.'),
      s('screening.indexTrailingMaxPctPerYearEmerging', 'percent', 'Most it may trail its index: emerging markets', 'Each year, over 3 years.'),
      s('screening.indexTrackingErrorMax', 'percent', 'Highest tracking error', "How much the fund's returns may swing around its index, over 3 years."),
      s('screening.indexMinYears', 'years', 'Fewest years since the fund began', 'A younger fund fails this test.'),
    ],
  },
  {
    id: 'other', title: 'Screen: money market and target-date funds', intro: 'These two kinds have their own limits.', settings: [
      s('screening.cashRank3yMax', 'percentile', 'Money market: highest 3-year return percentile', 'Lower is stricter.'),
      s('screening.cashRank5yMax', 'percentile', 'Money market: highest 5-year return percentile', 'Lower is stricter.'),
      s('screening.cashMinYears', 'years', 'Money market: fewest years since the fund began', 'A younger fund fails this test.'),
      s('screening.tdfRank3yMax', 'percentile', 'Target-date: highest 3-year return percentile', 'Compared with funds of the same target year.'),
      s('screening.tdfScoreMax', 'percentile', 'Target-date: highest Fund Score', 'A fund with a higher score fails this test.'),
      s('screening.tdfPassOneOfTwo', 'yesno', 'Target-date: one of the two is enough', 'The fund passes with a good 3-year return or a good Fund Score.'),
    ],
  },
  {
    id: 'score', title: 'Fund Score', intro: 'How many points each weak spot costs. A change counts from the next time the scores are worked out.', settings: [
      s('scoring.minHistoryMonths', 'months', 'Months of returns a score needs', 'A younger fund gets no score.'),
      s('scoring.managerChange1yPoints', 'points', 'Managers in charge under 1 year', 'The longest-serving manager began less than a year ago.'),
      s('scoring.managerChange2yPoints', 'points', 'Managers in charge under 2 years', 'The longest-serving manager began 1 to 2 years ago.'),
      s('scoring.expenseTopQuartilePoints', 'points', 'Cost in the most expensive quarter', 'Its expense ratio is among the highest 25% of its peer group.'),
      s('scoring.assetsUnder75mPoints', 'points', 'Small fund', 'The fund has less than $75 million.'),
      s('scoring.assetsUnder50mPoints', 'points', 'Very small fund', 'The fund has less than $50 million.'),
      s('scoring.compositionPoints', 'points', 'Holds too much outside its own kind', 'It holds more of another kind than the next line allows.'),
      s('scoring.compositionMaxOutsidePct', 'percent', 'Most it may hold outside its own kind', 'For example bonds in a stock fund.'),
      s('scoring.styleScored', 'yesno', 'Check that the style stays the same', 'Whether the newest holdings still fit the peer group.'),
      s('scoring.stylePoints', 'points', 'Style no longer fits the peer group', 'The holdings of the fund have moved away from its peer group.'),
    ],
  },
  {
    id: 'alerts', title: 'Alerts', intro: 'When the daily check writes an alert for one of your funds.', settings: [
      s('alerts.trail1dPct', 'percent', 'Behind its index in one day by', 'The fund does worse than its index by more than this.'),
      s('alerts.trail1mPct', 'percent', 'Behind its index in one month by', 'The fund does worse than its index by more than this.'),
      s('alerts.trackingErrorRiseThreshold', 'percent', 'Tracking error up by', 'The last 20 trading days, compared with the 60 before.'),
      s('alerts.stalePriceDays', 'days', 'Newest price older than', 'In business days.'),
    ],
  },
  {
    id: 'data', title: 'Data', intro: 'How the program gets and checks its data.', settings: [
      s('peers.minFunds', 'count', 'Fewest funds in a peer group', 'Smaller groups are joined with a similar one.'),
      s('data.secMaxRps', 'count', 'Requests to the SEC each second', 'At most 8.'),
      s('data.returnCrossCheckTolerancePct', 'percent', 'Difference between two sources that is pointed out', 'For the return of one month.'),
    ],
  },
];
/** Settings with fixed answers that have no words of their own above. */
const ANSWERS: Readonly<Record<string, readonly string[]>> = {
  'screening.defaultTriggerSet': ['score_limit', 'no_score_limit'], 'scoring.percentileMethod': ['rank-fraction', 'rank-fraction-up', 'rank-min'], 'scoring.criterionPercentileMethod': ['rank-fraction', 'rank-fraction-up', 'rank-min'],
  'scoring.tieMethod': ['average', 'min', 'max'], 'peers.sizeScale': ['anchored', 'fixed'], 'peers.bondDurationLines': ['fixed', 'anchored'], 'peers.muniMaturityLines': ['anchored', 'fixed'], 'peers.allocationShareBasis': ['stocks-bonds-cash', 'stocks-bonds'],
};
const AREA: Readonly<Record<string, string>> = { screening: 'Screen', scoring: 'Fund Score', peers: 'Peer groups', alerts: 'Alerts', reports: 'Reports', data: 'Data' };
const LONG: Readonly<Record<string, string>> = { intl: 'international', pct: 'percent', muni: 'municipal', deriv: 'derivatives', tdf: 'target-date', us: 'U.S.', sec: 'SEC', nport: 'N-PORT' };
/** "peers.intlLargeMaxPct" becomes "International large max percent". */
export function pathWords(path: string): string {
  const inside = path.split('.').slice(1).join(' ') || path;
  const text = inside.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/\s+/).map((w) => LONG[w.toLowerCase()] ?? w.toLowerCase()).join(' ');
  return readable(text);
}
/** Words for a setting without its own: its name, and a kind that follows from its value. */
export function plainWords(row: Pick<SettingRow, 'path' | 'value' | 'default'>): SettingWords {
  const v = row.default ?? row.value;
  const kind: SettingKind = ANSWERS[row.path] ? 'choice' : typeof v === 'boolean' ? 'yesno' : Array.isArray(v) ? (/Groups$/.test(row.path) ? 'groups' : 'list') : typeof v === 'string' ? 'text' : 'number';
  return { path: row.path, kind, label: pathWords(row.path), help: `${AREA[row.path.split('.')[0]!] ?? 'Program'}. Name in the program: ${row.path}`, ...(kind === 'choice' ? { choices: ANSWERS[row.path]!.map((value) => ({ value, label: readable(value) })) } : {}) };
}
/** A typed list as the server wants it: numbers where the standard has numbers. Null when a number is not one. */
export function listFrom(text: string, like: unknown): ReadonlyArray<string | number> | null {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  if (!Array.isArray(like) || typeof like[0] !== 'number') return parts;
  const numbers = parts.map(Number);
  return numbers.every(Number.isFinite) ? numbers : null;
}

const ALL = new Map(SETTING_GROUPS.flatMap((g) => g.settings.map((x) => [x.path, x] as const)));
export const settingWords = (path: string): SettingWords | undefined => ALL.get(path);
/** The words of a line in the list of changes: the setting's own, or those that follow from its name and its value. */
export const changeWords = (h: { readonly key: string; readonly old_value: unknown; readonly new_value: unknown }): SettingWords => settingWords(h.key) ?? plainWords({ path: h.key, value: h.new_value ?? h.old_value, default: null });
/** Whether two lists hold the same entries, in any order. */
export const sameEntries = (a: unknown, b: unknown): boolean => Array.isArray(a) && Array.isArray(b) && a.length === b.length && [...a].map(String).sort().join('\n') === [...b].map(String).sort().join('\n');

export interface ShownSetting extends SettingRow { readonly words: SettingWords }
export interface ShownGroup { readonly id: string; readonly title: string; readonly intro: string; readonly rows: readonly ShownSetting[] }
export function shownSettings(rows: readonly SettingRow[]): ShownGroup[] {
  const by = new Map(rows.map((r) => [r.path, r]));
  return SETTING_GROUPS.map((g) => ({
    id: g.id, title: g.title, intro: g.intro,
    rows: g.settings.flatMap((words) => { const row = by.get(words.path); return row ? [{ ...row, words }] : []; }),
  })).filter((g) => g.rows.length > 0);
}
/** Every other setting the server sends, in its order. */
export const otherSettings = (rows: readonly SettingRow[]): ShownSetting[] => rows.filter((r) => !ALL.has(r.path)).map((r) => ({ ...r, words: plainWords(r) }));

/** A long list in one line: the first three and how many more. */
const fewWords = (all: readonly string[], most: number): string => (all.length > most + 1 ? `${all.slice(0, most).join(', ')} and ${all.length - most} more` : all.join(', '));

const UNIT: Partial<Record<SettingKind, readonly [string, string]>> = { years: ['year', 'years'], months: ['month', 'months'], days: ['day', 'days'], points: ['point', 'points'] };
/** `groupNames`: the names of the peer groups by code; a code without a name stays as it is. `most`: how many entries of a list are written out. */
export function settingText(words: Pick<SettingWords, 'kind' | 'choices'> | undefined, value: unknown, groupNames?: ReadonlyMap<string, string>, most = 3): string {
  if (value === null || value === undefined) return 'Not set';
  if (words?.kind === 'groups' && Array.isArray(value)) return value.length ? fewWords(value.map((code) => groupNames?.get(String(code)) ?? String(code)), most) : 'None';
  if (words?.kind === 'yesno' || typeof value === 'boolean') return value === true || value === 'true' ? 'Yes' : 'No';
  if (words?.kind === 'choice') return words.choices?.find((c) => c.value === value)?.label ?? String(value);
  if (Array.isArray(value)) return value.length ? fewWords(value.map((v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v))), Math.max(most, 6)) : 'None';
  if (typeof value === 'object') return fewWords(Object.entries(value).map(([k, v]) => `${readable(k)}: ${Array.isArray(v) ? v.join(' to ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}`), most);
  const n = Number(value);
  if (!words || !Number.isFinite(n)) return String(value);
  const text = n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  if (words.kind === 'percent') return `${text}%`;
  const unit = UNIT[words.kind];
  return unit ? `${text} ${n === 1 ? unit[0] : unit[1]}` : text;
}
