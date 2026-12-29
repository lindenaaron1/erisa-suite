-- The tables of ERISA Suite.

-- Setup, settings and the work the program does by itself

CREATE TABLE setup (
  id boolean DEFAULT true,
  contact_name text NOT NULL DEFAULT '',
  contact_email text NOT NULL DEFAULT '',
  tiingo_plan text NOT NULL DEFAULT 'free',
  agreed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  CHECK (id),
  CHECK (tiingo_plan IN ('free', 'business'))
);

CREATE TABLE settings (
  key text NOT NULL,
  value jsonb NOT NULL,
  note text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key)
);

CREATE TABLE settings_history (
  id bigserial,
  key text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  note text,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE TABLE background_tasks (
  id bigserial,
  kind text NOT NULL,
  key text NOT NULL,
  label text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  instance text NOT NULL,
  result jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  PRIMARY KEY (id),
  CHECK (status IN ('queued', 'running', 'done', 'failed', 'interrupted'))
);
CREATE INDEX background_tasks_open ON background_tasks (key) WHERE status IN ('queued', 'running');

CREATE TABLE ingest_runs (
  id bigserial,
  job text NOT NULL,
  params jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running',
  row_counts jsonb,
  message text,
  resume_at timestamptz,
  PRIMARY KEY (id),
  CHECK (status IN ('running', 'ok', 'partial', 'failed', 'stopped'))
);
CREATE INDEX ingest_runs_job ON ingest_runs (job, started_at DESC);
CREATE INDEX ingest_runs_started ON ingest_runs (started_at DESC);

CREATE TABLE scheduled_runs (
  id bigserial,
  bundle text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running',
  message text,
  PRIMARY KEY (id),
  CHECK (status IN ('running', 'ok', 'failed', 'stopped'))
);
CREATE INDEX scheduled_runs_bundle ON scheduled_runs (bundle, started_at DESC);

CREATE TABLE first_load (
  id boolean DEFAULT true,
  state text NOT NULL DEFAULT 'not-started',
  message text,
  started_at timestamptz,
  usable_at timestamptz,
  finished_at timestamptz,
  seconds numeric NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  CHECK (id)
);

CREATE TABLE first_load_steps (
  id text,
  state text NOT NULL DEFAULT 'waiting',
  done numeric,
  total numeric,
  unit text,
  started_at timestamptz,
  seconds numeric,
  message text,
  PRIMARY KEY (id)
);

CREATE TABLE vendor_request_counts (
  vendor text NOT NULL,
  bucket timestamptz NOT NULL,
  n integer NOT NULL DEFAULT 0,
  PRIMARY KEY (vendor, bucket)
);

CREATE TABLE vendor_symbols (
  vendor text NOT NULL,
  month date NOT NULL,
  symbol text NOT NULL,
  PRIMARY KEY (vendor, month, symbol)
);

CREATE TABLE raw_downloads (
  id bigserial,
  source text NOT NULL,
  url text NOT NULL,
  sha256 text NOT NULL,
  bytes bigint NOT NULL,
  http_status integer,
  etag text,
  last_modified text,
  downloaded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, url, sha256),
  PRIMARY KEY (id)
);
CREATE INDEX raw_downloads_source_url ON raw_downloads (source, url, downloaded_at DESC);

CREATE TABLE freshness_checks (
  id bigserial,
  checked_at timestamptz NOT NULL DEFAULT now(),
  overall text NOT NULL,
  items jsonb NOT NULL,
  message text,
  PRIMARY KEY (id),
  CHECK (overall IN ('pass', 'warning', 'fail'))
);
CREATE INDEX freshness_checks_at ON freshness_checks (checked_at DESC);

-- Funds and their share classes

CREATE TABLE registrants (
  cik text NOT NULL,
  name text,
  lei text,
  file_number text,
  company_type text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cik)
);

CREATE TABLE funds (
  series_id text NOT NULL,
  cik text,
  name text,
  lei text,
  is_etf boolean,
  is_index boolean,
  is_money_market boolean,
  is_target_date boolean,
  is_fund_of_funds boolean,
  target_year integer,
  adviser_name text,
  adviser_crd text,
  subadviser_names text[],
  inception_date date,
  first_nport_month date,
  latest_net_assets numeric,
  latest_net_assets_date date,
  broad_index text,
  narrow_index text,
  index_tracked text,
  source_flags jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  peer_group_code text,
  peer_rule text,
  peer_reason text,
  peer_as_of date,
  history_months integer,
  oldest_class_id text,
  lowest_cost_class_id text,
  index_proxy_ticker text,
  status text NOT NULL DEFAULT 'active',
  is_manual boolean NOT NULL DEFAULT false,
  vehicle text,
  index_tracked_source text,
  index_note text,
  index_set_at timestamptz,
  ncen_tracking_diff_after numeric,
  ncen_tracking_stddev_after numeric,
  ncen_tracking_period_end date,
  closed_to_new_investors boolean,
  is_multi_inverse_index boolean,
  PRIMARY KEY (series_id)
);
CREATE INDEX funds_adviser ON funds (adviser_name) WHERE (status = 'active');
CREATE INDEX funds_cik ON funds (cik);
CREATE INDEX funds_manual ON funds (is_manual) WHERE is_manual;
CREATE INDEX funds_name ON funds (lower(name));
CREATE INDEX funds_peer_group ON funds (peer_group_code);
CREATE INDEX funds_status ON funds (status);

