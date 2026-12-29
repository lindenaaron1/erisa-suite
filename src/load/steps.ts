// The first load, in two stages: the first gives a working program as early as possible, the second fills the history
// and scores again. Every job remembers what it has already read, so a step that was stopped goes on where it was.
import type { Needs } from '../scheduler/bundles.js';

export interface LoadStepDef { id: string; stage: 1 | 2; label: string; job: string; params?: Record<string, string>; needs?: Needs; /** the load goes on without it */ optional?: boolean; /** shown when the step ended in part, in place of the job's own words */ partNote?: string }

/** Quarterly sets of returns: three years of returns are enough for the first scores, five fill the history. */
const FIRST_RETURN_SETS = '14';
const ALL_RETURN_SETS = '21';
/** Quarterly sets of the funds' yearly reports: a fund's tracking of its index needs three of its years. */
const YEARLY_REPORT_SETS = '13';
/** The quarters of holdings the two history jobs read. */
const HISTORY_QUARTERS = '13';

export const LOAD_STEPS: readonly LoadStepDef[] = [
  { id: 'tickers', stage: 1, label: 'Fund names and tickers', job: 'tickers' },
  { id: 'treasury', stage: 1, label: 'Treasury rates', job: 'treasury' },
  { id: 'ncen', stage: 1, label: 'Fund facts from yearly reports', job: 'ncen', params: { latest: YEARLY_REPORT_SETS } },
  { id: 'riskreturn', stage: 1, label: 'Expenses from prospectuses', job: 'riskreturn', params: { latest: '6' } },
  { id: 'holdings', stage: 1, label: 'Newest holdings', job: 'nport', params: { latest: '1', holdings: 'true' } },
  { id: 'returns', stage: 1, label: 'Returns of the last three years', job: 'nport', params: { latest: FIRST_RETURN_SETS } },
  { id: 'company-facts', stage: 1, label: 'Company sizes', job: 'company-facts' },
  { id: 'issuers', stage: 1, label: 'Company industries', job: 'issuers' },
  { id: 'nmfp', stage: 1, label: 'Money market yields', job: 'nmfp' },
  { id: 'vendor-returns', stage: 1, label: 'Prices from Tiingo', job: 'vendor-returns', needs: 'tiingo', optional: true },
  { id: 'benchmarks', stage: 1, label: 'Benchmarks', job: 'benchmarks' },
  { id: 'universe', stage: 1, label: 'Peer groups', job: 'universe', partNote: 'About one fund in eight gets its final peer group in the second part, which reads the indexes the funds name in their shareholder reports and their earlier holdings.' },
  { id: 'score', stage: 1, label: 'First Fund Scores', job: 'score', params: { bestFunds: 'false', popularIndex: 'false' } },
  { id: 'best-funds', stage: 1, label: 'Best funds of each group', job: 'best-funds', optional: true },
  { id: 'popular-index', stage: 1, label: 'Popular index funds', job: 'popular-index', optional: true },

  // the kind of each company is known only after its industry was read, so the sizes are worked out once more
  { id: 'company-facts-again', stage: 2, label: 'Company sizes, checked', job: 'company-facts' },
  { id: 'returns-history', stage: 2, label: 'Returns of five years', job: 'nport', params: { latest: ALL_RETURN_SETS } },
  { id: 'vendor-universe', stage: 2, label: 'Prices of every fund from Tiingo', job: 'vendor-universe', needs: 'business', optional: true },
  // both histories are read from one download of each quarter; the step after it reads only what the international
  // history could not read the first time, and is over in seconds when there is nothing
  { id: 'style-history', stage: 2, label: 'Style history', job: 'style-histories', params: { latest: HISTORY_QUARTERS } },
  { id: 'intl-style-history', stage: 2, label: 'Style history of international funds, checked', job: 'intl-style-history', params: { latest: HISTORY_QUARTERS } },
  { id: 'tsr', stage: 2, label: 'Shareholder reports', job: 'tsr', params: { all: 'true' }, optional: true },
  { id: 'managers', stage: 2, label: 'Fund managers', job: 'managers', optional: true },
  { id: 'universe-again', stage: 2, label: 'Peer groups with the full history', job: 'universe' },
  { id: 'score-again', stage: 2, label: 'Fund Scores of the last 12 months', job: 'score', params: { months: '12', bestFunds: 'false', popularIndex: 'false' } },
  { id: 'best-funds-again', stage: 2, label: 'Best funds of each group', job: 'best-funds', optional: true },
  { id: 'popular-index-again', stage: 2, label: 'Popular index funds', job: 'popular-index', optional: true },
  { id: 'screen', stage: 2, label: 'Screening of your funds', job: 'screen', params: { supersede: 'true' }, optional: true },
  { id: 'freshness', stage: 2, label: 'Check of how new the data is', job: 'freshness', optional: true },
];
