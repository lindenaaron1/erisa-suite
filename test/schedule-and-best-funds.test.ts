import { describe, expect, it } from 'vitest';
import { BUNDLES, dueBundles, isDue, isOverdue, nextDue, planSteps, type LastRun } from '../src/scheduler/bundles.js';
import { chooseForGroup, isInternalClass, isLeveragedOrInverse, type Candidate } from '../src/lists/best-funds.js';

const run = (bundle: string, started: string, status = 'ok'): LastRun => ({ bundle, started_at: new Date(started), finished_at: new Date(started), status });

describe('scheduled bundles', () => {
  it('knows when each bundle is due and catches up after a missed day', () => {
    const now = new Date(2026, 10, 9, 19, 30);
    expect(isDue('daily', now, [])).toBe(true);
    expect(isDue('daily', now, [run('daily', '2026-11-09T19:05:00')])).toBe(false);
    expect(isDue('daily', new Date(2026, 10, 9, 18, 0), [run('daily', '2026-11-08T19:05:00')])).toBe(false);
    expect(isDue('daily', new Date(2026, 10, 9, 9, 0), [run('daily', '2026-11-07T19:05:00')])).toBe(true);
    expect(isDue('monthly', now, [])).toBe(true);
    expect(isDue('monthly', now, [run('monthly', '2026-11-02T19:10:00')])).toBe(false);
    expect(isDue('monthly', now, [run('monthly', '2026-10-02T19:10:00')])).toBe(true);
    expect(isDue('quarterly', now, [run('quarterly', '2026-10-05T19:00:00')])).toBe(false);
    expect(isDue('quarterly', new Date(2026, 9, 5, 19, 0), [])).toBe(true);
    expect(isDue('monthly', now, [{ bundle: 'monthly', started_at: new Date(2026, 10, 9, 19, 0), finished_at: null, status: 'running' }])).toBe(false);
  });
  it('runs light bundles first, then the monthly before the quarterly when both are due', () => {
    const now = new Date(2026, 9, 6, 19, 30);
    const names = dueBundles(now, []).map((b) => b.bundle);
    expect(names).toEqual(['daily', 'monthly', 'quarterly']);
    const afterMonthly = dueBundles(now, [run('monthly', '2026-10-02T19:05:00'), run('daily', '2026-10-06T19:05:00')]).map((b) => b.bundle);
    expect(afterMonthly).toEqual(['quarterly']);
  });
  it('computes the next due moment and overdue state', () => {
    const now = new Date(2026, 10, 9, 20, 0);
    expect(nextDue('daily', now, [run('daily', '2026-11-09T19:05:00')])).toEqual(new Date(2026, 10, 10, 19, 0));
    expect(nextDue('daily', now, [])).toEqual(new Date(2026, 10, 9, 19, 0));
    expect(nextDue('daily', new Date(2026, 10, 9, 9, 0), [])).toEqual(new Date(2026, 10, 8, 19, 0));
    expect(nextDue('monthly', now, [run('monthly', '2026-11-02T19:10:00')])).toEqual(new Date(2026, 11, 2, 19, 0));
    expect(nextDue('quarterly', now, [run('quarterly', '2026-10-05T19:10:00')])).toEqual(new Date(2027, 0, 5, 19, 0));
    expect(isOverdue('daily', new Date(2026, 10, 10, 16, 0), [])).toBe(true);
    expect(isOverdue('daily', new Date(2026, 10, 9, 23, 0), [])).toBe(false);
    expect(isOverdue('monthly', new Date(2026, 10, 6, 0, 0), [])).toBe(true);
    expect(isOverdue('monthly', new Date(2026, 10, 3, 0, 0), [])).toBe(false);
  });
  it('does not count a run that was stored while the computer\'s clock was ahead', () => {
    const now = new Date(2026, 10, 9, 19, 30);
    for (const status of ['ok', 'running', 'failed']) expect(isDue('daily', now, [run('daily', '2027-11-09T19:05:00', status)])).toBe(true);
    expect(nextDue('daily', now, [run('daily', '2027-11-09T19:05:00')])).toEqual(new Date(2026, 10, 9, 19, 0));
    // a clock set back by a minute or two changes nothing
    expect(isDue('daily', now, [run('daily', '2026-11-09T19:32:00')])).toBe(false);
  });
  it('the daily work is not good without the list of filings and the alerts; the steps after them still run', () => {
    const steps = BUNDLES.find((b) => b.bundle === 'daily')!.steps;
    const all = steps.map((s) => s.job);
    for (const job of ['daily-index', 'alerts']) {
      const r = planSteps(steps, (j) => j === job);
      expect([r.ok, r.steps.filter((s) => s.action === 'run').map((s) => s.job)]).toEqual([false, all]);
    }
    expect(planSteps(steps, (j) => j === 'nmfp-edgar').ok).toBe(true);
  });
});