CREATE TABLE share_classes (
  class_id text NOT NULL,
  series_id text NOT NULL,
  ticker text,
  class_name text,
  inception_date date,
  first_return_month date,
  net_expense_ratio numeric,
  gross_expense_ratio numeric,
  fee_12b1 numeric,
  management_fee numeric,
  other_distribution_fee numeric,
  expense_as_of date,
  expense_adsh text,
  is_lowest_cost boolean,
  updated_at timestamptz NOT NULL DEFAULT now(),
  ticker_before_sec_rule text,
  sec_rule_moved_at timestamptz,
  PRIMARY KEY (class_id)
);
CREATE INDEX share_classes_series ON share_classes (series_id);
CREATE INDEX share_classes_ticker ON share_classes (ticker);

CREATE TABLE class_inception (
  class_id text NOT NULL,
  inception_date date NOT NULL,
  adsh text NOT NULL,
  source text NOT NULL,
  PRIMARY KEY (class_id, adsh, source)
);

CREATE TABLE class_inception_annual (
  class_id text NOT NULL,
  adsh text NOT NULL,
  inception_date date NOT NULL,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, adsh)
);

CREATE TABLE sec_tickers (
  cik text NOT NULL,
  series_id text NOT NULL,
  class_id text NOT NULL,
  ticker text NOT NULL,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, ticker)
);

CREATE TABLE index_names (
  series_id text NOT NULL,
  class_id text,
  accession text NOT NULL,
  period_end date,
  index_kind text NOT NULL,
  index_name text NOT NULL,
  source text NOT NULL DEFAULT 'ncsr-tsr',
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id, accession, index_kind, index_name)
);

CREATE TABLE fund_strategy_text (
  series_id text NOT NULL,
  text text NOT NULL,
  filed date,
  adsh text,
  source text,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id),
  FOREIGN KEY (series_id) REFERENCES funds(series_id) ON DELETE CASCADE
);

CREATE TABLE filer_types (
  cik text NOT NULL,
  filer_type text NOT NULL,
  last_form text NOT NULL,
  filed date,
  country_ba text,
  country_inc text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cik),
  CHECK (filer_type IN ('domestic', 'foreign'))
);

CREATE TABLE filings_daily (
  accession text NOT NULL,
  cik text NOT NULL,
  company_name text,
  form_type text NOT NULL,
  filed date NOT NULL,
  file_name text,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (accession)
);
CREATE INDEX filings_daily_cik ON filings_daily (cik);
CREATE INDEX filings_daily_filed ON filings_daily (filed DESC, form_type);

CREATE TABLE manual_funds (
  id bigserial,
  series_id text NOT NULL,
  class_id text NOT NULL,
  vehicle text NOT NULL DEFAULT 'cit',
  name text NOT NULL,
  identifier text,
  cusip text,
  trustee text,
  manager_firm text,
  peer_group_code text NOT NULL,
  fund_type text NOT NULL,
  inception_date date,
  net_expense_ratio numeric,
  gross_expense_ratio numeric,
  management_fee numeric,
  other_fee numeric,
  net_assets numeric,
  net_assets_date date,
  fact_sheet_date date,
  fact_sheet_source text,
  trailing_returns jsonb,
  calendar_returns jsonb,
  holdings_mix jsonb,
  managers jsonb,
  index_name text,
  index_proxy_ticker text,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (class_id),
  UNIQUE (series_id),
  PRIMARY KEY (id),
  CHECK (fund_type IN ('active', 'index', 'cash', 'target_date')),
  CHECK (vehicle IN ('cit', 'stable_value', 'separate_account', 'other'))
);

CREATE TABLE fund_index_choices (
  series_id text,
  index_name text,
  proxy_ticker text,
  note text,
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id)
);

CREATE TABLE opened_funds (
  class_id text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id)
);

-- Yearly fund reports, prospectuses and shareholder reports, as filed

CREATE TABLE ncen_facts (
  series_id text NOT NULL,
  accession text NOT NULL,
  period_end date,
  cik text,
  fund_name text,
  is_etf boolean,
  is_index boolean,
  is_money_market boolean,
  is_target_date boolean,
  is_fund_of_funds boolean,
  is_underlying boolean,
  monthly_avg_net_assets numeric,
  company_type text,
  adviser_name text,
  adviser_crd text,
  subadvisers text[],
  dataset text,
  index_return_diff_before numeric,
  index_return_diff_after numeric,
  index_stddev_before numeric,
  index_stddev_after numeric,
  is_index_affiliated boolean,
  is_index_exclusive boolean,
  is_multi_inverse_index boolean,
  PRIMARY KEY (series_id, accession)
);
CREATE INDEX ncen_facts_series ON ncen_facts (series_id, period_end DESC);

CREATE TABLE ncen_classes (
  class_id text NOT NULL,
  series_id text NOT NULL,
  class_name text,
  ticker text,
  accession text NOT NULL,
  PRIMARY KEY (class_id, accession)
);

CREATE TABLE rr_submissions (
  adsh text NOT NULL,
  cik text,
  registrant text,
  form text,
  filed date,
  effective date,
  prospectus_date date,
  period date,
  taxonomy text,
  dataset text,
  PRIMARY KEY (adsh)
);

CREATE TABLE rr_series_classes (
  adsh text NOT NULL,
  series_id text,
  series_name text,
  class_id text NOT NULL,
  class_name text,
  ticker text,
  PRIMARY KEY (adsh, class_id)
);

CREATE TABLE expense_facts (
  adsh text NOT NULL,
  series_id text,
  class_id text NOT NULL,
  ddate date,
  net_expense_ratio numeric,
  gross_expense_ratio numeric,
  fee_12b1 numeric,
  management_fee numeric,
  other_expenses numeric,
  acquired_fund_fees numeric,
  waiver numeric,
  other_distribution_fee numeric,
  max_front_load numeric,
  max_deferred_load numeric,
  waiver_end_date date,
  PRIMARY KEY (adsh, class_id)
);
CREATE INDEX expense_facts_class ON expense_facts (class_id, ddate DESC);

