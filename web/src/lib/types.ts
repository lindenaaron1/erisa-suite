// What the server sends. Field names are the server's own.

export type ResultWord = 'pass' | 'fail' | 'look' | 'none';

export interface Setup {
  readonly done: boolean;
  readonly tiingo: 'set' | 'none';
  /** The last characters of the key, never the key itself. */
  readonly keyHint: string | null;
  readonly tiingoPlan: 'free' | 'business';
  readonly contactName: string;
  readonly contactEmail: string;
  readonly agreed: boolean;
}
export interface TiingoTest { readonly ok: boolean; readonly result: 'works' | 'bad-key' | 'limit' | 'no-connection'; readonly message: string }

export type StepState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
export interface LoadStep {
  readonly id: string;
  readonly stage: 1 | 2;
  readonly label: string;
  readonly state: StepState;
  readonly done: number;
  readonly total: number;
  readonly unit: string;
  readonly startedAt: string | null;
  readonly seconds: number | null;
  readonly message: string | null;
}
export interface LoadState {
  readonly state: 'not-started' | 'running' | 'paused' | 'failed' | 'done';
  readonly stage: 1 | 2 | null;
  /** True when the first scores are there. */
  readonly usable: boolean;
  readonly startedAt: string | null;
  readonly elapsedSeconds: number;
  /** When a load that stopped goes on by itself. */
  readonly retryAt: string | null;
  readonly message: string | null;
  readonly steps?: readonly LoadStep[];
}

export interface Home {
  readonly plan: { readonly name: string } | null;
  readonly counts: { readonly pass: number; readonly fail: number; readonly look: number; readonly noScore: number };
  readonly funds: ReadonlyArray<{ readonly classId: string; readonly ticker: string | null; readonly name: string | null; readonly peerGroup: string | null; readonly score: number | null; readonly result: ResultWord; readonly reasons: readonly string[] }>;
  readonly openAlerts: number;
  readonly alerts: readonly AlertRow[];
  /** Set when the daily price checks no longer look at the plan's and the lists' funds. */
  readonly priceNote: string | null;
  readonly dataDate: string | null;
  readonly load: LoadState;
}

export type PlanRole = 'core' | 'target-date' | 'other';
export interface PlanFund {
  readonly classId: string;
  readonly ticker: string | null;
  readonly name: string | null;
  readonly peerGroup: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly role: PlanRole;
  readonly note: string | null;
  /** the times it was in the plan before, oldest first */
  readonly earlier: ReadonlyArray<{ readonly from: string | null; readonly to: string }>;
  /** how many decisions and notes the person wrote about it */
  readonly decisions: number;
}
/** `today`: the day the server counts as today. It decides which funds are in the plan, so the page uses it too. */
export interface Plan { readonly id: number | string; readonly name: string; readonly notes: string | null; readonly today?: string; readonly funds: readonly PlanFund[] }
export interface BetterFund { readonly classId: string; readonly ticker: string | null; readonly name: string | null; readonly score: number; readonly expense: number | null }
export interface ScreenRow {
  readonly classId: string;
  readonly ticker: string | null;
  readonly name: string | null;
  readonly peerGroup: string | null;
  readonly score: number | null;
  readonly rank: number | null;
  readonly sharing?: number | null;
  readonly peers: number | null;
  readonly result: ResultWord;
  readonly reasons: readonly string[];
  readonly note?: string | null;
  readonly remarks: readonly string[];
  readonly points: ReadonlyArray<{ readonly label: string; readonly points: number; readonly percentile: number | null }>;
  readonly better: readonly BetterFund[];
}
/** `basis` says in one sentence which plan (on `planDate`) and which data (up to `dataThrough`) the screen is of. */
export interface PlanScreen { readonly asOf: string | null; readonly planDate?: string; readonly dataThrough?: string | null; readonly basis?: string; readonly rows: readonly ScreenRow[] }

export interface FundHit {
  readonly class_id: string;
  readonly series_id: string;
  readonly name: string | null;
  readonly class_name: string | null;
  readonly ticker: string | null;
  readonly net_expense_ratio: number | null;
  readonly group_name: string | null;
  readonly is_manual?: boolean | null;
  readonly vehicle?: string | null;
  readonly score?: number | null;
}

