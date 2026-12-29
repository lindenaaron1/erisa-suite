// Settings for tests that look at one switch by itself: every rule that has a switch is off.
import { defaultSettings, type Settings } from '../../src/config/settings.js';

export function plainSettings(): Settings {
  const s = defaultSettings();
  const peers = s.peers as Record<string, unknown>;
  for (const key of ['intlLongerTermPlacement', 'bondDurationFromFiling', 'securitizedByCurrency', 'bondMultisectorFirst', 'globalBondLine', 'alternativesSplit',
    'lookThroughComplete', 'allocationMultiAssetBand', 'targetDateSeriesByName', 'optionFundsByHoldings', 'alternativesBoundary', 'leveragedToAlternatives',
    'publishedRegionLines', 'tipsBeforeCommodityFutures', 'fundOfFundsAllocation', 'strategyWordsYieldToHoldings', 'optionOverlaysByHoldings',
    'indexIncomeWordsToOptionIncome', 'calibratedPlacement', 'allocationNameWords', 'optionIncomeNameWords', 'strategyTextAllocation', 'mergerNameWords',
    'digitalAssetGroup', 'metalsEnergyGroups', 'preferredStockGroup', 'multiAssetOverlayGroup', 'tacticalAllocationGroup', 'derivExposurePlacement', 'derivStockFundToAlternatives', 'ownStocksBeforeWholeMarket',
    'lendingCollateralLeftOut', 'usByIndexFunds']) peers[key] = false;
  peers.optionIncomeMinCoverPct = 50;
  peers.bondCorporateDurationLongMin = null;
  s.scoring.internationalStyleScored = false;
  s.scoring.intlStyleOnThreeYearReading = false;
  s.reports.internationalUsFiguresHidden = false;
  return s;
}