describe('best funds list picks', () => {
  const c = (o: Partial<Candidate> & { class_id: string; series_id: string }): Candidate => ({ ticker: o.class_id, name: 'Fund', class_name: 'Inst', family: 'Family', group_code: 'G', score: 10, scored: true, net_expense_ratio: 0.005, net_assets: 1e9, has_distribution_fee: false, ips_passed: true, closed: false, ...o });
  it('picks the lowest score below the median in the cheapest clean class, with the stated tie-breaks', () => {
    const rows = [
      c({ class_id: 'A1', series_id: 'A', score: 12, net_expense_ratio: 0.004 }),
      c({ class_id: 'A2', series_id: 'A', score: 12, net_expense_ratio: 0.009 }),
      c({ class_id: 'B1', series_id: 'B', score: 8, net_expense_ratio: 0.012 }),
      c({ class_id: 'C1', series_id: 'C', score: 12, net_expense_ratio: 0.004, net_assets: 5e9 }),
      c({ class_id: 'D1', series_id: 'D', score: 5, ips_passed: false }),
      c({ class_id: 'E1', series_id: 'E', score: 3, has_distribution_fee: true }),
      c({ class_id: 'F1', series_id: 'F', score: 2, name: 'Ultra 2x Leveraged Growth' }),
      c({ class_id: 'G1', series_id: 'G', score: 1, closed: true }),
      c({ class_id: 'H1', series_id: 'H', score: 0, net_expense_ratio: 0, name: 'Fidelity Series Bond Fund' }),
      c({ class_id: 'I1', series_id: 'I', score: 0, class_name: 'Z Class' }),
    ];
    const p = chooseForGroup(rows, 0.01);
    expect(p.pick?.class_id).toBe('C1');
    expect(p.candidates).toBe(2);
    expect(p.reason).toMatch(/tie with A1 broken by the larger fund assets/);
    const q = chooseForGroup(rows.filter((r) => r.series_id !== 'C'), 0.01);
    expect(q.pick?.class_id).toBe('A1');
  });
  it('records why a group is empty', () => {
    expect(chooseForGroup([], 0.01).reason).toMatch(/No fund in this group/);
    expect(chooseForGroup([c({ class_id: 'B1', series_id: 'B', net_expense_ratio: 0.02 })], 0.01).reason).toMatch(/none has a net expense ratio below the group median of 1\.00%/);
    expect(chooseForGroup([c({ class_id: 'B1', series_id: 'B', has_distribution_fee: true })], 0.01).reason).toMatch(/without a distribution fee|no distribution fee/);
    expect(chooseForGroup([c({ class_id: 'B1', series_id: 'B' })], null).reason).toMatch(/No group median/);
  });
  it('knows the internal share classes a plan cannot buy', () => {
    expect(isInternalClass('Fidelity Series Investment Grade Bond Fund', 'Fidelity Series Investment Grade Bond Fund', 0)).toBe(true);
    expect(isInternalClass('Franklin Templeton SMACS Series E', 'Class E', 0.0012)).toBe(true);
    expect(isInternalClass('T. Rowe Price Value Fund', 'Z Class', 0.004)).toBe(true);
    expect(isInternalClass('T. Rowe Price Floating Rate Fund', 'T. Rowe Price Floating Rate Fund-Z Class', 0.0002)).toBe(true);
    expect(isInternalClass('Emerging Markets Fund', 'G CLASS', 0.0001)).toBe(true);
    expect(isInternalClass('American Funds College 2033 Fund', 'Class 529-F-3', 0.0037)).toBe(true);
    expect(isInternalClass('Fidelity SAI Inflation-Focused Fund', 'Fidelity SAI Inflation-Focused Fund', 0.0028)).toBe(true);
    expect(isInternalClass('Six Circles Credit Opportunities Fund', 'Six Circles Credit Opportunities Fund', 0.0025)).toBe(true);
    expect(isInternalClass('Nuveen Lifecycle Index 2010 Fund', 'Class R6', 0.001)).toBe(false);
    expect(isInternalClass('Vanguard Mid-Cap Value Index Fund', 'Admiral Shares', 0.0007)).toBe(false);
    expect(isInternalClass('Schwab Target 2015 Index Fund', 'Investor Shares', 0.0008)).toBe(false);
  });
  it('tells leveraged and inverse products from ordinary ultra-short bond funds', () => {
    expect(isLeveragedOrInverse('Direxion Daily S&P 500 Bull 3X Shares', 'Direxion')).toBe(true);
    expect(isLeveragedOrInverse('ProShares UltraPro QQQ', 'ProShares')).toBe(true);
    expect(isLeveragedOrInverse('Inverse Treasury Fund', 'Someone')).toBe(true);
    expect(isLeveragedOrInverse('Vanguard Ultra-Short-Term Bond Fund', 'Vanguard')).toBe(false);
    expect(isLeveragedOrInverse('Short-Term Bond Index', 'Fidelity')).toBe(false);
  });
});

