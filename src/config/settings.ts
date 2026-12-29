// Every limit, threshold and default the program uses, in one place. A value saved on the Settings page (the `settings`
// table) replaces the default here. The engines never read process.env: they receive a Settings object.

import { z } from 'zod';

export const SettingsSchema = z.object({
  // ---- Screening tests ----
  screening: z
    .object({
      // Active funds
      activeRank3yMax: z.number().default(50), // percentile 50 or better
      activeRank5yMax: z.number().default(50),
      activeMinYears: z.number().default(3),
      indexTrailingMaxPctPerYear: z.number().default(0.35), // 3-year annualized shortfall vs index: U.S. stock and bond index funds
      indexTrailingMaxPctPerYearInternational: z.number().default(0.75),
      indexTrailingMaxPctPerYearEmerging: z.number().default(1.0),
      indexTrackingErrorMax: z.number().default(4.0), // 3-year tracking error, percentage points
      indexMinYears: z.number().default(3),
      indexPeerRankSecondary: z.boolean().default(true),
      // Money market and stable value
      cashRank3yMax: z.number().default(50),
      cashRank5yMax: z.number().default(50),
      cashMinYears: z.number().default(3),
      tdfRank3yMax: z.number().default(50),
      tdfScoreMax: z.number().default(50), // the Fund Score, 50 or better
      tdfPassOneOfTwo: z.boolean().default(true),
      /**
       * The score limit: a score above it can by itself be a reason to look at replacing a fund.
       */
      scoreLimit: z.number().min(0).max(100).default(25),
      defaultTriggerSet: z.enum(['score_limit', 'no_score_limit']).default('score_limit'),
      indexScoreAboveLimit: z.enum(['fail', 'review']).default('review'),
      /**
       * The popular index exception: the score limit does not apply to an index fund that tracks one of the indexes on
       * the Popular Index Funds list, as long as it passes its index tracking and expense tests.
       */
      popularIndexException: z.boolean().default(true),
      expenseRatioPeerPercentileMax: z.number().default(50), // at or below peer median
      // Years required before a 5-year test applies; shorter records are judged on 3 years
      fiveYearTestMinYears: z.number().default(5),
      launchFromPublishedYear: z.boolean().default(false),
      flagDistributionFees: z.boolean().default(true), // 12b-1 or other distribution fee
    })
    .prefault({}),

  scoring: z
    .object({
      /**
       * share of the best recent month's class count a month needs to be the scoring month (vendor returns cover the
       * ticker classes, about 83% of all)
       */
      minCoverage: z.number().default(0.8),
      lookbackMonths: z.number().int().default(36), // alpha, Sharpe, tracking error, style
      minHistoryMonths: z.number().int().default(36), // at least 3 years to be scored
      managerChange2yPoints: z.number().default(5),
      managerChange1yPoints: z.number().default(10),
      managerChange2yYears: z.number().default(2),
      managerChange1yYears: z.number().default(1),
      tenureMinCoveragePct: z.number().min(0).max(100).default(40),
      /** groups in which tenure is scored whatever the coverage */
      tenureAlwaysScoredGroups: z.array(z.string()).default(['MONEY_MARKET']),
      moneyMarketRescoreBusinessDays: z.number().int().min(1).max(23).default(10),
      compositionGroups: z.array(z.string()).default([
        'US_LARGE_VALUE', 'US_LARGE_BLEND', 'US_LARGE_GROWTH', 'US_MID_VALUE', 'US_MID_BLEND', 'US_MID_GROWTH', 'US_SMALL_VALUE', 'US_SMALL_BLEND', 'US_SMALL_GROWTH',
        'INTL_LARGE_VALUE', 'INTL_LARGE_BLEND', 'INTL_LARGE_GROWTH', 'INTL_SMALL_MID_VALUE', 'INTL_SMALL_MID_GROWTH', 'INTL_REGION', 'EMERGING',
        'BOND_LONG', 'BOND_GOVERNMENT', 'BOND_CORE', 'BOND_CORE_PLUS', 'BOND_TIPS', 'BOND_MUNI',
      ]),
      assetsUnder75mPoints: z.number().default(5),
      assetsUnder50mPoints: z.number().default(10),
      assetsThreshold75m: z.number().default(75_000_000),
      assetsThreshold50m: z.number().default(50_000_000),
      compositionPoints: z.number().default(10),
      compositionMaxOutsidePct: z.number().default(20), // more than 20% outside the asset class
      stylePoints: z.number().default(10),
      styleScored: z.boolean().default(true),
      internationalStyleScored: z.boolean().default(true),
      intlStyleOnThreeYearReading: z.boolean().default(true),
      intlBorderlineSizePoints: z.number().min(0).max(10).default(2),
      intlBorderlineTilt: z.number().min(0).max(0.2).default(0.04),
      styleNameReadsTrackedIndex: z.boolean().default(false),
      alphaPublishedBenchmarks: z.boolean().default(false),
      outOfLineMonthSiblingMiddle: z.boolean().default(false),
      /** The line for outOfLineMonthSiblingMiddle, in percentage points. */
      outOfLineMonthLinePct: z.number().min(0.05).max(5).default(0.25),
      /** Holdings reports are read over this many months up to the scoring month. */
      styleLookbackMonths: z.number().int().min(12).max(120).default(36),
      /**
       * At least this many usable reports must be on file in that span, the latest included; fewer and nothing is
       * measured.
       */
      styleMinReports: z.number().int().min(2).max(40).default(4),
      styleMaxAgeMonths: z.number().int().min(3).max(24).default(9),
      /** A report counts only when at least this share of its stock value was matched to a company. */
      styleMinCoveragePct: z.number().min(0).max(100).default(50),
      styleSizeTolerancePct: z.number().min(0).max(30).default(5),
      styleScoreTolerance: z.number().min(0).max(1).default(0.1),
      expenseTopQuartilePoints: z.number().default(10),
      // Alpha and Sharpe: third quartile, fourth quartile, bottom decile, not calculated
      alphaPoints: z.array(z.number()).default([2.5, 5, 7.5]),
      alphaNotCalculatedPoints: z.number().default(7.5),
      sharpePoints: z.array(z.number()).default([2.5, 5, 7.5]),
      sharpeNotCalculatedPoints: z.number().default(7.5),
      alphaSharpeScoredSeparately: z.boolean().default(true),
      /**
       * Peer groups in which alpha is not evaluated. Money market funds have no alpha; the
       * Sharpe ratio is still scored there.
       */
      alphaNotEvaluatedGroups: z.array(z.string()).default(['MONEY_MARKET']),
      return1yPoints: z.array(z.number()).default([2.5, 5, 7.5]),
      return3yPoints: z.array(z.number()).default([5, 7.5, 10]),
      return5yPoints: z.array(z.number()).default([7.5, 10, 12.5]),
      // Percentile and tie handling
      /** the score itself: the percentile of a fund's points within its group */
      percentileMethod: z.enum(['rank-fraction', 'rank-fraction-up', 'rank-min']).default('rank-fraction'),
      /** each criterion's rank (returns, expense, alpha, Sharpe): rounded up, so 50 means at or above the median */
      criterionPercentileMethod: z.enum(['rank-fraction', 'rank-fraction-up', 'rank-min']).default('rank-fraction-up'),
      /**
       * expense ranks count a share class whose latest return has not yet arrived when it has a return within this many
       * months
       */
      expensePeerRecentMonths: z.number().int().min(1).max(24).default(6),
      tieMethod: z.enum(['average', 'min', 'max']).default('min'),
      rollingWindowsMonths: z.array(z.number().int()).default([12, 36, 60]),
    })
    .prefault({}),

  // ---- Peer groups ----
  peers: z
    .object({
      minFunds: z.number().int().default(5),
      minHistoryYears: z.number().default(3),
      sizeCutoffsPct: z.array(z.number()).default([70, 20, 10]), // large / mid / small by cumulative market cap
      sizeScale: z.enum(['anchored', 'fixed']).default('anchored'),
      sizeAnchors: z.object({
        large: z.array(z.string()).default(['IVV', 'VOO']),
        mid: z.array(z.string()).default(['IJH', 'IVOO', 'SPMD']),
        small600: z.array(z.string()).default(['IJR', 'VIOO', 'SPSM']),
        small2000: z.array(z.string()).default(['IWM', 'VTWO']),
      }).prefault({}),
      /**
       * international stocks: a fund reads large up to this place on the scale of the reference index funds (its own
       * scale, not the U.S. one)
       */
      intlLargeMaxPct: z.number().default(70),
      /** the style score counts as blend within this distance of the centre for the fund's size */
      valueGrowthNeutralBand: z.number().default(0.05),
      peerChangeMarginPoints: z.number().min(0).max(10).default(1),
      peerChangeStyleMargin: z.number().min(0).max(0.1).default(0.01),
      /**
       * the middle of the blend range by company size: the style score of a broad index fund of that size, so a fund
       * that holds the market for its size reads blend
       */
      styleBlendCentres: z.object({ large: z.number().default(0), mid: z.number().default(-0.12), small: z.number().default(-0.03) }).prefault({}),
      styleCentresAnchored: z.boolean().default(true),
      /**
       * international stock funds: the public index funds whose holdings are the reference for company size and for
       * value against growth
       */
      intlReferenceFunds: z.object({ standard: z.array(z.string()).default(['ACWX']), small: z.array(z.string()).default(['SCZ', 'VSS']), value: z.array(z.string()).default(['EFV']), growth: z.array(z.string()).default(['EFG']) }).prefault({}),
      /** the standard index holds about this share of the market's value; the small-company indexes the next part */
      intlStandardSharePct: z.number().default(85),
      intlSmallSharePct: z.number().default(14),
      /**
       * a measure counts when at least this share of the fund's foreign stock value was matched to the reference funds
       */
      intlMinCoveragePct: z.number().default(40),
      /** the tilt (-1 the value index, +1 the growth index) counts as blend within this distance of zero */
      intlStyleNeutralBand: z.number().default(0.2),
      /**
       * a fund that calls itself value (growth) is taken at its word unless its tilt is beyond this on the other side
       */
      intlStyleNameTolerance: z.number().default(0.1),
      intlLongerTermPlacement: z.boolean().default(true),
      intlChangeMarginPoints: z.number().min(0).max(10).default(1),
      intlChangeStyleMargin: z.number().min(0).max(0.2).default(0.04),
      /**
       * one country with at least this share of the stocks, or one region with at least regionMinPct, is a single
       * country or region fund
       */
      countryMinPct: z.number().default(70),
      regionMinPct: z.number().default(90),
      /** intermediate bond funds: government and mortgage-backed, corporate, and core plus, by share of bond value */
      bondGovernmentMinPct: z.number().default(85),
      bondCorporateMinPct: z.number().default(65),
      bondCorePlusMinPct: z.number().default(8),
      bondMultisectorMinPlusPct: z.number().default(30),
      bondMultisectorMinHighYieldPct: z.number().default(15),
      /**
       * a balanced fund with this share outside the U.S. is global; one that calls itself global, with the lower share
       */
      allocationGlobalMinForeignPct: z.number().default(40),
      allocationGlobalNamedMinForeignPct: z.number().default(25),
      bondDurationShortMax: z.number().default(3.5),
      bondDurationLongMin: z.number().default(7.0),
      bondDurationFromFiling: z.boolean().default(true),
      /**
       * securitizedByCurrency: in the U.S. and foreign shares the placement reads, a securitized bond (Form N-PORT
       * asset categories ABS-MBS, ABS-APCP, ABS-CBDO, ABS-O) counts by its currency, not by the country of the vehicle
       * that issued it: a dollar mortgage pool or loan obligation issued through a Cayman Islands vehicle is not a
       * foreign bond.
       */
      securitizedByCurrency: z.boolean().default(true),
      bondMultisectorFirst: z.boolean().default(true),
      bondCorporateMaxHighYieldPct: z.number().min(0).max(100).default(35),
      /** the corporate bond market as a whole has a duration of about seven years: a corporate bond fund is long from here */
      bondCorporateDurationLongMin: z.number().positive().nullable().default(8),
      /**
       * globalBondLine: a bond fund is an international and global bond fund from globalBondMinForeignPct foreign
       * issuers, a line of its own instead of the stock funds' foreignMinPctForInternational.
       */
      globalBondLine: z.boolean().default(true),
      globalBondMinForeignPct: z.number().min(0).max(100).default(40),
      bondDurationLines: z.enum(['fixed', 'anchored']).default('fixed'),
      /**
       * The anchor funds. The run's log names each anchor's current name and index beside its reading, so a change
       * shows there.
       */
      bondDurationAnchors: z.object({
        core: z.array(z.string()).default(['AGG', 'BND', 'SCHZ', 'SPAB', 'FXNAX']),
        short: z.array(z.string()).default(['BSV', 'ISTB', 'VCSH', 'IGSB', 'SPSB']),
        long: z.array(z.string()).default(['BLV', 'ILTB', 'VCLT', 'SPLB', 'TLT']),
      }).prefault({}),
      muniShortMaxYears: z.number().min(1).max(10).default(5),
      muniLongMinYears: z.number().min(6).max(30).default(12),
      muniMaturityLines: z.enum(['anchored', 'fixed']).default('anchored'),
      muniMaturityAnchors: z.object({
        broad: z.array(z.string()).default(['MUB', 'SCMB', 'VTEB', 'TFI', 'FMUN', 'BIDAX', 'TAXT']),
        short: z.array(z.string()).default(['SUB', 'SHM', 'VTES', 'SMB', 'TAXS']),
        long: z.array(z.string()).default(['LMUB', 'PZA', 'MLN', 'VTEL']),
      }).prefault({}),
      muniMaturityMarginYears: z.number().min(0).max(2).default(0.5),
      allocationEquityBands: z.array(z.number()).default([15, 30, 50, 70, 85]),
      allocationShareBasis: z.enum(['stocks-bonds-cash', 'stocks-bonds']).default('stocks-bonds-cash'),
      foreignMinPctForInternational: z.number().default(60),
      usMinPctForDomestic: z.number().default(70),
      /**
       * a stock fund with at least this share of its stock holdings (by value, unmatched holdings counted in the base)
       * in one broad sector is a sector fund
       */
      sectorMinPct: z.number().default(70),
      alternativesSplit: z.boolean().default(true),
      lookThroughComplete: z.boolean().default(true),
      lookThroughMinReadPct: z.number().min(0).max(100).default(90),
      lookThroughLongerTermMaxFundsPct: z.number().min(0).max(100).default(10),
      /**
       * allocationMultiAssetBand: a fund whose own name says allocation, balanced or multi-asset (or whose index the
       * index rule reads as an allocation index) is placed in the allocation band of its stock share whatever its bond
       * share, so the "over 85% stocks" band is open to it.
       */
      allocationMultiAssetBand: z.boolean().default(true),
      allocationMultiAssetMinReadPct: z.number().min(0).max(100).default(90),
      allocationMultiAssetMinBondPct: z.number().min(0).max(100).default(5),
      /**
       * targetDateSeriesByName: a fund whose name, its year taken out, is the name of a target-date series (three or
       * more vintage years under one name, two or more of them target-date funds by their own SEC census filings, Form
       * N-CEN) is a target-date fund of its year; one with no year whose name, its "income" or "retirement" words taken
       * out, is the series' name, the series' retirement-income fund. For a fund the census has not marked yet (a new
       * 2070 fund) or whose name lacks the words the target-date rule reads ("Lifetime", "One Choice", "Destination",
       * "Solution").
       */
      targetDateSeriesByName: z.boolean().default(true),
      targetDateSeriesMinStockPct: z.number().min(0).max(100).default(10),
      /**
       * optionFundsByHoldings (only while alternativesSplit is on as well): a stock fund whose name and index carry
       * none of the strategy words is read by its own Form N-PORT option positions.
       */
      optionFundsByHoldings: z.boolean().default(true),
      optionIncomeMinCoverPct: z.number().min(0).max(200).default(30),
      optionIncomeMaxCoverPct: z.number().min(0).max(1000).default(150),
      optionBufferMinPutCoverPct: z.number().min(0).max(1000).default(50),
      optionBufferMaxPutCoverPct: z.number().min(0).max(1000).default(200),
      alternativesBoundary: z.boolean().default(true),
      multistrategyMinAltFundsPct: z.number().min(0).max(100).default(30),
      /**
       * leveragedToAlternatives: a fund with a strong leveraged or inverse mark (the alternatives split's own
       * reading, leverageMarks) that the rules place outside the alternatives and sector groups goes to Alternatives:
       * with the split off to the one group, with it on to its trading group. A weak mark alone ("leveraged" or "bear")
       * decides nothing, as in the split.
       */
      leveragedToAlternatives: z.boolean().default(true),
      publishedRegionLines: z.boolean().default(true),
      domesticStockMinUsPct: z.number().min(0).max(100).default(75),
      internationalStockMaxUsPct: z.number().min(0).max(100).default(20),
      tipsBeforeCommodityFutures: z.boolean().default(true),
      fundOfFundsAllocation: z.boolean().default(true),
      fundOfFundsAllocationMinFundsPct: z.number().min(0).max(100).default(50),
      fundOfFundsAllocationMinBondPct: z.number().min(0).max(100).default(5),
      fundOfFundsAllocationMinReadPct: z.number().min(0).max(100).default(90),
      fundOfFundsAllocationByName: z.boolean().default(true),
      /**
       * Strategy words: a fund the alternatives step reads by a word that names a family, a theme or a style more often
       * than a strategy ("Multi-Strategy", "Trend Fund", "Volatility", a plain "Leveraged", the buffer families' names
       * Innovator, TrueShares, AllianzIM and FT Vest, and "Hedged Equity" after a region word, "Japan Hedged Equity") is
       * placed by the rest of the ladder with that word set aside in the text it stood in, when its holdings read as a
       * stock fund with no strategy of derivatives: strategyWordsMinStockPct or more in stocks; in its latest report no
       * derivative on stocks and no short derivative with a value above zero (the profile counts only those: a written
       * option or a position at a loss is not counted, so the option reading, which this switch keeps stored, is the
       * test of options), no option position, no other derivative (a region's currency forwards aside), no strong
       * leveraged or inverse mark, no alternative fund held; and the rest of the ladder places it with the stock, sector
       * or real estate funds. A word that names the strategy itself (buffer, covered call, long/short, market neutral,
       * managed futures, hedged equity alone) is not read.
       */
      strategyWordsYieldToHoldings: z.boolean().default(true),
      strategyWordsMinStockPct: z.number().min(0).max(100).default(90),
      /**
       * The holdings mix: a fund the holdings rules place with the stock, bond or cash funds by its stocks or bonds
       * alone, whose own Form N-PORT option positions (every option's terms plain; this
       * switch keeps the reading stored and checks its load) say it is an option strategy: (1) a collar, half or more in
       * stocks with written calls covering the option income lines and purchased puts covering its buffer lines,
       * goes to the hedged stock funds; (2) calls written on stocks it does not hold, under 10% in stocks, written calls
       * covering the option income lines, no put option, and a long leg beside them (purchased calls or another equity
       * derivative), goes to the option income funds. With the alternatives split, those groups; without it, the one
       * alternatives group.
       */
      optionOverlaysByHoldings: z.boolean().default(true),
      /**
       * Index names: an index fund its tracked index places with the U.S., international, global or emerging-market
       * stock funds, whose own name or tracked index names an option income strategy, "Target Income", "Risk Managed
       * Income", "High Income", "Enhanced Income", "Premium Income" or "Option Income" (any dash between the words), in
       * a text that itself reads as a stock index ("S&P 500 High Income"), goes to the option income funds. "High
       * Income" and "Enhanced Income" name bond funds too, so the words are read only there; an active fund compared
       * with a stock index in its report is not read; a strong leveraged or inverse mark is left to the leveraged rule;
       * a fund the option reading places keeps that place; the alternatives step's own words are unchanged.
       */
      indexIncomeWordsToOptionIncome: z.boolean().default(true),
      calibratedPlacement: z.boolean().default(true),
      allocationNameWords: z.boolean().default(true),
      allocationNameWordsMinStockPct: z.number().min(0).max(100).default(10),
      allocationNameWordsMinBondCashPct: z.number().min(0).max(100).default(10),
      optionIncomeNameWords: z.boolean().default(true),
      strategyTextAllocation: z.boolean().default(true),
      mergerNameWords: z.boolean().default(true),
      digitalAssetGroup: z.boolean().default(true),
      metalsEnergyGroups: z.boolean().default(true),
      preferredStockGroup: z.boolean().default(true),
      multiAssetOverlayGroup: z.boolean().default(true),
      tacticalAllocationGroup: z.boolean().default(true),
      derivExposurePlacement: z.boolean().default(true),
      derivLeveragedMinExposurePct: z.number().min(100).max(1000).default(145),
      derivInverseMinExposurePct: z.number().min(10).max(1000).default(50),
      derivLongShortMinShortPct: z.number().min(1).max(100).default(40),
      /**
       * A fund that holds its stocks through futures or swaps (stocksThroughDerivatives) goes to the alternatives group:
       * its report shows bonds and cash, which would rank it with balanced or bond funds. The line is its stock exposure
       * in all, in percent of net assets.
       */
      derivStockFundToAlternatives: z.boolean().default(true),
      derivStockFundMinExposurePct: z.number().min(50).max(145).default(80),
      derivStockFundMinDerivPct: z.number().min(10).max(145).default(35),
      /**
       * A fund's own index, name and stocks come before the index of the whole market its report is shown against: an
       * index fund whose own index names no group is placed by its name, then by its stocks, and an active fund whose
       * report names the whole U.S. market and no other index by its stocks. An index of a part of the U.S. market
       * comes before the whole market of the same report, and a name that says only "stocks" places nothing. An index
       * the fund is only compared with places no fund whose stocks are elsewhere, one that picks its stocks by dividends,
       * sales, cash flow, price rise or swings says no style, and the few own stocks of a fund of funds say nothing.
       */
      ownStocksBeforeWholeMarket: z.boolean().default(true),
      sectorSplitMinPct: z.number().min(0).max(100).optional(),
      /**
       * The amount a fund's own Form N-PORT filing marks as reinvested cash collateral for loaned securities (Item
       * C.12.a; kept by the holdings load) is left out of its mix: the composition figure; the whole mix the placement
       * reads from its latest report, so every line of the placement that reads that mix can move a fund: 50% or more in
       * stocks (a stock fund), 60% or more in bonds with under 10% in stocks (a bond fund), 80% or more in cash (the
       * ultra-short and stable-value group, and the inverse-fund rule beside it), under 50% in stocks, bonds and cash
       * ("Other"), 50% in emerging-market issuers, the allocation bands, the U.S. and foreign lines (the 70% line among
       * them); and the three-year stock share of the allocation bands where every report of the window carries the
       * marks. Only from a holding in the cash or fund bucket as the filing files it; never by name. A report whose
       * marks were not read is left as it is.
       */
      lendingCollateralLeftOut: z.boolean().default(true),
      usByIndexFunds: z.boolean().default(true),
    })
    .refine((p) => p.muniShortMaxYears < p.muniLongMinYears, { message: 'peers.muniShortMaxYears must be below peers.muniLongMinYears', path: ['muniShortMaxYears'] })
    .prefault({}),

  // ---- Daily alerts ----
  alerts: z
    .object({
      trail1dPct: z.number().default(1.0),
      trail1mPct: z.number().default(2.0),
      trackingErrorRiseThreshold: z.number().default(0.5),
      stalePriceDays: z.number().int().default(3),
      filingForms: z.array(z.string()).default(['497', '485BPOS', 'N-CSR', '497K']),
    })
    .prefault({}),

  // ---- Report ----
  reports: z
    .object({
      /** The U.S. size and style figures of an international fund come from its few U.S.-listed stocks, so they are not shown. */
      internationalUsFiguresHidden: z.boolean().default(true),
    })
    .prefault({}),

  // ---- Data ----
  data: z
    .object({
      secMaxRps: z.number().default(8),
      preferVendorReturns: z.boolean().default(true),
      returnCrossCheckTolerancePct: z.number().default(0.25),
      secFirstWithinPct: z.number().min(0).max(5).default(0.25),
      vendorMaxErrorPct: z.number().min(0).max(100).default(5),
      vendorMinErrors: z.number().int().min(1).default(50),
      secTickerClass: z.boolean().default(false),
      expenseGrossLessWaiver: z.boolean().default(false),
      expenseWaiverEndDropped: z.boolean().default(false),
    })
    .prefault({}),
})
  .superRefine((s, ctx) => { for (const r of switchGuardRefusals(s)) ctx.addIssue({ code: 'custom', message: r.message, path: r.path }); });

