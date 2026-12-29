// The words the pages share: names for the server's codes, and one short sentence for each term.
import type { ResultWord } from './types';

export const SAFE_SENTENCE = "This is a research tool, not investment advice. The employer who chooses the funds stays responsible as a fiduciary.";

export const TERMS = {
  score: ['Fund Score', 'Compares a fund with its peer group on a scale from 1 to 100. Lower is better. A fund that loses no points gets 0.'],
  points: ['Points', 'A fund gets points for each weak spot, such as a high cost or a low return. Fewer points give a better Fund Score.'],
  peers: ['Peer group', 'All funds that invest in the same kind of thing, so that they can be compared fairly.'],
  expense: ['Expense ratio', 'What a fund costs each year, as a share of the money in it.'],
  percentile: ['Percentile', "A fund's place among its peers from 1 to 100. 1 is the best place, or the lowest cost."],
  screen: ['Screen', 'A check of each fund against the same tests, such as cost, returns and Fund Score.'],
  better: ['Better-scoring funds', 'Funds of the same group with a lower Fund Score. A plan cannot always buy each one: some are closed or for others only.'],
  shareClass: ['Share class', 'One version of a fund. It holds the same things, but has its own ticker and its own cost.'],
  fee12b1: ['12b-1 fee', "A yearly fee for selling the fund. It is part of the expense ratio."],
  alpha: ['Alpha', "The return above or below what the fund's market risk alone would give."],
  sharpe: ['Sharpe ratio', 'The return a fund earned for the ups and downs it took. Higher is better.'],
  tracking: ['Tracking difference', 'How far an index fund ends up each year behind or ahead of its index.'],
  trackingError: ['Tracking error', "How much a fund's returns swing around those of its index, or of the benchmark of its group."],
  indexFund: ['Index fund', 'A fund that copies a market index instead of choosing investments itself.'],
  active: ['Active fund', 'A fund whose managers choose the investments themselves.'],
  targetDate: ['Target-date fund', 'A fund that moves from stocks to bonds as a chosen retirement year comes closer.'],
  watchlist: ['Watchlist', 'Funds of your plan that failed a test, kept here until you decide what to do.'],
  alert: ['Alert', 'A note that something changed for one of your funds, such as a new filing or a weak month.'],
  manual: ['Manual fund', 'A fund that does not report to the SEC, typed in by you from its fact sheet.'],
  tenure: ['Manager tenure', "How long the fund's longest-serving manager has been in charge."],
  netAssets: ['Net assets', 'All the money in the fund.'],
  freshness: ['Data freshness', 'How new each kind of data is, and whether that is new enough.'],
  history: ['History', 'How many months of returns the program has for a fund. A fund with a short history gets no Fund Score.'],
} as const satisfies Record<string, readonly [string, string]>;
export type TermId = keyof typeof TERMS;
export const explain = (id: TermId): string => TERMS[id][1];

export const RESULT: Record<ResultWord, { readonly label: string; readonly tone: 'success' | 'error' | 'warning' | 'default' }> = {
  pass: { label: 'Pass', tone: 'success' },
  fail: { label: 'Fail', tone: 'error' },
  look: { label: 'Take a look', tone: 'warning' },
  none: { label: 'No score', tone: 'default' },
};

export const FUND_TYPE: Record<string, string> = { active: 'Active fund', index: 'Index fund', cash: 'Money market or stable value', target_date: 'Target-date fund' };
export const VEHICLE: Record<string, string> = { mutual_fund: 'Mutual fund', etf: 'ETF', money_market: 'Money market fund', cit: 'Collective investment trust', stable_value: 'Stable value account', separate_account: 'Separate account', other: 'Other' };
export const ROLE: Record<string, string> = { core: 'Core', 'target-date': 'Target-date', other: 'Other' };

/** What a peer group invests in. */
export const ASSET_CLASS: Record<string, string> = { equity: 'Stocks', fixed_income: 'Bonds', allocation: 'Stocks and bonds', target_date: 'Target-date', cash: 'Money market', real_assets: 'Real assets', other: 'Other' };
/** "Index fund", "Active fund", or that nobody has said. */
export const styleWords = (isIndex: boolean | null | undefined): string => (isIndex === null || isIndex === undefined ? 'Not known' : isIndex ? 'Index fund' : 'Active fund');

export const ALERT_KIND: Record<string, string> = {
  filing: 'SEC filing', price_trail_1d: 'Weak day', price_trail_1m: 'Weak month', tracking_error_rising: 'Tracking error rising', price_missing: 'No prices', price_stale: 'Old price',
};
export const OUTCOMES = [
  { value: 'no action', label: 'No action needed' }, { value: 'watchlist review', label: 'Review it on the watchlist' }, { value: 'note only', label: 'Note only' },
  { value: 'replaced', label: 'Fund replaced' }, { value: 'other', label: 'Other' },
] as const;
export const DECISIONS = [
  { value: 'monitor', label: 'Keep watching' }, { value: 'retain', label: 'Keep the fund' }, { value: 'replace', label: 'Replace the fund' }, { value: 'remove', label: 'Remove the fund' }, { value: 'note', label: 'Add a note only' },
] as const;
export const WATCH_STATUS: Record<string, string> = { watch: 'Open', retained: 'Kept', replaced: 'Replaced', removed: 'Removed', withdrawn: 'Closed by the program' };
export const REVIEW_STATUS: Record<string, string> = { open: 'Open', decided: 'Decided', withdrawn: 'Closed by the program' };
/** The author of a note that the program wrote itself. */
export const PROGRAM = 'ERISA Suite';

/** The shortest notes the server accepts. */
export const ALERT_NOTE = 5;
export const DECISION_NOTE = 10;
/** What is wrong with a note, or null. */
export function noteProblem(note: string, least: number): string | null {
  const n = note.trim().length;
  if (n === 0) return `Write a note of at least ${least} characters.`;
  return n < least ? `The note needs at least ${least} characters. It has ${n}.` : null;
}

/** "3-year rank" style words for a key the server sends as it is, such as "price_missing". */
export const readable = (code: string | null | undefined): string => {
  const s = (code ?? '').replace(/[_-]+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : '';
};
