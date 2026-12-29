import { describe, expect, it } from 'vitest';
import { currentStep, dataComing, loadLine, stagePercent, stepCount, stepShare, worksAlready } from '../src/lib/load';
import type { LoadState, LoadStep } from '../src/lib/types';

const step = (more: Partial<LoadStep>): LoadStep => ({ id: 'a', stage: 1, label: 'Fund names', state: 'waiting', done: 0, total: 0, unit: 'funds', startedAt: null, seconds: null, message: null, ...more });
const load = (more: Partial<LoadState>): LoadState => ({ state: 'running', stage: 1, usable: false, startedAt: null, retryAt: null, elapsedSeconds: 0, message: null, steps: [], ...more });

describe('progress', () => {
  it('counts one step, also when its size is unknown or wrong', () => {
    expect(stepShare(step({ state: 'running', done: 5, total: 20 }))).toBe(0.25);
    expect(stepShare(step({ state: 'running', done: 25, total: 20 }))).toBe(1);
    expect(stepShare(step({ state: 'running' }))).toBe(0);
    expect(stepShare(step({ state: 'skipped' }))).toBe(1);
  });
  it('counts a part from its own steps, and says 100 only when all is done', () => {
    const steps = [step({ state: 'done' }), step({ id: 'b', state: 'running', done: 1, total: 2 }), step({ id: 'c', stage: 2 })];
    expect(stagePercent(steps, 1)).toBe(75);
    expect(stagePercent(steps, 2)).toBe(0);
    expect(stagePercent(undefined, 1)).toBe(0);
    expect(stagePercent([step({ state: 'running', done: 999, total: 1000 })], 1)).toBe(99);
  });
  it('writes the count of a step', () => {
    expect(stepCount(step({}))).toBe('Waiting');
    expect(stepCount(step({ state: 'running' }))).toBe('Starting');
    expect(stepCount(step({ state: 'running', done: 1200, total: 30000 }))).toBe('1,200 of 30,000 funds');
    expect(stepCount(step({ state: 'done', done: 30000, total: 30000 }))).toBe('30,000 funds');
    expect(['months', 'fund companies', 'files'].map((unit) => stepCount(step({ state: 'done', done: 1, total: 1, unit })))).toEqual(['1 month', '1 fund company', '1 file']);
    expect(stepCount(step({ state: 'done' }))).toBe('Done');
    expect(stepCount(step({ state: 'failed' }))).toBe('Stopped');
    expect(stepCount(step({ state: 'skipped' }))).toBe('Left out');
  });
  it('finds the step that runs or stopped', () => {
    expect(currentStep(load({ steps: [step({ state: 'done' }), step({ id: 'b', state: 'failed' })] }))?.id).toBe('b');
    expect(currentStep(null)).toBeUndefined();
  });
});

describe('what the pages say', () => {
  it('says nothing when all is loaded or nothing is known', () => {
    expect(loadLine(null)).toBeNull();
    expect(loadLine(load({ state: 'done' }))).toBeNull();
    expect(dataComing(null)).toBe(false);
    expect(dataComing(load({ usable: true }))).toBe(true);
  });
  it('has a line for each other state', () => {
    expect(loadLine(load({ state: 'failed', message: 'No connection.' }))).toMatchObject({ variant: 'error', text: 'No connection.' });
    expect(loadLine(load({ state: 'paused' }))?.variant).toBe('warning');
    expect(loadLine(load({ state: 'not-started' }))?.title).toContain('not started');
    expect(loadLine(load({}))?.title).toBe('The first load is running.');
    expect(loadLine(load({ usable: true }))?.title).toBe('Older history is still loading.');
  });
  it('knows what already works', () => {
    const ready = (l: LoadState) => worksAlready(l).map((w) => w.ready);
    expect(ready(load({}))).toEqual([false, false, false, false]);
    expect(ready(load({ steps: [step({ state: 'done' })] }))).toEqual([true, false, false, false]);
    expect(ready(load({ usable: true }))).toEqual([true, true, true, false]);
    expect(ready(load({ state: 'done' }))).toEqual([true, true, true, true]);
  });
});
