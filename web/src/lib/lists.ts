import type { BestPick, Decision, JobRun } from './types';
import { tickersIn } from './universe';

/** Picks with a fund, groups without one, and what changed since the run before. A group no longer on the list is a change, not an empty group. */
export function splitPicks(picks: readonly BestPick[]): { readonly filled: BestPick[]; readonly empty: BestPick[]; readonly changed: BestPick[] } {
  return {
    filled: picks.filter((p) => p.class_id),
    empty: picks.filter((p) => !p.class_id && p.on_list !== false),
    changed: picks.filter((p) => p.change === 'added' || p.change === 'replaced' || p.change === 'removed'),
  };
}

/** Text that holds only tickers, not a menu copied with names and percentages. */
const onlyTickers = (text: string): boolean => text.split(/[\s,;]+/).filter(Boolean).every((t) => /^[A-Za-z][A-Za-z0-9.-]{0,11}$/.test(t)) && !/\b(fund|index|trust|class|shares)\b/i.test(text);
/** Typed tickers in capitals: the server skips small letters, because in a copied menu they are the words of a name. */
export const tickerText = (text: string): string => (onlyTickers(text) ? text.toUpperCase() : text);

export interface AddedFunds { readonly added?: readonly string[]; readonly already?: readonly string[]; readonly unmatched?: readonly string[] }
/** Typed tickers for which no fund was added, with those the server skipped because they cannot be a ticker. */
export function notFound(text: string, r: AddedFunds): string[] {
  const lost = [...(r.unmatched ?? [])];
  if (!onlyTickers(text)) return lost;
  const known = new Set([...(r.added ?? []), ...(r.already ?? []), ...lost]);
  return [...lost, ...new Set(tickersIn(text).filter((t) => !known.has(t)))];
}

/** The two lists the program makes again by itself: what a person puts on them would be gone the next time. */
export const madeByProgram = (purpose: string | null): boolean => purpose === 'best_funds' || purpose === 'popular_index';

/** The same decision saved more than once is shown once, with how often. */
export function groupRepeats(rows: readonly Decision[]): Array<Decision & { readonly times: number }> {
  const out = new Map<string, Decision & { times: number }>();
  for (const r of rows) {
    const key = JSON.stringify([r.decision, r.note.trim(), r.replacement_class_id ?? '']);
    const seen = out.get(key);
    if (seen) seen.times += 1; else out.set(key, { ...r, times: 1 });
  }
  return [...out.values()];
}

/** The last cell of a job's row: what was not done first, then the counts. */
export function runWords(j: Pick<JobRun, 'status' | 'row_counts' | 'message'>): string {
  const counts = Object.entries(j.row_counts ?? {}).map(([k, v]) => `${k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()} ${v.toLocaleString('en-US')}`).join(', ');
  if (j.status === 'partial' && j.message) return `Not complete: ${j.message}${counts ? ` (${counts})` : ''}`;
  return counts || (j.message ?? '');
}
