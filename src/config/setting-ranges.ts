export interface SettingRange { min: number; max: number; aboveMin?: boolean; what: string }

/** First match wins. Each rule names the settings it covers by the end of their path. */
export const SETTING_RANGES: Array<[RegExp, SettingRange]> = [
  // ranks, percentiles and score limits: 0 to 100
  [/(?:Rank\dyMax|PercentileMax|ScoreMax|\.scoreLimit|\.scoreWithinPoints)$/, { min: 0, max: 100, what: 'a number from 0 to 100' }],
  // points taken off a score: 0 to 100
  [/Points$/, { min: 0, max: 100, what: 'a number of points from 0 to 100' }],
  // an option's cover of a fund's net assets, written as percent, which passes 100% on purpose
  [/CoverPct$/, { min: 0, max: 1_000, what: 'a percentage from 0 to 1,000' }],
  // a fund's exposure through derivatives, as percent of its net assets, which passes 100% on purpose
  [/ExposurePct$/, { min: 0, max: 1_000, what: 'a percentage of net assets from 0 to 1,000' }],
  // percentages written as percent (70 is 70%): 0 to 100
  [/(?:Pct|PctPerYear|PctPerYearInternational|PctPerYearEmerging|MinPlusPct|SharePct)$/, { min: 0, max: 100, what: 'a percentage from 0 to 100' }],
  // shares written as a fraction (0.8 is 80%): 0 to 1
  [/\.minCoverage$/, { min: 0, max: 1, what: 'a share from 0 to 1 (1 is 100%)' }],
  // a margin in years, which may be 0
  [/MarginYears$/, { min: 0, max: 2, what: 'a number of years from 0 to 2' }],
  // years, months and days: above 0, at most 1,200
  [/(?:Years|Months|Days)$/, { min: 0, aboveMin: true, max: 1_200, what: 'a number above 0 and at most 1,200' }],
  // counts that must be at least one: report counts, fund counts
  [/(?:MinReports|\.minFunds)$/, { min: 0, aboveMin: true, max: 1_000, what: 'a number above 0 and at most 1,000' }],
  // other counts: 0 or more
  [/(?:Count|MinErrors)$/, { min: 0, max: 100_000, what: 'a number from 0 to 100,000' }],
  // dollar amounts and fund-size lines: 0 or more
  [/^scoring\.assetsThreshold\w+$/, { min: 0, max: 1_000_000_000_000, what: 'a number of dollars from 0 to 1,000,000,000,000' }],
  // the SEC's own limit is 10 requests a second; this program stays under it
  [/^data\.secMaxRps$/, { min: 0, aboveMin: true, max: 8, what: 'a number above 0 and at most 8' }],
];

/** Pure: why a numeric setting's new value is refused, or null. A value that is not a number is left to the schema. */
export function settingRangeProblem(key: string, value: unknown): string | null {
  if (typeof value !== 'number') return null;
  if (!Number.isFinite(value)) return 'it must be a finite number.';
  const rule = SETTING_RANGES.find(([re]) => re.test(key))?.[1];
  if (!rule) return null;
  const low = rule.aboveMin ? value <= rule.min : value < rule.min;
  return low || value > rule.max ? `it must be ${rule.what}.` : null;
}