/** A combination of settings that would give wrong scores is refused, with the reason. */
export function switchGuardRefusals(s: { scoring: Record<string, unknown>; peers: Record<string, unknown> }): Array<{ path: string[]; message: string }> {
  const out: Array<{ path: string[]; message: string }> = [];
  if (s.scoring.internationalStyleScored === true && s.peers.intlLongerTermPlacement !== true)
    out.push({ path: ['scoring', 'internationalStyleScored'], message: 'scoring.internationalStyleScored needs peers.intlLongerTermPlacement: switch the three-year placement on first.' });
  return out;
}

export type Settings = z.infer<typeof SettingsSchema>;

/** The defaults with nothing changed. */
export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}

export function buildSettings(overrides: unknown = {}): Settings {
  const merged = deepMerge(defaultSettings() as unknown as Record<string, unknown>, (overrides ?? {}) as Record<string, unknown>);
  return SettingsSchema.parse(merged);
}

/** What the program reads from its environment. Everything else is a setting or is kept in the database. */
export interface Env {
  databaseUrl: string;
  host: string;
  port: number;
  /** the key file, the downloads and the logs */
  dataFolder: string;
  /** the built pages; null: `../web` beside the bundled server */
  webFolder: string | null;
  /** set by the desktop program only: with it, and only then, the server can be stopped by a request */
  desktopToken: string | null;
  /** the desktop program prints PDFs itself; without it a Chrome on this computer does */
  pdfPrinterUrl: string | null;
  chromePath: string | null;
  secMaxRps: number;
  /** set by a test only: an address on this computer that stands in for the SEC, so that what a test enters never leaves it */
  secTestAddress?: string | null;
}

