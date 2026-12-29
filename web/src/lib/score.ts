import type { Criterion, Test } from './types';

export interface ScoreStep { readonly from: number; readonly to: number; readonly fill: string; readonly ink: string }
/** The colour behind a Fund Score, from the best quarter of a peer group to the last. */
export const SCORE_STEPS: readonly ScoreStep[] = [
  { from: 1, to: 25, fill: 'var(--sf-green-90)', ink: 'var(--sf-neutral-10)' },
  { from: 26, to: 50, fill: 'var(--sf-blue-90)', ink: 'var(--sf-neutral-10)' },
  { from: 51, to: 75, fill: 'var(--es-score-third)', ink: 'var(--sf-neutral-10)' },
  { from: 76, to: 100, fill: 'var(--sf-red-90)', ink: 'var(--sf-red-40)' },
];
export function scoreStep(score: number | null | undefined): ScoreStep | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  const s = Math.min(100, Math.max(1, Math.round(score)));
  return SCORE_STEPS.find((x) => s <= x.to) ?? null;
}
/** What the number means, for people who cannot see the colour. */
export function scoreWords(score: number | null | undefined): string {
  const step = scoreStep(score);
  if (!step) return 'No Fund Score yet';
  const where = step.to === 25 ? 'best quarter' : step.to === 50 ? 'second quarter' : step.to === 75 ? 'third quarter' : 'last quarter';
  return `Fund Score ${Math.round(score!)}, in the ${where} of its peer group`;
}

/** The criteria that cost points, most first. */
export const costly = <T extends { readonly points: number }>(all: readonly T[] | null | undefined): T[] => [...(all ?? [])].filter((c) => c.points > 0).sort((a, b) => b.points - a.points);

/** How one line of the score came out. */
export function criterionResult(c: Pick<Criterion, 'pass' | 'points' | 'borderline'>): { readonly label: string; readonly tone: 'success' | 'error' | 'warning' | 'default' } {
  if (c.pass === null) return c.points > 0 ? { label: 'No data', tone: 'warning' } : { label: 'Not scored', tone: 'default' };
  if (c.borderline) return { label: 'Close call', tone: 'warning' };
  return c.points > 0 ? { label: 'Weak spot', tone: 'error' } : c.pass ? { label: 'Good', tone: 'success' } : { label: 'Below the middle', tone: 'default' };
}

export type TestWord = 'pass' | 'fail' | 'nodata' | 'info' | 'look';
export function testWord(t: Test): TestWord {
  if (t.review) return 'look';
  if (t.informational) return 'info';
  if (t.dataMissing) return 'nodata';
  return t.pass ? 'pass' : 'fail';
}
export const TEST_WORDS: Record<TestWord, { readonly label: string; readonly tone: 'success' | 'error' | 'warning' | 'default' }> = {
  pass: { label: 'Pass', tone: 'success' }, fail: { label: 'Fail', tone: 'error' }, nodata: { label: 'No data', tone: 'warning' }, info: { label: 'For information', tone: 'default' }, look: { label: 'Take a look', tone: 'warning' },
};
/** The result of a screen that sends its tests: failing only because data is missing is not a failure of the fund. */
export function screenWord(passed: boolean | null | undefined, tests: readonly Test[] | null | undefined): { readonly label: string; readonly tone: 'success' | 'error' | 'warning' | 'default' } {
  if (passed === null || passed === undefined) return { label: 'Not screened yet', tone: 'default' };
  const words = (tests ?? []).map(testWord);
  if (passed) return words.includes('look') ? TEST_WORDS.look : TEST_WORDS.pass;
  return words.length > 0 && !words.includes('fail') && words.includes('nodata') ? { label: 'Data missing', tone: 'warning' } : TEST_WORDS.fail;
}

const YEARLY = new Set(['shortfall', 'suite_shortfall']);
/** The yearly tracking limit a screen used, for example "0.35% a year (U.S. stock and bond index funds)". */
export function trackingLimit(tests: readonly Test[] | null | undefined): string | null {
  const t = tests?.find((x) => YEARLY.has(x.key) && x.limit !== null && x.limitKind);
  return t ? `${Math.abs(t.limit!).toFixed(2)}% a year (${t.limitKind})` : null;
}
/** Said next to a score that the limit does not apply to. */
export const scoreExempt = (tests: readonly Test[] | null | undefined): boolean => tests?.some((t) => t.key === 'score' && t.exempt === true) ?? false;
