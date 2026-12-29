// When a month counts as covered by returns, so that it can be scored and shown.
import type { TiingoPlan } from '../vendors/budget.js';

/**
 * The share a month needs when its returns come from the funds' own reports to the SEC alone. A fund reports three
 * months at a time, for the quarter of its own year, so a month's returns arrive in three lots over three months. The
 * month with two of the three lots holds about 81% of the share classes: at 80% it would count or not by a hair, with
 * a fifth of every peer group missing from the ranks. It waits for its third lot.
 */
export const REPORTS_ONLY_MIN_COVERAGE = 0.9;

/**
 * Pure: the share of the best recent month's share classes that a month needs to count as covered. With Tiingo's
 * business plan the prices fill the newest months for every class with a ticker (about 83% of all classes), and the
 * setting (80% as shipped) lets such a month in. Without it REPORTS_ONLY_MIN_COVERAGE holds, or the setting when that
 * asks for more.
 */
export function coverageNeeded(setting: number, plan: TiingoPlan | undefined): number {
  return plan === 'business' ? setting : Math.max(setting, REPORTS_ONLY_MIN_COVERAGE);
}