CREATE TABLE annual_returns (
  class_id text NOT NULL,
  year integer NOT NULL,
  ret numeric NOT NULL,
  adsh text NOT NULL,
  PRIMARY KEY (class_id, year, adsh)
);

CREATE TABLE tsr_facts (
  series_id text NOT NULL,
  class_id text NOT NULL,
  accession text NOT NULL,
  period_end date,
  tag text NOT NULL,
  value text,
  PRIMARY KEY (accession, series_id, class_id, tag)
);

CREATE TABLE manager_parses (
  series_id text NOT NULL,
  accession text NOT NULL,
  filed date,
  url text,
  sha256 text,
  status text NOT NULL,
  managers integer NOT NULL DEFAULT 0,
  dated integer NOT NULL DEFAULT 0,
  parsed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id, accession)
);
CREATE INDEX manager_parses_series_filed ON manager_parses (series_id, filed DESC);

CREATE TABLE managers (
  id bigserial,
  series_id text NOT NULL,
  name text NOT NULL,
  start_year integer,
  start_month integer,
  title text,
  accession text,
  filed date,
  confidence numeric NOT NULL,
  evidence text,
  extracted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (series_id, name, accession),
  PRIMARY KEY (id)
);
CREATE INDEX managers_series ON managers (series_id);

-- Holdings, as filed, and what they say about each fund

CREATE TABLE nport_filings (
  accession text NOT NULL,
  cik text,
  series_id text,
  series_name text,
  report_date date,
  filing_date date,
  period_end date,
  dataset text,
  PRIMARY KEY (accession)
);
CREATE INDEX nport_filings_series ON nport_filings (series_id, report_date DESC);

CREATE TABLE holdings (
  id bigserial,
  accession text NOT NULL,
  series_id text NOT NULL,
  as_of date NOT NULL,
  holding_id text,
  issuer_name text,
  issuer_title text,
  cusip text,
  isin text,
  ticker text,
  other_id text,
  balance numeric,
  units text,
  currency text,
  value_usd numeric,
  pct_value numeric,
  asset_cat text,
  issuer_cat text,
  issuer_country text,
  is_restricted boolean,
  fair_value_level text,
  maturity_date date,
  coupon_rate numeric,
  payoff_profile text,
  coupon_type text,
  issuer_lei text,
  option_put_call text,
  option_written boolean,
  option_shares_per_contract numeric,
  option_exercise_price numeric,
  option_currency text,
  option_expiration date,
  is_cash_collateral boolean,
  cash_collateral_usd numeric,
  deriv_notional_usd numeric,
  PRIMARY KEY (id)
);
CREATE INDEX holdings_accession ON holdings (accession);
CREATE INDEX holdings_holding_id ON holdings (holding_id);
CREATE INDEX holdings_series_asof ON holdings (series_id, as_of);

CREATE TABLE holding_funds (
  holding_id bigint NOT NULL,
  series_id text NOT NULL,
  under_series_id text,
  matched_by text NOT NULL,
  PRIMARY KEY (holding_id)
);
CREATE INDEX holding_funds_series ON holding_funds (series_id);

CREATE TABLE series_net_assets (
  series_id text NOT NULL,
  as_of date NOT NULL,
  net_assets numeric,
  total_assets numeric,
  accession text,
  PRIMARY KEY (series_id, as_of)
);

CREATE TABLE fund_profile (
  series_id text NOT NULL,
  as_of date,
  accession text,
  holdings_count integer,
  long_value numeric,
  equity_pct numeric,
  bond_pct numeric,
  cash_pct numeric,
  other_pct numeric,
  fund_of_funds_pct numeric,
  us_pct numeric,
  foreign_pct numeric,
  emerging_pct numeric,
  real_estate_pct numeric,
  govt_pct numeric,
  muni_pct numeric,
  tips_pct numeric,
  high_yield_hint boolean,
  avg_years_to_maturity numeric,
  size_percentile numeric,
  style_score numeric,
  cap_coverage_pct numeric,
  updated_at timestamptz NOT NULL DEFAULT now(),
  duration_years numeric,
  loan_pct numeric,
  hy_proxy_pct numeric,
  deriv_count integer,
  equity_deriv_count integer,
  commodity_deriv_count integer,
  short_deriv_count integer,
  sector_top text,
  sector_top_pct numeric,
  sector_matched_pct numeric,
  corp_pct numeric,
  nonusd_pct numeric,
  plus_sector_pct numeric,
  coupon_scale numeric,
  intl_size_percentile numeric,
  intl_size_coverage_pct numeric,
  intl_style_tilt numeric,
  intl_style_coverage_pct numeric,
  top_country text,
  top_country_pct numeric,
  europe_pct numeric,
  asia_pacific_pct numeric,
  direct jsonb,
  look_through_pct numeric,
  us_equity_pct numeric,
  foreign_equity_pct numeric,
  foreign_bond_pct numeric,
  size_percentile_3y numeric,
  style_score_3y numeric,
  style_reports_3y integer,
  equity_share_3y numeric,
  foreign_pct_3y numeric,
  mix_reports_3y integer,
  duration_from_filing_years numeric,
  floating_pct numeric,
  foreign_pct_by_currency numeric,
  rate_deriv_count integer,
  full_mix jsonb,
  option_reading jsonb,
  intl_size_percentile_3y numeric,
  intl_style_tilt_3y numeric,
  intl_reports_3y integer,
  intl_style_reports_3y integer,
  lending_collateral jsonb,
  us_index_equity_pct numeric,
  us_index_emerging_pct numeric,
  us_index_territory_pct numeric,
  equity_share_3y_xc numeric,
  deriv_exposure jsonb,
  PRIMARY KEY (series_id)
);