/** A stand-in for the SEC is taken on this computer only. A wrong value stops the program: it never falls back to the SEC itself. */
function testAddress(given: string | null): string | null {
  if (given !== null && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(given)) throw new Error('SEC_TEST_ADDRESS is for tests only. It has to name this computer, like http://127.0.0.1:4999.');
  return given;
}

export function readEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const opt = (k: string) => (env[k] && env[k]!.trim() !== '' ? env[k]!.trim() : null);
  return {
    secTestAddress: testAddress(opt('SEC_TEST_ADDRESS')),
    databaseUrl: opt('DATABASE_URL') ?? 'postgresql://erisa:erisa@127.0.0.1:5432/erisa',
    host: opt('HOST') ?? '127.0.0.1',
    port: Number(opt('PORT') ?? 4610) || 4610,
    dataFolder: opt('DATA_FOLDER') ?? 'data',
    webFolder: opt('WEB_FOLDER'),
    desktopToken: opt('DESKTOP_TOKEN'),
    pdfPrinterUrl: opt('PDF_PRINTER_URL'),
    chromePath: opt('CHROME_PATH'),
    secMaxRps: Math.min(8, Number(opt('SEC_MAX_RPS') ?? 8) || 8),
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMerge(out[k] as Record<string, unknown>, v);
    else out[k] = v;
  }
  return out;
}

/** Flat list of every setting with its path, used by the Settings screen and the API. */
export function listSettingPaths(obj: unknown = defaultSettings(), prefix = ''): Array<{ path: string; value: unknown }> {
  const out: Array<{ path: string; value: unknown }> = [];
  if (!isPlainObject(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v)) out.push(...listSettingPaths(v, p));
    else out.push({ path: p, value: v });
  }
  return out;
}
