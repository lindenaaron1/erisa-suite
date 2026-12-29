// The work the program does by itself while it runs, and when each part is due. A run that was missed (the computer was
// off) stays due until it has happened.

export type BundleName = 'daily' | 'monthly' | 'quarterly';
export type Needs = 'tiingo' | 'business';

export interface BundleStep {
  job: string;
  params?: Record<string, string>;
  /** reads the filings since the last good daily work: how that is written for the job, as a first day or a number of days */
  reach?: 'from' | 'days';
  /** left out without a Tiingo key, or without the business plan */
  needs?: Needs;
  /** its failure does not hold up the steps after it */
  optional?: boolean;
  /** an optional step the run is not good without: when it fails, the run is tried again after some hours */
  counts?: boolean;
  /** runs even after a step that held up the rest */
  always?: boolean;
}
export interface BundleDef { bundle: BundleName; label: string; what: string; schedule: string; steps: BundleStep[] }

export const BUNDLES: BundleDef[] = [
  {
    bundle: 'daily', label: 'Daily', schedule: 'Every day at 7 pm', what: 'New filings and prices for your funds, alerts, money market yields, and a check of how new the data is',
    steps: [
      { job: 'daily-index', reach: 'from', optional: true, counts: true }, { job: 'nmfp-edgar', optional: true }, { job: 'vendor-returns', needs: 'tiingo', optional: true },
      { job: 'alerts', reach: 'days', optional: true, counts: true, always: true }, { job: 'freshness', always: true },
    ],
  },
  {
    bundle: 'monthly', label: 'Monthly', schedule: 'On the 2nd of each month at 7 pm', what: 'Month-end returns, peer groups and Fund Scores, then your funds are screened again',
    steps: [
      { job: 'tickers', optional: true }, { job: 'treasury' }, { job: 'nport', params: { latest: '2' } }, { job: 'nmfp' }, { job: 'vendor-returns', needs: 'tiingo', optional: true }, { job: 'vendor-universe', needs: 'business', optional: true },
      { job: 'benchmarks' }, { job: 'universe', params: { profiles: 'false' } }, { job: 'score', params: { months: '4' } }, { job: 'screen', params: { supersede: 'true' } }, { job: 'freshness', always: true },
    ],
  },
  {
    bundle: 'quarterly', label: 'Quarterly', schedule: 'On the 5th of January, April, July and October at 7 pm', what: 'Holdings, expenses, managers and fund facts, then peer groups, Fund Scores, screening and better funds in the same group',
    steps: [
      { job: 'ncen', params: { latest: '2' } }, { job: 'riskreturn', params: { latest: '2' } }, { job: 'nport', params: { latest: '1', holdings: 'true' } }, { job: 'company-facts' }, { job: 'issuers' }, { job: 'tsr', params: { all: 'true' }, optional: true }, { job: 'managers', optional: true },
      { job: 'universe' }, { job: 'style-histories', params: { latest: '2' }, optional: true }, { job: 'intl-style-history', params: { latest: '2' }, optional: true }, { job: 'score', params: { months: '12' } }, { job: 'screen', params: { supersede: 'true' } }, { job: 'replacements', optional: true }, { job: 'freshness', always: true },
    ],
  },
];

export const BUNDLE_BY_NAME = Object.fromEntries(BUNDLES.map((b) => [b.bundle, b])) as Record<BundleName, BundleDef>;

/** Pure: what happens to each step of a bundle, given the steps that fail. */
export function planSteps(steps: readonly BundleStep[], fails: (job: string) => boolean): { steps: Array<{ job: string; action: 'run' | 'skip'; failed: boolean }>; ok: boolean; stoppedBy: string | null } {
  let stoppedBy: string | null = null;
  let ok = true;
  const out = steps.map((s) => {
    if (stoppedBy && !s.always) return { job: s.job, action: 'skip' as const, failed: false };
    const failed = fails(s.job);
    if (failed && (!s.optional || s.counts)) ok = false;
    if (failed && !s.optional) stoppedBy ??= s.job;
    return { job: s.job, action: 'run' as const, failed };
  });
  return { steps: out, ok, stoppedBy };
}