CREATE TABLE fund_style_history (
  series_id text NOT NULL,
  as_of date NOT NULL,
  accession text,
  dataset text,
  size_percentile numeric,
  style_score numeric,
  cap_coverage_pct numeric,
  equity_value numeric,
  computed_at timestamptz NOT NULL DEFAULT now(),
  long_value numeric,
  equity_pct numeric,
  bond_pct numeric,
  cash_pct numeric,
  fund_pct numeric,
  foreign_pct numeric,
  foreign_equity_pct numeric,
  mix_ex_collateral jsonb,
  PRIMARY KEY (series_id, as_of)
);

CREATE TABLE fund_intl_style_history (
  series_id text NOT NULL,
  as_of date NOT NULL,
  accession text,
  dataset text,
  filing_date date,
  size_percentile numeric,
  size_coverage_pct numeric,
  style_tilt numeric,
  style_coverage_pct numeric,
  foreign_equity_value numeric,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id, as_of)
);

-- Companies the funds own

CREATE TABLE company_tickers (
  ticker text NOT NULL,
  cik text NOT NULL,
  name text,
  PRIMARY KEY (ticker)
);
CREATE INDEX company_tickers_cik ON company_tickers (cik);

CREATE TABLE company_facts (
  cik text NOT NULL,
  tag text NOT NULL,
  frame text NOT NULL,
  period_end date,
  val numeric,
  accn text,
  loc text,
  PRIMARY KEY (cik, tag, frame)
);

CREATE TABLE company_profile (
  cik text NOT NULL,
  name text,
  public_float numeric,
  float_date date,
  shares_out numeric,
  revenue numeric,
  revenue_prior numeric,
  net_income numeric,
  net_income_prior numeric,
  equity numeric,
  cap_percentile numeric,
  value_z numeric,
  growth_z numeric,
  style_score numeric,
  updated_at timestamptz NOT NULL DEFAULT now(),
  market_cap numeric,
  cap_source text,
  price_date date,
  size_note text,
  PRIMARY KEY (cik)
);

CREATE TABLE company_prices (
  cik text NOT NULL,
  ticker text NOT NULL,
  price_date date NOT NULL,
  close numeric NOT NULL,
  source text NOT NULL DEFAULT 'tiingo',
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cik)
);

CREATE TABLE issuer_names (
  norm text NOT NULL,
  cik text NOT NULL,
  PRIMARY KEY (norm, cik)
);

CREATE TABLE issuer_sic (
  cik text NOT NULL,
  name text,
  sic integer,
  sector text,
  source text NOT NULL DEFAULT 'fsds',
  filed date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cik)
);
CREATE INDEX issuer_sic_sector ON issuer_sic (sector);

CREATE TABLE cusip_ticker_map (
  cusip text,
  ticker text
);
CREATE INDEX cusip_ticker_map_cusip_idx ON cusip_ticker_map (cusip);

CREATE TABLE size_scales (
  id bigserial,
  computed_at timestamptz NOT NULL DEFAULT now(),
  large_max numeric NOT NULL,
  mid_max numeric NOT NULL,
  large numeric NOT NULL,
  mid numeric NOT NULL,
  small numeric NOT NULL,
  readings jsonb NOT NULL,
  note text,
  large_style numeric,
  mid_style numeric,
  small_style numeric,
  common_quarter text,
  PRIMARY KEY (id)
);

-- One spelling for a company name, so that names from different filings can be matched.
CREATE FUNCTION norm_issuer(name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $$
  SELECT NULLIF(btrim(regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(upper(replace(replace(coalesce(name, ''), '&amp;', '&'), '&', ' AND ')), '[.,''`"()\[\]/\\-]', ' ', 'g'),
          '\m(CLASS|CL|SERIES|SER) [A-Z0-9]{1,3}\M', ' ', 'g'),
        '\m(COMMON|ORDINARY|ORD|SHARES?|SHS|STOCK|STK|ADR|ADS|GDR|REG|REGISTERED|NEW|OLD|NPV|NON VOTING|VOTING|SPONSORED|UNSPONSORED|DEPOSITARY RECEIPTS?|REIT|USD|US|THE)\M', ' ', 'g'),
      '\m(INCORPORATED|INC|CORPORATION|CORP|COMPANY|CO|LIMITED|LTD|PLC|LLC|LP|L P|SA|S A|NV|N V|AG|SE|SPA|S P A|AB|AS|ASA|OYJ|BV|KK|KGAA|HOLDINGS?|HLDGS?|GROUP|GRP|TRUST|TR|PUBLIC|BHD|BERHAD|TBK|PT|PTE|GMBH|SARL|SAB DE CV|DE CV|CV|SAB)\M', ' ', 'g'),
    '\s+', ' ', 'g')), '')
$$;

-- Returns, money market funds and prices

CREATE TABLE class_monthly_returns (
  class_id text NOT NULL,
  month date NOT NULL,
  source text NOT NULL,
  ret numeric NOT NULL,
  accession text,
  extended_from text,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, month, source)
);
CREATE INDEX class_monthly_returns_month ON class_monthly_returns (month);

CREATE TABLE return_corrections (
  class_id text NOT NULL,
  month date NOT NULL,
  series_id text NOT NULL,
  reported_ret numeric NOT NULL,
  used_ret numeric NOT NULL,
  basis text NOT NULL,
  short_pp numeric NOT NULL,
  classes_agreeing integer NOT NULL,
  vendor_agrees boolean NOT NULL,
  PRIMARY KEY (class_id, month)
);
CREATE INDEX return_corrections_series ON return_corrections (series_id, month);

CREATE TABLE return_disagreements (
  series_id text NOT NULL,
  month date NOT NULL,
  gap_pp numeric NOT NULL,
  classes text,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id, month)
);

CREATE TABLE return_source_checks (
  class_id text NOT NULL,
  month date NOT NULL,
  nport_ret numeric,
  vendor_ret numeric,
  difference numeric,
  flagged boolean NOT NULL DEFAULT false,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, month)
);