export interface Test {
  readonly key: string;
  readonly label: string;
  readonly pass: boolean;
  readonly value: number | null;
  readonly limit: number | null;
  readonly note: string;
  readonly informational?: boolean;
  readonly dataMissing?: boolean;
  readonly review?: boolean;
  readonly exempt?: boolean;
  readonly limitKind?: string;
}
export interface Criterion { readonly key: string; readonly label: string; readonly points: number; readonly pass: boolean | null; readonly value: number | null; readonly rank: number | null; readonly note: string | null; readonly borderline?: boolean }
export interface Measures { readonly ret1y: number | null; readonly ret3y: number | null; readonly ret5y: number | null; readonly alpha3y: number | null; readonly sharpe3y: number | null }
export interface FundScore { readonly as_of: string; readonly score: number | null; readonly points: number | null; readonly scored: boolean; readonly unscored_reason: string | null; readonly criteria: readonly Criterion[] | null; readonly measures: Measures | null }
export interface Profile {
  readonly equity_pct: number | null; readonly bond_pct: number | null; readonly cash_pct: number | null;
  readonly us_pct: number | null; readonly foreign_pct: number | null; readonly emerging_pct: number | null;
  readonly size_percentile: number | null; readonly cap_coverage_pct: number | null; readonly style_score: number | null;
  readonly avg_years_to_maturity: number | null; readonly holdings_count: number | null;
}
export interface Rollups { readonly avg_12: number | null; readonly avg_36: number | null; readonly avg_60: number | null }
export interface FundSheet {
  readonly series_id: string; readonly class_id: string; readonly fund_name: string | null; readonly class_name: string | null; readonly ticker: string | null;
  readonly adviser: string | null; readonly inception_date: string | null; readonly inception_at_latest?: boolean; readonly is_index: boolean | null; readonly is_etf: boolean | null;
  readonly index_tracked: string | null; readonly broad_index: string | null; readonly narrow_index: string | null;
  readonly net_expense_ratio: number | null; readonly gross_expense_ratio: number | null; readonly fee_12b1: number | null;
  readonly net_assets: number | null; readonly net_assets_date: string | null;
  readonly group_code: string | null; readonly group_name: string | null; readonly peer_reason: string | null;
  readonly profile: Profile | null; readonly score: FundScore | null; readonly rollups: Rollups | null;
  readonly managers: ReadonlyArray<{ readonly name: string; readonly start_year: number | null; readonly left?: boolean; /** 0 to 1: how sure the program is that it read the name and year right. */ readonly confidence?: number | null; readonly source?: string | null }> | null;
  readonly returns: ReadonlyArray<{ readonly month: string; readonly ret: number; readonly source: string | null }>;
  readonly classes: ReadonlyArray<{ readonly class_id: string; readonly class_name: string | null; readonly ticker: string | null; readonly net_expense_ratio: number | null; readonly is_lowest_cost: boolean | null }>;
  readonly popular_index_note?: string | null; readonly us_figures_note?: string | null; readonly lending_collateral_note?: string | null;
}
export interface Holder { readonly kind: 'plan' | 'list'; readonly id: number; readonly name: string; readonly class_id: string; readonly ticker: string | null; readonly same_class: boolean }
export interface Monitoring {
  readonly monitored: boolean;
  readonly is_manual: boolean;
  readonly sources: ReadonlyArray<'plan' | 'list' | 'switch'>;
  readonly sibling_classes_monitored: ReadonlyArray<{ readonly class_id: string; readonly ticker: string | null }>;
  readonly watch: { readonly enabled: boolean; readonly note: string | null } | null;
  readonly holders: readonly Holder[];
  readonly screening: ReadonlyArray<{ readonly quarter_end: string; readonly passed: boolean | null; readonly plan_name: string | null; readonly list_name: string | null; readonly list_id: number | null; readonly fund_type: string | null; readonly tests?: readonly Test[] | null }>;
  readonly alerts: ReadonlyArray<{ readonly id: number; readonly alert_date: string; readonly kind: string; readonly title: string; readonly status: string }>;
}
export interface IndexInfo {
  readonly is_index: boolean | null; readonly index_tracked: string | null; readonly index_tracked_source: string | null; readonly index_note: string | null; readonly index_set_at: string | null;
  readonly index_proxy_ticker: string | null; readonly proxy_known: boolean; readonly proxy_label: string | null; readonly broad_index: string | null; readonly narrow_index: string | null;
  readonly filing_names: ReadonlyArray<{ readonly index_kind: string; readonly index_name: string; readonly source: string | null; readonly period_end: string | null }>;
  readonly peer_benchmark: string | null; readonly warning?: string | null;
}
/** Whether a recordkeeper's platform offers the fund, as the person typed it in. `available` null: not checked yet. */
export interface PlatformEntry { readonly platform: string; readonly available: boolean | null; readonly class_id: string | null; readonly note: string | null; readonly updated_at?: string }
export interface FundPlatforms { readonly series_id: string; readonly platforms: readonly PlatformEntry[] }

