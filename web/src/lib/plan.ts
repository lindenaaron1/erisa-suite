import { date, fundNameOf, plainDates, plural, today } from './show';
import type { Plan, PlanFund, PlanScreen, ScreenRow } from './types';

/**
 * Today for everything about the plan: the server's day, because the server decides by it who is in the screen. The
 * browser's own day can be another one, when the server stands in another time zone. Until the plan is here, the browser's.
 */
export const planDay = (plan: Pick<Plan, 'today'> | null | undefined, here: () => string = today): string => plan?.today ?? here();

/** A fund is part of the line-up from its first day on. `to` is the day it left: the first day it is no longer part of it. */
export const inPlanOn = (f: Pick<PlanFund, 'from' | 'to'>, day: string): boolean => (f.from === null || f.from <= day) && (f.to === null || f.to > day);
export type When = 'now' | 'later' | 'past';
export const planWhen = (f: Pick<PlanFund, 'from' | 'to'>, day: string): When => (f.to !== null && f.to <= day ? 'past' : f.from !== null && f.from > day ? 'later' : 'now');
export const datesProblem = (from: string | null, to: string | null): string | null => (from && to && to < from ? 'It cannot leave the plan before its first day.' : null);

/** "Jan 2, 2015 to Mar 31, 2020": the times a fund was in the plan before. */
export const earlierWords = (f: Pick<PlanFund, 'earlier'>): string => f.earlier.map((e) => (e.from ? `${date(e.from)} to ${date(e.to)}` : `until ${date(e.to)}`)).join('; ');
/** What removing a fund does, said before it is done. A fund with written decisions can only leave. */
export function removeWords(f: Pick<PlanFund, 'decisions' | 'to'>, day: string): { readonly erase: boolean; readonly label: string; readonly text: string } {
  if (f.decisions === 0) return { erase: true, label: 'Remove', text: 'This erases the fund from your plan with its dates, its note, the results of its earlier screens and its entries on the watch list. If the fund was really in your plan, set the day it left instead: then everything stays.' };
  const wrote = `You wrote ${plural(f.decisions, 'decision or note', 'decisions and notes')} about this fund. They are the record of your plan, so the fund can't be erased.`;
  return planWhen({ from: null, to: f.to }, day) === 'past' ? { erase: false, label: 'Change its dates', text: `${wrote} It is no longer in your plan, and everything about it stays on file.` }
    : { erase: false, label: 'Set the day it left', text: `${wrote} You can set the day it left the plan. It is no longer screened from that day on, and everything about it stays on file.` };
}

export interface Counts { readonly pass: number; readonly look: number; readonly fail: number; readonly none: number }
export const countResults = (rows: readonly Pick<ScreenRow, 'result'>[]): Counts => rows.reduce<Counts>((c, r) => ({ ...c, [r.result]: c[r.result] + 1 }), { pass: 0, look: 0, fail: 0, none: 0 });
const ORDER = { fail: 0, look: 1, none: 2, pass: 3 } as const;
/** What needs attention first, then the highest score. */
export const byNeed = (rows: PlanScreen['rows']): ScreenRow[] => [...rows].sort((a, b) => ORDER[a.result] - ORDER[b.result] || (b.score ?? 0) - (a.score ?? 0) || fundNameOf(a.name, a.ticker).localeCompare(fundNameOf(b.name, b.ticker)));
/** Why a fund came out as it did. Only a fund that passes may say so. */
export const whyWords = (r: Pick<ScreenRow, 'result' | 'reasons' | 'note'>): string => plainDates(r.reasons.join(' ')) || (r.result === 'pass' ? (r.note ? `Passed. ${r.note}` : 'Passed every test.') : '');
/** "1 of 1,973 (shared by 438)": the numbers are share classes. */
export const placeWords = (r: Pick<ScreenRow, 'rank' | 'peers' | 'sharing'>): string => (r.rank === null || r.peers === null ? '—' : `${r.rank.toLocaleString('en-US')} of ${r.peers.toLocaleString('en-US')}${(r.sharing ?? 1) > 1 ? ` (shared by ${r.sharing!.toLocaleString('en-US')})` : ''}`);
/** Only what was changed here, so that a second window with an older plan does not put its own words back. */
export const planChanges = (plan: Pick<Plan, 'name' | 'notes'>, name: string, notes: string): { name?: string; notes?: string | null } => ({
  ...(name.trim() !== plan.name ? { name: name.trim() } : {}),
  ...(notes.trim() !== (plan.notes ?? '') ? { notes: notes.trim() || null } : {}),
});