CREATE TABLE return_source_choices (
  class_id text NOT NULL,
  month date NOT NULL,
  sec_ret numeric NOT NULL,
  vendor_ret numeric NOT NULL,
  gap_pp numeric NOT NULL,
  used text NOT NULL,
  basis text NOT NULL,
  year integer NOT NULL,
  published_ret numeric,
  sec_year_ret numeric,
  vendor_year_ret numeric,
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, month),
  CHECK (basis IN ('published-vendor', 'published-sec', 'published-neither', 'no-published', 'incomplete-year')),
  CHECK (used IN ('sec', 'vendor'))
);
CREATE INDEX return_source_choices_month ON return_source_choices (month);
CREATE INDEX return_source_choices_vendor ON return_source_choices (class_id) WHERE (used = 'vendor');

CREATE TABLE nmfp_class_months (
  class_id text NOT NULL,
  month date NOT NULL,
  series_id text,
  accession text NOT NULL,
  filing_date date,
  report_date date NOT NULL,
  form text,
  net_yield_7d numeric,
  net_yield_7d_avg numeric,
  yield_days integer,
  nav numeric,
  net_assets numeric,
  min_initial_investment numeric,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'dataset',
  PRIMARY KEY (class_id, month)
);
CREATE INDEX nmfp_class_months_month ON nmfp_class_months (month);
CREATE INDEX nmfp_class_months_series ON nmfp_class_months (series_id, month);

CREATE TABLE nmfp_datasets (
  label text NOT NULL,
  url text NOT NULL,
  classes integer,
  months integer,
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (label)
);

CREATE TABLE nmfp_vendor_checks (
  class_id text NOT NULL,
  month date NOT NULL,
  nmfp_ret numeric,
  vendor_ret numeric,
  difference numeric,
  flagged boolean NOT NULL DEFAULT false,
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, month)
);

CREATE TABLE tbill_rates (
  rate_date date NOT NULL,
  bill_4w numeric,
  bill_8w numeric,
  bill_13w numeric,
  bill_26w numeric,
  bill_52w numeric,
  PRIMARY KEY (rate_date)
);

CREATE TABLE daily_prices (
  ticker text NOT NULL,
  price_date date NOT NULL,
  close numeric,
  adj_close numeric,
  volume numeric,
  source text NOT NULL DEFAULT 'tiingo',
  loaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ticker, price_date, source)
);

CREATE TABLE vendor_loads (
  ticker text NOT NULL,
  class_id text,
  last_loaded date,
  status text,
  months integer,
  note text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  latest_month date,
  PRIMARY KEY (ticker)
);

CREATE TABLE benchmarks (
  code text NOT NULL,
  name text NOT NULL,
  index_name text,
  etf_ticker text NOT NULL,
  class_id text,
  asset_class text NOT NULL,
  notes text,
  PRIMARY KEY (code)
);

-- Peer groups and scores

CREATE TABLE peer_groups (
  code text NOT NULL,
  name text NOT NULL,
  asset_class text NOT NULL,
  benchmark_code text,
  parent_code text,
  active boolean NOT NULL DEFAULT true,
  note text,
  PRIMARY KEY (code)
);

CREATE TABLE peer_overrides (
  series_id text NOT NULL,
  group_code text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (series_id)
);

CREATE TABLE peer_runs (
  id bigserial,
  as_of date NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  settings jsonb,
  summary jsonb,
  PRIMARY KEY (id)
);

CREATE TABLE peer_assignments (
  id bigserial,
  run_id bigint NOT NULL,
  series_id text NOT NULL,
  as_of date NOT NULL,
  group_code text NOT NULL,
  original_code text NOT NULL,
  rule text NOT NULL,
  reason text,
  is_override boolean NOT NULL DEFAULT false,
  intl_reports_3y integer,
  intl_style_reports_3y integer,
  UNIQUE (run_id, series_id),
  PRIMARY KEY (id),
  FOREIGN KEY (run_id) REFERENCES peer_runs(id) ON DELETE CASCADE
);
CREATE INDEX peer_assignments_group ON peer_assignments (run_id, group_code);
CREATE INDEX peer_assignments_series ON peer_assignments (series_id, as_of DESC);

CREATE TABLE score_runs (
  id bigserial,
  as_of date NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  settings jsonb,
  code_version text,
  summary jsonb,
  PRIMARY KEY (id)
);

CREATE TABLE fund_scores (
  class_id text NOT NULL,
  as_of date NOT NULL,
  run_id bigint NOT NULL,
  series_id text NOT NULL,
  group_code text NOT NULL,
  scored boolean NOT NULL,
  unscored_reason text,
  points numeric,
  score integer,
  criteria jsonb,
  measures jsonb,
  score_exact numeric,
  PRIMARY KEY (class_id, as_of),
  FOREIGN KEY (run_id) REFERENCES score_runs(id)
);
CREATE INDEX fund_scores_asof_scored ON fund_scores (as_of, scored);
CREATE INDEX fund_scores_group ON fund_scores (as_of, group_code);
CREATE INDEX fund_scores_series ON fund_scores (series_id, as_of DESC);

CREATE TABLE score_rollups (
  class_id text NOT NULL,
  as_of date NOT NULL,
  avg_12 numeric,
  avg_36 numeric,
  avg_60 numeric,
  months_12 integer,
  months_36 integer,
  months_60 integer,
  PRIMARY KEY (class_id, as_of)
);

-- The plan, saved lists and screens

CREATE TABLE plan (
  id bigserial,
  name text NOT NULL,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id)
);

CREATE TABLE plan_funds (
  id bigserial,
  class_id text NOT NULL,
  series_id text,
  fund_type text NOT NULL,
  suite text,
  vintage integer,
  from_date date,
  to_date date,
  note text,
  PRIMARY KEY (id),
  UNIQUE (class_id),
  CHECK (fund_type IN ('active', 'index', 'cash', 'target_date'))
);
CREATE INDEX plan_funds_series ON plan_funds (series_id);