export type CompareFund = Omit<FundSheet, 'returns' | 'classes'> & {
  readonly classes: ReadonlyArray<{ readonly class_id: string; readonly is_lowest_cost: boolean | null }> | null;
  readonly fund_type: string | null; readonly is_manual: boolean | null; readonly vehicle: string | null; readonly holders: readonly Holder[] | null; readonly error?: string;
  readonly screening: { readonly quarter_end: string | null; readonly passed: boolean | null; readonly tests: readonly Test[] | null; readonly flags: readonly string[] | null; readonly input?: { readonly yearsSinceInception: number | null }; readonly inception_used?: string | null; readonly inception_at_least?: boolean } | null;
};
export interface CompareResult { readonly quarter_end: string | null; readonly as_of_month: string | null; readonly funds: readonly CompareFund[] }

export interface ListSummary { readonly id: number; readonly name: string; readonly purpose: string | null; readonly description: string | null; readonly monitored: boolean; readonly items: number; readonly failing: number | null; readonly last_screened_quarter: string | null; readonly updated_at: string }
export interface ListItem {
  readonly id: number; readonly class_id: string; readonly series_id: string; readonly ticker: string | null; readonly fund_type_override: string | null; readonly note: string | null; readonly added_at: string;
  readonly name: string | null; readonly class_name: string | null; readonly is_manual: boolean | null; readonly vehicle: string | null; readonly is_index: boolean | null; readonly group_name: string | null;
  readonly net_expense_ratio: number | null; readonly fee_12b1: number | null; readonly is_lowest_cost: boolean | null; readonly latest_net_assets: number | null; readonly inception_date: string | null;
  readonly score: number | null; readonly score_as_of: string | null; readonly ret3y: number | null; readonly passed: boolean | null; readonly flags: readonly string[] | null; readonly tests: readonly Test[] | null; readonly quarter_end: string | null; readonly screened_as: string | null;
}
export interface ListDetail { readonly list: { readonly id: number; readonly name: string; readonly purpose: string | null; readonly description: string | null; readonly monitored: boolean; readonly updated_at: string }; readonly items: readonly ListItem[]; readonly last_screened_quarter: string | null }
export interface BestPick { readonly on_list?: boolean; readonly group_code: string; readonly group_name: string; readonly class_id: string | null; readonly ticker: string | null; readonly fund_name: string | null; readonly class_name: string | null; readonly score: number | null; readonly net_expense_ratio: number | null; readonly group_median_expense: number | null; readonly net_assets: number | null; readonly candidates: number | null; readonly reason: string | null; readonly change: string; readonly prior_ticker: string | null; readonly change_reason: string | null }
export interface BestFunds { readonly run: { readonly id: number; readonly as_of_month: string; readonly finished_at: string | null; readonly groups: number; readonly picked: number; readonly empty_groups: number; readonly note: string | null } | null; readonly picks: readonly BestPick[]; readonly list_id: number | null }
export interface IndexPick { readonly position: number; readonly class_id: string; readonly ticker: string | null; readonly fund_name: string | null; readonly class_name: string | null; readonly is_etf: boolean | null; readonly net_expense_ratio: number | null; readonly net_assets: number | null; readonly tracking_diff: number | null; readonly tracking_error: number | null; readonly reason: string | null }
export interface PopularIndex { readonly run: { readonly finished_at: string | null } | null; readonly indexes: ReadonlyArray<{ readonly index_key: string; readonly index_label: string; readonly index_kind: string | null; readonly share_classes: number | null; readonly funds: number | null; readonly measured: number | null; readonly pick: IndexPick | null; readonly runners_up: readonly IndexPick[]; readonly reason: string | null; readonly change: string | null }>; readonly list_id: number | null }

