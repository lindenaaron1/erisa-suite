import { plural } from './show';
import type { LoadState, LoadStep } from './types';

/** Shares of one step, 0 to 1. A step whose size is not known yet counts as nothing done. */
export function stepShare(s: Pick<LoadStep, 'state' | 'done' | 'total'>): number {
  if (s.state === 'done' || s.state === 'skipped') return 1;
  return s.total > 0 ? Math.min(1, Math.max(0, s.done / s.total)) : 0;
}
/** All steps of a stage together, 0 to 100. */
export function stagePercent(steps: readonly LoadStep[] | undefined, stage: 1 | 2): number {
  const mine = (steps ?? []).filter((s) => s.stage === stage);
  return mine.length === 0 ? 0 : Math.floor((mine.reduce((sum, s) => sum + stepShare(s), 0) / mine.length) * 100);
}
/** The server's word for one of them: "months" is "month". */
const one = (unit: string): string => (unit === 'companies' || unit === 'fund companies' ? unit.replace(/ies$/, 'y') : /[a-z]s$/.test(unit) ? unit.slice(0, -1) : unit);
export function stepCount(s: LoadStep): string {
  if (s.state === 'waiting') return 'Waiting';
  if (s.state === 'skipped') return 'Left out';
  if (s.total <= 0) return s.state === 'done' ? 'Done' : s.state === 'failed' ? 'Stopped' : 'Starting';
  return s.state === 'done' ? plural(s.total, one(s.unit), s.unit) : `${s.done.toLocaleString('en-US')} of ${plural(s.total, one(s.unit), s.unit)}`;
}
export const currentStep = (l: LoadState | null | undefined): LoadStep | undefined => l?.steps?.find((s) => s.state === 'running') ?? l?.steps?.find((s) => s.state === 'failed');

export const loadActive = (l: LoadState | null | undefined): boolean => l?.state === 'running' || l?.state === 'paused' || l?.state === 'failed' || l?.state === 'not-started';
/** True while a page may be empty only because its data has not arrived. */
export const dataComing = (l: LoadState | null | undefined): boolean => l !== null && l !== undefined && l.state !== 'done';

/** One line about the load for the top of a page; null when there is nothing to say. */
export function loadLine(l: LoadState | null | undefined): { readonly variant: 'info' | 'warning' | 'error'; readonly title: string; readonly text: string } | null {
  if (!l || l.state === 'done') return null;
  if (l.state === 'failed') return { variant: 'error', title: 'The first load stopped.', text: l.message ?? 'Open the progress view to try again.' };
  if (l.state === 'paused') return { variant: 'warning', title: 'The load is paused.', text: l.message ?? 'It goes on when you start it again.' };
  if (l.state === 'not-started') return { variant: 'info', title: 'The first load has not started yet.', text: 'Fund data comes in after it starts.' };
  if (!l.usable) return { variant: 'info', title: 'The first load is running.', text: 'Funds and first scores appear here as they arrive.' };
  return { variant: 'info', title: 'Older history is still loading.', text: 'Everything works. Scores may change a little when it is complete.' };
}

/** What a person can do already, by the steps that are done. */
export function worksAlready(l: LoadState | null | undefined): ReadonlyArray<{ readonly label: string; readonly ready: boolean; readonly to: string }> {
  const first = (l?.steps ?? []).filter((s) => s.stage === 1);
  const some = first.some((s) => s.state === 'done');
  const usable = l?.usable === true || l?.state === 'done';
  return [
    { label: 'Search for funds and make your plan', ready: usable || some, to: '/plan' },
    { label: 'See Fund Scores and compare funds', ready: usable, to: '/funds' },
    { label: "Screen your plan's funds and make a report", ready: usable, to: '/reports' },
    { label: 'See the full history of every fund', ready: l?.state === 'done', to: '/jobs' },
  ];
}