CREATE TABLE fund_lists (
  id bigserial,
  name text NOT NULL,
  purpose text,
  description text,
  monitored boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  PRIMARY KEY (id)
);
CREATE UNIQUE INDEX fund_lists_name_live ON fund_lists (lower(name)) WHERE (archived_at IS NULL);

CREATE TABLE fund_list_items (
  id bigserial,
  list_id bigint NOT NULL,
  class_id text NOT NULL,
  series_id text,
  ticker text,
  fund_type text,
  note text,
  added_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (list_id, class_id),
  PRIMARY KEY (id),
  FOREIGN KEY (list_id) REFERENCES fund_lists(id) ON DELETE CASCADE,
  CHECK (fund_type IN ('active', 'index', 'cash', 'target_date'))
);
CREATE INDEX fund_list_items_class ON fund_list_items (class_id);

CREATE TABLE fund_watch (
  class_id text NOT NULL,
  series_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id)
);

CREATE TABLE saved_screens (
  id bigserial,
  name text NOT NULL,
  description text,
  filters jsonb NOT NULL,
  sort_key text,
  sort_dir text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_run_at timestamptz,
  last_run_count integer,
  PRIMARY KEY (id)
);
CREATE UNIQUE INDEX saved_screens_name ON saved_screens (lower(name));

-- Screening, the watch list and alerts

CREATE TABLE screening_runs (
  id bigserial,
  quarter_end date NOT NULL,
  as_of_month date NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  settings jsonb,
  summary jsonb,
  PRIMARY KEY (id)
);

CREATE TABLE screening_results (
  id bigserial,
  run_id bigint NOT NULL,
  plan_fund_id bigint,
  class_id text,
  series_id text,
  fund_type text NOT NULL,
  quarter_end date NOT NULL,
  group_code text,
  passed boolean,
  flags text[],
  tests jsonb NOT NULL,
  score integer,
  measures jsonb,
  list_id bigint,
  list_item_id bigint,
  score_limit integer,
  UNIQUE (run_id, plan_fund_id),
  PRIMARY KEY (id),
  FOREIGN KEY (plan_fund_id) REFERENCES plan_funds(id) ON DELETE CASCADE,
  FOREIGN KEY (list_id) REFERENCES fund_lists(id) ON DELETE CASCADE,
  FOREIGN KEY (list_item_id) REFERENCES fund_list_items(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES screening_runs(id) ON DELETE CASCADE
);
CREATE INDEX screening_results_class ON screening_results (class_id, quarter_end DESC);
CREATE INDEX screening_results_fund ON screening_results (plan_fund_id, quarter_end DESC) WHERE plan_fund_id IS NOT NULL;
CREATE INDEX screening_results_list ON screening_results (list_id, quarter_end DESC) WHERE (list_id IS NOT NULL);
CREATE UNIQUE INDEX screening_results_list_item ON screening_results (run_id, list_item_id) WHERE (list_item_id IS NOT NULL);

CREATE TABLE watchlist (
  id bigserial,
  plan_fund_id bigint NOT NULL,
  class_id text,
  series_id text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  opened_quarter date NOT NULL,
  opened_run_id bigint,
  reason_opened text NOT NULL,
  status text NOT NULL DEFAULT 'watch',
  closed_at timestamptz,
  closed_quarter date,
  closed_reason text,
  PRIMARY KEY (id),
  FOREIGN KEY (plan_fund_id) REFERENCES plan_funds(id) ON DELETE CASCADE,
  FOREIGN KEY (opened_run_id) REFERENCES screening_runs(id) ON DELETE SET NULL,
  CHECK (status IN ('watch', 'retained', 'replaced', 'removed', 'withdrawn'))
);
CREATE INDEX watchlist_fund ON watchlist (plan_fund_id, status);
CREATE INDEX watchlist_status ON watchlist (status);

CREATE TABLE watchlist_notes (
  id bigserial,
  watchlist_id bigint NOT NULL,
  quarter_end date,
  decision text NOT NULL,
  note text NOT NULL,
  replacement_class_id text,
  author text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (watchlist_id) REFERENCES watchlist(id) ON DELETE CASCADE,
  CHECK (length(TRIM(BOTH FROM note)) >= 10)
);

CREATE TABLE replacement_searches (
  id bigserial,
  watchlist_id bigint,
  run_id bigint,
  group_code text NOT NULL,
  quarter_end date NOT NULL,
  candidates jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (run_id) REFERENCES screening_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (watchlist_id) REFERENCES watchlist(id) ON DELETE CASCADE
);

CREATE TABLE score_reviews (
  id bigserial,
  plan_fund_id bigint NOT NULL,
  class_id text,
  series_id text,
  quarter_end date NOT NULL,
  run_id bigint,
  score integer NOT NULL,
  score_limit integer NOT NULL,
  status text NOT NULL DEFAULT 'open',
  decision text,
  decision_note text,
  decided_by text,
  decided_at timestamptz,
  watchlist_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_fund_id, quarter_end),
  PRIMARY KEY (id),
  FOREIGN KEY (plan_fund_id) REFERENCES plan_funds(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES screening_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (watchlist_id) REFERENCES watchlist(id) ON DELETE SET NULL,
  CHECK (decision IN ('retain', 'watchlist', 'withdrawn')),
  CHECK ((decision_note IS NULL) OR (length(TRIM(BOTH FROM decision_note)) >= 10)),
  CHECK (status IN ('open', 'decided', 'withdrawn')),
  CHECK ((status = 'open') = (decision IS NULL)),
  CHECK ((status = 'withdrawn') = (COALESCE(decision, '') = 'withdrawn'))
);
CREATE INDEX score_reviews_status ON score_reviews (status);

CREATE TABLE alert_runs (
  id bigserial,
  run_date date NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  summary jsonb,
  PRIMARY KEY (id)
);

CREATE TABLE alerts (
  id bigserial,
  alert_date date NOT NULL,
  kind text NOT NULL,
  severity text NOT NULL DEFAULT 'review',
  series_id text,
  class_id text,
  ticker text,
  fund_name text,
  title text NOT NULL,
  detail text,
  likely_event text,
  evidence jsonb,
  dedupe_key text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  closed_at timestamptz,
  outcome text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dedupe_key),
  PRIMARY KEY (id)
);
CREATE INDEX alerts_open ON alerts (status, alert_date DESC);
CREATE INDEX alerts_series ON alerts (series_id, alert_date DESC);