export interface PeerGroup { readonly code: string; readonly name: string; readonly asset_class: string; readonly benchmark_code: string | null; readonly benchmark_name?: string | null; readonly benchmark_ticker?: string | null; readonly parent_code: string | null; readonly funds: number; readonly with_history: number }
export interface PeerCoverage { readonly as_of: string | null; readonly finished_at: string | null; readonly summary: Readonly<Record<string, number | null>> | null }
export interface PeerMember { readonly series_id: string; readonly name: string | null; readonly peer_rule: string | null; readonly peer_reason: string | null; readonly history_months: number | null; readonly is_index: boolean | null; readonly latest_net_assets: number | null; readonly class_id: string | null; readonly ticker: string | null; readonly net_expense_ratio: number | null }
export interface PeerOverride { readonly series_id: string; readonly name?: string | null; readonly group_code: string; readonly group_name?: string | null; readonly reason: string; readonly active?: boolean; readonly created_at?: string | null }

export interface HoldingsMix { readonly equity_pct?: number | null; readonly bond_pct?: number | null; readonly cash_pct?: number | null; readonly other_pct?: number | null; readonly us_pct?: number | null; readonly foreign_pct?: number | null; readonly emerging_pct?: number | null }
export interface ManualFund {
  readonly id: number; readonly series_id: string; readonly class_id: string; readonly vehicle: string; readonly name: string; readonly identifier: string | null; readonly cusip: string | null; readonly trustee: string | null; readonly manager_firm: string | null;
  readonly peer_group_code: string; readonly group_name: string | null; readonly fund_type: string; readonly inception_date: string | null;
  readonly net_expense_ratio: number | null; readonly gross_expense_ratio: number | null; readonly management_fee: number | null; readonly net_assets: number | null; readonly net_assets_date: string | null; readonly fact_sheet_date: string | null; readonly fact_sheet_source: string | null;
  readonly trailing_returns: Readonly<Record<string, number | null>> | null; readonly calendar_returns: Readonly<Record<string, number>> | null; readonly holdings_mix: HoldingsMix | null;
  readonly managers: ReadonlyArray<{ readonly name: string; readonly since_year: number | null }> | null; readonly index_name: string | null; readonly index_proxy_ticker: string | null; readonly notes: string | null; readonly entered_at?: string | null; readonly updated_at?: string | null; readonly score?: number | null; readonly holders?: number | null;
}
export interface ManualDetail {
  readonly fund: ManualFund;
  readonly screening: { readonly quarter_end: string | null; readonly as_of_month: string | null; readonly passed: boolean | null; readonly tests: readonly Test[]; readonly flags: readonly string[] } | null;
  readonly facts: { readonly rank1y: number | null; readonly rank3y: number | null; readonly rank5y: number | null; readonly expensePercentile: number | null; readonly peers: number; readonly note: string } | null;
  readonly score: { readonly score: number | null; readonly scored: boolean; readonly as_of: string } | null;
  readonly monthly_returns: ReadonlyArray<{ readonly month: string; readonly ret: number }>;
  readonly holders: readonly Holder[];
}

export interface Candidate { readonly class_id: string; readonly name: string | null; readonly ticker: string | null; readonly net_expense_ratio: number | null; readonly score: number | null; readonly rank3y: number | null; readonly rank5y: number | null; readonly expense_percentile: number | null; readonly years: number | null; readonly flags?: readonly string[] | null }
export interface Decision { readonly id: number; readonly created_at: string; readonly decision: string; readonly note: string; readonly author: string | null; readonly replacement_class_id: string | null }
export interface WatchItem {
  readonly id: number; readonly class_id?: string | null; readonly ticker: string | null; readonly fund_name: string | null; readonly plan_name: string | null; readonly fund_type: string | null; readonly peer_group_code: string | null; readonly opened_quarter: string | null; readonly reason_opened: string | null;
  readonly status: string; readonly closed_reason: string | null; readonly notes: readonly Decision[] | null; readonly latest_tests: readonly Test[] | null;
  readonly replacements: { readonly created_at: string; readonly quarter_end: string | null; readonly candidates: readonly Candidate[] } | null;
}
export interface ScoreReview { readonly id: number; readonly ticker: string | null; readonly fund_name: string | null; readonly score: number | null; readonly score_limit?: number | null; readonly status: string; readonly quarter_end: string | null; readonly class_id?: string | null; readonly decision: string | null; readonly decision_note: string | null; readonly decided_at: string | null }

