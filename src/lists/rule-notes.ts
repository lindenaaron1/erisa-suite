// The short notes beside a score or a test result: when the score limit does not apply, and the tracking limit used.
import type { Settings } from '../config/settings.js';
import { leveragedOrInverseNamed } from '../engine/classify.js';
import { defaultTerms, scoreLimitNoteOf, secMarkCounts, trackingLimitOf } from '../engine/screen.js';
import type { SheetColumn } from '../export/xlsx.js';
import { popularIndexOf } from './popular-index.js';

/** A screening result's tests, as stored or as just worked out. */
export type RuleTests = Array<{ key: string; limit: number | null; limitKind?: string; exempt?: boolean }> | null | undefined;

/** The sentence for a place that shows a score with no screening result behind it. */
export const POPULAR_INDEX_NOTE = 'Popular index fund: the score limit does not apply while it passes its index tracking and expense tests.';

export interface RuleNotes { /* "score limit does not apply: popular index fund", or null */ scoreLimitNote: string | null; /* "0.35% a year (U.S. index fund limit)", or null */ trackingLimit: string | null }

/** Pure: both notes of one screening result. */
export function ruleNotesOf(tests: RuleTests): RuleNotes {
  return { scoreLimitNote: scoreLimitNoteOf(tests), trackingLimit: trackingLimitOf(tests)?.text ?? null };
}

/**
 * The sentence for an index fund on a popular index, or null: only while the exception is on and there is a score limit.
 * It states the rule and does not say that the fund passed anything.
 */
export function popularIndexNoteOf(fundName: string | null | undefined, isIndexFund: boolean, screening: Settings['screening'], more: { indexTracked?: string | null; secMark?: boolean | null; censusIndex?: boolean | null } = {}): string | null {
  if (!isIndexFund || !popularIndexOf(fundName)) return null;
  const named = leveragedOrInverseNamed(fundName, more.indexTracked ?? null);
  if (named || secMarkCounts(more.secMark, more.censusIndex, named)) return null;
  if (screening.popularIndexException === false || defaultTerms(screening).scoreLimit === null) return null;
  return POPULAR_INDEX_NOTE;
}

/** The two columns every export with a score or a result carries, always last. */
export const RULE_NOTE_COLUMNS: SheetColumn[] = [
  { header: 'Score limit note', key: 'score_limit_note', width: 44 },
  { header: 'Tracking limit applied', key: 'tracking_limit_applied', width: 44 },
];

/** The two cells for one row; an empty cell where a note does not apply. */
export function ruleNoteCells(tests: RuleTests): { score_limit_note: string; tracking_limit_applied: string } {
  const n = ruleNotesOf(tests);
  return { score_limit_note: n.scoreLimitNote ?? '', tracking_limit_applied: n.trackingLimit ?? '' };
}