-- Lists the program keeps

CREATE TABLE best_funds_runs (
  id bigserial,
  list_id bigint,
  as_of_month date,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  groups integer NOT NULL DEFAULT 0,
  picked integer NOT NULL DEFAULT 0,
  empty_groups integer NOT NULL DEFAULT 0,
  added integer NOT NULL DEFAULT 0,
  replaced integer NOT NULL DEFAULT 0,
  removed integer NOT NULL DEFAULT 0,
  kept integer NOT NULL DEFAULT 0,
  note text,
  PRIMARY KEY (id),
  FOREIGN KEY (list_id) REFERENCES fund_lists(id) ON DELETE CASCADE
);

CREATE TABLE best_funds_picks (
  id bigserial,
  run_id bigint NOT NULL,
  group_code text NOT NULL,
  group_name text,
  class_id text,
  series_id text,
  ticker text,
  fund_name text,
  class_name text,
  score integer,
  net_expense_ratio numeric,
  group_median_expense numeric,
  net_assets numeric,
  candidates integer NOT NULL DEFAULT 0,
  reason text,
  change text NOT NULL,
  prior_class_id text,
  prior_ticker text,
  change_reason text,
  as_of_month date,
  folded_from text,
  PRIMARY KEY (id),
  FOREIGN KEY (run_id) REFERENCES best_funds_runs(id) ON DELETE CASCADE,
  CHECK (change IN ('added', 'kept', 'replaced', 'removed', 'empty'))
);
CREATE INDEX best_funds_picks_run ON best_funds_picks (run_id, group_code);

CREATE TABLE popular_index_runs (
  id bigserial,
  list_id bigint,
  as_of_month date,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  indexes integer NOT NULL DEFAULT 0,
  picked integer NOT NULL DEFAULT 0,
  empty_indexes integer NOT NULL DEFAULT 0,
  added integer NOT NULL DEFAULT 0,
  replaced integer NOT NULL DEFAULT 0,
  removed integer NOT NULL DEFAULT 0,
  kept integer NOT NULL DEFAULT 0,
  note text,
  PRIMARY KEY (id),
  FOREIGN KEY (list_id) REFERENCES fund_lists(id) ON DELETE CASCADE
);

CREATE TABLE popular_index_picks (
  id bigserial,
  run_id bigint NOT NULL,
  index_key text NOT NULL,
  index_label text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  index_kind text NOT NULL,
  added_note text,
  position integer NOT NULL,
  class_id text,
  series_id text,
  ticker text,
  fund_name text,
  class_name text,
  is_etf boolean,
  index_tracked text,
  net_expense_ratio numeric,
  net_assets numeric,
  tracking_diff numeric,
  gross_diff numeric,
  tracking_error numeric,
  years_used integer,
  latest_period date,
  share_classes integer NOT NULL DEFAULT 0,
  funds integer NOT NULL DEFAULT 0,
  measured integer NOT NULL DEFAULT 0,
  other_classes text,
  reason text,
  change text NOT NULL,
  prior_class_id text,
  prior_ticker text,
  change_reason text,
  PRIMARY KEY (id),
  FOREIGN KEY (run_id) REFERENCES popular_index_runs(id) ON DELETE CASCADE,
  CHECK (change IN ('added', 'kept', 'replaced', 'removed', 'empty'))
);
CREATE INDEX popular_index_picks_run ON popular_index_picks (run_id, sort_order, "position");

-- Funds the daily checks look at: in the plan, in a list that is watched, or watched by themselves.
CREATE VIEW monitored_classes AS
SELECT class_id, series_id, max(ticker) AS ticker, array_agg(DISTINCT source ORDER BY source) AS sources
FROM (
  SELECT pf.class_id, pf.series_id, sc.ticker, 'plan' AS source
  FROM plan_funds pf LEFT JOIN share_classes sc ON sc.class_id = pf.class_id
  WHERE pf.to_date IS NULL OR pf.to_date > CURRENT_DATE
  UNION ALL
  SELECT i.class_id, i.series_id, i.ticker, 'list'
  FROM fund_list_items i JOIN fund_lists l ON l.id = i.list_id
  WHERE l.monitored AND l.archived_at IS NULL
  UNION ALL
  SELECT w.class_id, w.series_id, sc.ticker, 'switch'
  FROM fund_watch w LEFT JOIN share_classes sc ON sc.class_id = w.class_id
  WHERE w.enabled
) x
GROUP BY class_id, series_id;