export interface AlertRow {
  readonly id: number; readonly alert_date: string; readonly kind: string; readonly severity: string | null; readonly ticker: string | null; readonly fund_name: string | null; readonly title: string; readonly detail: string | null; readonly likely_event?: string | null;
  readonly evidence?: { readonly url?: string | null; readonly form?: string | null; readonly phrases?: readonly string[] | null } | null; readonly status: string; readonly outcome?: string | null; readonly note?: string | null; readonly closed_at?: string | null;
}

export interface UniverseRow {
  readonly class_id: string; readonly series_id: string; readonly name: string | null; readonly class_name: string | null; readonly ticker: string | null; readonly family: string | null; readonly vehicle: string | null; readonly is_index: boolean | null; readonly is_manual: boolean | null;
  readonly peer_group_code: string | null; readonly group_name: string | null; readonly net_expense_ratio: number | null; readonly fee_12b1: number | null; readonly is_lowest_cost: boolean | null; readonly inception_date: string | null; readonly inception_at_least?: boolean | null; readonly inception_from_data?: boolean | null; readonly inception_of_other_class?: boolean | null;
  readonly latest_net_assets: number | null; readonly score: number | null; readonly scored: boolean | null; readonly ret1y: number | null; readonly ret3y: number | null; readonly ret5y: number | null; readonly rank1y: number | null; readonly rank3y: number | null; readonly rank5y: number | null; readonly expense_rank: number | null;
  readonly manager_tenure_years: number | null; readonly manager_names: string | readonly string[] | null; readonly management: string | null; readonly fund_type: string | null; readonly years: number | null; readonly has_distribution_fee: boolean | null; readonly ips_passed: boolean | null; readonly ips_tests: readonly Test[] | null; readonly ips_flags: readonly string[] | null;
}
export interface UniverseResult { readonly as_of_month: string | null; readonly money_market_as_of?: string | null; readonly total: number; readonly rows: readonly UniverseRow[]; readonly description: string; readonly limit: number; readonly offset?: number }
export interface UniverseOptions { readonly as_of_month: string | null; readonly money_market_as_of?: string | null; readonly groups: ReadonlyArray<{ readonly code: string; readonly name: string; readonly asset_class: string; readonly funds: number }>; readonly families: readonly string[]; readonly counts: Readonly<Record<string, number>> }
export interface SavedScreen { readonly id: number; readonly name: string; readonly description: string | null; readonly filters: Readonly<Record<string, unknown>>; readonly sort_key: string | null; readonly sort_dir: string | null; readonly last_run_at: string | null; readonly last_run_count: number | null }

export interface Bundle { readonly bundle: string; readonly label: string; readonly what: string; readonly schedule: string; readonly last_started: string | null; readonly last_finished: string | null; readonly last_status: string | null; readonly last_message: string | null; readonly next_due: string | null; readonly overdue: boolean; readonly running: boolean }
export interface JobRun { readonly id: number; readonly job: string; readonly started_at: string; readonly finished_at: string | null; readonly status: string; readonly row_counts: Readonly<Record<string, number>> | null; readonly message: string | null }
export interface Scheduler {
  readonly bundles: readonly Bundle[];
  readonly jobs: readonly JobRun[];
  readonly prices: { readonly month: string; readonly expected: number; readonly loaded: number; readonly no_data: number; readonly errors: number; readonly never_loaded: number } | null;
  readonly freshness: { readonly checked_at: string; readonly overall: string; readonly items: ReadonlyArray<{ readonly key: string; readonly label: string; readonly value: string | null; readonly status: 'pass' | 'warning' | 'fail'; readonly detail: string | null }> } | null;
}
export interface SettingRow { readonly path: string; readonly value: unknown; readonly default: unknown; readonly overridden: boolean }
export interface SettingChange { readonly key: string; readonly old_value: unknown; readonly new_value: unknown; readonly note: string | null; readonly changed_at: string }
export interface Settings { readonly settings: readonly SettingRow[]; readonly history: readonly SettingChange[] }