/** Pure: whether a step can run with the key and plan there are. */
export function stepPossible(needs: Needs | undefined, o: { key: boolean; business: boolean }): boolean {
  return needs === undefined || (o.key && (needs === 'tiingo' || o.business));
}

/** Days of filings the daily work looks back over, at least and at most. */
export const REACH_DAYS = { least: 7, most: 90 } as const;

/**
 * Pure: how many days of filings the daily work looks back over. The program may have been closed for weeks, so it goes
 * back to the last good run, and a week more: the SEC may have published a day's list only after that run.
 */
export function reachDays(now: Date, lastGood: Date | null): number {
  const since = lastGood === null ? 0 : Math.ceil((now.getTime() - lastGood.getTime()) / 86_400_000);
  return Math.min(REACH_DAYS.most, Math.max(REACH_DAYS.least, since + REACH_DAYS.least));
}

/** Pure: the words a step's job gets. */
export function stepParams(step: BundleStep, now: Date, days: number): Record<string, string> {
  if (!step.reach) return step.params ?? {};
  // the day in New York, as the SEC counts it
  const from = () => new Date(now.getTime() - days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  return { ...step.params, [step.reach]: step.reach === 'days' ? String(days) : from() };
}

export interface LastRun { bundle: string; started_at: Date; finished_at: Date | null; status: string }

const at = (y: number, m: number, d: number) => new Date(y, m, d, 19, 0, 0, 0);
/** Runs with a time that has not come yet were stored while the computer's clock was ahead: they count for nothing. */
const CLOCK_SLACK_MS = 10 * 60_000;
const past = (r: LastRun, now: Date) => r.started_at.getTime() <= now.getTime() + CLOCK_SLACK_MS;
const okSince = (runs: LastRun[], bundle: string, since: Date, now: Date) => runs.some((r) => r.bundle === bundle && r.status === 'ok' && r.started_at >= since && past(r, now));

/** Pure: the start of the period `offset` periods from the one `now` is in. */
function periodStart(bundle: BundleName, now: Date, offset: number): Date {
  const y = now.getFullYear(); const m = now.getMonth();
  if (bundle === 'daily') return at(y, m, now.getDate() + offset);
  if (bundle === 'monthly') return at(y, m + offset, 2);
  return at(y, Math.floor(m / 3) * 3 + offset * 3, 5);
}

/** Pure: the latest period start that has already passed. */
export function currentPeriodStart(bundle: BundleName, now: Date): Date {
  const start = periodStart(bundle, now, 0);
  return now >= start ? start : periodStart(bundle, now, -1);
}

/** Pure: when a bundle runs next: now is past it when a run is still owed. */
export function nextDue(bundle: BundleName, now: Date, runs: LastRun[]): Date {
  const start = currentPeriodStart(bundle, now);
  return okSince(runs, bundle, start, now) ? periodStart(bundle, start, 1) : start;
}

/** After a failed run the program waits this long before it tries again. */
export const RETRY_AFTER_MS = 3 * 3_600_000;

export function isDue(bundle: BundleName, now: Date, runs: LastRun[]): boolean {
  if (okSince(runs, bundle, currentPeriodStart(bundle, now), now)) return false;
  return !runs.some((r) => r.bundle === bundle && past(r, now) && (r.status === 'running' || (r.status === 'failed' && now.getTime() - (r.finished_at ?? r.started_at).getTime() < RETRY_AFTER_MS)));
}

/** Pure: well past its time without a good run. */
export function isOverdue(bundle: BundleName, now: Date, runs: LastRun[]): boolean {
  const start = currentPeriodStart(bundle, now);
  return now.getTime() - start.getTime() > (bundle === 'daily' ? 20 : 72) * 3_600_000 && !okSince(runs, bundle, start, now);
}

/** Pure: the bundles to run now, in order: the quarterly work builds on the monthly. */
export function dueBundles(now: Date, runs: LastRun[]): BundleDef[] {
  return BUNDLES.filter((b) => isDue(b.bundle, now, runs));
}