-- The funds that stand for the common indexes.
INSERT INTO benchmarks (code, name, index_name, etf_ticker, asset_class, notes) VALUES
  ('BALANCED_30_70', 'Conservative 30/70 stocks and bonds', 'S&P Target Risk Conservative', 'AOK', 'allocation', NULL),
  ('BALANCED_40_60', 'Conservative 40/60 stocks and bonds', 'S&P Target Risk Moderate', 'AOM', 'allocation', NULL),
  ('BALANCED_60_40', 'Balanced 60/40 stocks and bonds', 'S&P Target Risk Growth', 'AOR', 'allocation', 'Allocation proxy'),
  ('BALANCED_80_20', 'Growth 80/20 stocks and bonds', 'S&P Target Risk Aggressive', 'AOA', 'allocation', NULL),
  ('CASH', 'Cash and Treasury bills', 'Bloomberg 1-3 Month T-Bill', 'BIL', 'cash', 'Money market and stable value proxy'),
  ('EMERGING', 'Emerging-market stocks', 'MSCI Emerging Markets', 'EEM', 'equity', NULL),
  ('GLOBAL', 'Global stocks', 'MSCI ACWI', 'ACWI', 'equity', NULL),
  ('INTL_ALL', 'All stocks outside the U.S.', 'MSCI ACWI ex USA', 'ACWX', 'equity', NULL),
  ('INTL_DEVELOPED', 'Developed-market stocks outside the U.S.', 'MSCI EAFE', 'EFA', 'equity', NULL),
  ('INTL_GROWTH', 'International growth stocks', 'MSCI EAFE Growth', 'EFG', 'equity', 'International large growth group; reference fund for the growth side of the international style tilt'),
  ('INTL_SMALL', 'International small company stocks', 'MSCI EAFE Small Cap', 'SCZ', 'equity', 'International small and mid-size groups; one of the reference funds for company size'),
  ('INTL_VALUE', 'International value stocks', 'MSCI EAFE Value', 'EFV', 'equity', 'International large value group; reference fund for the value side of the international style tilt'),
  ('US_LARGE_BLEND', 'U.S. large company stocks', 'S&P 500', 'IVV', 'equity', 'Core U.S. large-cap proxy'),
  ('US_LARGE_GROWTH', 'U.S. large company growth stocks', 'S&P 500 Growth', 'IVW', 'equity', NULL),
  ('US_LARGE_VALUE', 'U.S. large company value stocks', 'S&P 500 Value', 'IVE', 'equity', NULL),
  ('US_MID_BLEND', 'U.S. mid-size company stocks', 'S&P MidCap 400', 'IJH', 'equity', NULL),
  ('US_MID_GROWTH', 'U.S. mid-size company growth stocks', 'S&P MidCap 400 Growth', 'IJK', 'equity', NULL),
  ('US_MID_VALUE', 'U.S. mid-size company value stocks', 'S&P MidCap 400 Value', 'IJJ', 'equity', NULL),
  ('US_SMALL_BLEND', 'U.S. small company stocks', 'S&P SmallCap 600', 'IJR', 'equity', NULL),
  ('US_SMALL_GROWTH', 'U.S. small company growth stocks', 'S&P SmallCap 600 Growth', 'IJT', 'equity', NULL),
  ('US_SMALL_VALUE', 'U.S. small company value stocks', 'S&P SmallCap 600 Value', 'IJS', 'equity', NULL),
  ('US_TOTAL_MARKET', 'U.S. total stock market', 'S&P Total Market', 'ITOT', 'equity', NULL),
  ('WORLD_DEVELOPED', 'Developed-market stocks worldwide', 'MSCI World', 'URTH', 'equity', NULL),
  ('CONVERTIBLE', 'Convertible securities', 'Bloomberg U.S. Convertibles Liquid Bond', 'CWB', 'fixed_income', 'Convertible bond proxy'),
  ('INTL_BOND', 'Bonds outside the U.S. (hedged)', 'Bloomberg Global Aggregate ex-USD Hedged', 'BNDX', 'fixed_income', NULL),
  ('US_AGG_BOND', 'U.S. investment-grade bonds', 'Bloomberg U.S. Aggregate', 'AGG', 'fixed_income', 'Core bond proxy'),
  ('US_CORP_BOND', 'U.S. investment-grade corporate bonds', 'Markit iBoxx USD Liquid Investment Grade', 'LQD', 'fixed_income', 'Corporate bond proxy'),
  ('US_GOVT_BOND', 'U.S. government bonds', 'ICE U.S. Treasury Core Bond', 'GOVT', 'fixed_income', 'Government bond proxy for the government and mortgage-backed group'),
  ('US_GOVT_SHORT', 'Short-term U.S. Treasuries', 'ICE U.S. Treasury 1-3 Year', 'SHY', 'fixed_income', NULL),
  ('US_HIGH_YIELD', 'U.S. high-yield bonds', 'Markit iBoxx USD Liquid High Yield', 'HYG', 'fixed_income', NULL),
  ('US_LONG_BOND', 'Long-term U.S. bonds', 'ICE U.S. Treasury 20+ Year', 'TLT', 'fixed_income', NULL),
  ('US_MUNI_BOND', 'U.S. municipal bonds', 'ICE AMT-Free US National Municipal', 'MUB', 'fixed_income', 'National municipal bond proxy; the alpha benchmark of the municipal bond group'),
  ('US_SHORT_BOND', 'Short-term U.S. bonds', 'Bloomberg U.S. 1-5 Year Government/Credit', 'ISTB', 'fixed_income', NULL),
  ('US_TIPS', 'Inflation-protected U.S. bonds', 'Bloomberg U.S. TIPS', 'TIP', 'fixed_income', NULL),
  ('US_UNIVERSAL_BOND', 'U.S. core-plus bonds', 'Bloomberg U.S. Universal', 'IUSB', 'fixed_income', 'Universal bond index proxy for the core-plus group'),
  ('COMMODITY', 'Commodities', 'DBIQ Optimum Yield Diversified Commodity', 'PDBC', 'real_assets', 'Broad commodity proxy; the alpha benchmark of the commodities group'),
  ('REAL_ESTATE', 'U.S. real estate securities', 'Dow Jones U.S. Real Estate Capped', 'IYR', 'real_assets', NULL);
