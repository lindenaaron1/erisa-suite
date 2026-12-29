// Pure classification rules for the peer groups. No database or web code here. Inputs are plain numbers derived
// from holdings and filings; outputs are peer-group codes.
import type { Settings } from '../config/settings.js';
import { normalizeDashes } from './index-proxies.js';
import type { FullMix } from '../ingest/look-through.js';
import { notePct, sharesWithRules, US_INDEX_WORDS, type LendingCollateral } from './composition-rules.js';
import { learnedWordGroup } from '../peers/calibration.js';

/** Asset mix of a fund as percentages of net assets (long positions; derivatives excluded). */
export interface AssetMix {
  equityPct: number;
  bondPct: number;
  cashPct: number;
  otherPct: number;
  usPct: number; // share of equity+bond value in U.S. issuers
  foreignPct: number;
  emergingPct: number;
  realEstatePct: number;
  fundOfFundsPct: number; // value held in other funds (RF / ETF holdings)
}

export const PEER_GROUPS: Array<{ code: string; name: string; assetClass: 'equity' | 'fixed_income' | 'allocation' | 'target_date' | 'cash' | 'real_assets' | 'other'; benchmark: string | null }> = [
  { code: 'US_LARGE_VALUE', name: 'U.S. large company, value', assetClass: 'equity', benchmark: 'US_LARGE_VALUE' },
  { code: 'US_LARGE_BLEND', name: 'U.S. large company, blend', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'US_LARGE_GROWTH', name: 'U.S. large company, growth', assetClass: 'equity', benchmark: 'US_LARGE_GROWTH' },
  { code: 'US_MID_VALUE', name: 'U.S. mid-size company, value', assetClass: 'equity', benchmark: 'US_MID_VALUE' },
  { code: 'US_MID_BLEND', name: 'U.S. mid-size company, blend', assetClass: 'equity', benchmark: 'US_MID_BLEND' },
  { code: 'US_MID_GROWTH', name: 'U.S. mid-size company, growth', assetClass: 'equity', benchmark: 'US_MID_GROWTH' },
  { code: 'US_SMALL_VALUE', name: 'U.S. small company, value', assetClass: 'equity', benchmark: 'US_SMALL_VALUE' },
  { code: 'US_SMALL_BLEND', name: 'U.S. small company, blend', assetClass: 'equity', benchmark: 'US_SMALL_BLEND' },
  { code: 'US_SMALL_GROWTH', name: 'U.S. small company, growth', assetClass: 'equity', benchmark: 'US_SMALL_GROWTH' },
  // international stocks by company size and style; the two earlier groups, developed markets and all markets, are
  // retired
  { code: 'INTL_LARGE_VALUE', name: 'International large company, value', assetClass: 'equity', benchmark: 'INTL_VALUE' },
  { code: 'INTL_LARGE_BLEND', name: 'International large company, blend', assetClass: 'equity', benchmark: 'INTL_DEVELOPED' },
  { code: 'INTL_LARGE_GROWTH', name: 'International large company, growth', assetClass: 'equity', benchmark: 'INTL_GROWTH' },
  { code: 'INTL_SMALL_MID_VALUE', name: 'International small and mid-size company, value', assetClass: 'equity', benchmark: 'INTL_SMALL' },
  { code: 'INTL_SMALL_MID_BLEND', name: 'International small and mid-size company, blend', assetClass: 'equity', benchmark: 'INTL_SMALL' },
  { code: 'INTL_SMALL_MID_GROWTH', name: 'International small and mid-size company, growth', assetClass: 'equity', benchmark: 'INTL_SMALL' },
  { code: 'INTL_REGION', name: 'International stocks, single country or region', assetClass: 'equity', benchmark: 'INTL_DEVELOPED' },
  { code: 'EMERGING', name: 'Emerging-market stocks', assetClass: 'equity', benchmark: 'EMERGING' },
  { code: 'GLOBAL', name: 'Global stocks', assetClass: 'equity', benchmark: 'GLOBAL' },
  { code: 'REAL_ESTATE', name: 'Real estate securities', assetClass: 'real_assets', benchmark: 'REAL_ESTATE' },
  { code: 'SECTOR', name: 'Sector and specialty stocks', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_TECHNOLOGY', name: 'Sector stocks, technology', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_HEALTH', name: 'Sector stocks, health care', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_FINANCIAL', name: 'Sector stocks, financial services', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_ENERGY', name: 'Sector stocks, energy', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_ENERGY_LP', name: 'Sector stocks, energy limited partnerships', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_NATURAL_RESOURCES', name: 'Sector stocks, natural resources', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_PRECIOUS_METALS', name: 'Sector stocks, precious-metals mining', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_UTILITIES', name: 'Sector stocks, utilities', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_INDUSTRIALS', name: 'Sector stocks, industrials', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_INFRASTRUCTURE', name: 'Sector stocks, infrastructure', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_COMMUNICATIONS', name: 'Sector stocks, communications', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_CONSUMER_DISCRETIONARY', name: 'Sector stocks, consumer discretionary', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_CONSUMER_STAPLES', name: 'Sector stocks, consumer staples', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_DIGITAL_ASSETS', name: 'Sector stocks, digital-asset companies', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_INDUSTRIAL_METALS', name: 'Sector stocks, industrial metals and mining', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'SECTOR_ALTERNATIVE_ENERGY', name: 'Sector stocks, alternative energy', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'COMMODITIES', name: 'Commodities', assetClass: 'real_assets', benchmark: 'COMMODITY' },
  { code: 'ALTERNATIVES', name: 'Alternatives (options-based, buffer, leveraged, long/short)', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_LEVERAGED_EQUITY', name: 'Alternatives, leveraged stock funds', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'ALT_INVERSE_EQUITY', name: 'Alternatives, inverse stock funds', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'ALT_LEVERAGED_BOND', name: 'Alternatives, leveraged bond funds', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'ALT_INVERSE_BOND', name: 'Alternatives, inverse bond funds', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'ALT_LEVERAGED_COMMODITY', name: 'Alternatives, leveraged commodity funds', assetClass: 'real_assets', benchmark: 'COMMODITY' },
  { code: 'ALT_INVERSE_COMMODITY', name: 'Alternatives, inverse commodity funds', assetClass: 'real_assets', benchmark: 'COMMODITY' },
  { code: 'ALT_LEVERAGED_OTHER', name: 'Alternatives, other leveraged and inverse funds', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_DIGITAL_ASSETS', name: 'Alternatives, digital-asset funds', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'PREFERRED', name: 'Preferred stock', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'ALT_LONG_SHORT', name: 'Alternatives, long-short stock funds', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'ALT_DERIVATIVE_INCOME', name: 'Alternatives, option income stock funds', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'ALT_EQUITY_HEDGED', name: 'Alternatives, hedged stock funds', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'ALT_DEFINED_OUTCOME', name: 'Alternatives, buffer and defined-outcome funds', assetClass: 'equity', benchmark: 'US_LARGE_BLEND' },
  { code: 'ALT_MACRO', name: 'Alternatives, macro strategies', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_EVENT_DRIVEN', name: 'Alternatives, event-driven strategies', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_RELATIVE_VALUE', name: 'Alternatives, relative value and arbitrage', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_MULTISTRATEGY', name: 'Alternatives, multistrategy', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_MARKET_NEUTRAL', name: 'Alternatives, market neutral', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_SYSTEMATIC_TREND', name: 'Alternatives, managed futures and trend', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALT_MULTI_ASSET_OVERLAY', name: 'Alternatives, multi-asset overlay funds', assetClass: 'other', benchmark: 'BALANCED_60_40' },
  { code: 'ALLOC_TACTICAL', name: 'Balanced, tactical (the mix moves by design)', assetClass: 'allocation', benchmark: 'BALANCED_60_40' },
  { code: 'BOND_SHORT', name: 'Short-term bonds', assetClass: 'fixed_income', benchmark: 'US_SHORT_BOND' },
  { code: 'BOND_CORE', name: 'Intermediate core bonds', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_CORE_PLUS', name: 'Intermediate core-plus bonds', assetClass: 'fixed_income', benchmark: 'US_UNIVERSAL_BOND' },
  { code: 'BOND_CORPORATE', name: 'Corporate bonds', assetClass: 'fixed_income', benchmark: 'US_CORP_BOND' },
  { code: 'BOND_GOVERNMENT', name: 'Government and mortgage-backed bonds', assetClass: 'fixed_income', benchmark: 'US_GOVT_BOND' },
  { code: 'BOND_LONG', name: 'Long-term bonds', assetClass: 'fixed_income', benchmark: 'US_LONG_BOND' },
  { code: 'BOND_HIGH_YIELD', name: 'High-yield bonds', assetClass: 'fixed_income', benchmark: 'US_HIGH_YIELD' },
  { code: 'BOND_TIPS', name: 'Inflation-protected bonds', assetClass: 'fixed_income', benchmark: 'US_TIPS' },
  { code: 'BOND_INTL', name: 'International and global bonds', assetClass: 'fixed_income', benchmark: 'INTL_BOND' },
  { code: 'BOND_MUNI_NATIONAL_SHORT', name: 'Municipal bonds, national, short-term', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_NATIONAL_INTERMEDIATE', name: 'Municipal bonds, national, intermediate', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_NATIONAL_LONG', name: 'Municipal bonds, national, long-term', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_STATE_SHORT', name: 'Municipal bonds, single state, short-term', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_STATE_INTERMEDIATE', name: 'Municipal bonds, single state, intermediate', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_STATE_LONG', name: 'Municipal bonds, single state, long-term', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_CA_INTERMEDIATE', name: 'Municipal bonds, California, intermediate', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_CA_LONG', name: 'Municipal bonds, California, long-term', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_NY_INTERMEDIATE', name: 'Municipal bonds, New York, intermediate', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_NY_LONG', name: 'Municipal bonds, New York, long-term', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_MA', name: 'Municipal bonds, Massachusetts', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_MN', name: 'Municipal bonds, Minnesota', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_NJ', name: 'Municipal bonds, New Jersey', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_OH', name: 'Municipal bonds, Ohio', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_PA', name: 'Municipal bonds, Pennsylvania', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MUNI_HIGH_YIELD', name: 'Municipal bonds, high yield', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'BOND_MULTISECTOR', name: 'Multi-sector and flexible bonds', assetClass: 'fixed_income', benchmark: 'US_AGG_BOND' },
  { code: 'CONVERTIBLES', name: 'Convertible securities', assetClass: 'fixed_income', benchmark: 'CONVERTIBLE' },
  { code: 'MONEY_MARKET', name: 'Money market funds', assetClass: 'cash', benchmark: 'CASH' },
  { code: 'CASH', name: 'Ultra-short bonds and stable value', assetClass: 'cash', benchmark: 'CASH' },
  { code: 'ALLOC_CONSERVATIVE', name: 'Balanced, conservative (15 to 30% stocks)', assetClass: 'allocation', benchmark: 'BALANCED_30_70' },
  { code: 'ALLOC_MODERATE', name: 'Balanced, moderate (30 to 50% stocks)', assetClass: 'allocation', benchmark: 'BALANCED_40_60' },
  { code: 'ALLOC_BALANCED', name: 'Balanced (50 to 70% stocks)', assetClass: 'allocation', benchmark: 'BALANCED_60_40' },
  { code: 'ALLOC_GROWTH', name: 'Balanced, growth (70 to 85% stocks)', assetClass: 'allocation', benchmark: 'BALANCED_80_20' },
  { code: 'ALLOC_AGGRESSIVE', name: 'Balanced, aggressive (over 85% stocks)', assetClass: 'allocation', benchmark: 'BALANCED_80_20' },
  { code: 'ALLOC_GLOBAL', name: 'Balanced, global', assetClass: 'allocation', benchmark: 'BALANCED_60_40' },
  { code: 'OTHER', name: 'Other and unclassified', assetClass: 'other', benchmark: null },
];

export const RETIRED_GROUPS = ['INTL_DEVELOPED', 'INTL_ALL', 'BOND_MUNI'];
/** The retired groups that stay on while a fund in effect is in them. */
const RETIRED_WHILE_IN_USE = ['BOND_MUNI'];

export function groupActive(code: string, activeNow: boolean, inUse: boolean, moment: 'save' | 'run'): boolean {
  if (RETIRED_GROUPS.includes(code)) return RETIRED_WHILE_IN_USE.includes(code) && inUse;
  if (code.startsWith('TDF_') || isNewSectorGroup(code) || isNewAltGroup(code) || isMunicipalGroup(code) || hiddenUntilSwitched(code, {})) return moment === 'run' ? inUse : activeNow || inUse;
  return activeNow || inUse;
}

/**
 * Pure: the group an override puts a fund in. An override to the one municipal group means "municipal bonds": the fund
 * takes its municipal group by maturity and state, the one the run placed it in when the rules read it as municipal,
 * otherwise the one its own facts give.
 */
export interface PinRules { sectorRules?: boolean; altRules?: boolean; split?: boolean }
export function resolveOverride(code: string, placed: string, municipal: () => string, rules: PinRules = {}): string {
  if (isNewSectorGroup(code) || isNewAltGroup(code) || isNewMunicipalGroup(code) || code === 'PREFERRED' || code === 'ALLOC_TACTICAL') return placed;
  if (code === 'SECTOR' && rules.sectorRules) return placed;
  if (code === 'ALTERNATIVES' && rules.altRules && rules.split) return placed;
  if (code !== 'BOND_MUNI') return code;
  return isMunicipalGroup(placed) && placed !== 'BOND_MUNI' ? placed : municipal();
}

export function pinnedDecision(code: string, rules: PinRules, d0: PeerDecision, f: FundFacts, s: Settings['peers']): PeerDecision | null {
  if (code === 'ALT_MULTI_ASSET_OVERLAY' && s.multiAssetOverlayGroup !== true) return null;
  if (code === 'ALLOC_TACTICAL') return s.tacticalAllocationGroup === true ? { code, rule: d0.rule, reason: d0.reason } : null;
  if (isNewSectorGroup(code) || isNewAltGroup(code)) return { code, rule: d0.rule, reason: d0.reason };
  if (code === 'PREFERRED') return s.preferredStockGroup === true ? { code, rule: d0.rule, reason: d0.reason } : null;
  if (isNewMunicipalGroup(code)) {
    // the fund's own municipal group: the rules' when they read it as municipal, else its facts read as municipal bonds
    const own = isNewMunicipalGroup(d0.code) ? d0 : municipalGroup(f, s);
    const ownByStateAndMaturity = own.code === 'BOND_MUNI_HIGH_YIELD' ? own.fallback : own.code;
    const range = municipalMaturityOfGroup(code) ?? own.range;
    return { code, rule: d0.rule, reason: d0.reason, ...(ownByStateAndMaturity ? { fallback: ownByStateAndMaturity } : {}), ...(range ? { range } : {}) };
  }
  if (code === 'SECTOR' && rules.sectorRules) {
    if (isSectorGroup(d0.code) || (s.alternativesSplit && isTradingGroup(d0.code))) return d0;
    const g = sectorGroup(f, s, { via: 'holdings' });
    return { code: g.code, rule: d0.rule, reason: `${d0.reason}; ${g.how}` };
  }
  if (code === 'ALTERNATIVES' && rules.altRules && s.alternativesSplit) {
    if (isAltGroup(d0.code)) return d0;
    const g = altGroup(f, s, { via: 'name', text: f.name });
    return { code: g.code, rule: d0.rule, reason: `${d0.reason}; ${g.how}` };
  }
  return null;
}

export const ALT_ONE_GROUP_RENAMED = 'Alternatives, other strategies';
/**
 * Pure: the one alternatives group's name, renamed exactly when a run with the alternatives groups is in effect
 * (`renamed`).
 */
export function altOneGroupName(renamed: boolean): string {
  return renamed ? ALT_ONE_GROUP_RENAMED : PEER_GROUPS.find((g) => g.code === 'ALTERNATIVES')!.name;
}

/** Pure: why a new override to a group is refused, or null. */
export function overrideRefusal(code: string, active: ReadonlySet<string>, known?: ReadonlySet<string>): string | null {
  if (known && !known.has(code) && !programGroupRow(code)) return `There is no peer group ${code}: choose one of the groups on the list.`;
  if (isNewAltGroup(code) && !active.has(code)) return `The peer group "${PEER_GROUPS.find((g) => g.code === code)?.name ?? code}" is not in use (the alternatives split is off, no peer run has used it yet, or it has too few funds): choose "${altOneGroupName([...active].some((c) => isNewAltGroup(c)))}".`;
  if (isNewSectorGroup(code) && !active.has(code)) return `The peer group "${PEER_GROUPS.find((g) => g.code === code)?.name ?? code}" is not in use (no peer run has used it yet, or it has too few funds): choose "${PEER_GROUPS.find((g) => g.code === 'SECTOR')!.name}".`;
  if ((code === 'PREFERRED' || code === 'ALLOC_TACTICAL') && !active.has(code)) return `The peer group "${PEER_GROUPS.find((g) => g.code === code)!.name}" is not in use (its switch is off, no peer run has used it yet, or it has too few funds): choose one of the groups in use.`;
  if (isMunicipalGroup(code) && code !== 'BOND_MUNI' && !active.has(code)) return `The peer group "${PEER_GROUPS.find((g) => g.code === code)?.name ?? code}" is not in use (no peer run has used it yet, or it has too few funds): ${active.has('BOND_MUNI') ? 'choose "Municipal bonds", which the next peer run places by maturity and state.' : 'choose one of the municipal groups in use.'}`;
  if (RETIRED_GROUPS.includes(code) && (!RETIRED_WHILE_IN_USE.includes(code) || !active.has(code)))
    return `The peer group ${code} is no longer in use: choose one of the groups that replaced it${isMunicipalGroup(code) ? ' (the municipal groups by maturity and state, and high yield by name)' : ''}.`;
  return null;
}

/**
 * Pure: the row of a group the program itself knows, for writing it before any universe run has: a group of its own
 * list, or a standard target-date vintage (retirement income, 2005 to 2075 in fives). Null for anything else.
 */
export function programGroupRow(code: string): { code: string; name: string; asset_class: string; benchmark_code: string | null; parent_code: string | null } | null {
  const g = PEER_GROUPS.find((x) => x.code === code);
  if (g) return { code, name: g.name, asset_class: g.assetClass, benchmark_code: g.benchmark, parent_code: parentGroup(code) };
  const m = /^TDF_(0|[1-9]\d{0,3})$/.exec(code);
  const v = m ? Number(m[1]) : NaN;
  if (m && (v === 0 || (v >= 2005 && v <= 2075 && standardVintage(v) === v))) return { code, name: targetDateGroupName(v), asset_class: 'target_date', benchmark_code: null, parent_code: parentGroup(code) };
  return null;
}

/**
 * Pure: the group to offer on the hand-entry form for a suggested group. A municipal group that is not switched on yet
 * is offered as the one municipal group, which the next peer run then places by maturity and state
 * (resolveOverride). After that run, when the one municipal group is off too, the municipal group that is on for
 * the fund's own maturity: its single-state group (`fallback`, from the suggestion), then the national group of that
 * maturity, then national intermediate (standingMunicipalGroup). Never a taxable group.
 */
export function suggestionInEffect(code: string, active: ReadonlySet<string>, fallback?: string, range?: 'SHORT' | 'INTERMEDIATE' | 'LONG', rulesOff?: { code: string; fallback?: string; range?: 'SHORT' | 'INTERMEDIATE' | 'LONG' }): string {
  if (code === 'PREFERRED' && !active.has(code)) return rulesOff?.code === 'PREFERRED' ? 'BOND_CORPORATE' : suggestionInEffect(rulesOff?.code ?? 'BOND_CORPORATE', active, rulesOff?.fallback, rulesOff?.range);
  if (code === 'ALLOC_TACTICAL' && !active.has(code)) return rulesOff?.code === 'ALLOC_TACTICAL' ? 'ALLOC_BALANCED' : suggestionInEffect(rulesOff?.code ?? 'ALLOC_BALANCED', active, rulesOff?.fallback, rulesOff?.range);
  if (isNewSectorGroup(code) && !active.has(code)) return 'SECTOR';
  if (isNewAltGroup(code) && !active.has(code)) return 'ALTERNATIVES';
  if (!isMunicipalGroup(code) || active.has(code)) return code;
  if (active.has('BOND_MUNI')) return 'BOND_MUNI';
  return standingMunicipalGroup({ code, ...(fallback ? { fallback } : {}), ...(range ? { range } : {}) }, active);
}

/**
 * Pure: whether the run saw a fund's override to the one municipal group: its own row is an override row in a municipal
 * group.
 */
export function overrideSeenByRun(row: { is_override: boolean; group_code: string } | null | undefined): boolean {
  return !!row && row.is_override && isMunicipalGroup(row.group_code);
}

/**
 * Pure: the group a hand-entered fund is saved in. It must be a group that exists and not a retired group that is off
 * (overrideRefusal, as the override route). One exception: a fund whose stored choice is the one municipal group, saved
 * again after a run switched it off, keeps the group it is in, when that group is on (the run placed it there
 * by maturity and state); `replaced` says so.
 */
export function manualGroupChoice(chosen: string, at: { known: ReadonlySet<string>; active: ReadonlySet<string>; inEffect: string | null; stored?: string | null; rulesOff?: string }): { code: string; replaced?: true } | { error: string } {
  if ((chosen === 'PREFERRED' || chosen === 'ALLOC_TACTICAL') && !at.active.has(chosen) && at.rulesOff && at.rulesOff !== chosen) {
    const r = manualGroupChoice(at.rulesOff, { ...at, rulesOff: undefined, stored: null });
    return 'error' in r ? r : { code: r.code, replaced: true };
  }
  if (at.stored && chosen === at.stored && chosen !== 'BOND_MUNI') return { code: chosen };
  const refused = overrideRefusal(chosen, at.active, at.known);
  if (!refused) return { code: chosen };
  if (chosen === 'BOND_MUNI' && at.inEffect && at.inEffect !== chosen && at.active.has(at.inEffect) && isMunicipalGroup(at.inEffect)) return { code: at.inEffect, replaced: true };
  return { error: refused };
}

/**
 * Pure: for a fund whose override to the one municipal group came after the run was made, the municipal group the
 * run puts it in: its own group if the run holds it, else its single-state group (the fallback), else the
 * national group of its maturity; when the run holds none of those but holds the one municipal group, the one municipal
 * group, with every other municipal fund of that run; else national intermediate (`standing` holds the groups the run
 * placed funds in).
 */
export function standingMunicipalGroup(g: { code: string; fallback?: string; range?: 'SHORT' | 'INTERMEDIATE' | 'LONG' }, standing: ReadonlySet<string>): string {
  const range = g.range ?? municipalMaturityOfGroup(g.fallback ?? g.code) ?? 'INTERMEDIATE';
  const national = `BOND_MUNI_NATIONAL_${range}`;
  const single = g.fallback && NAMED_STATE_GROUP.test(g.fallback) ? `BOND_MUNI_STATE_${range}` : undefined;
  const own = [g.code, g.fallback, single, national].find((c): c is string => !!c && standing.has(c));
  if (own) return own;
  return standing.has('BOND_MUNI') ? 'BOND_MUNI' : 'BOND_MUNI_NATIONAL_INTERMEDIATE';
}

/** Pure: group codes a saved filter names, the one municipal group read as every municipal group. */
export function expandGroupCodes(codes: readonly string[]): string[] {
  return codes.includes('BOND_MUNI') ? [...new Set([...codes, ...MUNI_GROUPS])] : [...codes];
}

/** Pure: a municipal bond group, the retired one group included. */
export function isMunicipalGroup(code: string | null | undefined): boolean {
  return !!code && (code === 'BOND_MUNI' || code.startsWith('BOND_MUNI_'));
}

export function isNewMunicipalGroup(code: string | null | undefined): boolean {
  return !!code && code !== 'BOND_MUNI' && isMunicipalGroup(code);
}

export const MUNI_GROUPS: readonly string[] = PEER_GROUPS.map((g) => g.code).filter((c) => isMunicipalGroup(c));

/**
 * Pure: a sector group, the one group "Sector and specialty stocks" (SECTOR) included. Never "contains SECTOR":
 * BOND_MULTISECTOR does.
 */
export function isSectorGroup(code: string | null | undefined): boolean {
  return !!code && /^SECTOR(_[A-Z]+(_[A-Z]+)*)?$/.test(code);
}
/** Pure: a new sector group, the one group itself not included. */
export function isNewSectorGroup(code: string | null | undefined): boolean {
  return !!code && code !== 'SECTOR' && isSectorGroup(code);
}
/** Pure: an alternatives group, the one group "Alternatives" included. */
export function isAltGroup(code: string | null | undefined): boolean {
  return !!code && (code === 'ALTERNATIVES' || /^ALT_[A-Z]+(_[A-Z]+)*$/.test(code));
}
/** Pure: a new alternatives group, the one group itself not included. */
export function isNewAltGroup(code: string | null | undefined): boolean {
  return !!code && code !== 'ALTERNATIVES' && isAltGroup(code);
}
/** Pure: a leveraged and inverse ("trading") group, the other leveraged and inverse group included. */
export function isTradingGroup(code: string | null | undefined): boolean {
  return !!code && /^ALT_(LEVERAGED|INVERSE)_(EQUITY|BOND|COMMODITY|OTHER)$/.test(code);
}
/**
 * The groups of their own switch (hiddenUntilSwitched): a pin to one the run placed elsewhere is not put back.
 */
export const OWN_SWITCH_GROUPS: readonly string[] = ['ALT_DIGITAL_ASSETS', 'PREFERRED', 'SECTOR_INDUSTRIAL_METALS', 'SECTOR_ALTERNATIVE_ENERGY', 'ALT_MULTI_ASSET_OVERLAY', 'ALLOC_TACTICAL'];
export function hiddenUntilSwitched(code: string, peers: { digitalAssetGroup?: boolean; metalsEnergyGroups?: boolean; preferredStockGroup?: boolean; multiAssetOverlayGroup?: boolean; tacticalAllocationGroup?: boolean }): boolean {
  if (code === 'ALT_DIGITAL_ASSETS') return peers.digitalAssetGroup !== true;
  if (code === 'ALLOC_TACTICAL') return peers.tacticalAllocationGroup !== true;
  if (code === 'ALT_MULTI_ASSET_OVERLAY') return peers.multiAssetOverlayGroup !== true;
  if (code === 'PREFERRED') return peers.preferredStockGroup !== true;
  if (code === 'SECTOR_INDUSTRIAL_METALS' || code === 'SECTOR_ALTERNATIVE_ENERGY') return peers.metalsEnergyGroups !== true;
  return false;
}
/**
 * Pure: a group the lists show: one of its own switch only while that switch is on, or while it is switched on in
 * peer_groups (`activeCodes`: a run put funds in it before its switch was turned off), so its funds' group
 * never goes missing from the lists.
 */
export function groupShown(code: string, peers: Parameters<typeof hiddenUntilSwitched>[1], activeCodes: ReadonlySet<string>): boolean {
  return !hiddenUntilSwitched(code, peers) || activeCodes.has(code);
}
/** The alternatives groups: the one group first, then the new ones in the list's order. */
export const ALT_GROUPS: readonly string[] = PEER_GROUPS.map((g) => g.code).filter((c) => isAltGroup(c));

/** The sector groups: the one group first, then the new ones in the list's order. */
export const SECTOR_GROUPS: readonly string[] = PEER_GROUPS.map((g) => g.code).filter((c) => isSectorGroup(c));

/** Pure: the maturity range a municipal group stands for, from its code; null for a state group of every maturity. */
export function municipalMaturityOfGroup(code: string | null | undefined): 'SHORT' | 'INTERMEDIATE' | 'LONG' | null {
  const m = /^BOND_MUNI_\w+?_(SHORT|INTERMEDIATE|LONG)$/.exec(code ?? '');
  return m ? (m[1] as 'SHORT' | 'INTERMEDIATE' | 'LONG') : null;
}

/** Pure: whether a list of groups names a group. */
export function groupListed(list: readonly string[], code: string): boolean {
  return list.includes(code) || (isMunicipalGroup(code) && list.includes('BOND_MUNI'));
}

/**
 * Pure: a group of the list by its code; the municipal kind an index name reads as ("BOND_MUNI") is the national
 * intermediate group.
 */
export function peerGroupOf(code: string): (typeof PEER_GROUPS)[number] | undefined {
  return PEER_GROUPS.find((g) => g.code === code) ?? (code === 'BOND_MUNI' ? PEER_GROUPS.find((g) => g.code === 'BOND_MUNI_NATIONAL_INTERMEDIATE') : undefined);
}

export function isInternationalGroup(code: string | null | undefined): boolean {
  return !!code && /^INTL_/.test(code);
}

/**
 * Pure: the benchmark a peer group's alpha is measured against: the broad index of the fund's asset class,
 * each through the exchange-traded fund that stands in for it. Null where alpha is not
 * measured (money market funds; the catch-all group). U.S. stocks: S&P 500. International, emerging-market and global
 * stocks: MSCI EAFE. Sector and real estate stocks: MSCI World. Taxable bonds, ultra-short bonds and stable value: U.S.
 * Aggregate Bond. Municipal bonds: a national municipal bond index. Balanced, target-date and convertible funds: a 60/40
 * allocation index. Commodities: a broad commodity index. Alternatives: MSCI ACWI.
 */
export function alphaBenchmarkCode(groupCode: string, assetClass: string | null | undefined, opts: { published?: boolean } = {}): string | null {
  if (groupCode === 'MONEY_MARKET' || groupCode === 'OTHER') return null;
  if (/^US_(LARGE|MID|SMALL)_/.test(groupCode)) return 'US_LARGE_BLEND';
  if (isInternationalGroup(groupCode) || groupCode === 'EMERGING' || groupCode === 'GLOBAL') return 'INTL_DEVELOPED';
  if (isSectorGroup(groupCode) || groupCode === 'REAL_ESTATE') return 'WORLD_DEVELOPED';
  if (opts.published === true && isNewAltGroup(groupCode)) return 'GLOBAL';
  if (isNewAltGroup(groupCode)) {
    const ac = PEER_GROUPS.find((g) => g.code === groupCode)?.assetClass;
    return ac === 'equity' ? 'US_LARGE_BLEND' : ac === 'fixed_income' ? 'US_AGG_BOND' : ac === 'real_assets' ? 'COMMODITY' : 'GLOBAL';
  }
  if (groupCode === 'ALTERNATIVES') return 'GLOBAL';
  if (groupCode === 'COMMODITIES') return 'COMMODITY';
  if (isMunicipalGroup(groupCode)) return 'US_MUNI_BOND';
  if (groupCode.startsWith('TDF_') || groupCode.startsWith('ALLOC_') || groupCode === 'CONVERTIBLES' || assetClass === 'allocation' || assetClass === 'target_date') return 'BALANCED_60_40';
  if (groupCode.startsWith('BOND_') || groupCode === 'CASH' || assetClass === 'fixed_income') return 'US_AGG_BOND';
  if (assetClass === 'equity') return 'US_LARGE_BLEND';
  return null;
}

/**
 * The peer groups use the standard vintages, five years apart; a fund dated between them joins the nearest one.
 * Retirement income stays 0.
 */
export function standardVintage(vintage: number): number {
  return vintage === 0 ? 0 : Math.round(vintage / 5) * 5;
}
export function targetDateGroupCode(vintage: number): string {
  return `TDF_${standardVintage(vintage)}`;
}
export function targetDateGroupName(vintage: number): string {
  return vintage === 0 ? 'Target-date, retirement income' : `Target-date ${vintage}`;
}

/** Bond funds that mature in a stated year are bond funds, not target-date funds. */
export function isTargetMaturityBond(name: string | null | undefined): boolean {
  return /target[- ]maturity|bulletshares|ibonds|defined[- ]maturity|maturity \d{4}|\b20\d\d (corporate|municipal|treasury|high[- ]yield|investment[- ]grade)? ?bond/i.test(name ?? '');
}

/** Pure: the vintage year in a target-date fund name; 0 for a retirement-income fund; null if none. */
export function parseVintage(name: string | null | undefined): number | null {
  if (!name) return null;
  if (isTargetMaturityBond(name)) return null;
  const n = name.replace(/\s+/g, ' ');
  const m = /\b(20(?:05|[1-7][05]))\b/.exec(n);
  if (m) return Number(m[1]);
  const m2 = /\b(20[2-7]\d)\b/.exec(n);
  if (m2 && /target|retire|lifepath|freedom|pathway|smartretirement|college|index.*20\d\d|20\d\d.*fund/i.test(n)) return Number(m2[1]);
  if (NOT_TARGET_DATE.test(n)) return null;
  if (/(retirement|target|lifepath|freedom)\b.*\b(income|today|now)\b|\b(income|today)\b.*(retirement|target|lifepath|freedom)\b/i.test(n)) return 0;
  // a series' retirement fund named without "income": "LifePath Index Retirement Fund", "One Choice In Retirement",
  // "Retirement Balanced", "LifeTime Strategic Income"
  if (/\b(lifepath|freedom|lifecycle|lifetime|smartretirement|realpath|destination|one choice|target)\b.*\b(in[- ]retirement|retirement (fund|portfolio|balanced)|(strategic|hybrid|blend) income|lifetime income fund)\b/i.test(n) || /\blifetime income fund\b|\bretirement balanced\b/i.test(n)) return 0;
  return null;
}

/**
 * Names that share words with retirement-income target-date funds and are something else: payout and distribution funds,
 * option-income strategies, income portfolios, college funds.
 */
export const NOT_TARGET_DATE = /target (income|payout|distribution|\d)|income target|payout|managed (payout|retirement)|freedom lifetime income|fixed income|dividend|option|retirement income portfolio|college|enrollment/i;

/** Pure: size bucket for a fund from the market-cap-weighted position of its equity holdings. */
export type SizeBucket = 'LARGE' | 'MID' | 'SMALL';
export type StyleBucket = 'VALUE' | 'BLEND' | 'GROWTH';

/**
 * Cumulative-cap cutoffs: rank all U.S. companies by market cap; the top 70% of total cap is large, the next 20% mid,
 * the last 10% small. Given each company's cumulative cap percentile (0 = largest), a fund's size is the weighted median
 * percentile of its equity holdings.
 */
export function sizeBucketFromPercentile(weightedMedianPercentile: number, cutoffs: number[]): SizeBucket {
  const large = cutoffs[0] ?? 70;
  const mid = large + (cutoffs[1] ?? 20);
  if (weightedMedianPercentile <= large) return 'LARGE';
  if (weightedMedianPercentile <= mid) return 'MID';
  return 'SMALL';
}

/** Weighted median of values with weights (weights need not sum to 1). */
export function weightedMedian(items: Array<{ value: number; weight: number }>): number | null {
  const list = items.filter((i) => Number.isFinite(i.value) && i.weight > 0).sort((a, b) => a.value - b.value);
  const total = list.reduce((s, i) => s + i.weight, 0);
  if (total <= 0) return null;
  let acc = 0;
  for (const i of list) {
    acc += i.weight;
    if (acc >= total / 2) return i.value;
  }
  return list[list.length - 1]!.value;
}

/**
 * Pure: style bucket from a weighted average standardized score (negative = value, positive = growth). The blend range
 * is the band either side of a centre; the centre differs by company size, because the score is standardized over
 * companies of every size and mid-size and small companies sit lower on it than the largest ones.
 */
export function styleBucketFromScore(score: number | null, neutralBand: number, centre = 0): StyleBucket {
  if (score === null || !Number.isFinite(score)) return 'BLEND';
  if (score < centre - neutralBand - 1e-9) return 'VALUE';
  if (score > centre + neutralBand + 1e-9) return 'GROWTH';
  return 'BLEND';
}

/** The middle of the blend range for a company size; zero when no centres are given. */
export function styleCentreFor(size: SizeBucket, centres: { large: number; mid: number; small: number } | null | undefined): number {
  if (!centres) return 0;
  return size === 'LARGE' ? centres.large : size === 'MID' ? centres.mid : centres.small;
}

/** Pure: the size and style of a U.S. stock group code ("US_MID_GROWTH"), or null. */
export function usBoxOf(code: string | null | undefined): { size: SizeBucket; style: StyleBucket } | null {
  const m = /^US_(LARGE|MID|SMALL)_(VALUE|BLEND|GROWTH)$/.exec(code ?? '');
  return m ? { size: m[1] as SizeBucket, style: m[2] as StyleBucket } : null;
}

const boxWords = (size: SizeBucket, style: StyleBucket) => `${size === 'MID' ? 'mid-size' : size.toLowerCase()} ${style.toLowerCase()}`;

/**
 * Pure: the size bucket with a margin before a fund leaves its current one. The line between the current bucket and each
 * neighbour is moved `margin` points away from the current bucket, so a fund changes size only when its position is more
 * than `margin` past the line. With no current bucket (a fund placed for the first time) or a margin of 0, the lines as
 * they are.
 */
export function sizeWithMargin(pct: number, cutoffs: number[], current: SizeBucket | null, margin: number): SizeBucket {
  const large = cutoffs[0] ?? 70; const mid = large + (cutoffs[1] ?? 20);
  if (!current || !(margin > 0)) return sizeBucketFromPercentile(pct, cutoffs);
  const l = current === 'LARGE' ? large + margin : current === 'MID' ? large - margin : large;
  const mm = current === 'MID' ? mid + margin : current === 'SMALL' ? mid - margin : mid;
  return pct <= l ? 'LARGE' : pct <= mm ? 'MID' : 'SMALL';
}

/** Pure: the style bucket with a margin before a fund leaves its current one, as sizeWithMargin does for size. */
export function styleWithMargin(score: number | null, band: number, centre: number, current: StyleBucket | null, margin: number): StyleBucket {
  if (!current || !(margin > 0) || score === null || !Number.isFinite(score)) return styleBucketFromScore(score, band, centre);
  const v = centre - band + (current === 'VALUE' ? margin : current === 'BLEND' ? -margin : 0);
  const g = centre + band + (current === 'GROWTH' ? -margin : current === 'BLEND' ? margin : 0);
  if (score < v - 1e-9) return 'VALUE';
  if (score > g + 1e-9) return 'GROWTH';
  return 'BLEND';
}

/**
 * Pure: the style a fund's own name or index states, as evidence beside its holdings: "value" or "growth" as a word of
 * its own. "Growth and income", "growth allocation" and a name that says both say neither.
 */
export function styleNamed(...texts: Array<string | null | undefined>): StyleBucket | null {
  for (const text of texts) {
    const t = (plainText(text) ?? '').toLowerCase();
    if (!t || isMemberCode(text)) continue;
    if (/growth (and|&) income|income (and|&) growth|growth allocation|dividend growth|growth of income/.test(t)) continue;
    const v = /\bvalue\b/.test(t); const g = /\bgrowth\b/.test(t);
    if (v && !g) return 'VALUE';
    if (g && !v) return 'GROWTH';
  }
  return null;
}

/**
 * Pure: small or mid-size companies stated in a fund's own name or index ("small cap", "smaller companies", "SMID", "mid
 * cap", "micro cap").
 */
export function smallMidNamed(...texts: Array<string | null | undefined>): boolean {
  return texts.some((text) => /\bsmall(er)?[- ]?(cap|company|companies|mid|equity|stock|index)\b|\bsmid\b|\bmid[- ]?cap\b|\bmicro[- ]?cap\b|\bsmall[- ]?mid\b/i.test(plainText(text) ?? ''));
}

/** Pure: z-scores of a numeric series, ignoring nulls; winsorized at +/-3. */
export function zScores(values: Array<number | null>): Array<number | null> {
  const xs = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (xs.length < 2) return values.map(() => null);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1));
  if (sd === 0) return values.map((v) => (v === null ? null : 0));
  return values.map((v) => (v === null || !Number.isFinite(v) ? null : Math.max(-3, Math.min(3, (v - mean) / sd))));
}

export type BondBucket = 'BOND_SHORT' | 'BOND_CORE' | 'BOND_LONG';

/**
 * Pure: bond maturity bucket from a weighted average years-to-maturity (used only when no duration estimate exists).
 */
export function bondBucketFromMaturity(avgYears: number | null, s: Settings['peers']): BondBucket {
  if (avgYears === null) return 'BOND_CORE';
  if (avgYears <= s.bondDurationShortMax) return 'BOND_SHORT';
  if (avgYears >= s.bondDurationLongMin * 1.6) return 'BOND_LONG'; // maturity runs longer than duration
  return 'BOND_CORE';
}

/** Pure: bond bucket from the estimated duration of the holdings; the maturity rule stands in when there is none. */
export function bondBucketFromDuration(durationYears: number | null, avgYears: number | null, s: Settings['peers']): BondBucket {
  if (durationYears === null || !Number.isFinite(durationYears)) return bondBucketFromMaturity(avgYears, s);
  if (durationYears <= s.bondDurationShortMax) return 'BOND_SHORT';
  if (durationYears >= s.bondDurationLongMin) return 'BOND_LONG';
  return 'BOND_CORE';
}

/**
 * Pure: a bond's duration from its coupon and years to maturity, at par (yield equal to the coupon). Zero or unknown
 * coupon gives the maturity itself; maturities are capped at 30 years.
 */
export function parDuration(couponPct: number | null, yearsToMaturity: number): number {
  const n = Math.max(0, Math.min(30, yearsToMaturity));
  const c = couponPct === null || !Number.isFinite(couponPct) || couponPct <= 0 ? 0 : couponPct / 100;
  if (c === 0) return n;
  return (1 - Math.pow(1 + c, -n)) / c;
}

export const FLOATING_DURATION_YEARS = 0.25;
export const MORTGAGE_POOL_DURATION_YEARS = 5;
export const OTHER_SECURITIZED_DURATION_YEARS = 3;
export const RATE_DERIVATIVE_SHORT_MAX_YEARS = 3.5;

/**
 * Pure: one holding's duration from what its filing gives, as the profile build's readings statement counts it. `years`
 * is the time to its stated final maturity (capped at 30), null when the filing gives none.
 */
export function holdingDurationFromFiling(h: { assetCat: string | null; couponType: string | null; couponPct: number | null; years: number | null }): number | null {
  const y = h.years === null || !Number.isFinite(h.years) ? null : Math.max(0, Math.min(30, h.years));
  const fl = h.couponType === 'Floating';
  const reset = y === null ? FLOATING_DURATION_YEARS : Math.min(FLOATING_DURATION_YEARS, y);
  const par = y === null ? null : parDuration(h.couponPct, y);
  switch (h.assetCat) {
    case 'DBT': return y === null ? null : fl ? reset : par;
    case 'ABS-MBS': return fl ? reset : Math.min(MORTGAGE_POOL_DURATION_YEARS, par ?? MORTGAGE_POOL_DURATION_YEARS);
    case 'ABS-APCP': case 'ABS-CBDO': case 'ABS-O': case 'SN': return fl ? reset : Math.min(OTHER_SECURITIZED_DURATION_YEARS, par ?? OTHER_SECURITIZED_DURATION_YEARS);
    case 'LON': return h.couponType === 'Fixed' && par !== null ? par : reset;
    default: return null;
  }
}

/** Pure: allocation bucket from the equity share of a balanced fund. */
export function allocationBucket(equityPct: number, bands: number[]): string {
  const [b0 = 15, b1 = 30, b2 = 50, b3 = 70, b4 = 85] = bands;
  if (equityPct < b0) return 'BOND_MULTISECTOR';
  if (equityPct < b1) return 'ALLOC_CONSERVATIVE';
  if (equityPct < b2) return 'ALLOC_MODERATE';
  if (equityPct < b3) return 'ALLOC_BALANCED';
  if (equityPct < b4) return 'ALLOC_GROWTH';
  return 'ALLOC_AGGRESSIVE';
}

export interface DerivExposure { eqNet: number; eqGross: number; commNet: number; commGross: number; rateNet: number; creditNet: number; fxGross: number; shortEq: number; shortDebt: number; rows: number;
  /**
   * the equity futures and swaps of the report whose amount could not be read (no notional on file, or no usable
   * exchange rate): the rule stands aside where any
   */
  unreadEq?: number }

export interface FundFacts {
  name: string | null;
  isTargetDate: boolean | null;
  isIndex: boolean | null;
  isMoneyMarket: boolean | null;
  isFundOfFunds: boolean | null;
  indexTracked: string | null; // for index funds
  narrowIndex: string | null; // additional index from the shareholder report
  broadIndex: string | null;
  mix: AssetMix | null;
  sizePercentile: number | null; // weighted median cumulative-cap percentile of equity holdings
  styleScore: number | null;
  longerTerm?: { sizePercentile: number | null; styleScore: number | null; styleReports: number | null; equityShare: number | null; foreignPct: number | null; mixReports: number | null } | null;
  avgYearsToMaturity: number | null;
  highYieldPct: number | null;
  /** the fund's own name says high yield, high income, floating rate or bank loan */
  highYieldHint?: boolean | null;
  muniPct: number | null;
  tipsPct: number | null;
  sectorConcentration: number | null; // share of equity in the largest single sector, by issuer SIC code (unknown = null)
  sectorTop?: string | null;
  /** estimated duration of the bond holdings in years */
  durationYears?: number | null;
  /** derivative positions in the latest report, by kind */
  derivCount?: number | null;
  equityDerivCount?: number | null;
  commodityDerivCount?: number | null;
  shortDerivCount?: number | null;
  holdingsCount?: number | null;
  currentGroup?: string | null;
  /**
   * international stock funds: the weighted median of the foreign holdings' place by company size among the stocks of
   * public reference index funds (0 = largest; about 85 and beyond = small-company indexes), and the share of foreign
   * stock value matched
   */
  intlSizePercentile?: number | null;
  intlSizeCoveragePct?: number | null;
  /**
   * international stock funds: -1 (all in the value index) to +1 (all in the growth index), from the same matching, and
   * the share matched
   */
  intlStyleTilt?: number | null;
  intlStyleCoveragePct?: number | null;
  intlLongerTerm?: { sizePercentile: number | null; styleTilt: number | null; reports: number | null; styleReports: number | null } | null;
  /**
   * the largest single country among the stock holdings and its share; the shares in Europe and in Asia and the Pacific
   */
  topCountry?: string | null;
  topCountryPct?: number | null;
  europePct?: number | null;
  asiaPacificPct?: number | null;
  /**
   * bonds: shares of bond value in government and agency issues (agency mortgage pools included), in corporate bonds,
   * and in the "plus" sectors
   */
  govtPct?: number | null;
  corpPct?: number | null;
  plusSectorPct?: number | null;
  /**
   * the estimated duration from what each holding's filing gives (holdingDurationFromFiling); read under
   * peers.bondDurationFromFiling
   */
  durationFromFilingYears?: number | null;
  /** the share of bond value at a floating rate (Form N-PORT's coupon type "Floating"), for the reason */
  floatingPct?: number | null;
  /**
   * the foreign share of stocks and bonds with securitized bonds counted by their currency; read under
   * peers.securitizedByCurrency
   */
  foreignPctByCurrency?: number | null;
  rateDerivCount?: number | null;
  durationPlainYears?: number | null;
  usEquityPct?: number | null;
  foreignEquityPct?: number | null;
  /**
   * the completed look-through (fund_profile.full_mix; peers.lookThroughComplete; its share in alternative funds,
   * peers.alternativesBoundary)
   */
  fullMix?: FullMix | null;
  /** the latest report's equity options */
  options?: OptionReading | null;
  strategyText?: string | null;
  derivExposure?: DerivExposure | null;
  /**
   * the target-date series the fund's name puts it in, and how many of the series' funds their census filings mark
   * (withTargetDateSeries in the universe run; peers.targetDateSeriesByName)
   */
  targetDateSeries?: { vintage: number; series: string; marked?: number } | null;
  mmfCashPct?: number | null;
  /**
   * the long value; the securities-lending collateral as the latest report's filing marks it; the share in stocks
   * counted foreign by their country that the named U.S. index funds hold (and of it under an emerging-market country);
   * the three-year stock share without the collateral (null unless every report of the window carries the marks)
   */
  composition?: { longValue: number | null; lending: LendingCollateral | null; usIndexEquityPct: number | null; usIndexEmergingPct: number | null; usIndexTerritoryPct?: number | null; equityShare3yXc: number | null } | null;
  compositionApplied?: { lendingPct: number | null; threeYear: boolean; usIndexPct: number | null } | null;
}

export interface OptionReading {
  writtenCalls: number; purchasedPuts: number; writtenPuts: number; purchasedCalls: number; writtenCallCoverPct: number | null;
  unplainOptions?: number; purchasedPutCoverPct?: number | null; expirations?: number | null; strikes?: number | null;
  lowestWrittenCallStrike?: number | null; highestPurchasedPutStrike?: number | null;
}

export interface PeerDecision {
  code: string;
  rule: 'target-date' | 'index' | 'narrow-index' | 'holdings' | 'flags' | 'name' | 'unassigned';
  reason: string;
  fallback?: string;
  range?: 'SHORT' | 'INTERMEDIATE' | 'LONG';
  sectorSource?: SectorSource;
  altSource?: AltSource;
}

// --------------------------------------------------------------------------------------------- names: sectors,
// commodities, alternatives
// ---------------------------------------------------------------------------------------------

/** Sponsor and index words that contain a sector word without meaning one. */
const NOT_SECTOR = /(?<=dorsey wright [\w ]{0,40})tech(?:nical)? leaders|variable insurance strateg(?:y|ies) funds?|dow jones industrial average|industrial average|financial square|financial investors trust|lincoln financial|principal financial|voya financial|nationwide financial|financial advisors?|financial group|financial services (trust|company|corp)|mass ?mutual financial|thrivent financial|ameritas|pacific financial|first trust|variable insurance trust|insurance trust|insurance series|variable annuity|infrastructure debt|energy transition bond|utilities bond|health care bond|digital fund|treasury digital|money market digital/gi;
export const SECTOR_WORDS = /\b(technology|information technology|tech(nology)? (leaders|sector|select)|semiconductors?|software|internet|cyber ?security|cloud computing|artificial intelligence|robotics|digital (assets?|transformation|economy|infrastructure)|fintech|health ?care|health sciences|medical (devices|technology)|pharmaceuticals?|pharma|biotech(nology)?|genomics?|life sciences|financials?|financial services|financial sector|banks?|banking|regional banks|insurance|capital markets|energy|oil|oil ?& ?gas|natural gas|mlps?|midstream|pipelines?|utilities|utility|materials|chemicals|metals ?(&|and) ?mining|mining|steel|miners|gold miners?|silver miners?|industrials?|aerospace|defen[cs]e|transportation|airlines?|homebuilders?|construction|consumer (discretionary|staples|services|goods)|retail (etf|sector|fund)|leisure|travel|media|entertainment|gaming|video games?|telecommunications?|telecom|communication services|communications?|comm services|infrastructure|(gold|silver|precious metals) (equity|equities|explorers?|producers)|commodity (equity|equities|stocks?|producers)|natural resources|agribusiness|water|clean energy|solar|wind energy|lithium|battery|uranium|nuclear|cannabis|blockchain|timber|forestry|shipping|autos?|automotive|electric vehicles?|space|drones?|genomics)\b/i;
const COMMODITY_WORDS = /\b(commodit(y|ies)|gold(?! ?miners?)|silver(?! ?miners?)|platinum|palladium|precious metals?|bullion|crude oil|oil fund|brent|wti|natural gas fund|energy futures|metals? (fund|strategy|index|trust)|base metals|industrial metals|agricultur(e|al)|grains?|livestock|bloomberg commodity|gsci|copper fund|copper trust|uranium trust|carbon credits?|bitcoin|ether(eum)?|crypto(currency|currencies)?|digital assets?)\b/i;
export const ALTERNATIVE_WORDS = /\b(buffer(ed)?|defined outcome|structured outcome|structured protection|outcome (etf|fund|strategy)|floor etf|covered call|buy ?write|put ?write|collar|option(s)? (income|overlay|strategy|writing|collar|advantage)|premium income|hedged equity|long[- \/]short|market neutral|absolute return|managed futures|trend (following|etf|fund|strategy)|multi[- ]strategy|arbitrage|event[- ]driven|volatility|vix|tail risk|risk parity|leveraged|inverse|proshares ultra(pro)?|ultrapro|ultra (long|bull|bear)|[23]x|daily (bull|bear)|(bull|bear) [23]x|yieldmax|yieldboost|innovator|ft vest|allianzim|trueshares|pacer swan|calamos (structured|protection)|hedge fund|alternative (strategies|investments?|fund)|liquid alternatives?|global macro|\bahl\b)\b/i;
// "leveraged loan" with a space, any dash or both between the words; \W takes every kind of dash without writing one
// here
const NOT_ALTERNATIVE = /leveraged\W{1,3}(?:loans?|stocks?\W{1,3}linked)|low[- ]volatility|minimum[- ]volatility|min ?vol\b|managed volatility|volatility[- ]managed|volatility[- ]?(weighted|wtd)|bear (creek|stearns|market)|currency[- ]hedged|(msci|ftse|s&p|russell)[^|]{0,40} hedged equity/i;
/**
 * Words that mark an index as a size, style or factor segment of the market rather than a sector (such index funds stay
 * out of the holdings sector rule).
 */
const STYLE_INDEX_WORDS = /\b(growth|value|blend|core|dividend|quality|momentum|low[- ]volatility|minimum[- ]volatility|equal[- ]weight|total (stock )?market|broad market|all[- ]cap|large[- ]cap|mid[- ]cap|small[- ]cap|micro[- ]cap|extended market|completion)\b/i;
/** An index that picks or weighs its stocks by one of their figures: their dividends, sales, cash flow, price rise or swings. */
const PICKED_INDEX = /dividend|yield|revenue|fundamental|\brafi\b|cash (?:flow|cows)|momentum|low[- ]vol|min(?:imum)?[- ]vol|volatility w|shareholder|buyback/i;
/** every occurrence: an index field can carry two index names ("A Low Volatility Index/B Low Volatility Index") */
const NOT_ALTERNATIVE_ALL = new RegExp(NOT_ALTERNATIVE.source, 'gi');
const ULTRA_SHORT_BOND = /ultra[- ]?short|ultrashort|short[- ]duration|short[- ]term/i;

/** A sector that a name leaves out: "S&P 500 Ex-Energy", "Ex-Financials and Real Estate". */
const SECTOR_LEFT_OUT = new RegExp(String.raw`\bex(?:cluding)?[\s-]+${SECTOR_WORDS.source.replace(/^\\b/, '')}(?:\s+sector)?(?:\s+(?:and|&)\s+real estate)?`, 'gi');
/** A name that says it holds bonds: "High Yield Bond Energy Sector ETF". */
const BOND_FUND_WORDS = /\bbonds?\b|\bhigh[- ]yield\b(?! (?:equity|dividend))/i;
/** Buildings of one kind: "Industrial Real Estate", "Data & Infrastructure Real Estate". */
const KIND_OF_BUILDING = new RegExp(String.raw`${SECTOR_WORDS.source}\s+(?:real estate|reits?)\b`, 'i');

/** A sector or industry named in a fund's own name or its index; real estate has its own group. */
export function sectorNamed(name: string | null | undefined, index: string | null | undefined = null): string | null {
  for (const text of [name, index]) {
    if (!text) continue;
    const t = text.replace(NOT_SECTOR, ' ').replace(SECTOR_LEFT_OUT, ' ');
    if (/bank loan|senior loan|floating rate|loan fund/i.test(t)) continue;   // loan funds are bonds
    if (KIND_OF_BUILDING.test(t)) continue;
    if (BOND_FUND_WORDS.test(t)) continue;   // the bonds of one industry are bonds
    if (/\breal estate\b|\breits?\b/i.test(t) && !SECTOR_WORDS.test(t.replace(/real estate|reits?/gi, ' '))) continue;   // real estate is its own group
    const m = SECTOR_WORDS.exec(t);
    if (m) return m[1]!;
  }
  return null;
}

/**
 * A commodity fund by name or index: metals, energy, agriculture, broad commodity indexes, digital assets; miners are
 * stocks and stay with sectors.
 */
export function commodityNamed(name: string | null | undefined, index: string | null | undefined = null): string | null {
  for (const text of [name, index]) {
    if (!text) continue;
    if (/goldman/i.test(text) && !/\bgold\b(?! ?man)/i.test(text.replace(/goldman/gi, ''))) continue;
    if (/\bminers?\b|producers|explorers|equity|stock|equities/i.test(text) && !/futures|strategy/i.test(text)) continue;
    const m = COMMODITY_WORDS.exec(text.replace(/goldman/gi, ''));
    if (m) return m[1]!;
  }
  return null;
}

export const SECTOR_READER_WORDS: ReadonlyArray<{ group: string | null; words: readonly string[]; scope?: 'name' | 'commodity' }> = [
  { group: 'SECTOR_TECHNOLOGY', words: ['technology', 'semiconductor', 'semiconductors', 'software', 'internet'] },
  { group: 'SECTOR_TECHNOLOGY', words: ['information technology', 'tech leaders', 'tech sector', 'tech select', 'cyber security', 'cybersecurity'] },
  { group: 'SECTOR_TECHNOLOGY', words: ['cloud computing', 'artificial intelligence', 'robotics'] },
  // medical devices and biotechnology: named by technology ("A few also buy") and by health as its own; read as health
  { group: 'SECTOR_HEALTH', words: ['health care', 'healthcare', 'medical devices', 'pharmaceutical', 'pharmaceuticals', 'biotechnology'] },
  { group: 'SECTOR_HEALTH', words: ['health sciences', 'medical technology', 'pharma', 'biotech', 'genomic', 'genomics', 'life sciences'] },
  { group: 'SECTOR_FINANCIAL', words: ['financial services', 'bank', 'banks', 'insurance'] },
  { group: 'SECTOR_FINANCIAL', words: ['financial', 'financials', 'financial sector', 'banking', 'regional banks', 'capital markets'] },
  { group: 'SECTOR_ENERGY', words: ['energy', 'oil & gas', 'oil&gas', 'oil and gas', 'natural gas'] },
  { group: 'SECTOR_ENERGY', words: ['oil', 'clean energy', 'solar', 'wind energy'] },
  { group: 'SECTOR_ENERGY_LP', words: ['master limited partnership', 'master limited partnerships'] },
  { group: 'SECTOR_ENERGY_LP', words: ['mlp', 'mlps'] },
  // the companies that carry and store oil and gas, whether partnerships or corporations
  { group: 'SECTOR_ENERGY_LP', words: ['midstream', 'pipeline', 'pipelines', 'energy infrastructure'] },
  { group: 'SECTOR_NATURAL_RESOURCES', words: ['natural resources'] },
  { group: 'SECTOR_NATURAL_RESOURCES', words: ['commodity producers', 'commodity stock', 'commodity stocks', 'commodity equity', 'commodity equities'] },
  { group: 'SECTOR_NATURAL_RESOURCES', words: ['materials', 'metals & mining', 'metals and mining', 'metals&mining', 'mining', 'steel', 'timber', 'forestry'] },
  { group: 'SECTOR_PRECIOUS_METALS', words: ['gold mining', 'silver mining'] },
  { group: 'SECTOR_PRECIOUS_METALS', words: ['gold equity', 'gold equities', 'gold explorer', 'gold explorers', 'gold producers', 'silver equity', 'silver equities', 'silver explorer', 'silver explorers', 'silver producers', 'precious metals equity', 'precious metals equities', 'precious metals explorer', 'precious metals explorers', 'precious metals producers'] },
  { group: 'SECTOR_PRECIOUS_METALS', words: ['gold miner', 'gold miners', 'silver miner', 'silver miners'] },
  { group: 'SECTOR_PRECIOUS_METALS', words: ['precious metal', 'precious metals'], scope: 'name' },
  { group: 'SECTOR_PRECIOUS_METALS', words: ['gold', 'silver', 'platinum'], scope: 'name' },
  { group: 'SECTOR_PRECIOUS_METALS', words: ['palladium', 'bullion'], scope: 'commodity' },
  { group: 'SECTOR_ENERGY', words: ['crude oil', 'oil fund', 'brent', 'wti', 'natural gas fund', 'energy futures'], scope: 'commodity' },
  { group: 'SECTOR_DIGITAL_ASSETS', words: ['ether', 'ethereum'], scope: 'commodity' },
  { group: 'SECTOR_UTILITIES', words: ['utilities'] },
  { group: 'SECTOR_UTILITIES', words: ['utility'] },
  { group: 'SECTOR_INDUSTRIALS', words: ['industrials', 'aerospace', 'defense', 'transportation', 'construction', 'automotive'] },
  { group: 'SECTOR_INDUSTRIALS', words: ['industrial', 'defence', 'airline', 'airlines', 'auto', 'autos', 'electric vehicle', 'electric vehicles'] },
  { group: 'SECTOR_INFRASTRUCTURE', words: ['infrastructure'] },
  { group: 'SECTOR_COMMUNICATIONS', words: ['media', 'entertainment', 'telecommunications', 'communications'] },
  { group: 'SECTOR_COMMUNICATIONS', words: ['telecommunication', 'telecom', 'communication services', 'comm services', 'communication'] },
  { group: 'SECTOR_CONSUMER_DISCRETIONARY', words: ['consumer cyclical'] },
  { group: 'SECTOR_CONSUMER_DISCRETIONARY', words: ['consumer discretionary', 'consumer services', 'retail etf', 'retail sector', 'retail fund', 'leisure', 'travel'] },
  { group: 'SECTOR_CONSUMER_STAPLES', words: ['consumer defensive', 'consumer staples'] },
  { group: 'SECTOR_DIGITAL_ASSETS', words: ['blockchain', 'digital asset', 'digital assets', 'crypto', 'cryptocurrency'] },
  { group: 'SECTOR_DIGITAL_ASSETS', words: ['bitcoin', 'cryptocurrencies'] },
  // no group: named by the definitions under two groups ...
  { group: null, words: ['chemicals', 'shipping'] },
  // words that name no one group
  { group: null, words: ['fintech', 'digital transformation', 'digital economy', 'digital infrastructure', 'nuclear', 'uranium', 'lithium', 'battery', 'agribusiness', 'water', 'cannabis', 'gaming', 'video game', 'video games', 'consumer goods', 'homebuilder', 'homebuilders', 'space', 'drone', 'drones', 'miners', 'industrial metals', 'base metals'] },
];

/**
 * Names that hold a sector word without meaning one, read by this reader only (the way into the sector funds is
 * unchanged).
 */
const SECTOR_READER_NOT = /bank of america|bank of new york( mellon)?/gi;
/** The reader's phrases, longest first, each as a whole-word pattern. */
const READER_PHRASES = SECTOR_READER_WORDS.flatMap((r) => r.words.map((w) => ({ w, group: r.group, scope: r.scope })))
  .sort((a, b) => b.w.length - a.w.length)
  // (the words of a phrase may be run together, as filings sometimes write them: "MetalsandMining", as SECTOR_WORDS
  // reads them)
  .map((p) => ({ ...p, re: new RegExp(`(?<![A-Za-z0-9])${p.w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*')}(?![A-Za-z0-9])`, 'gi') }));
const MINING_WORDS = ['mining', 'metals & mining', 'metals and mining', 'metals&mining'];

/** What one text says of a sector fund's group: the group, the words read and why there is none. */
export interface SectorReading { group: string | null; why: 'one' | 'two' | 'left' | 'nothing'; word: string | null; words: string[]; text: string | null; naturalResources?: boolean }

/**
 * Pure: the sector group one text names, read as sectorNamed reads it (stray markup, member codes, the sponsor words of
 * NOT_SECTOR, loan funds) and longest phrase first.
 */
export function sectorOfText(text: string | null | undefined, opts: { ownName?: boolean; commodity?: boolean } = {}): SectorReading {
  const none = (why: SectorReading['why'], words: string[] = [], t: string | null = null): SectorReading => ({ group: null, why, word: null, words, text: t });
  const plain = plainText(text);
  if (!plain || isMemberCode(plain)) return none('nothing');
  if (/bank loan|senior loan|floating rate|loan fund/i.test(plain)) return none('nothing', [], plain);
  let t = plain.replace(NOT_SECTOR, ' ').replace(SECTOR_READER_NOT, ' ');
  const found: Array<{ group: string | null; w: string; as: string }> = [];
  for (const p of READER_PHRASES) {
    if (p.scope === 'name' && !opts.ownName && !opts.commodity) continue;
    if (p.scope === 'commodity' && !opts.commodity) continue;
    t = t.replace(p.re, (m) => { found.push({ group: p.group, w: p.w, as: m }); return ' '.repeat(m.length); });
  }
  const words = found.map((f) => f.as);
  const groups = new Map<string, Array<{ w: string; as: string }>>();
  for (const f of found) if (f.group) groups.set(f.group, [...(groups.get(f.group) ?? []), f]);
  const has = (g: string) => groups.has(g);
  const drop = (g: string, only?: readonly string[]) => { const ws = groups.get(g); if (ws && (!only || ws.every((x) => only.includes(x.w)))) groups.delete(g); };
  if (has('SECTOR_ENERGY_LP')) { drop('SECTOR_ENERGY'); drop('SECTOR_INFRASTRUCTURE'); }
  // digital assets go before technology, the mining words and infrastructure
  if (has('SECTOR_DIGITAL_ASSETS')) { drop('SECTOR_TECHNOLOGY'); drop('SECTOR_NATURAL_RESOURCES', MINING_WORDS); drop('SECTOR_INFRASTRUCTURE'); }
  if (has('SECTOR_PRECIOUS_METALS')) drop('SECTOR_NATURAL_RESOURCES', MINING_WORDS);
  if (has('SECTOR_INFRASTRUCTURE')) { drop('SECTOR_UTILITIES'); drop('SECTOR_INDUSTRIALS', ['transportation', 'construction']); }
  const nr = groups.get('SECTOR_NATURAL_RESOURCES')?.some((x) => x.w === 'natural resources') ?? false;
  if (nr) drop('SECTOR_ENERGY');
  if (groups.size === 1) {
    const [group, ws] = [...groups][0]!;
    return { group, why: 'one', word: ws[0]!.as, words, text: plain, ...(group === 'SECTOR_NATURAL_RESOURCES' && nr ? { naturalResources: true } : {}) };
  }
  if (groups.size > 1) return { group: null, why: 'two', word: null, words: [...groups.values()].map((ws) => ws[0]!.as), text: plain };
  return none(found.length ? 'left' : 'nothing', words, plain);
}

/**
 * The broad sectors of the issuer industry codes (sectors.ts) and the sector group each gives a sector fund; real estate
 * none.
 */
const SECTOR_OF_HOLDINGS: Record<string, string | null> = {
  Technology: 'SECTOR_TECHNOLOGY', 'Health care': 'SECTOR_HEALTH', Financials: 'SECTOR_FINANCIAL', Energy: 'SECTOR_ENERGY', Utilities: 'SECTOR_UTILITIES',
  Materials: 'SECTOR_NATURAL_RESOURCES', Industrials: 'SECTOR_INDUSTRIALS', 'Consumer discretionary': 'SECTOR_CONSUMER_DISCRETIONARY', 'Consumer staples': 'SECTOR_CONSUMER_STAPLES',
  Communication: 'SECTOR_COMMUNICATIONS', 'Real estate': null,
};
/** A broad sector's companies, in a sentence. */
const HOLDINGS_WORDS: Record<string, string> = {
  Technology: 'technology', 'Health care': 'health care', Financials: 'financial', Energy: 'energy', Utilities: 'utility', Materials: 'materials',
  Industrials: 'industrial', 'Consumer discretionary': 'consumer discretionary', 'Consumer staples': 'consumer staples', Communication: 'communication', 'Real estate': 'real estate',
};
/** A sector group in a sentence ("technology"). */
const sectorWords = (code: string): string => (PEER_GROUPS.find((g) => g.code === code)?.name ?? code).replace(/^Sector stocks, /, '');

/** How the ladder placed a fund in the one sector group, and the text that placed it. */
export interface SectorSource { via: 'commodity' | 'name' | 'index' | 'narrow-index' | 'holdings'; text?: string | null }

/**
 * Pure: the sector group of a fund the ladder placed in the one sector group, and the words the reason adds. Read in
 * order: the fund's own name; the index text the ladder placed it by; for an index fund, its tracked index (never a
 * broad index the ladder did not place it by). The first text that names one group decides; a fund placed by a commodity
 * word reads it with the text's other words. Then the fund's largest broad sector by holdings, at peers.sectorMinPct or
 * more. Otherwise the one group. A text that names natural resources gives energy when the holdings are 70% or more
 * energy.
 */
export function sectorGroup(f: FundFacts, s: Settings['peers'], src: SectorSource): { code: string; how: string } {
  const lev = leveragedOrInverseNamed(f.name, f.indexTracked, f.narrowIndex);
  if (lev) return { code: 'SECTOR', how: `not placed in its sector's group: "${lev}" in its name or index reads as a leveraged or inverse fund; ranked with the other sector and specialty funds` };
  const commodity = src.via === 'commodity';
  const where = (text: string, kind: 'name' | 'index' | 'narrow-index') => (kind === 'name' ? 'its name' : `its ${kind === 'narrow-index' ? 'additional index' : 'index'} "${plainText(text)}"`);
  const sources: Array<{ text: string; kind: 'name' | 'index' | 'narrow-index' }> = [];
  const add = (text: string | null | undefined, kind: 'name' | 'index' | 'narrow-index') => { if (text && !sources.some((x) => x.text === text)) sources.push({ text, kind }); };
  add(f.name, 'name');
  // (the kind of text by which field it is: a commodity word can stand in the name, the tracked index or the additional
  // index)
  if (src.text && src.via !== 'holdings') add(src.text, src.text === f.name ? 'name' : src.via === 'narrow-index' || (src.text === f.narrowIndex && src.text !== f.indexTracked && src.text !== f.broadIndex) ? 'narrow-index' : 'index');
  if (f.isIndex) add(f.indexTracked, 'index');
  const top = f.sectorTop ?? null; const pct = f.sectorConcentration ?? null;
  const line = s.calibratedPlacement === true ? s.sectorSplitMinPct ?? s.sectorMinPct : s.sectorMinPct;
  const fmt = (p: number) => (p < line && Math.round(p) >= line ? p.toFixed(1) : p.toFixed(0));
  let firstNone: { reading: SectorReading; kind: 'name' | 'index' | 'narrow-index' } | null = null;
  for (const x of sources) {
    const r = sectorOfText(x.text, { ownName: x.kind === 'name', commodity });
    if (r.group) {
      if (r.naturalResources && top === 'Energy' && pct !== null && pct >= line)
        return { code: 'SECTOR_ENERGY', how: `sector: energy: "${r.word}" in ${where(x.text, x.kind)}, but ${fmt(pct)}% of its stock holdings are energy companies by their SEC industry codes, so it is ranked with the energy funds` };
      return { code: r.group, how: `sector: ${sectorWords(r.group)}, by "${r.word}" in ${where(x.text, x.kind)}` };
    }
    if (!firstNone && r.why !== 'nothing') firstNone = { reading: r, kind: x.kind };
  }
  const held = top ? SECTOR_OF_HOLDINGS[top] : undefined;
  if (held && pct !== null && pct >= line)
    return { code: held, how: `sector: ${sectorWords(held)}, by its holdings: ${fmt(pct)}% of its stock holdings are ${HOLDINGS_WORDS[top!]} companies by their SEC industry codes (${line}% needed)` };
  const quoted = (ws: string[]) => ws.map((w) => `"${w}"`).join(', ');
  const whose = firstNone ? (firstNone.kind === 'name' ? 'its name' : firstNone.kind === 'narrow-index' ? 'its additional index' : 'its index') : '';
  const named = !firstNone ? 'its name and index name no sector that has a group of its own'
    : firstNone.reading.why === 'two' ? `${whose} names more than one sector (${quoted(firstNone.reading.words)})`
    : `${whose} names no sector that has a group of its own (${quoted(firstNone.reading.words)})`;
  const byHoldings = top && pct !== null && top in HOLDINGS_WORDS
    ? (top === 'Real estate' && pct >= line
      ? `its largest sector by holdings is real estate (${fmt(pct)}% of its stock holdings), whose funds have a group of their own outside the sector funds`
      : `its largest sector by holdings, ${HOLDINGS_WORDS[top]}, is ${fmt(pct)}% of its stock holdings (${line}% needed)`)
    : 'no sector by holdings is known';
  return { code: 'SECTOR', how: `no single sector: ${named}, and ${byHoldings}; ranked with the other sector and specialty funds` };
}

/** Options-based, buffer, defined-outcome, leveraged, inverse, long/short and similar strategies by name or index. */
/** Text from filings sometimes carries stray HTML; rules read the words only. */
export const plainText = (t: string | null | undefined): string | null => (t ? t.replace(/<[^>]+>/g, ' ').replace(/&amp;/gi, '&').replace(/[®™©]|\((?:r|tm|sm)\)/gi, ' ').replace(/\s+/g, ' ').trim() || null : null);
/** XBRL member codes ("cik0001454889_SP500Index319Member") are not index names. */
const isMemberCode = (t: string | null | undefined): boolean => !!t && /^cik\d+_|Member$/.test(t.trim());

export const INVERSE_LEVERAGED = /\b(proshares (?:ultra ?short|ultra ?pro|ultra|short(?![- ]?(?:term|duration)))|(?:ultra ?short|ultra ?bear|short|bear)\b[^|]{0,60}\bprofunds?|rising rates opportunity|bear (?:\d(?:\.\d+)?x|shares|daily)|\d(?:\.\d+)?x(?: [\w&.]+){0,3} (?:short|inverse|bear)|(?:short|bear) \d(?:\.\d+)?x|daily (?:inverse|short|bear)|-\d(?:\.\d+)?x|inverse|leveraged)\b/i;

export function alternativeNamed(name: string | null | undefined, index: string | null | undefined = null): string | null {
  for (const text of [plainText(name), plainText(index)]) {
    if (!text) continue;
    const il = INVERSE_LEVERAGED.exec(text.replace(NOT_ALTERNATIVE_ALL, ' '));
    if (il) return il[1]!;
    if (ULTRA_SHORT_BOND.test(text) && !/leveraged|inverse|[23]x|buffer|option/i.test(text)) continue;
    const m = ALTERNATIVE_WORDS.exec(text.replace(NOT_ALTERNATIVE_ALL, ' '));
    if (m) return m[1]!;
  }
  return null;
}

const LEVERAGE_MULTIPLE = /(?:^|[^\w.])(-)?(\d+(?:\.\d+)?)(x)\b/gi;
/**
 * Words of ordinary index names that would otherwise read as leverage: "Non-Leveraged", an index weighted by "Inverse
 * Volatility" ("Weighted" or "Wtd" must follow). ("Leveraged loan" and the bear names of other senses are in
 * NOT_ALTERNATIVE.)
 */
const NOT_LEVERAGED = /\bnon[- ]?leveraged\b|\binverse[- ]volatility[- ]?(?:weighted|wtd)\b/gi;
/**
 * The families' own words for leveraged and inverse funds that INVERSE_LEVERAGED leaves out: ProFunds' "Ultra..." funds,
 * "UltraPro", "Ultra Bull", "Ultra Bear", "Ultra Long" (not a bond's "Ultra Long-Term" or "Ultra Long Duration"), a
 * plain "Bear".
 */
const LEVERAGED_WORDS = /\b(ultra\w*\b[^|]{0,60}\bprofunds?|ultra ?pro|ultra (?:long(?![- ]?(?:term|duration|dated|maturity))|bull|bear)|daily (?:bull|bear)|bear)\b/i;
/**
 * "Daily Target", the leveraged families' name for their single-stock and crypto funds, not "Daily Target Date", "...
 * Retirement", "... Maturity" or "... Income". Not "Daily Target Volatility", "... Risk", "... Return", "...
 * Distribution" and the like either.
 */
const DAILY_TARGET = /\b(daily[- ]target)(?![- ]*(?:dated?|retirement|maturity|income|managed|weighted|volatility|vol|risk|returns?|distributions?|dividends?|payouts?|yields?|outcomes?|allocation)\b)\b/i;
/** Pure: "Daily Target" in a fund's own name (stray markup taken out and dashes made plain), or null. */
const dailyTargetIn = (name: string | null | undefined): string | null => {
  const p = plainText(name);
  // (only the dashes made plain; the reader's removals could take out an excluded word such as
  // "Managed Volatility")
  return p ? DAILY_TARGET.exec(normalizeDashes(p))?.[1] ?? null : null;
};
/** A ProFunds name with the family word first. */
const PROFUNDS = /\bprofunds?\b/i;
/**
 * In a ProFunds name: "Ultra..." (two times or more, or 1.5 for the UltraSector funds), "Short" and "Bear" (inverse),
 * "Falling" (the falling dollar fund), "Plus" (the government bond fund at 1.25 times). "Rising" names the rising dollar
 * fund (1x) and is not here.
 */
const PROFUNDS_WORDS = /\b(ultra\w*|short(?![- ]?(?:term|duration))\w*|\w*bear\w*|falling|plus)\b/i;

/**
 * Pure: the words that mark a fund as leveraged or inverse, read from its own name and then from the index its filings
 * name, or null. The words returned are printed in the screening's note and flag. The stored filings carry no flag for
 * leverage, so the words are what the data can tell. After the dashes and a minus sign are made plain, and the ordinary
 * uses are taken out (NOT_ALTERNATIVE's "leveraged loan", "Bear Creek", "bear market" and the like; "Non-Leveraged";
 * "Inverse Volatility Weighted"), in this order: 1. the name rules of the Alternatives group (INVERSE_LEVERAGED:
 * "ProShares Ultra", "ProShares Short", "Bear 1X", "Short ... ProFund", "inverse", "leveraged"); 2. a written multiple
 * with a minus sign ("-1x"), or above one and at most five ("2X", "1.5X", "5x"), as the name writes it; a 1x, 0.5x or
 * 10x is not one; 3. the families' own words ("Ultra..." before ProFund, "UltraPro", "Ultra Bull", a plain "Bear"); 4.
 * in a ProFunds name with the family word first, "Ultra...", "Short", "Bear", "Falling", "Plus"; 5. last, after both
 * texts, "Daily Target" in the fund's own name. Not the fund family alone: ProShares and Direxion also run ordinary
 * index funds (the Dividend Aristocrats fund, an equal-weight fund).
 */
export function leveragedOrInverseNamed(name: string | null | undefined, index: string | null | undefined = null, ...more: Array<string | null | undefined>): string | null {
  // (more: further index texts read after the index, as the sector step reads the additional index; "Daily Target" in
  // the name is read only after all of them)
  for (const raw of [plainText(name), plainText(index), ...more.map((x) => plainText(x))]) {
    if (!raw) continue;
    const text = normalizeDashes(raw).replace(NOT_LEVERAGED, ' ').replace(NOT_ALTERNATIVE_ALL, ' ');
    const il = INVERSE_LEVERAGED.exec(text);
    if (il) return il[1]!;
    for (const m of text.matchAll(LEVERAGE_MULTIPLE)) {
      const v = Number(m[2]);
      if (m[1] === '-' || (v > 1 && v <= 5)) return `${m[1] ?? ''}${m[2]}${m[3]}`;
    }
    const w = LEVERAGED_WORDS.exec(text);
    if (w) return w[1]!;
    const pf = PROFUNDS.test(text) ? PROFUNDS_WORDS.exec(text) : null;
    if (pf) return pf[1]!;
  }
  return dailyTargetIn(name);
}

/**
 * A text read as the leveraged reader reads it: stray markup, member codes, dashes, "Non-Leveraged", "leveraged loan"
 * and the rest.
 */
const cleanLeverage = (t: string | null | undefined): string | null => {
  const p = plainText(t);
  return p && !isMemberCode(p) ? normalizeDashes(p).replace(NOT_LEVERAGED, ' ').replace(NOT_ALTERNATIVE_ALL, ' ') : null;
};
const INVERSE_LEVERAGED_ALL = new RegExp(INVERSE_LEVERAGED.source, 'gi');
const LEVERAGED_WORDS_ALL = new RegExp(LEVERAGED_WORDS.source, 'gi');
const PROFUNDS_WORDS_ALL = new RegExp(PROFUNDS_WORDS.source, 'gi');

/**
 * Pure: the leveraged and inverse marks of a fund's texts, read from every match of the leveraged reader's own patterns,
 * never the first only ("ProShares UltraPro Short QQQ"). A strong mark: a match of INVERSE_LEVERAGED other than a plain
 * "leveraged"; a match of LEVERAGED_WORDS other than a plain "bear"; a written multiple above one and at most five, or
 * with a minus sign; ProFunds' words in a ProFunds name. A plain "leveraged" or "bear" is a weak mark: by itself it does
 * not say the fund is a leveraged trading fund (a fund of indebted companies' stocks, a bear-market fund).
 */
export function leverageMarks(texts: ReadonlyArray<string | null | undefined>): { strong: string | null; weak: string | null } {
  let weak: string | null = null;
  for (const raw of texts) {
    const t = cleanLeverage(raw);
    if (!t) continue;
    for (const m of t.matchAll(INVERSE_LEVERAGED_ALL)) { if (/^leveraged$/i.test(m[1]!)) weak ??= m[1]!; else return { strong: m[1]!, weak }; }
    for (const m of t.matchAll(LEVERAGED_WORDS_ALL)) { if (/^bear$/i.test(m[1]!)) weak ??= m[1]!; else return { strong: m[1]!, weak }; }
    for (const m of t.matchAll(LEVERAGE_MULTIPLE)) { const v = Number(m[2]); if (m[1] === '-' || (v > 1 && v <= 5)) return { strong: `${m[1] ?? ''}${m[2]}${m[3]}`, weak }; }
    if (PROFUNDS.test(t)) for (const m of t.matchAll(PROFUNDS_WORDS_ALL)) return { strong: m[1]!, weak };
  }
  // the first text is the fund's name (every caller passes it first)
  const dt = dailyTargetIn(texts[0]);
  return { strong: dt, weak };
}

/**
 * Pure: leveraged or inverse, from the whole of a fund's texts: inverse when they say short (not "short-term", "short
 * term", "short duration", "short-dated", "short maturity"), UltraShort, bear, inverse, falling, rising rates, or a
 * multiple with a minus sign.
 */
export function leverageDirection(texts: ReadonlyArray<string | null | undefined>): 'LEVERAGED' | 'INVERSE' {
  // The first text is the fund's name, read for every inverse word; an index name only for "inverse", "bear" and a minus
  // multiple ("Short Treasury" in an index is a maturity, not a direction).
  const [name, ...indexes] = texts.map((x, i) => (i > 0 && peerGroupForIndexName(x) === 'CASH' ? null : cleanLeverage(x)));
  const NAME_INVERSE = /\bultra ?short\b|\bshort\b(?![- ]?(?:term|duration|dated|maturity))|\bbear\b|\binverse\b|\bfalling\b|\brising rates\b|(?:^|[^\w.])-\d+(?:\.\d+)?x\b/i;
  const INDEX_INVERSE = /\binverse\b|\bbear\b|(?:^|[^\w.])-\d+(?:\.\d+)?x\b/i;
  return (name && NAME_INVERSE.test(name)) || indexes.some((x) => !!x && INDEX_INVERSE.test(x)) ? 'INVERSE' : 'LEVERAGED';
}

const DIGITAL_ASSET_WORDS = /\b(bitcoin|ether(eum)?|crypto\w*|digital assets?|blockchain)\b/i;
const CURRENCY_WORDS = /\b(dollar|euro|yen|yuan|renminbi|currenc(y|ies)|forex)\b/i;
const VOLATILITY_WORDS = /\b(volatility|vix)\b/i;
const BOND_WORDS = /\b(treasur(y|ies)|bonds?|yield|credit|tips|rates?|government|govt|duration|fixed income|mortgage)\b/i;

/** Pure: what an "other" leveraged or inverse fund follows, in words, for its sentence. */
export function otherKindOf(texts: ReadonlyArray<string | null | undefined>): string {
  const ts = texts.filter((t) => peerGroupForIndexName(t) !== 'CASH').map(cleanLeverage).filter((x): x is string => !!x);
  if (ts.some((t) => DIGITAL_ASSET_WORDS.test(t))) return 'digital-asset companies or assets';
  if (ts.some((t) => CURRENCY_WORDS.test(t))) return 'a currency';
  if (ts.some((t) => VOLATILITY_WORDS.test(t))) return 'volatility';
  return 'neither a stock, a bond nor a commodity index';
}

/**
 * Pure: what a leveraged or inverse fund trades, from its words and index only, never its mix (a Treasury bill is a bond
 * in the mix, so a stock fund held against Treasury bills reads as mostly bonds). A fund the ladder called a sector fund
 * is a stock fund. Then: digital-asset words, other [firm]; the commodity pattern itself, or three or more commodity
 * derivatives, commodity; currency or volatility words, other; bond words, or an index the index rule reads as a bond
 * group, bond; otherwise stock.
 */
export function tradingAsset(f: FundFacts, texts: ReadonlyArray<string | null | undefined>, fromSector: boolean): 'EQUITY' | 'BOND' | 'COMMODITY' | 'OTHER' {
  if (fromSector) return 'EQUITY';
  const ts = texts.filter((t) => peerGroupForIndexName(t) !== 'CASH').map(cleanLeverage).filter((x): x is string => !!x);
  if (ts.some((t) => DIGITAL_ASSET_WORDS.test(t))) return 'OTHER';
  if (ts.some((t) => COMMODITY_WORDS.test(t.replace(/goldman/gi, ' '))) || (f.commodityDerivCount ?? 0) >= 3) return 'COMMODITY';
  if (ts.some((t) => CURRENCY_WORDS.test(t) || VOLATILITY_WORDS.test(t))) return 'OTHER';
  if (ts.some((t) => BOND_WORDS.test(t) || /^BOND_/.test(peerGroupForIndexName(t) ?? ''))) return 'BOND';
  return 'EQUITY';
}

export const ALT_READER_WORDS: ReadonlyArray<{ group: string | null; words: readonly string[] }> = [
  { group: 'ALT_DEFINED_OUTCOME', words: ['buffer', 'buffered', 'defined outcome'] },
  { group: 'ALT_DEFINED_OUTCOME', words: ['structured outcome', 'structured protection', 'outcome etf', 'outcome fund', 'outcome strategy', 'floor etf'] },
  { group: 'ALT_DERIVATIVE_INCOME', words: ['covered call', 'option overlay', 'options overlay'] },
  { group: 'ALT_DERIVATIVE_INCOME', words: ['option income', 'options income', 'buy write', 'buywrite', 'premium income', 'yieldmax', 'yieldboost'] },
  { group: 'ALT_EQUITY_HEDGED', words: ['hedged equity', 'collar', 'option collar', 'options collar'] },
  { group: 'ALT_EQUITY_HEDGED', words: ['tail risk'] },
  { group: 'ALT_LONG_SHORT', words: ['long/short', 'long-short', 'long short'] },
  { group: 'ALT_MARKET_NEUTRAL', words: ['market neutral'] },
  { group: 'ALT_MACRO', words: ['global macro', 'macro'] },
  { group: 'ALT_EVENT_DRIVEN', words: ['event-driven', 'event driven'] },
  { group: 'ALT_EVENT_DRIVEN', words: ['merger arbitrage', 'merger'] },
  { group: 'ALT_RELATIVE_VALUE', words: ['convertible arbitrage', 'relative value'] },
  { group: 'ALT_MULTISTRATEGY', words: ['multi-strategy', 'multi strategy', 'multistrategy'] },
  { group: 'ALT_MULTISTRATEGY', words: ['alternative strategies', 'alternative investment', 'alternative investments', 'alternative fund', 'liquid alternative', 'liquid alternatives', 'hedge fund'] },
  { group: 'ALT_SYSTEMATIC_TREND', words: ['trend following', 'trend'] },
  { group: 'ALT_SYSTEMATIC_TREND', words: ['managed futures', 'ahl', 'trend etf', 'trend fund', 'trend strategy'] },
  { group: 'TRADING', words: ['leveraged', 'inverse'] },
  { group: 'TRADING', words: ['proshares ultra', 'proshares ultrapro', 'ultrapro', 'ultra long', 'ultra bull', 'ultra bear', '2x', '3x', 'daily bull', 'daily bear', 'bull 2x', 'bull 3x', 'bear 2x', 'bear 3x'] },
  { group: null, words: ['innovator', 'ft vest', 'allianzim', 'trueshares', 'pacer swan', 'calamos structured', 'calamos protection', 'arbitrage', 'put write', 'putwrite', 'absolute return', 'volatility', 'vix', 'risk parity', 'option strategy', 'options strategy', 'option writing', 'options writing', 'option advantage', 'options advantage'] },
];
const ALT_PHRASES = ALT_READER_WORDS.flatMap((r) => r.words.map((w) => ({ w, group: r.group })))
  .sort((a, b) => b.w.length - a.w.length)
  .map((p) => ({ ...p, re: new RegExp(`(?<![A-Za-z0-9])${p.w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*')}(?![A-Za-z])`, 'gi') }));
const LONG_SHORT_BOND = /\b(bonds?|credit|fixed income|debt)\b/i;

/**
 * What one text says of an alternative fund's strategy. 'trading': only leveraged and inverse words (the marks decide).
 */
export interface AltReading { group: string | null; why: 'one' | 'two' | 'left' | 'trading' | 'long-short-bond' | 'nothing'; word: string | null; words: string[] }

/**
 * Pure: the strategy group one text names, read as alternativeNamed reads it (stray markup, member codes,
 * NOT_ALTERNATIVE taken out) and longest phrase first. One group's words give it; two groups' words give none; a
 * long-short word beside a bond word gives none.
 */
export function altOfText(text: string | null | undefined, _opts: { ownName?: boolean } = {}): AltReading {
  const plain = plainText(text);
  if (!plain || isMemberCode(plain)) return { group: null, why: 'nothing', word: null, words: [] };
  let t = plain.replace(NOT_ALTERNATIVE_ALL, ' ');
  const found: Array<{ group: string | null; as: string }> = [];
  for (const p of ALT_PHRASES) t = t.replace(p.re, (m) => { found.push({ group: p.group, as: m }); return ' '.repeat(m.length); });
  const words = found.map((x) => x.as);
  const groups = new Map<string, string>();
  for (const x of found) if (x.group && x.group !== 'TRADING' && !groups.has(x.group)) groups.set(x.group, x.as);
  let lsBond: string[] | null = null;
  if (groups.has('ALT_LONG_SHORT') && LONG_SHORT_BOND.test(plain)) { lsBond = [groups.get('ALT_LONG_SHORT')!, LONG_SHORT_BOND.exec(plain)![0]]; groups.delete('ALT_LONG_SHORT'); }
  if (!groups.size && lsBond) return { group: null, why: 'long-short-bond', word: null, words: lsBond };
  if (groups.size === 1) { const [group, word] = [...groups][0]!; return { group, why: 'one', word, words }; }
  if (groups.size > 1) return { group: null, why: 'two', word: null, words: [...groups.values()] };
  if (!found.length) return { group: null, why: 'nothing', word: null, words };
  return { group: null, why: found.every((x) => x.group === 'TRADING') ? 'trading' : 'left', word: null, words: found.filter((x) => x.group !== 'TRADING').map((x) => x.as) };
}

/** How the ladder placed a fund in the one Alternatives group, and the text that placed it. */
export interface AltSource { via: 'name' | 'index' | 'narrow-index' | 'holdings' | 'inverse-holdings' | 'sector' | 'alt-funds'; text?: string | null }

/** An alternatives group in a sentence ("macro strategies"). */
const altWords = (code: string): string => (PEER_GROUPS.find((g) => g.code === code)?.name ?? code).replace(/^Alternatives, /, '');

/**
 * Pure: the alternatives group of a fund the ladder placed in the one Alternatives group, and the words the reason adds.
 * 1. A strong leveraged or inverse mark (leverageMarks), or the ladder's inverse-by-holdings rule: a trading group, by
 * the direction (leverageDirection) and what it trades (tradingAsset); "other" for anything but stocks, bonds and
 * commodities. 2. The strategy words in the fund's name, the text the ladder placed it by, an index fund's tracked index
 * (altOfText). 3. Otherwise the one group, with a sentence that says why (a weak mark alone, two strategies, none).
 */
export function altGroup(f: FundFacts, s: Settings['peers'], src: AltSource): { code: string; how: string } {
  const markTexts = [f.name, f.indexTracked, f.narrowIndex, src.text];
  const marks = leverageMarks(markTexts);
  if (src.via === 'inverse-holdings') return { code: 'ALT_INVERSE_EQUITY', how: 'inverse stock fund, by its holdings' };
  if (marks.strong) {
    const tradeTexts = [f.name, f.indexTracked, src.via === 'narrow-index' || src.via === 'index' ? src.text : null];
    const dir = leverageDirection(tradeTexts);
    const asset = tradingAsset(f, tradeTexts, src.via === 'sector');
    const a = dir === 'INVERSE' ? 'an inverse' : 'a leveraged';
    if (asset === 'OTHER') return { code: 'ALT_LEVERAGED_OTHER', how: `other leveraged and inverse funds: "${marks.strong}" in its name or index reads as ${a} fund, of ${otherKindOf(tradeTexts)} by its words` };
    const kind = `${dir === 'INVERSE' ? 'inverse' : 'leveraged'} ${asset === 'EQUITY' ? 'stock' : asset === 'BOND' ? 'bond' : 'commodity'} fund`;
    return { code: `ALT_${dir}_${asset}`, how: `${kind}: "${marks.strong}" in its name or index reads as ${a} fund, ranked with other such trading funds` };
  }
  if (src.via === 'alt-funds') {
    const kinds = f.fullMix?.altKinds ?? [];
    return { code: 'ALT_MULTISTRATEGY', how: kinds.length === 1 && kinds[0] === 'ALT_MULTISTRATEGY' ? 'multistrategy, by its holdings: multistrategy funds held' : `multistrategy, by its holdings: funds of two or more alternative strategies (${kinds.map(altWords).join('; ')})` };
  }
  const sources: Array<{ text: string; kind: 'name' | 'index' | 'narrow-index' }> = [];
  const add = (text: string | null | undefined, kind: 'name' | 'index' | 'narrow-index') => { if (text && !sources.some((x) => x.text === text)) sources.push({ text, kind }); };
  add(f.name, 'name');
  if (src.text && (src.via === 'name' || src.via === 'index' || src.via === 'narrow-index')) add(src.text, src.text === f.name ? 'name' : src.via === 'narrow-index' || (src.text === f.narrowIndex && src.text !== f.indexTracked && src.text !== f.broadIndex) ? 'narrow-index' : 'index');
  if (f.isIndex) add(f.indexTracked, 'index');
  const where = (text: string, kind: 'name' | 'index' | 'narrow-index') => (kind === 'name' ? 'its name' : `its ${kind === 'narrow-index' ? 'additional index' : 'index'} "${plainText(text)}"`);
  let firstNone: { reading: AltReading; kind: 'name' | 'index' | 'narrow-index' } | null = null;
  for (const x of sources) {
    const r = altOfText(s.alternativesBoundary === true ? altWordForms(x.text) : x.text, { ownName: x.kind === 'name' });
    if (r.group) return { code: r.group, how: `${altWords(r.group)}, by "${r.word}" in ${where(x.text, x.kind)}` };
    if (!firstNone && r.why !== 'nothing' && r.why !== 'trading') firstNone = { reading: r, kind: x.kind };
  }
  if (marks.weak) return { code: 'ALTERNATIVES', how: `"${marks.weak}" in its name or index alone does not say it is a leveraged trading fund; ranked with the other alternative funds` };
  const quoted = (ws: string[]) => ws.map((w) => `"${w}"`).join(', ');
  const whose = firstNone ? (firstNone.kind === 'name' ? 'its name' : firstNone.kind === 'narrow-index' ? 'its additional index' : 'its index') : '';
  const named = !firstNone ? 'its name and index name none that has a group of its own'
    : firstNone.reading.why === 'two' ? `${whose} names more than one strategy (${quoted(firstNone.reading.words)})`
    : firstNone.reading.why === 'long-short-bond' ? `${whose} names a long-short strategy of bonds (${quoted(firstNone.reading.words)}), which has no group of its own`
    : `${whose} names none that has a group of its own (${quoted(firstNone.reading.words)})`;
  return { code: 'ALTERNATIVES', how: `no single strategy: ${named}; ranked with the other alternative funds` };
}

/** "Municipal" or "muni" at the start of a word. */
const MUNICIPAL_WORD = /\bmunicipal|\bmunis?\b/;
const MUNICIPAL_RUN_TOGETHER = /Municipal|Muni(?![a-z])/;

/** A percentage in an index name: a weight, a cap or a hedge. */
const PERCENTAGE = /\d+(?:\.\d+)?\s?%/g;

/**
 * Pure: the weighted parts of a benchmark made of several indexes ("60% S&P 500 Index; 40% Bloomberg U.S. Aggregate
 * Bond Index"): the words after each percentage, or before each when the name ends in one ("S&P 500 Index (60%) /
 * Bloomberg U.S. Aggregate Bond Index (40%)"). Null for a name with fewer than two percentages: one alone is a cap or
 * a hedge ("2% Issuer Capped", "100% Hedged to USD"), not a weight.
 */
export function blendParts(index: string | null | undefined): string[] | null {
  const text = plainText(index);
  if (!text) return null;
  const marks = [...text.matchAll(PERCENTAGE)];
  if (marks.length < 2) return null;
  const end = (m: RegExpMatchArray) => m.index! + m[0].length;
  const weightsLast = /^[\s)]*$/.test(text.slice(end(marks[marks.length - 1]!)));
  const cut = marks.map((m, i) => (weightsLast ? text.slice(i === 0 ? 0 : end(marks[i - 1]!), m.index) : text.slice(end(m), marks[i + 1]?.index)));
  return cut.map((part) => part.replace(/^[\s;,/&+|):%-]+|[\s;,/&+|(:-]+$/g, '').replace(/\s+(?:and|plus)$/i, '').trim());
}

/**
 * Pure: map an index name to a peer group. Exported for tests and for the index rule. A benchmark blended from several
 * indexes names a group only when each of its parts, read alone, names that same group: half a stock index and half a
 * bond index is neither.
 */
export function peerGroupForIndexName(index: string | null | undefined): string | null {
  index = plainText(index);
  if (!index || isMemberCode(index)) return null;
  const s = indexWords(index);
  if (alternativeNamed(index)) return 'ALTERNATIVES';
  if (commodityNamed(index)) return 'COMMODITIES';
  if (TAXABLE_MUNICIPAL.test(s)) return 'BOND_CORE';
  if (MUNICIPAL_WORD.test(s) || MUNICIPAL_RUN_TOGETHER.test(index.replace(/\([^)]*\)/g, ' '))) return 'BOND_MUNI';
  const whole = groupOfOneIndexName(s, index);
  const parts = blendParts(index);
  return parts && !parts.every((p) => peerGroupForIndexName(p) === whole) ? null : whole;
}

/**
 * The words of an index name. What stands in parentheses describes the index ("includes Canada and emerging markets");
 * the name itself is matched. "MSCI All Country World (ex-US) Index" leaves out the U.S. all the same.
 */
const indexWords = (name: string): string => (plainText(name) ?? '').replace(SECTOR_LEFT_OUT, ' ex ').toLowerCase().replace(/[\u2010-\u2015]/g, '-').replace(/\((ex(?:cluding)?[- ](?:the )?(?:u\.?s\.?a?\.?|united states))\)/g, ' $1 ').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();

/** The U.S. stock market as a whole, by the names the reports use. */
const WHOLE_US_MARKET = /^(the )?(s ?& ?p (500|composite 1500)|russell (1000|3000)|bloomberg u\.?s\.? (500|1000)|(dow jones )?u\.?s\.? total stock market|(ft )?wilshire 5000)\W*(index)?\W*(total return|tr)?\W*(index)?\W*$/i;

/** The group a name gives; null when it says no more than that the fund or the index holds stocks. */
export function segmentNamed(name: string | null | undefined): string | null {
  const g = peerGroupForIndexName(name);
  return g === 'OTHER' || (g === 'US_LARGE_BLEND' && sizeNamed(indexWords(name!)) === null) ? null : g;
}

/** Whether a name says no more of its companies than that they are stocks: "Lipper Equity Income Funds Index". */
export const saysOnlyStocks = (name: string | null | undefined): boolean => peerGroupForIndexName(name) === 'US_LARGE_BLEND' && segmentNamed(name) === null;

/** Whether a name is that of the U.S. stock market as a whole. */
export const isWholeUsMarket = (name: string | null | undefined): boolean => WHOLE_US_MARKET.test((plainText(name) ?? '').replace(/\([^)]*\)/g, ' ').trim());

/** A number of an index family that stands by itself: the 500 of "S&P 500", never the end of "Russell 2500". */
const numberNamed = (s: string, numbers: string): boolean => new RegExp(`(^|[^\\d.,])(${numbers})(?!\\d)`).test(s);

/** The company size an index name says, by its words and by the numbers of the index families. */
function sizeNamed(name: string): SizeBucket | null {
  // a completion or extended-market index is the U.S. market without the largest companies (mid and small caps): never
  // large blend, even when its name also says "total stock market"
  if (/completion|completeness|extended (equity )?market/.test(name)) return 'MID';
  // a percentage is a cap or a hedge, never the number in an index family's name ("100% Hedged to USD" is no "100" index)
  // (nor is the number of a series: "... Dividend Multiplier Index Series 600")
  const s = name.replace(PERCENTAGE, ' ').replace(/\bseries (?:400|500|600)\b/g, ' ');
  // the largest 2,500 companies are the whole market
  if (/investable market 2500/.test(s)) return 'LARGE';
  const together = '[- ]?(?:cap)?\\W*(?:and|to|plus)?\\W*';
  // small and mid-size companies together stand among the mid-size ones, large and mid-size ones among the large
  if (/\bsmid\b|s ?& ?p 1000(?!\d)/.test(s) || numberNamed(s, '2500|4500') || new RegExp(`small${together}mid|mid${together}small`).test(s)) return 'MID';
  if (/\bkld\b/.test(s) || new RegExp(`large${together}mid|mid${together}large`).test(s)) return 'LARGE';
  // the words come first: the number of "Large Cap Dividend Index Series 400" is no index family's
  const word = /small|micro-?cap/.test(s) ? 'SMALL' : /mid(?!stream|west)/.test(s) ? 'MID' : /large|\bmega\b/.test(s) ? 'LARGE' : null;
  if (word) return word;
  if (numberNamed(s, '2000|600')) return 'SMALL';
  if (numberNamed(s, '400')) return 'MID';
  return /top 200|total market|broad market|total stock|wilshire/.test(s) || numberNamed(s, '100|500|900|1000|1500|3000|5000') ? 'LARGE' : null;
}

/**
 * The style an index name says. Growth of dividends is none, nor is value beside growth or in an index of several factors.
 * The Nasdaq-100 is as much growth as the growth half of the Russell 1000, unless its stocks are weighted or picked otherwise.
 */
function indexStyle(name: string): StyleBucket | null {
  const s = name.replace(/dividend growth/g, ' ');
  const value = /value/.test(s); const growth = /growth/.test(s);
  if (/nasdaq\W?100\b/.test(s) && !value && !/equal|volatility|dividend|momentum|\bex\b/.test(s)) return 'GROWTH';
  return value && (growth || /quality|(?<!value )factor/.test(s)) ? null : value ? 'VALUE' : growth ? 'GROWTH' : null;
}

/** The words of one index name read for its group, after the tests on alternatives, commodities and municipal bonds. */
function groupOfOneIndexName(s: string, index: string): string | null {
  const has = (...w: string[]) => w.every((x) => s.includes(x));
  // a trust that lends on buildings is a stock
  if (/mortgage (reit|real estate)/.test(s)) return 'REAL_ESTATE';
  if (/developed/.test(s) && !/real estate|reit/.test(s) && /ex[- ]?us|ex[- ](the )?united states|ex usa|ex u\.s|ex-u\.s|international|eafe/.test(s)) return 'INTL';
  // bills by their own word, or by a term of at most six months ("0-3 Month US Treasury Securities")
  if (/t-?bill|treasury bill|1-3 month|money market/.test(s) || (/treasury/.test(s) && !/bellwether/.test(s) && /\b(0-[1-6]|[1-6])[- ]months?\b/.test(s))) return 'CASH';
  // ICE BofA (formerly Merrill Lynch) publishes bond indexes; "US Broad Market" is its aggregate bond index, not a stock
  // market index
  if (/ice bofa|bofa merrill|ice bank of america/.test(s)) return /high yield|high-yield/.test(s) ? 'BOND_HIGH_YIELD' : /1-3 year|1-5 year|0-5 year|short/.test(s) ? 'BOND_SHORT' : /long|10\+|15\+/.test(s) ? 'BOND_LONG' : /global|world|ex[- ]?us/.test(s) ? 'BOND_INTL' : /broad market|(corporate|credit).*(government|treasury)|(government|treasury).*(corporate|credit)/.test(s) ? 'BOND_CORE' : /corporate|\bcredit\b/.test(s) ? 'BOND_CORPORATE' : /treasury|government|agency|mortgage/.test(s) ? 'BOND_GOVERNMENT' : 'BOND_CORE';
  if (/tips|inflation/.test(s)) return 'BOND_TIPS';
  if (/high yield|high-yield|fallen angel|leveraged\W{1,3}loan|corporate high/.test(s)) return 'BOND_HIGH_YIELD';
  if (/global aggregate|global bond|international bond|world government|ex-usd|ex usd/.test(s) && /bond|aggregate|government|treasury/.test(s)) return 'BOND_INTL';
  if (/1-3 year|1-5 year|short|0-5 year|1-3 yr/.test(s) && /bond|treasury|government|credit|aggregate/.test(s)) return 'BOND_SHORT';
  if (/long|20\+|10\+|long-term/.test(s) && /bond|treasury|government|credit|aggregate/.test(s)) return 'BOND_LONG';
  if (/universal/.test(s)) return 'BOND_CORE_PLUS';
  if (/aggregate|government\/credit|govt\/credit|gov\/credit|government credit/.test(s)) return 'BOND_CORE';
  if (/corporate(?!d)|\bcredit\b|investment grade/.test(s) && /bond|index|credit|corporate(?!d)/.test(s)) return 'BOND_CORPORATE';
  if (/treasury|government|\bgovt\b|agency|mortgage|\bmbs\b|gnma|securitized/.test(s)) return 'BOND_GOVERNMENT';
  if (/intermediate|bond|fixed income/.test(s)) return 'BOND_CORE';
  if (/target risk|balanced|moderate|conservative|growth allocation|60\/40|lifestyle/.test(s)) return 'ALLOC_BALANCED';
  if (/real estate|reit|nareit|\bproperty\b(?! ?(&|and) casualty)/.test(s)) return 'REAL_ESTATE';
  if (sectorNamed(index)) return 'SECTOR';
  if (/\beafe\b|australasia/.test(s)) return 'INTL';
  // single countries and regions outside the U.S.
  if (/\b(china|india|brazil|argentina|korea|taiwan|latin america|frontier (?:emerging )?(?:markets?|100|equity|stocks?)|asia ex[- ]japan|emerging asia|mexico|indonesia|vietnam|africa|saudi|turkey|poland|chile|colombia|philippines|thailand|malaysia)\b/.test(s)) return 'EMERGING';
  if (/\b(europe|european|eurozone|euro stoxx|japan|tokyo|nikkei|topix|pacific(?! dynamix)|canada|united kingdom|uk|australia|switzerland|germany|dax|france|cac|italy|spain|netherlands|sweden|nordic|hong kong|singapore|israel|new zealand)\b/.test(s)) return 'INTL_REGION';
  // the last two forms are names the filings run together ("MSCIACWIexUSAIndex", "Global All Capex U S")
  if (/acwi ex|ex usa|ex[- ](the )?united states|ex-us|ex us|ex[- ]u\.s|all country world ex|\bacw?(?: world)?(?: index(?:sm)?)?[ -]+ex\b|global all cap ex|acwi\s*ex\s*-?\s*u|cap\s*ex u\.? ?s/.test(s)) return 'INTL';
  if (/emerging|\bem\b/.test(s)) return 'EMERGING';
  if (/eafe|developed markets ex|international|\bforeign\b|world ex/.test(s)) return 'INTL';
  // A world stock index by its family name. "ex" counts only as its own word ("ACWI ex USA"), never the "ex" inside
  // "index": the earlier test on any "ex" switched this rule off for every name ending in "Index". The bare word
  // "global" is not enough ("Global X" is a fund family, and bond, yield and tactical indexes use the word too).
  if (/acwi|all country world|\bac world\b|\bacw\b|global (all cap|equity|stock|100|1200|markets?|large|mid|small)|world (stock|equity)/.test(s) && !/\bex\b/.test(s)) return 'GLOBAL';
  if (/msci world|world index/.test(s)) return 'GLOBAL';
  // a world index of a kind not known here says a size, but not one of U.S. companies
  if (/\bglobal\b(?! x\b)/.test(s) && !/\bu\.?s\b|north america/.test(s)) return null;
  const size = sizeNamed(s);
  const style = indexStyle(s);
  if (size) return `US_${size}_${style ?? 'BLEND'}`;
  if (has('equity') || has('stock')) return 'US_LARGE_BLEND';
  return null;
}

/**
 * Pure: a single country or region by holdings: one country with most of the stocks, or nearly everything in Europe or
 * in Asia and the Pacific.
 */
export function regionByHoldings(f: FundFacts, s: Settings['peers']): string | null {
  if (f.topCountry && f.topCountry !== 'US' && (f.topCountryPct ?? 0) >= s.countryMinPct) return `${f.topCountryPct!.toFixed(0)}% of stock holdings in one country (${f.topCountry})`;
  if ((f.europePct ?? 0) >= s.regionMinPct) return `${f.europePct!.toFixed(0)}% of stock holdings in Europe`;
  if ((f.asiaPacificPct ?? 0) >= s.regionMinPct) return `${f.asiaPacificPct!.toFixed(0)}% of stock holdings in Asia and the Pacific`;
  return null;
}

function intlSizeScaleWords(s: Settings['peers'], largeMax: number, tail: string): string {
  const f = s.intlReferenceFunds;
  if (!f) return tail ? ` (${tail.slice(2)})` : '';
  return `, ${refFundNames([...f.standard, ...f.small])} (0 is the largest company; large up to ${largeMax}${tail})`;
}
function intlTiltWords(s: Settings['peers']): string {
  const f = s.intlReferenceFunds;
  if (!f) return '-1 the value index, +1 the growth index';
  const v = refFundNames(f.value); const g = refFundNames(f.growth);
  return `the value and growth index funds, ${v} and ${g}: each stock counts -1 if only ${v} holds it, +1 if only ${g} holds it, and in between if both hold it; blend within ${s.intlStyleNeutralBand.toFixed(2)} of zero`;
}
const refFundNames = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** A tilt to two places, never "-0.00". */
const tilt2 = (x: number) => (Math.abs(x) < 0.005 ? 0 : x).toFixed(2);

/**
 * Pure: the international stock group of a diversified fund. Size first, then style. Size: an index fund's own index
 * when it names small or mid-size companies; otherwise the holdings, placed by company size among the stocks of public
 * reference index funds (our own cut: the largest 70% of market value is large); with no match, the fund's name.
 * Style, for large-company funds: the fund's own name or index when the holdings do not contradict it, otherwise the
 * holdings' tilt between a value index fund and a growth index fund. Small and mid-size company funds take their style
 * from their own name or index only: no public pair of value and growth index funds covers those stocks.
 */
export function internationalGroup(f: FundFacts, s: Settings['peers'], ownIndex: string | null = null): { code: string; how: string } {
  const lt = intlPositionOf(f, s);
  if (lt) return internationalGroupOnHistory(f, s, ownIndex, lt);
  const sized = f.intlSizePercentile !== null && f.intlSizePercentile !== undefined && (f.intlSizeCoveragePct ?? 0) >= s.intlMinCoveragePct;
  // the international scale is its own; the U.S. lines do not apply to it
  const largeMax = s.intlLargeMaxPct ?? 70;
  let small: boolean; let sizeHow: string;
  if (ownIndex && smallMidNamed(ownIndex)) { small = true; sizeHow = 'small or mid-size companies by its index'; }
  else if (sized) { small = f.intlSizePercentile! > largeMax; sizeHow = `size percentile ${f.intlSizePercentile!.toFixed(0)} of its foreign holdings among the stocks of the reference index funds${intlSizeScaleWords(s, largeMax, `; ${f.intlSizeCoveragePct!.toFixed(0)}% matched`)}`; }
  else { small = smallMidNamed(f.name); sizeHow = small ? 'small or mid-size companies by name (too few holdings matched to measure)' : 'taken as large companies (too few holdings matched to measure)'; }
  const named = styleNamed(ownIndex, f.name);
  const tilt = !small && f.intlStyleTilt !== null && f.intlStyleTilt !== undefined && (f.intlStyleCoveragePct ?? 0) >= s.intlMinCoveragePct ? f.intlStyleTilt : null;
  const tiltWords = tilt === null ? null : `style tilt ${tilt2(tilt)} (${intlTiltWords(s)}; ${f.intlStyleCoveragePct!.toFixed(0)}% matched)`;
  let style: StyleBucket; let styleHow: string;
  if (named === 'VALUE' && (tilt === null || tilt <= s.intlStyleNameTolerance)) { style = 'VALUE'; styleHow = `value by its own name or index${tiltWords ? `, ${tiltWords}` : ''}`; }
  else if (named === 'GROWTH' && (tilt === null || tilt >= -s.intlStyleNameTolerance)) { style = 'GROWTH'; styleHow = `growth by its own name or index${tiltWords ? `, ${tiltWords}` : ''}`; }
  else if (tilt === null) { style = 'BLEND'; styleHow = small ? 'no style in its name or index' : 'style not measured (too few holdings matched), taken as blend'; }
  else { style = tilt < -s.intlStyleNeutralBand ? 'VALUE' : tilt > s.intlStyleNeutralBand ? 'GROWTH' : 'BLEND'; styleHow = `${tiltWords}${named ? `; its name says ${named.toLowerCase()}, which the holdings contradict` : ''}`; }
  return { code: `INTL_${small ? 'SMALL_MID' : 'LARGE'}_${style}`, how: `${sizeHow}; ${styleHow}` };
}

type IntlBox = { size: 'LARGE' | 'SMALL_MID'; style: StyleBucket };
/**
 * Pure: the size and style of an international size-and-style group code ("INTL_LARGE_VALUE"), or null for any other
 * group.
 */
function intlBoxOf(code: string | null | undefined): IntlBox | null {
  const m = /^INTL_(LARGE|SMALL_MID)_(VALUE|BLEND|GROWTH)$/.exec(code ?? '');
  return m ? { size: m[1] as IntlBox['size'], style: m[2] as StyleBucket } : null;
}

export function intlPlacementBasis(f: FundFacts, s: Settings['peers']): { reports: number; styleReports: number } | null {
  const lt = intlPositionOf(f, s);
  return lt ? { reports: lt.reports, styleReports: lt.tilt === null ? 0 : lt.styleReports } : null;
}

function intlPositionOf(f: FundFacts, s: Settings['peers']): { size: number; tilt: number | null; reports: number; styleReports: number } | null {
  if (s.intlLongerTermPlacement !== true) return null;
  const x = f.intlLongerTerm;
  if (!x || typeof x.sizePercentile !== 'number' || !Number.isFinite(x.sizePercentile)) return null;
  return { size: x.sizePercentile, tilt: typeof x.styleTilt === 'number' && Number.isFinite(x.styleTilt) ? x.styleTilt : null, reports: x.reports ?? 0, styleReports: x.styleReports ?? 0 };
}

/**
 * Pure: internationalGroup for a fund with a three-year position, with peers.intlLongerTermPlacement on. As the
 * latest-report rule, size first, then style, with the same lines, but on the middle readings of about three years of
 * holdings reports (engine/intl-history.ts), as a U.S. stock fund is placed, and the tilt of the latest report where too
 * few reports were read for style. An index fund whose index names small or mid-size companies stays small and mid-size;
 * small and mid-size funds take their style from their own name or index; the name rule reads the three-year tilt.
 */
function internationalGroupOnHistory(f: FundFacts, s: Settings['peers'], ownIndex: string | null, lt: { size: number; tilt: number | null; reports: number; styleReports: number }): { code: string; how: string } {
  const largeMax = s.intlLargeMaxPct ?? 70;
  const cur = intlBoxOf(f.currentGroup);
  const sizeM = cur ? Math.max(0, s.intlChangeMarginPoints ?? 0) : 0;
  const styleM = cur ? Math.max(0, s.intlChangeStyleMargin ?? 0) : 0;
  const latestSized = f.intlSizePercentile !== null && f.intlSizePercentile !== undefined && (f.intlSizeCoveragePct ?? 0) >= s.intlMinCoveragePct;
  let small: boolean; let plainSmall: boolean; let sizeHow: string;
  if (ownIndex && smallMidNamed(ownIndex)) { small = plainSmall = true; sizeHow = 'small or mid-size companies by its index'; }
  else {
    plainSmall = lt.size > largeMax;
    small = cur && sizeM > 0 ? lt.size > largeMax + (cur.size === 'LARGE' ? sizeM : -sizeM) : plainSmall;
    sizeHow = `size percentile ${lt.size.toFixed(0)} of its foreign holdings among the stocks of the reference index funds${intlSizeScaleWords(s, largeMax, '')}, the middle reading of its ${lt.reports} holdings reports over about three years (${latestSized ? `latest report ${f.intlSizePercentile!.toFixed(0)}, ${f.intlSizeCoveragePct!.toFixed(0)}% matched` : 'latest report: too few holdings matched to measure'})`;
  }
  const named = styleNamed(ownIndex, f.name);
  const latestTilt = f.intlStyleTilt !== null && f.intlStyleTilt !== undefined && (f.intlStyleCoveragePct ?? 0) >= s.intlMinCoveragePct ? f.intlStyleTilt : null;
  const tilt = small ? null : (lt.tilt ?? latestTilt);
  const latestWords = latestTilt === null ? 'latest report: too few holdings matched to measure' : `latest report ${tilt2(latestTilt)}`;
  const tiltWords = tilt === null ? null : lt.tilt !== null
    ? `style tilt ${tilt2(lt.tilt)} (${intlTiltWords(s)}), the middle reading of ${lt.styleReports} holdings reports over about three years (${latestWords})`
    : `style tilt ${tilt2(tilt)} (${intlTiltWords(s)}; ${f.intlStyleCoveragePct!.toFixed(0)}% matched; the latest report only: ${lt.styleReports} of its holdings reports over about three years were read for style, ${lt.styleReports < 4 ? 'too few' : 'too few, or the last of them too long before the latest report,'} for a three-year reading)`;
  const band = s.intlStyleNeutralBand;
  let style: StyleBucket; let plainStyle: StyleBucket; let styleHow: string;
  if (named === 'VALUE' && (tilt === null || tilt <= s.intlStyleNameTolerance)) { style = plainStyle = 'VALUE'; styleHow = `value by its own name or index${tiltWords ? `, ${tiltWords}` : ''}`; }
  else if (named === 'GROWTH' && (tilt === null || tilt >= -s.intlStyleNameTolerance)) { style = plainStyle = 'GROWTH'; styleHow = `growth by its own name or index${tiltWords ? `, ${tiltWords}` : ''}`; }
  else if (tilt === null) { style = plainStyle = 'BLEND'; styleHow = small ? 'no style in its name or index' : 'style not measured (too few holdings matched), taken as blend'; }
  else {
    plainStyle = tilt < -band ? 'VALUE' : tilt > band ? 'GROWTH' : 'BLEND';
    // the margin holds the style only of a fund that stays in the same size (as styleWithMargin for U.S. funds)
    const keep = styleM > 0 && cur && cur.size === (small ? 'SMALL_MID' : 'LARGE') ? cur.style : null;
    if (keep) {
      const v = -band + (keep === 'VALUE' ? styleM : keep === 'BLEND' ? -styleM : 0);
      const g = band + (keep === 'GROWTH' ? -styleM : keep === 'BLEND' ? styleM : 0);
      style = tilt < v - 1e-9 ? 'VALUE' : tilt > g + 1e-9 ? 'GROWTH' : 'BLEND';
    } else style = plainStyle;
    styleHow = `${tiltWords}${named ? `; its name says ${named.toLowerCase()}, which the holdings contradict` : ''}`;
  }
  const margin = 'by the margin before a group changes';
  let held = '';
  if (small !== plainSmall) held += `; kept among ${small ? 'small and mid-size' : 'large'} companies ${margin}: its three-year size reading, ${lt.size.toFixed(1)}, is not more than ${sizeM} percentile point${sizeM === 1 ? '' : 's'} past the line at ${largeMax}`;
  if (style !== plainStyle && tilt !== null) {
    const line = style === 'VALUE' ? -band : style === 'GROWTH' ? band : tilt < 0 ? -band : band;
    held += `; kept as ${style.toLowerCase()} ${margin}: its ${lt.tilt !== null ? 'three-year' : "latest report's"} style tilt, ${tilt2(tilt)}, is not more than ${styleM.toFixed(2)} past the line at ${line.toFixed(2)}`;
  }
  return { code: `INTL_${small ? 'SMALL_MID' : 'LARGE'}_${style}`, how: `${sizeHow}; ${styleHow}${held}` };
}

/** The maturity range a bond fund's own name states, if any. */
export function bondMaturityNamed(name: string | null | undefined): 'SHORT' | 'INTERMEDIATE' | 'LONG' | null {
  const t = (plainText(name) ?? '').toLowerCase().replace(/[\u2010-\u2015]/g, '-');
  if (!t) return null;
  if (/ultra[- ]?short|short[- ](term|duration|maturity)|low[- ]duration|limited[- ](term|duration|maturity)|\b1-3\b|\b1-5\b|\b0-5\b/.test(t)) return 'SHORT';
  if (/long[- ](term|duration|maturity)|\blong (bond|treasury|government|corporate|credit)|\b10\+|\b20\+|extended duration/.test(t)) return 'LONG';
  if (/intermediate|\bcore\b|aggregate|total bond|total return|\b5-10\b|\b3-7\b|\b7-10\b/.test(t)) return 'INTERMEDIATE';
  return null;
}

/** A fund that calls itself core plus, or whose own index is a universal index (the core-plus benchmark). */
/**
 * Pure: a fund whose own name says it ranges across bond sectors: multi-sector, strategic income or bond, income or
 * credit opportunities, opportunistic, flexible, unconstrained, dynamic or active credit.
 */
export function multisectorNamed(name: string | null | undefined): boolean {
  return /multi[- ]?sector|strategic (income|bond|fixed income)|income opportunit|opportunistic|\bopportunities\b|\bflexible\b|unconstrained|(dynamic|active|opportunistic) credit|credit opportunit|macro opportunit/i.test(plainText(name) ?? '');
}

export function corePlusNamed(...texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => /core[- ]?plus|\buniversal\b/i.test(plainText(t) ?? ''));
}

export interface TaxableBondLines {
  /**
   * estimated duration in years: short-term at or under shortMax, long-term at or over longMin; a corporate fund
   * long-term at or over corporateLongMin
   */
  shortMax: number; longMin: number; corporateLongMin: number;
  /**
   * shares of bond value: government and agency, corporate, the "plus" sectors (core plus), and multisector by "plus" or
   * high-yield share
   */
  governmentMinPct: number; corporateMinPct: number; corePlusMinPct: number; multisectorMinPlusPct: number; multisectorMinHighYieldPct: number;
  corporateMaxHighYieldPct: number;
  rateDerivativeShortMax: number | null;
  /**
   * the international and global bond funds' lines: a bond fund with internationalMinPct foreign issuers or more is one
   * whatever its words; one with foreignMinPct or more (the global bond line while peers.globalBondLine is on, else the
   * same line) only when its own name or index says it invests abroad
   */
  foreignMinPct: number; internationalMinPct: number;
  durationReading: 'plain' | 'from-filing';
  multisectorFirst: boolean;
  securitizedByCurrency: boolean;
}
export function taxableBondLines(s: Settings['peers']): TaxableBondLines {
  return {
    shortMax: s.bondDurationShortMax, longMin: s.bondDurationLongMin,
    corporateLongMin: typeof s.bondCorporateDurationLongMin === 'number' && s.bondCorporateDurationLongMin > s.bondDurationLongMin ? s.bondCorporateDurationLongMin : s.bondDurationLongMin,
    governmentMinPct: s.bondGovernmentMinPct, corporateMinPct: s.bondCorporateMinPct, corePlusMinPct: s.bondCorePlusMinPct,
    multisectorMinPlusPct: s.bondMultisectorMinPlusPct, multisectorMinHighYieldPct: s.bondMultisectorMinHighYieldPct,
    corporateMaxHighYieldPct: s.bondCorporateMaxHighYieldPct ?? 35,
    rateDerivativeShortMax: s.bondDurationFromFiling === true || s.bondDurationLines === 'anchored' ? RATE_DERIVATIVE_SHORT_MAX_YEARS : null,
    foreignMinPct: s.globalBondLine === true ? s.globalBondMinForeignPct : s.foreignMinPctForInternational,
    internationalMinPct: s.foreignMinPctForInternational,
    durationReading: s.bondDurationFromFiling === true ? 'from-filing' : 'plain',
    multisectorFirst: s.bondMultisectorFirst === true,
    securitizedByCurrency: s.securitizedByCurrency === true,
  };
}

/** Words in a fund's own name that say it invests in several asset classes. */
const MULTI_ASSET_WORDS = /\b(asset allocation|allocation|balanced|multi[- ]?asset)\b/i;
const NOT_MULTI_ASSET = /\b(equity|stocks?|sector|factor|country|currency|style|industry)(?:[- ]\w+)?[- ]allocat|\ballocators?\b/i;

/**
 * Pure: the word in a fund's own name that says it invests in several asset classes, or its index when the
 * index rule reads it as an allocation index (a target-risk or balanced index), or null.
 */
export function multiAssetNamed(f: FundFacts): { word: string; where: 'name' | 'index' } | null {
  const name = plainText(f.name) ?? '';
  if (!NOT_MULTI_ASSET.test(name)) { const m = MULTI_ASSET_WORDS.exec(name); if (m) return { word: m[1]!, where: 'name' }; }
  for (const idx of [f.indexTracked, f.narrowIndex]) if (idx && !isMemberCode(idx) && peerGroupForIndexName(idx) === 'ALLOC_BALANCED') return { word: plainText(idx)!, where: 'index' };
  return null;
}

/** A vintage year in a fund's name (2000 to 2079). */
const SERIES_YEAR = /\b(20[0-7]\d)\b/;
/** Pure: a fund name with its year and the words every fund of a family carries taken out: a series' name. */
export function seriesStem(name: string): string {
  return name.toLowerCase().replace(/&/g, ' and ').replace(/\b20\d\d\b/g, ' ').replace(/[^a-z0-9+]+/g, ' ')
    .replace(/\b(fund|funds|portfolio|portfolios|etf|trust|account|the|series|class [a-z0-9]{1,3})\b/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Pure (peers.targetDateSeriesByName): the target-date series each fund's name puts it in. A series is a name,
 * its year taken out (seriesStem), that three or more vintage years share, two or more of them funds the SEC census
 * marks as target-date funds. A fund of such a name with a year is of that vintage; one with no year whose name, its
 * "retirement income", "in retirement", "income" or "retirement" taken out, is the series' name is its retirement-income
 * fund (0). Not a bond fund that matures in a stated year, not a name the target-date rule already sets apart
 * (NOT_TARGET_DATE), and not a fund its own census filing marks as no target-date fund. `series` is the name of a marked
 * fund with its year taken out, for the reason; `marked`, how many of the series' funds their census filings mark. What
 * the fund holds is the placement's test, not this one's.
 */
export function targetDateSeries(rows: ReadonlyArray<{ series_id: string; name: string | null; is_target_date: boolean | null }>): Map<string, { vintage: number; series: string; marked: number }> {
  const dated = new Map<string, { years: Set<number>; marked: number; display: string | null }>();
  for (const r of rows) {
    const name = plainText(r.name);
    if (!name || isTargetMaturityBond(name)) continue;
    const y = SERIES_YEAR.exec(name);
    const stem = y ? seriesStem(name) : '';
    if (!y || !stem) continue;
    const e = dated.get(stem) ?? { years: new Set<number>(), marked: 0, display: null };
    e.years.add(Number(y[1]));
    if (r.is_target_date === true) { e.marked += 1; e.display ??= name.replace(SERIES_YEAR, ' ').replace(/\s+/g, ' ').trim(); }
    dated.set(stem, e);
  }
  const series = new Map([...dated].filter(([, e]) => e.years.size >= 3 && e.marked >= 2));
  const out = new Map<string, { vintage: number; series: string; marked: number }>();
  if (!series.size) return out;
  for (const r of rows) {
    const name = plainText(r.name);
    if (!name || r.is_target_date === false || isTargetMaturityBond(name) || NOT_TARGET_DATE.test(name)) continue;
    const y = SERIES_YEAR.exec(name);
    if (y) { const e = series.get(seriesStem(name)); if (e) out.set(r.series_id, { vintage: Number(y[1]), series: e.display!, marked: e.marked }); continue; }
    for (const drop of [/\bretirement income\b/i, /\bin retirement\b/i, /\bincome\b/i, /\bretirement\b/i]) {
      if (!drop.test(name)) continue;
      const e = series.get(seriesStem(name.replace(drop, ' ')));
      if (e) { out.set(r.series_id, { vintage: 0, series: e.display!, marked: e.marked }); break; }
    }
  }
  return out;
}

/**
 * Pure: a share printed beside the line it is read against, never rounded onto the line (19.6 beside a line of 20 reads
 * "19.6", not "20"); a whole number where that is already true.
 */
export function besideLine(v: number, line: number): string {
  for (const d of [0, 1, 2]) { const t = v.toFixed(d); if (Number(t) !== line) return t; }
  return v.toFixed(3);
}

/**
 * Pure: the U.S. share of a fund's stocks, in percent, from its U.S. and foreign stock holdings; null when
 * neither is on file.
 */
export function usShareOfStocks(f: FundFacts): number | null {
  const us = f.usEquityPct; const fg = f.foreignEquityPct;
  if (typeof us !== 'number' || typeof fg !== 'number' || !Number.isFinite(us) || !Number.isFinite(fg) || !(us + fg > 0)) return null;
  return (100 * us) / (us + fg);
}

/**
 * Pure: the alternatives group a stock fund's own Form N-PORT option positions place it in, with the words the
 * reason adds, or null. No cover is read unless every option's terms are plain. Option income: written call options
 * covering peers.optionIncomeMinCoverPct to peers.optionIncomeMaxCoverPct of its net assets, with stocks half
 * or more of its holdings and no purchased puts. Buffer and defined outcome: written calls (the cap) with purchased puts
 * (the buffer), stocks under 10% of its holdings, every option expiring on one date, three or more exercise prices with
 * every written call's above every purchased put's (a box spread writes its calls at the price it buys its puts at), and
 * the puts covering peers.optionBufferMinPutCoverPct to optionBufferMaxPutCoverPct of its net assets. A fund
 * holding stocks with written calls and purchased puts is a hedged stock fund, a collar, which this rule leaves where it
 * is.
 */
export function optionStrategy(f: FundFacts, s: Settings['peers']): { code: 'ALT_DERIVATIVE_INCOME' | 'ALT_DEFINED_OUTCOME'; how: string } | null {
  const o = f.options;
  if (!o) return null;
  const stocks = f.mix?.equityPct ?? 0;
  const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const cover = num(o.writtenCallCoverPct);
  if (o.writtenCalls > 0 && !(o.purchasedPuts > 0) && o.unplainOptions === 0 && cover !== null && cover >= s.optionIncomeMinCoverPct && cover <= s.optionIncomeMaxCoverPct && stocks >= 50)
    return { code: 'ALT_DERIVATIVE_INCOME', how: `option income stock funds, by its holdings: its written call options cover ${cover.toFixed(0)}% of its net assets and it holds no purchased put options (its Form N-PORT report), as option income funds write calls on the stocks they hold` };
  const puts = num(o.purchasedPutCoverPct); const cap = num(o.lowestWrittenCallStrike); const floor = num(o.highestPurchasedPutStrike);
  if (o.writtenCalls > 0 && o.purchasedPuts > 0 && stocks < 10 && o.unplainOptions === 0 && o.expirations === 1 && (o.strikes ?? 0) >= 3
    && cap !== null && floor !== null && cap > floor && puts !== null && puts >= s.optionBufferMinPutCoverPct && puts <= s.optionBufferMaxPutCoverPct)
    return { code: 'ALT_DEFINED_OUTCOME', how: `buffer and defined-outcome funds, by its holdings: its written call options (the cap) and purchased put options (the buffer) all expire on one date, every written call's exercise price above every purchased put's, the puts covering ${puts.toFixed(0)}% of its net assets, with under 10% of its holdings in stocks (its Form N-PORT report): the caps and buffers over a set period of a defined-outcome fund` };
  return null;
}

/**
 * Pure: the groups whose funds the option reading may move: the stock groups, real estate, and Other (the one
 * alternatives group is read in assignPeerGroup).
 */
function optionEligible(code: string): boolean {
  return code === 'OTHER' || /^(US|INTL)_/.test(code) || code === 'GLOBAL' || code === 'EMERGING' || code === 'REAL_ESTATE' || isSectorGroup(code);
}

/**
 * The spellings of words the alternatives rule already reads that it misses: "buy-write" with a dash,
 * "collared".
 */
const ALT_WORD_FORMS = /\b(buy\W{1,3}write|collared)\b/i;
/** Those spellings written as the alternatives reader reads them ("buy write", "collar"), for the split. */
const altWordForms = (t: string): string => t.replace(/\b(buy)\W{1,3}(write)\b/gi, '$1 $2').replace(/\b(collar)ed\b/gi, '$1');
const NONTRADITIONAL_MANDATE = /\b(absolute[- ]return|long[\/ -]short)\b/i;
const NONTRADITIONAL_BOND_WORDS = /\b(bonds?|credit|fixed[- ]income|debt)\b/i;

const MULTISTRATEGY_KINDS: ReadonlySet<string> = new Set(['ALT_MACRO', 'ALT_EVENT_DRIVEN', 'ALT_RELATIVE_VALUE', 'ALT_MULTISTRATEGY', 'ALT_MARKET_NEUTRAL', 'ALT_SYSTEMATIC_TREND']);

/** Pure: the strategy a held fund's own name states, when it is one the multistrategy definition counts; else null. */
export function altStrategyKind(name: string | null | undefined): string | null {
  const g = altOfText(name).group;
  return g && MULTISTRATEGY_KINDS.has(g) ? g : null;
}

/**
 * Some reports give the index of the fund's own part of the market as the broad one and the whole U.S. market as the
 * additional one. The part says what the fund buys, so the two change places. Only for a size or style of U.S. stocks.
 */
function partBeforeWhole(f: FundFacts): FundFacts {
  const part = segmentNamed(f.broadIndex);
  if (!part || !/^US_/.test(part) || part === 'US_LARGE_BLEND' || !isWholeUsMarket(f.narrowIndex)) return f;
  return { ...f, narrowIndex: f.broadIndex, broadIndex: f.narrowIndex, indexTracked: f.indexTracked === f.narrowIndex ? f.broadIndex : f.indexTracked };
}

/**
 * The sector, size, style and countries on file are read from the stocks a fund holds itself. A fund that holds mostly
 * other funds has few of them, and they say nothing of the whole: without them its index, its name and its shares by
 * asset class and country place it.
 */
function withoutTheFewOwnStocks(f: FundFacts): FundFacts {
  if ((f.mix?.fundOfFundsPct ?? 0) < 50) return f;
  return { ...f, sectorTop: null, sectorConcentration: null, sizePercentile: null, styleScore: null, longerTerm: f.longerTerm ? { ...f.longerTerm, sizePercentile: null, styleScore: null, styleReports: null } : f.longerTerm,
    intlSizePercentile: null, intlStyleTilt: null, intlLongerTerm: null, topCountry: null, topCountryPct: null, europePct: null, asiaPacificPct: null };
}

/**
 * Pure: how many strategies the held funds' kinds give, a held multistrategy fund counting as two.
 */
export function strategiesHeld(kinds: readonly string[] | null | undefined): number {
  const k = new Set(kinds ?? []);
  return k.size + (k.has('ALT_MULTISTRATEGY') ? 1 : 0);
}

export function factsForPlacement(f: FundFacts, s: Settings['peers']): FundFacts {
  let g = s.ownStocksBeforeWholeMarket === true ? withoutTheFewOwnStocks(partBeforeWhole(f)) : f;
  const ok = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
  if (s.lookThroughComplete === true && f.fullMix && g.mix) {
    const x = f.fullMix;
    g = { ...g, mix: { ...g.mix, equityPct: x.equityPct, bondPct: x.bondPct, cashPct: x.cashPct, otherPct: x.otherPct, usPct: x.usPct ?? g.mix.usPct, foreignPct: x.foreignPct ?? g.mix.foreignPct, emergingPct: x.emergingPct ?? g.mix.emergingPct },
      usEquityPct: x.usEquityPct, foreignEquityPct: x.foreignEquityPct, foreignPctByCurrency: x.foreignPctByCurrency ?? f.foreignPctByCurrency, mmfCashPct: ok(x.mmfPct) ? x.mmfPct : 0 };
    const throughFunds = (ok(x.lookThroughPct) ? x.lookThroughPct : 0) - (ok(x.mmfPct) ? x.mmfPct : 0);
    if (g.longerTerm && throughFunds >= s.lookThroughLongerTermMaxFundsPct) g = { ...g, longerTerm: { ...g.longerTerm, equityShare: null, foreignPct: null, mixReports: null } };
  }
  f = g;
  if (s.bondDurationFromFiling === true && ok(f.durationFromFilingYears)) g = { ...g, durationYears: f.durationFromFilingYears, durationPlainYears: f.durationPlainYears !== undefined ? f.durationPlainYears : f.durationYears ?? null };
  if (s.securitizedByCurrency === true && g.mix && ok(f.foreignPctByCurrency)) g = { ...g, mix: { ...g.mix, foreignPct: f.foreignPctByCurrency, usPct: 100 - f.foreignPctByCurrency } };
  if ((s.lendingCollateralLeftOut === true || s.usByIndexFunds === true) && g.mix && f.composition) {
    const c = f.composition; const m = g.mix;
    const { shares: x, lendingPct, usIndexPct } = sharesWithRules(
      { longValue: c.longValue, equityPct: m.equityPct, bondPct: m.bondPct, cashPct: m.cashPct, otherPct: m.otherPct, fundOfFundsPct: m.fundOfFundsPct ?? 0, usPct: m.usPct, foreignPct: m.foreignPct, emergingPct: m.emergingPct, usEquityPct: g.usEquityPct ?? null, foreignEquityPct: g.foreignEquityPct ?? null, foreignBondPct: null },
      { lending: c.lending, usIndexEquityPct: c.usIndexEquityPct, usIndexEmergingPct: c.usIndexEmergingPct, usIndexTerritoryPct: c.usIndexTerritoryPct ?? null },
      { lendingCollateralLeftOut: s.lendingCollateralLeftOut === true, usByIndexFunds: s.usByIndexFunds === true });
    if (lendingPct !== null || usIndexPct !== null) {
      const or = (v: number | null, d: number) => (v === null ? d : v);
      const usAll = usIndexPct === null ? null : usIndexPct + (ok(c.usIndexTerritoryPct) ? c.usIndexTerritoryPct : 0);
      g = { ...g, mix: { ...m, equityPct: or(x.equityPct, m.equityPct), bondPct: or(x.bondPct, m.bondPct), cashPct: or(x.cashPct, m.cashPct), otherPct: or(x.otherPct, m.otherPct), fundOfFundsPct: or(x.fundOfFundsPct, m.fundOfFundsPct ?? 0),
        usPct: or(x.usPct, m.usPct), foreignPct: or(x.foreignPct, m.foreignPct), emergingPct: or(x.emergingPct, m.emergingPct) },
      usEquityPct: x.usEquityPct, foreignEquityPct: x.foreignEquityPct, compositionApplied: { lendingPct, threeYear: false, usIndexPct: usAll } };
      if (lendingPct !== null && g.longerTerm && ok(g.longerTerm.equityShare) && ok(c.equityShare3yXc))
        g = { ...g, longerTerm: { ...g.longerTerm, equityShare: c.equityShare3yXc }, compositionApplied: { lendingPct, threeYear: true, usIndexPct: usAll } };
    }
  }
  return withoutHurdle(g);
}

/** Words of funds that are near cash whatever else is known of them. */
const NEAR_CASH_NAME = /ultra[- ]?short|\bcash\b|reserves?\b|liquid|money market|floating nav|conservative income|securities lending|short obligations/i;
/**
 * Treasury bills as the index of an active fund: for a flexible bond fund or a fund with several strategies they are the
 * return it wants to beat, not what it buys. They place a fund among ultra-short bonds only when its holdings fit: hardly
 * any stocks or high-yield bonds, and a duration of 2.5 years at most.
 */
function withoutHurdle(f: FundFacts): FundFacts {
  if (f.isIndex === true || !f.mix || peerGroupForIndexName(f.narrowIndex) !== 'CASH' || NEAR_CASH_NAME.test(f.name ?? '')) return f;
  if (f.mix.equityPct < 20 && (f.highYieldPct ?? 0) < 50 && (f.durationYears ?? 0) <= 2.5) return f;
  return { ...f, narrowIndex: null, broadIndex: peerGroupForIndexName(f.broadIndex) === 'CASH' ? null : f.broadIndex };
}

export function withCompositionReason(d: PeerDecision, applied: FundFacts['compositionApplied'], decided: { lending: boolean; usIndex: boolean } = { lending: true, usIndex: true }): PeerDecision {
  if (!applied || d.rule !== 'holdings') return d;
  let add = '';
  if (decided.lending && applied.lendingPct !== null && applied.lendingPct > 0) add += `; securities-lending collateral, ${notePct(applied.lendingPct)} of its latest holdings, left out as its filing marks it${applied.threeYear ? ' (and from each holdings report of the three-year average)' : ''}`;
  if (decided.usIndex && applied.usIndexPct !== null && applied.usIndexPct > 0) add += `; ${US_INDEX_WORDS}, ${notePct(applied.usIndexPct)} of its latest holdings, counted as U.S. stocks`;
  return add ? { ...d, reason: `${d.reason}${add}` } : d;
}

/**
 * Pure: the taxable bond group from maturity range and holdings. Short and long funds keep their groups whatever they
 * hold. In between: government and mortgage-backed when nearly everything is government or agency paper; corporate when
 * most of it is corporate bonds; core plus when the fund says so, its index is a universal index, or its "plus" sectors
 * reach the line; otherwise core.
 */
export function bondGroup(f: FundFacts, s: Settings['peers'], intermediateByIndex = false): { code: string; how: string } {
  const L = taxableBondLines(s);
  const d = f.durationYears ?? null;
  const named = intermediateByIndex ? 'INTERMEDIATE' : bondMaturityNamed(f.name);
  let est = bondBucketFromDuration(d, f.avgYearsToMaturity, s);
  const fl = L.durationReading === 'from-filing' && d !== null && d === f.durationFromFilingYears && typeof f.floatingPct === 'number' && Math.round(f.floatingPct) >= 1 ? f.floatingPct : null;
  let rangeHow = d !== null ? `estimated duration ${d.toFixed(1)} years${fl !== null ? `, counting its floating-rate bonds (${fl.toFixed(0)}% of its bonds) at a quarter year, the time to their next rate reset` : ''}` : `average ${f.avgYearsToMaturity === null ? 'unknown' : f.avgYearsToMaturity.toFixed(1)} years to maturity`;
  // with the new readings on, a fund whose report holds interest-rate derivatives is short-term by its estimate only
  // where its plain estimate is RATE_DERIVATIVE_SHORT_MAX_YEARS or less; else its range by the plain estimate,
  // intermediate at the shortest.
  let derivHow = '';
  if (L.rateDerivativeShortMax !== null && d !== null && est === 'BOND_SHORT' && (f.rateDerivCount ?? 0) > 0) {
    const plainD = f.durationPlainYears !== undefined ? f.durationPlainYears : d;
    if (plainD === null || plainD > L.rateDerivativeShortMax) {
      const byPlain = bondBucketFromDuration(plainD, f.avgYearsToMaturity, s);
      est = byPlain === 'BOND_SHORT' ? 'BOND_CORE' : byPlain;
      derivHow = `, but its report holds interest-rate futures or swaps, which the estimate cannot see: short-term only at ${L.rateDerivativeShortMax} years or less on the plain estimate (${plainD === null ? 'not on file' : `${plainD.toFixed(1)} years`})`;
    }
  }
  let range: BondBucket = est;
  // the fund's own name or index states its maturity range; the estimate (which cannot see futures) overrides it only
  // when it is far outside
  let byName = true;
  if (named === 'SHORT' && est !== 'BOND_LONG') { range = 'BOND_SHORT'; rangeHow = `short-term by its own name (${rangeHow})`; }
  else if (named === 'LONG' && est !== 'BOND_SHORT') { range = 'BOND_LONG'; rangeHow = `long-term by its own name (${rangeHow})`; }
  else if (named === 'INTERMEDIATE' && (d === null || (d > L.shortMax - 1 && d < L.longMin + 3))) { range = 'BOND_CORE'; rangeHow = `intermediate by its own ${intermediateByIndex ? 'index' : 'name'} (${rangeHow})`; }
  else { byName = false; rangeHow = `${rangeHow}${derivHow}`; }
  const govt = f.govtPct ?? null; const corp = f.corpPct ?? null; const plus = f.plusSectorPct ?? null;
  const hyShare = f.highYieldPct ?? null;
  const msName = multisectorNamed(f.name) && plus !== null && plus >= L.corePlusMinPct;
  const msShares = (plus !== null && plus >= L.multisectorMinPlusPct) || (hyShare !== null && hyShare >= L.multisectorMinHighYieldPct);
  const multisector = (after: string): { code: string; how: string } | null => {
    if (msName) return { code: 'BOND_MULTISECTOR', how: `multisector by its own name, ${plus!.toFixed(0)}% of bonds in the "plus" sectors; ${rangeHow}${after}` };
    if (msShares) return { code: 'BOND_MULTISECTOR', how: `${plus !== null ? plus.toFixed(0) : 'unknown'}% of bonds in the "plus" sectors and ${hyShare !== null ? hyShare.toFixed(0) : 'unknown'}% in bank loans or high-coupon corporates (multisector at ${L.multisectorMinPlusPct}% or ${L.multisectorMinHighYieldPct}%); ${rangeHow}${after}` };
    return null;
  };
  const corporate = corp !== null && corp >= L.corporateMinPct;
  const corePlus = corePlusNamed(f.name, f.narrowIndex, f.indexTracked);
  const hyPublished = hyShare !== null && hyShare >= L.corporateMaxHighYieldPct;
  const hyWords = `${hyShare !== null ? hyShare.toFixed(0) : 'unknown'}% are bank loans or high-coupon corporates (used here as a stand-in for below-investment-grade bonds)`;
  const corpHy = corporate && !msName && hyPublished;
  const msFirst = L.multisectorFirst && !corePlus && (corporate ? msName || corpHy : msName || msShares);
  const corpWords = !corporate || !msFirst ? '' : msName ? `; ${corp!.toFixed(0)}% of its bonds are corporate bonds, but its own name says it ranges across bond sectors`
    : `; ${corp!.toFixed(0)}% of its bonds are corporate bonds, but ${hyWords}, and a corporate bond fund holds less than ${L.corporateMaxHighYieldPct}% of those`;
  if (msFirst && !byName && range !== 'BOND_CORE' && (msName || hyPublished)) {
    const whatever = ', so it is ranked with the multisector funds whatever its duration';
    const why = corporate ? `${corpWords}${whatever}` : msName ? `; its own name says it ranges across bond sectors${whatever}`
      : `; ${hyShare!.toFixed(0)}% of its bonds are bank loans or high-coupon corporates (used here as a stand-in for below-investment-grade bonds), at or over the ${L.corporateMaxHighYieldPct}% where a multi-sector fund begins${whatever}`;
    const ms = multisector(why); if (ms) return ms;
  }
  // with anchored lines, a corporate fund long by its estimate only from the corporate funds' own line
  if (range === 'BOND_LONG' && !byName && corporate && !msFirst && d !== null && d < L.corporateLongMin) { range = 'BOND_CORE'; rangeHow = `${rangeHow}, under the corporate bond funds' own long-term line of ${L.corporateLongMin} years`; }
  if (range !== 'BOND_CORE') return { code: range, how: rangeHow };
  if (govt !== null && govt >= L.governmentMinPct) return { code: 'BOND_GOVERNMENT', how: `${govt.toFixed(0)}% of bonds are government or agency issues, agency mortgage pools included; ${rangeHow}` };
  if (msFirst) { const ms = multisector(corpWords); if (ms) return ms; }
  if (corporate) return { code: 'BOND_CORPORATE', how: `${corp!.toFixed(0)}% of bonds are corporate bonds; ${rangeHow}` };
  if (corePlus) return { code: 'BOND_CORE_PLUS', how: `core plus by its own name or index; ${rangeHow}` };
  const m = multisector('');
  if (m) return m;
  if (plus !== null && plus >= L.corePlusMinPct) return { code: 'BOND_CORE_PLUS', how: `${plus.toFixed(0)}% of bonds in the "plus" sectors (below-investment-grade proxy, emerging-market issuers, bonds not in dollars); ${rangeHow}` };
  return { code: 'BOND_CORE', how: `a mix of government, corporate and securitized bonds${plus !== null ? `, ${plus.toFixed(0)}% in the "plus" sectors` : ''}; ${rangeHow}` };
}

/** The states and territories by their full names (the postal code is what a group code carries). */
const US_STATES: ReadonlyArray<readonly [string, string]> = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'],
  ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'],
  ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'],
  ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'],
  ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'],
  ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'], ['PR', 'Puerto Rico'],
];
/**
 * The longest names first, so "West Virginia" is read before "Virginia"; each name as whole words ("Kansas" is not in
 * "Arkansas").
 */
const STATE_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [...US_STATES]
  .sort((a, b) => b[1].length - a[1].length)
  .map(([code, name]) => [code, new RegExp(`\\b${name.replace(/ /g, '\\s+')}${code === 'HI' ? '(?:an)?' : ''}\\b`, 'gi')] as const);
/**
 * Fund families and firms whose names hold a state's name: Delaware Funds (a leading "Delaware"), Columbia Threadneedle,
 * Washington Mutual, and the like.
 */
const STATE_WORD_FAMILIES = /^\s*(?:macquarie\s+)?delaware\b|\bcolumbia\b(?<!district of columbia)|\bwashington (?:mutual|trust)\b|\bgeorge washington\b|\bnew york life\b|\bohio national\b|\bminnesota life\b|\bkansas city\b/gi;

/**
 * Pure: the one state or territory a municipal fund's own name, else its index, names, as a postal code; null for none
 * or for more than one. Read from the full names; in the fund's own name (the first text) also, as whole words, the
 * postal codes of the seven states with groups of their own (CA, NY, MA, NJ, PA, MN, OH, in capitals) and the short
 * forms "N.Y.", "Calif.", "Mass.", "Penn." and "Minn.". Family names that hold a state's name do not count. A
 * single-state fund names its state: its purpose is the state's tax exemption for residents.
 */
export function muniStateNamed(...texts: Array<string | null | undefined>): string | null {
  for (const [i, raw] of texts.entries()) {
    let t = plainText(raw);
    if (!t || isMemberCode(raw)) continue;
    t = t.replace(STATE_WORD_FAMILIES, ' ');
    const found = new Set<string>();
    for (const [code, re] of STATE_PATTERNS) { re.lastIndex = 0; if (re.test(t)) { found.add(code); re.lastIndex = 0; t = t.replace(re, ' '); } }
    if (i === 0) {
      for (const m of t.matchAll(/\b(CA|NY|MA|NJ|PA|MN|OH)\b/g)) found.add(m[1]!);
      if (/\bN\.Y\.(?=[\s,-]|$)/.test(t)) found.add('NY');
      if (/\bcalif\b/i.test(t)) found.add('CA');
      if (/\bmass\.(?=[\s,-]|$)/i.test(t)) found.add('MA');
      if (/\bpenn\.(?=[\s,-]|$)/i.test(t)) found.add('PA');
      if (/\bminn\.(?=[\s,-]|$)/i.test(t)) found.add('MN');
    }
    if (found.size === 1) return [...found][0]!;
    if (found.size > 1) return null;
  }
  return null;
}

const stateNameOf = (code: string): string => US_STATES.find((s) => s[0] === code)?.[1] ?? code;
export const MUNI_STATES_WITH_GROUPS: Readonly<Record<string, 'by maturity' | 'whole'>> = {
  CA: 'by maturity',   // "California long" and "California intermediate"
  NY: 'by maturity',   // "New York long" and "New York intermediate"
  MA: 'whole',         // "Massachusetts": long, intermediate and short duration
  MN: 'whole',         // "Minnesota": long, intermediate and short duration
  NJ: 'whole',         // "New Jersey": long, intermediate and short duration
  OH: 'whole',         // "Ohio": long, intermediate and short duration
  PA: 'whole',         // "Pennsylvania": long, intermediate and short duration
};
const STATES_BY_MATURITY = Object.keys(MUNI_STATES_WITH_GROUPS).filter((c) => MUNI_STATES_WITH_GROUPS[c] === 'by maturity');
const STATES_WHOLE = Object.keys(MUNI_STATES_WITH_GROUPS).filter((c) => MUNI_STATES_WITH_GROUPS[c] === 'whole');
const RANGE_WORDS = { SHORT: 'short-term', INTERMEDIATE: 'intermediate', LONG: 'long-term' } as const;

/**
 * Pure: the maturity range a municipal fund's name or index states: short, limited, ultra-short, low duration, "1-5
 * year" and the like; long; or intermediate only by that word or a stated span ("5-10 year"). "Core", "aggregate",
 * "total bond" and "total return" state no maturity for a municipal fund ("Total Return Index" is how an index is
 * measured), so they do not count here as they do for taxable bonds.
 */
function muniRangeNamed(text: string | null | undefined): 'SHORT' | 'INTERMEDIATE' | 'LONG' | null {
  const r = bondMaturityNamed(text);
  if (r === 'INTERMEDIATE' && !/intermediate|\b5-10\b|\b3-7\b|\b7-10\b/i.test(plainText(text) ?? '')) return null;
  return r;
}

/**
 * Pure: a municipal fund's range by the average years to stated final maturity of its bonds, with a margin before it
 * leaves the range of its current group. Both lines are moved `margin` years away from the current range, so a fund
 * changes range only when its average is more than `margin` past a line. With no current range (a fund placed for the
 * first time, or in a state group of every maturity) or a margin of 0, the lines as they are: under shortMax short-term,
 * over longMin long-term, intermediate between (5 and 12 are both intermediate).
 */
export function muniRangeWithMargin(years: number, shortMax: number, longMin: number, current: 'SHORT' | 'INTERMEDIATE' | 'LONG' | null, margin: number): 'SHORT' | 'INTERMEDIATE' | 'LONG' {
  const m = current && margin > 0 ? margin : 0;
  if (!m) return years < shortMax ? 'SHORT' : years > longMin ? 'LONG' : 'INTERMEDIATE';
  // leaving short-term: more than m past the short line; entering it from any other range: more than m below it
  const isShort = current === 'SHORT' ? years <= shortMax + m : years < shortMax - m;
  if (isShort) return 'SHORT';
  const isLong = current === 'LONG' ? years >= longMin - m : years > longMin + m;
  return isLong ? 'LONG' : 'INTERMEDIATE';
}

/**
 * Pure: a municipal fund's maturity range. The range its own name states, else its index (short, limited, intermediate,
 * long, "1-5 year"), decides; a range named long gives way only when its bonds average under the short line. A fund
 * named short is never moved by its bonds: short and ultra-short municipal funds hold variable-rate notes whose stated
 * final maturity runs 20 years and more while their rate resets every day or week, and the filings carry only the final
 * date. With no range named, the average years to stated final maturity of its bonds decide (under muniShortMaxYears
 * short-term, over muniLongMinYears long-term); with neither, intermediate, as for taxable bonds.
 */
export function muniMaturity(f: FundFacts, s: Settings['peers']): { range: 'SHORT' | 'INTERMEDIATE' | 'LONG'; how: string } {
  // a fund that calls itself "conservative income" holds notes whose rate is reset each week, whatever their stated
  // maturity; a "short-intermediate" fund stays on the short side of the intermediate range
  const named = /\bconservative income\b|\bshort[- ]intermediate\b/i.test(plainText(f.name) ?? '') ? 'SHORT' : muniRangeNamed(f.name) ?? muniRangeNamed(f.indexTracked) ?? muniRangeNamed(f.narrowIndex);
  const y = f.avgYearsToMaturity;
  const known = y !== null && y !== undefined && Number.isFinite(y);
  const current = isMunicipalGroup(f.currentGroup) ? municipalMaturityOfGroup(f.currentGroup) : null;
  const margin = s.muniMaturityMarginYears ?? 0;
  const est = !known ? null : muniRangeWithMargin(y!, s.muniShortMaxYears, s.muniLongMinYears, current, margin);
  const plain = !known ? null : muniRangeWithMargin(y!, s.muniShortMaxYears, s.muniLongMinYears, null, 0);
  const shortLine = `short-term line of ${s.muniShortMaxYears} years`; const longLine = `long-term line of ${s.muniLongMinYears} years`;
  const heldAt = est === 'SHORT' || plain === 'SHORT' ? shortLine : longLine;
  const kept = est === null || est === plain ? ''
    : est === current ? `; kept in the ${RANGE_WORDS[est]} range: its bonds are not more than ${margin} years past the ${heldAt}`
    : `; moved from the ${RANGE_WORDS[current!]} range to the ${RANGE_WORDS[est]} range: its bonds are ${plain === 'SHORT' ? `under the ${longLine} and not more than ${margin} years under the ${shortLine}` : `over the ${shortLine} and not more than ${margin} years over the ${longLine}`}`;
  const measured = known ? `average ${y!.toFixed(1)} years to stated final maturity (short-term under ${s.muniShortMaxYears}, long-term over ${s.muniLongMinYears})` : 'average years to maturity not known';
  if (named === 'SHORT') return { range: 'SHORT', how: `short-term by its own name or index (${measured}${est === 'LONG' ? '; a short fund\'s variable-rate notes carry long stated maturities, so they do not move it' : ''})` };
  if (named === 'LONG' && est !== 'SHORT') return { range: 'LONG', how: `long-term by its own name or index (${measured})` };
  if (named === 'INTERMEDIATE') return { range: 'INTERMEDIATE', how: `intermediate by its own name or index (${measured})` };
  if (est) return { range: est, how: `${named ? `its name or index says ${RANGE_WORDS[named]}, but its bonds read ${RANGE_WORDS[est]}: ` : ''}${measured}${kept}` };
  return { range: 'INTERMEDIATE', how: `taken as intermediate: no range in its name or index, ${measured}` };
}

/**
 * Pure: the municipal group of a fund the ladder reads as municipal bonds. A fund whose own name says high yield, or
 * high income, goes to the high-yield group whatever its state or maturity, with the group it would otherwise have as
 * its `fallback`. Otherwise: a fund that names no single state is national, by maturity. One that names California or
 * New York goes to that state's long-term or intermediate group, and a short-term one to the single-state short-term
 * group; Massachusetts, Minnesota, New Jersey, Ohio and Pennsylvania have one group each; any other state goes to the
 * single-state group of its maturity, which is also where a state group's fund goes when that group is too small.
 * `range` is the fund's maturity range, for the merging (finalPlacements).
 */
export function municipalGroup(f: FundFacts, s: Settings['peers']): { code: string; how: string; fallback?: string; range: 'SHORT' | 'INTERMEDIATE' | 'LONG' } {
  const own = municipalGroupByStateAndMaturity(f, s);
  const hy = MUNI_HIGH_YIELD_NAME.exec(plainText(f.name) ?? '');
  if (!hy) return own;
  return { code: 'BOND_MUNI_HIGH_YIELD', how: `high ${hy[1]!.toLowerCase()} by its own name, whatever its state or maturity`, fallback: own.code, range: own.range };
}

const MUNI_HIGH_YIELD_NAME = /\bhigh[- ]?(yield|income)/i;

function municipalGroupByStateAndMaturity(f: FundFacts, s: Settings['peers']): { code: string; how: string; fallback?: string; range: 'SHORT' | 'INTERMEDIATE' | 'LONG' } {
  const st = muniStateNamed(f.name, f.indexTracked, f.narrowIndex);
  const mat = muniMaturity(f, s);
  const words = RANGE_WORDS[mat.range];
  const range = mat.range;
  if (!st) return { code: `BOND_MUNI_NATIONAL_${range}`, how: `national (no single state in its name or index), ${words}: ${mat.how}`, range };
  const single = `BOND_MUNI_STATE_${range}`;
  const named = `${stateNameOf(st)} by its own name or index`;
  if (STATES_BY_MATURITY.includes(st) && range !== 'SHORT') return { code: `BOND_MUNI_${st}_${range}`, how: `${named}, ${words}: ${mat.how}`, fallback: single, range };
  if (STATES_WHOLE.includes(st)) return { code: `BOND_MUNI_${st}`, how: `${named} (one group for every maturity), ${words}: ${mat.how}`, fallback: single, range };
  return { code: single, how: `single state (${named}), ${words}: ${mat.how}`, range };
}

/** The municipal groups of a state that has groups of its own. */
const NAMED_STATE_GROUP = new RegExp(`^BOND_MUNI_(?:${Object.keys(MUNI_STATES_WITH_GROUPS).join('|')})(?:_|$)`);

export function finalPlacements(rows: ReadonlyArray<{ id: string; code: string; fallback?: string; range?: 'SHORT' | 'INTERMEDIATE' | 'LONG'; counted: boolean }>, minFunds: number): { final: Map<string, string>; merged: Record<string, string>; flagged: string[] } {
  const cur = new Map(rows.map((r) => [r.id, r.code]));
  const counts = (): Map<string, number> => {
    const n = new Map<string, number>();
    for (const r of rows) { const c = cur.get(r.id)!; if (isMunicipalGroup(c) || isNewSectorGroup(c) || isNewAltGroup(c) || c === 'PREFERRED' || c === 'ALLOC_TACTICAL') n.set(c, (n.get(c) ?? 0) + (r.counted ? 1 : 0)); }
    return n;
  };
  const moved = new Map<string, Set<string>>();
  const step = (thin: (code: string) => boolean, to: (r: (typeof rows)[number], code: string) => string) => {
    const n = counts();
    for (const r of rows) {
      const c = cur.get(r.id)!;
      if (!thin(c) || (n.get(c) ?? 0) >= minFunds) continue;
      const dest = to(r, c);
      cur.set(r.id, dest);
      moved.set(c, (moved.get(c) ?? new Set<string>()).add(dest));
    }
  };
  // 0. a high-yield group under the minimum sends each of its funds to its own group by state and maturity
  step((c) => c === 'BOND_MUNI_HIGH_YIELD', (r) => r.fallback ?? (r.range ? `BOND_MUNI_NATIONAL_${r.range}` : 'BOND_MUNI_NATIONAL_INTERMEDIATE'));
  // a fund that came from the high-yield group carries that group's fallback (its own state group), so its range decides
  // here
  step((c) => NAMED_STATE_GROUP.test(c), (r, c) => (r.range ? `BOND_MUNI_STATE_${r.range}` : r.fallback && r.fallback !== c ? r.fallback : parentGroup(c) ?? c));
  step((c) => /^BOND_MUNI_STATE_/.test(c), (_r, c) => c.replace('_STATE_', '_NATIONAL_'));
  step((c) => c === 'BOND_MUNI_NATIONAL_SHORT' || c === 'BOND_MUNI_NATIONAL_LONG', () => 'BOND_MUNI_NATIONAL_INTERMEDIATE');
  step((c) => isNewSectorGroup(c), () => 'SECTOR');
  step((c) => isTradingGroup(c) && c !== 'ALT_LEVERAGED_OTHER', () => 'ALT_LEVERAGED_OTHER');
  step((c) => c === 'ALT_LEVERAGED_OTHER', () => 'ALTERNATIVES');
  step((c) => c === 'ALT_MULTI_ASSET_OVERLAY', () => 'ALT_MACRO');
  step((c) => c === 'ALLOC_TACTICAL', () => 'ALLOC_BALANCED');
  step((c) => isNewAltGroup(c) && !isTradingGroup(c), () => 'ALTERNATIVES');
  step((c) => c === 'PREFERRED', () => 'BOND_CORPORATE');
  const all: Record<string, number> = {};
  for (const r of rows) { const c = cur.get(r.id)!; if (r.counted) all[c] = (all[c] ?? 0) + 1; else if (isMunicipalGroup(c)) all[c] ??= 0; }
  const { merged, flagged } = consolidateGroups(all, minFunds, parentGroup, laterTargetDateGroup);
  const follow = (code: string): string => { let x = code; const seen = new Set<string>(); while (merged[x] && !seen.has(x)) { seen.add(x); x = merged[x]!; } return x; };
  const final = new Map(rows.map((r) => [r.id, follow(cur.get(r.id)!)]));
  const movedRecord = Object.fromEntries([...moved].map(([c, d]) => [c, [...d].sort().join(', ')]));
  return { final, merged: { ...movedRecord, ...merged }, flagged };
}

/** Pure: the rules ladder. Each fund takes the first rule that applies. */
function readByCompletedShares(d: PeerDecision): boolean {
  return d.code.startsWith('ALLOC_') || d.code === 'GLOBAL' || d.code === 'EMERGING' || d.code.startsWith('TDF_') || (d.code === 'ALTERNATIVES' && d.altSource?.via === 'alt-funds');
}
const placedByShares = (code: string): boolean => code.startsWith('ALLOC_') || code === 'GLOBAL' || code === 'EMERGING';

export function assignPeerGroup(facts: FundFacts, s: Settings['peers']): PeerDecision {
  const d = assignPeerGroupFixed(facts, s);
  if (s.calibratedPlacement !== true) return d;
  const w = learnedWordGroup(facts.name, d.code, (code) => PEER_GROUPS.find((g) => g.code === code)?.assetClass ?? null);
  if (!w) return d;
  if ((isNewAltGroup(w.group) && s.alternativesSplit !== true) || isMunicipalGroup(w.group) || isMunicipalGroup(d.code) || (isAltGroup(d.code) && !isAltGroup(w.group))) return d;
  if (d.code === 'PREFERRED' || (w.group === 'PREFERRED' && s.preferredStockGroup !== true)) return d;
  if (d.code === 'ALT_MULTI_ASSET_OVERLAY' || (w.group === 'ALT_MULTI_ASSET_OVERLAY' && s.multiAssetOverlayGroup !== true)) return d;
  if (d.code === 'ALLOC_TACTICAL' || (w.group === 'ALLOC_TACTICAL' && s.tacticalAllocationGroup !== true)) return d;
  const name = PEER_GROUPS.find((g) => g.code === w.group)?.name ?? w.group;
  return { code: w.group, rule: 'name', reason: `"${w.word}" in its name: funds with that word are ranked with ${name} (the placement formula); the rules read ${d.code}` };
}

function assignPeerGroupFixed(facts: FundFacts, s: Settings['peers']): PeerDecision {
  const d = assignPeerGroupByRules(facts, s);
  if (s.lendingCollateralLeftOut !== true && s.usByIndexFunds !== true) return d;
  const differs = (o: PeerDecision) => o.code !== d.code || o.reason !== d.reason;
  const decided = {
    lending: s.lendingCollateralLeftOut === true && differs(assignPeerGroupByRules(facts, { ...s, lendingCollateralLeftOut: false })),
    usIndex: s.usByIndexFunds === true && differs(assignPeerGroupByRules(facts, { ...s, usByIndexFunds: false })),
  };
  return withCompositionReason(d, factsForPlacement(facts, s).compositionApplied, decided);
}

function assignPeerGroupByRules(facts: FundFacts, s: Settings['peers']): PeerDecision {
  let f = factsForPlacement(facts, s);
  let placed = placeByRules(f, s);
  const fm = facts.fullMix;
  const keep = !!fm && readByCompletedShares(placed) && fm.settled !== false && (!placedByShares(placed.code) || fm.equityPct + fm.bondPct + fm.cashPct >= s.lookThroughMinReadPct);
  let completedInUse = s.lookThroughComplete === true && !!fm;
  if (s.lookThroughComplete === true && fm && !keep) {
    const own = { ...s, lookThroughComplete: false };
    const f0 = factsForPlacement(facts, own);
    const placed0 = placeByRules(f0, own);
    // its own shares give no group where nearly all of it is one other fund; the group read through that fund stays
    const readThrough = placed0.code === 'OTHER' && placed.code !== 'OTHER' && fm.settled !== false && fm.equityPct + fm.bondPct + fm.cashPct >= s.lookThroughMinReadPct;
    if (placed0.code !== placed.code && !readThrough) { f = f0; placed = placed0; completedInUse = false; }
  }
  if (s.fundOfFundsAllocation === true && !(completedInUse && fm?.settled === false)
    && !(s.alternativesSplit && s.optionFundsByHoldings === true && optionStrategy(f, s))
    && !(s.optionOverlaysByHoldings === true && optionOverlay(f, s, placed))) {
    const a = fundOfFundsAllocation(f, s, placed);
    if (a) placed = a;
  }
  if (s.optionOverlaysByHoldings === true) { const o = optionOverlay(f, s, placed); if (o) placed = o; }
  if (s.indexIncomeWordsToOptionIncome === true && !(s.alternativesSplit && s.optionFundsByHoldings === true && optionStrategy(f, s))) {
    const w = indexIncomeWords(f, s, placed);
    if (w) placed = w;
  }
  if (s.allocationNameWords === true && !(s.alternativesSplit && s.optionFundsByHoldings === true && optionStrategy(f, s))
    && !(s.optionOverlaysByHoldings === true && optionOverlay(f, s, placed))) { const w = allocationNameWords(f, s, placed, !(completedInUse && fm?.settled === false)); if (w) placed = w; }
  if (s.optionIncomeNameWords === true && s.alternativesSplit) { const w = optionIncomeNameWords(f, placed); if (w) placed = w; }
  if (s.mergerNameWords === true && s.alternativesSplit && /\bmergers?\b/i.test(plainText(f.name) ?? '') && !f.isMoneyMarket && !f.isTargetDate
    && /^(US_|INTL_|GLOBAL$|EMERGING|SECTOR|ALLOC_|BOND_(?!MUNI)|CASH|OTHER)/.test(placed.code)) placed = { code: 'ALT_EVENT_DRIVEN', rule: 'name', reason: '"Merger" in its own name: a merger arbitrage fund, ranked with the event-driven funds' };
  if (s.digitalAssetGroup === true && s.alternativesSplit) { const w = digitalAssetFund(f, placed); if (w) placed = w; }
  if (s.preferredStockGroup === true) { const w = preferredStockFund(f, placed); if (w) placed = w; }
  if (s.strategyTextAllocation === true && !(completedInUse && fm?.settled === false) && !(s.alternativesSplit && s.optionFundsByHoldings === true && optionStrategy(f, s))) { const w = strategyTextAllocation(f, s, placed); if (w) placed = w; }
  if (s.derivExposurePlacement === true && s.alternativesSplit && !(s.optionFundsByHoldings === true && optionStrategy(f, s))
    && !(s.optionOverlaysByHoldings === true && optionOverlay(f, s, placed))) { const w = derivExposurePlacement(f, s, placed); if (w) placed = w; }
  if (s.multiAssetOverlayGroup === true && s.alternativesSplit) { const w = multiAssetOverlayFund(f, placed); if (w) placed = w; }
  if (s.tacticalAllocationGroup === true && !(s.alternativesSplit && s.optionFundsByHoldings === true && optionStrategy(f, s))
    && !(s.alternativesSplit && s.optionOverlaysByHoldings === true && optionOverlay(f, s, placed))) { const w = tacticalAllocationFund(f, placed); if (w) placed = w; }
  if (s.derivStockFundToAlternatives === true && s.alternativesSplit && !(s.optionFundsByHoldings === true && optionStrategy(f, s))
    && !(s.optionOverlaysByHoldings === true && optionOverlay(f, s, placed))) { const w = stocksThroughDerivatives(f, s, placed) ?? optionsAgainstBills(f, placed); if (w) placed = w; }
  const { sectorSource, altSource: ladderAltSource, ...ladder } = placed;
  let d: PeerDecision = ladder; let altSource = ladderAltSource;
  if (s.leveragedToAlternatives === true && !isAltGroup(d.code) && !isSectorGroup(d.code) && d.code !== 'MONEY_MARKET' && !d.code.startsWith('TDF_')) {
    const mark = leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong;
    if (mark) { d = { code: 'ALTERNATIVES', rule: 'name', reason: `"${mark}" in the fund's name or index reads as a leveraged or inverse fund, which goes with the alternative funds` }; altSource = { via: 'name', text: f.name }; }
  }
  if (s.alternativesSplit) {
    const byOptions = s.optionFundsByHoldings === true ? optionStrategy(f, s) : null;
    if (d.code === 'ALTERNATIVES') {
      const g = altGroup(f, s, altSource ?? { via: 'name', text: f.name });
      if (g.code === 'ALTERNATIVES' && byOptions) return { code: byOptions.code, rule: d.rule, reason: `${d.reason}; ${byOptions.how}` };
      return { code: g.code, rule: d.rule, reason: `${d.reason}; ${g.how}` };
    }
    if (d.code === 'SECTOR' && leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) {
      const g = altGroup(f, s, { via: 'sector' });
      return { code: g.code, rule: d.rule, reason: `${d.reason}; ${g.how}` };
    }
    if (byOptions && optionEligible(d.code)) return { code: byOptions.code, rule: d.rule, reason: `${d.reason}; ${byOptions.how}` };
  }
  if (d.code === 'SECTOR') {
    const g = sectorGroup(f, s, sectorSource ?? { via: 'holdings' });
    const w = s.metalsEnergyGroups === true && /^SECTOR(_NATURAL_RESOURCES|_ENERGY)?$/.test(g.code) && !leveragedOrInverseNamed(f.name, f.indexTracked, f.narrowIndex) ? metalsEnergySector(f, { code: g.code, rule: d.rule, reason: g.how }) : null;
    if (w) return { code: w.code, rule: d.rule, reason: `${d.reason}; ${w.reason}` };
    return { code: g.code, rule: d.rule, reason: `${d.reason}; ${g.how}` };
  }
  if (d.code !== 'BOND_MUNI') return d;
  const g = municipalGroup(f, s);
  return { code: g.code, rule: d.rule, reason: `${d.reason}; municipal bonds, ${g.how}`, ...(g.fallback ? { fallback: g.fallback } : {}), range: g.range };
}

const STOCK_GROUP_BY_HOLDINGS = /^(US_|INTL_)|^(GLOBAL|EMERGING)$/;

const YIELDING_STRATEGY_WORDS = /^(multi[- ]?strategy|trend (fund|etf|strategy)|innovator|trueshares|allianzim|ft vest|volatility|leveraged)$/i;
/** "Hedged Equity" after a region word: a stock fund that hedges its currency ("Japan Hedged Equity"). */
const REGION_HEDGED_EQUITY = /\b(japan|europe|european|eurozone|india|germany|german|uk|united kingdom|china|korea|brazil|emerging markets?|asia|international|developed|world|global)\b[^|]{0,30}\bhedged equity\b/i;

/**
 * Pure: for a fund the alternatives step reads by `alt`, the placement by the rest of the ladder with that word set
 * aside in the text it stood in, when the word is one of YIELDING_STRATEGY_WORDS (or "Hedged Equity" after a region word
 * in that text) and its holdings read as a stock fund with no strategy of derivatives: strategyWordsMinStockPct or more
 * in stocks; in its latest report no derivative on stocks and no short derivative with a value above zero, no option
 * position in the option reading, and no other derivative; no strong leveraged or inverse mark; no alternative fund
 * held; and only where the rest of the ladder places it with the stock, sector or real estate funds. Short sales are not
 * read. The reason quotes the fund's texts whole. Otherwise null.
 */
function strategyWordYields(f: FundFacts, s: Settings['peers'], alt: string): PeerDecision | null {
  const m = f.mix;
  const key = alternativeNamed(f.name) ? 'name' : alternativeNamed(null, f.indexTracked) ? 'indexTracked' : !f.isIndex && alternativeNamed(null, f.narrowIndex) ? 'narrowIndex' : null;
  if (!key) return null;
  // "hedge fund" in an index names whose stocks it holds ("Hedge Fund VIP Index"); in a fund's own name it is a strategy
  const heldByHedgeFunds = key !== 'name' && /^hedge funds?$/i.test(alt);
  const original = f[key]!; const text = plainText(original) ?? original;
  const region = /^hedged equity$/i.test(alt) && REGION_HEDGED_EQUITY.test(text);
  if (!(YIELDING_STRATEGY_WORDS.test(alt) || region || heldByHedgeFunds) || !m || m.equityPct < s.strategyWordsMinStockPct) return null;
  if (typeof f.equityDerivCount !== 'number' || f.equityDerivCount !== 0 || typeof f.shortDerivCount !== 'number' || f.shortDerivCount !== 0) return null;
  if (!region && (typeof f.derivCount !== 'number' || f.derivCount !== 0)) return null;
  const o = f.options;
  if (o && o.writtenCalls + o.purchasedPuts + o.writtenPuts + o.purchasedCalls > 0) return null;
  if ((f.fullMix?.altFundsPct ?? 0) > 0) return null;
  if (leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) return null;
  const masked = text.replace(NOT_ALTERNATIVE_ALL, (x) => '\u0000'.repeat(x.length));
  const word = new RegExp(`\\b${alt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`, 'gi');
  let aside = ''; let at = 0;
  for (const x of masked.matchAll(word)) { aside += text.slice(at, x.index) + ' '; at = x.index! + x[0].length; }
  if (!at) return null;
  aside = (aside + text.slice(at)).replace(/\s{2,}/g, ' ').trim();
  const g = placeByRules({ ...f, ...(heldByHedgeFunds && f.narrowIndex === original ? { narrowIndex: aside } : {}), [key]: aside }, s);
  if (!(STOCK_GROUP_BY_HOLDINGS.test(g.code) || g.code === 'SECTOR' || isSectorGroup(g.code) || g.code === 'REAL_ESTATE')) return null;
  const whole = (r: string) => r.split(`"${aside}"`).join(`"${original}"`);
  return { ...g, reason: `${whole(g.reason)}; "${alt}" in the fund's name or index set aside: a word that names a strategy, but its holdings read as a stock fund with no strategy of derivatives: ${m.equityPct.toFixed(0)}% stocks, and in its latest report no derivative on stocks or short derivative of a value above zero and no option on file (short sales are not read)`,
    ...(g.sectorSource?.text === aside ? { sectorSource: { ...g.sectorSource, text: original } } : {}) };
}

const INDEX_INCOME_WORDS = /\b(target|risk\W{1,3}managed|high|premium|enhanced|options?)\W{1,3}income\b/i;

/**
 * Pure: for an index fund its tracked index places with the U.S., international, global or emerging-market stock funds,
 * the option income funds (the one alternatives group without the split) when its own name or its tracked index says
 * INDEX_INCOME_WORDS in a text that itself reads as a stock index; never an active fund placed by the index its report
 * compares it with, nor a fund with a strong leveraged or inverse mark, which the leveraged rule sends to the trading
 * groups. Otherwise null.
 */
export function indexIncomeWords(f: FundFacts, s: Settings['peers'], placed: PeerDecision): PeerDecision | null {
  if (placed.rule !== 'index' || !f.isIndex || !STOCK_GROUP_BY_HOLDINGS.test(placed.code)) return null;
  if (leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) return null;
  let w: RegExpExecArray | null = null;
  for (const x of [f.name, f.indexTracked]) {
    const text = plainText(x) ?? '';
    const hit: RegExpExecArray | null = !w && text ? INDEX_INCOME_WORDS.exec(text) : null;
    const g = hit ? peerGroupForIndexName(text) : null;
    // (the index reader's 'INTL' is an international stock index whose size and style the international rule reads)
    if (hit && g && (g === 'INTL' || STOCK_GROUP_BY_HOLDINGS.test(g))) w = hit;
  }
  if (!w) return null;
  return { code: s.alternativesSplit ? 'ALT_DERIVATIVE_INCOME' : 'ALTERNATIVES', rule: placed.rule, reason: `${placed.reason}; "${w[0]}" in its name or index, beside the stock index it is built on, names an option income strategy: not a stock fund of that index` };
}

/**
 * Pure: for a fund the holdings rules place with the stock, bond or cash funds, the alternatives group its own Form
 * N-PORT option positions place it in, or null; only where every option's terms are plain. (1) A collar: half or more of
 * its holdings in stocks, written calls covering the option income lines (optionIncomeMinCoverPct to
 * optionIncomeMaxCoverPct of its net assets) and purchased puts covering the buffer lines
 * (optionBufferMinPutCoverPct to optionBufferMaxPutCoverPct): the equity hedged funds, which optionStrategy leaves where they are.
 * (2) Calls written on stocks it does not hold: under 10% of its holdings in stocks, written calls covering the option
 * income lines, no put option written or purchased, and a long leg beside the calls: an equity derivative of a value
 * above zero, a purchased call or a future or swap: the option income funds. With the alternatives split, the group; without
 * it, the one alternatives group. A cover is read from the latest report with no margin: a fund kept out by its cover
 * alone (a cover of 832%) moves when a report files one inside the lines. Not read: a fund placed by an index, a sector
 * or real estate fund, a cash fund the ladder already sends to the alternative funds. Not built: equity futures and
 * swaps beside bonds ("StocksPLUS"), whose size no reading gives.
 */
export function optionOverlay(f: FundFacts, s: Settings['peers'], placed: PeerDecision): PeerDecision | null {
  const o = f.options; const m = f.mix;
  if (!o || !m || o.unplainOptions !== 0 || placed.rule !== 'holdings') return null;
  const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const calls = num(o.writtenCallCoverPct); const puts = num(o.purchasedPutCoverPct);
  if (calls === null || calls < s.optionIncomeMinCoverPct || calls > s.optionIncomeMaxCoverPct || !(o.writtenCalls > 0)) return null;
  const ranked = s.alternativesSplit ? '' : ', ranked with the alternative funds';
  if (STOCK_GROUP_BY_HOLDINGS.test(placed.code) && m.equityPct >= 50 && o.purchasedPuts > 0 && puts !== null && puts >= s.optionBufferMinPutCoverPct && puts <= s.optionBufferMaxPutCoverPct)
    return { code: s.alternativesSplit ? 'ALT_EQUITY_HEDGED' : 'ALTERNATIVES', rule: 'holdings', reason: `${placed.reason}; its written call options cover ${calls.toFixed(0)}% of its net assets and its purchased put options ${puts.toFixed(0)}% (its Form N-PORT report), with ${m.equityPct.toFixed(0)}% of its holdings in stocks: a collar on the stocks it holds, ranked with the ${s.alternativesSplit ? 'equity hedged' : 'alternative'} funds` };
  const ed = typeof f.equityDerivCount === 'number' ? f.equityDerivCount : 0;
  if (/^(BOND_|CASH$)/.test(placed.code) && !placed.code.startsWith('BOND_MUNI') && m.equityPct < 10 && o.writtenPuts === 0 && !(o.purchasedPuts > 0) && ed > 0)
    return { code: s.alternativesSplit ? 'ALT_DERIVATIVE_INCOME' : 'ALTERNATIVES', rule: 'holdings', reason: `${placed.reason}; its written equity call options cover ${calls.toFixed(0)}% of its net assets, beside purchased calls or other equity derivatives and with no put options, with ${besideLine(m.equityPct, 10)}% of its holdings in stocks (its Form N-PORT report): calls written on stocks it does not hold, its bonds and cash their collateral, as option income funds write calls${ranked}` };
  return null;
}

const ALLOCATION_RISK_WORDS = /\b(aggressive|moderate|conservative)\b/i;
/** A word in a fund's own name that names stocks, so its allocation words read as an allocation among stocks. */
const STOCK_WORDS = /\b(equity|equities|stocks?)\b/i;

export function fundOfFundsAllocation(f: FundFacts, s: Settings['peers'], placed: PeerDecision): PeerDecision | null {
  const m = f.mix;
  if (!m || placed.rule !== 'holdings' || !STOCK_GROUP_BY_HOLDINGS.test(placed.code)) return null;
  const funds = m.fundOfFundsPct ?? 0;
  if (funds < s.fundOfFundsAllocationMinFundsPct || m.equityPct < 10 || m.equityPct + m.bondPct + m.cashPct < s.fundOfFundsAllocationMinReadPct) return null;
  const name = plainText(f.name) ?? '';
  const stockWords = s.fundOfFundsAllocationByName !== true || STOCK_WORDS.test(name) || NOT_MULTI_ASSET.test(name);
  const named = !stockWords ? multiAssetNamed(f) : null;
  const risk = !stockWords ? ALLOCATION_RISK_WORDS.exec(name) : null;
  const held = `${funds.toFixed(0)}% of its holdings are other funds`;
  const why = m.bondPct >= s.fundOfFundsAllocationMinBondPct
    ? `${held}, and ${m.bondPct.toFixed(0)}% of what it holds, directly or through the funds it holds, is bonds: a fund of funds that holds bonds beside its stocks, which is an allocation fund`
    : named?.where === 'name' ? `${held}, and its own name says "${named.word}": a fund of funds that calls itself an allocation fund`
    : risk ? `${held}, and its own name says "${risk[1]}", a risk level (conservative, moderate, aggressive): a fund of funds that names its risk as allocation funds do`
    : null;
  if (!why) return null;
  const a = allocationDecision(f, s, m);
  if (!a.code.startsWith('ALLOC_')) return null;
  const placedBy = a.code === 'ALLOC_GLOBAL' ? 'placed with the global allocation funds by its foreign share, as the allocation funds are placed' : 'placed in the allocation band of its stock share, the over 85% band included';
  return { ...a, reason: `${a.reason}; ${why}; ${placedBy}` };
}

const ALLOCATION_NAME_WORDS = /\b(allocation|balanced|multi[- ]?asset|risk[- ]parity|60\s?\/\s?40|60-40)\b/i;
export function allocationNameWords(f: FundFacts, s: Settings['peers'], placed: PeerDecision, sharesSettled = true): PeerDecision | null {
  const m = f.mix;
  if (!m || placed.code.startsWith('ALLOC_') || isAltGroup(placed.code) || /^(TDF_|CASH|MONEY_MARKET|BOND_MUNI)/.test(placed.code) || f.isTargetDate || f.isMoneyMarket) return null;
  const name = plainText(f.name) ?? '';
  const ratio = /\b(\d{2})\s?\/\s?(\d{2})\b/.exec(name);
  if (ratio && Number(ratio[1]) + Number(ratio[2]) === 100 && Number(ratio[1]) >= 10 && Number(ratio[1]) <= 90) {
    const eq = Number(ratio[1]);
    const code = allocationBucket(eq, s.allocationEquityBands);
    if (code.startsWith('ALLOC_')) return { code, rule: 'name', reason: `"${ratio[0]}" in its own name: an allocation fund at that split of stocks and bonds${sharesSettled ? `; its latest holdings read ${m.equityPct.toFixed(0)}% stocks, ${(m.bondPct + m.cashPct).toFixed(0)}% bonds and cash` : ''}` };
  }
  if (!sharesSettled) return null;   // (rule 1 reads the holdings: never on completed shares that had not settled)
  const w = ALLOCATION_NAME_WORDS.exec(name);
  if (!w || STOCK_WORDS.test(name) || NOT_MULTI_ASSET.test(name)) return null;
  // the holdings must hold stocks beside bonds or cash, and be read for most of the fund; never a municipal fund
  if (m.equityPct < s.allocationNameWordsMinStockPct || m.bondPct + m.cashPct < s.allocationNameWordsMinBondCashPct || m.equityPct + m.bondPct + m.cashPct < 80 || (f.muniPct ?? 0) >= 50) return null;
  const a = allocationDecision(f, s, m);
  if (!a.code.startsWith('ALLOC_')) return null;
  return { ...a, rule: 'name', reason: `${a.reason}; "${w[1]}" in its own name: an allocation fund, with ${m.equityPct.toFixed(0)}% stocks beside ${(m.bondPct + m.cashPct).toFixed(0)}% bonds and cash` };
}

const AUTOCALLABLE = /\bautocallable\b/i;
const WEEKLYPAY = /\bweekly\s?pay\b/i;
const OPTION_INCOME_NAME = /\b(premium income|yield premium|options? income|enhanced income|daily income|target income|income edge|income advantage)\b/i;
export function optionIncomeNameWords(f: FundFacts, placed: PeerDecision): PeerDecision | null {
  if (f.isTargetDate || f.isMoneyMarket || /^(TDF_|MONEY_MARKET|BOND_MUNI)/.test(placed.code)) return null;
  const name = plainText(f.name) ?? '';
  if (WEEKLYPAY.test(name) && placed.code !== 'ALT_LEVERAGED_OTHER') return { code: 'ALT_LEVERAGED_OTHER', rule: 'name', reason: '"WeeklyPay" in its own name: a fund of the WeeklyPay family, ranked with the other leveraged and inverse funds' };
  if (placed.code === 'ALT_DERIVATIVE_INCOME' || placed.code === 'ALT_DEFINED_OUTCOME' || /^ALT_(LEVERAGED|INVERSE)/.test(placed.code)) return null;
  if (placed.code === 'ALTERNATIVES' || leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) return null;
  if (AUTOCALLABLE.test(name)) return { code: 'ALT_DERIVATIVE_INCOME', rule: 'name', reason: '"Autocallable" in its own name: an option income fund' };
  const w = OPTION_INCOME_NAME.exec(name);
  const holdsOptions = (f.equityDerivCount ?? 0) > 0 || !!f.options;
  if (!w || !holdsOptions || !/^(US_|INTL_|GLOBAL$|EMERGING|SECTOR)/.test(placed.code)) return null;
  return { code: 'ALT_DERIVATIVE_INCOME', rule: 'name', reason: `"${w[1]}" in its own name, and its latest report holds equity derivatives or options: an option income fund` };
}

export function derivExposurePlacement(f: FundFacts, s: Settings['peers'], placed: PeerDecision): PeerDecision | null {
  const m = f.mix; const e0 = f.derivExposure;
  const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  if (!m || !e0 || !fin(e0.eqNet) || !fin(e0.eqGross) || !fin(e0.shortEq) || f.isTargetDate || f.isMoneyMarket) return null;
  if ((e0.unreadEq ?? 0) > 0) return null;
  const e = e0;
  if (/^(TDF_|MONEY_MARKET|BOND_MUNI|ALT_(LEVERAGED|INVERSE|DERIVATIVE_INCOME|DEFINED_OUTCOME))/.test(placed.code)) return null;
  const total = m.equityPct - e.shortEq + e.eqNet;
  const stockOrCash = /^(US_|INTL_|GLOBAL$|EMERGING|SECTOR|CASH|BOND_SHORT|OTHER$)/.test(placed.code);
  const oneWay = e.eqGross <= 400 && Math.abs(e.eqNet) >= 0.8 * e.eqGross;
  const pct = (x: number) => `${x.toFixed(0)}%`;
  const said = () => `its holdings: ${pct(m.equityPct)} in stocks, ${pct(e.shortEq)} sold short, and equity futures and swaps counted at the size of their market positions, long less short, of ${pct(e.eqNet)} of net assets`;
  if (stockOrCash && oneWay && total >= s.derivLeveragedMinExposurePct) return { code: 'ALT_LEVERAGED_EQUITY', rule: 'holdings', reason: `${said()}: a stock exposure of ${pct(total)} in all, a leveraged stock fund` };
  const bondsBehind = placed.rule === 'holdings' && /^BOND_(?!MUNI)/.test(placed.code) && e.eqGross <= 400;
  if (((stockOrCash && (oneWay || e.shortEq >= 50)) || bondsBehind) && total <= -s.derivInverseMinExposurePct) return { code: 'ALT_INVERSE_EQUITY', rule: 'holdings', reason: `${said()}: a stock exposure of ${pct(total)} in all, an inverse stock fund` };
  if (/^(US_|INTL_|GLOBAL$|EMERGING|SECTOR)/.test(placed.code) && e.shortEq >= s.derivLongShortMinShortPct && e.shortEq <= 150 && m.equityPct >= 50) {
    const neutral = total < 20;
    return { code: neutral ? 'ALT_MARKET_NEUTRAL' : 'ALT_LONG_SHORT', rule: 'holdings', reason: `${said()}: short sales beside its stocks, ${neutral ? 'about market neutral' : 'a long/short stock fund'}` };
  }
  return null;
}

/**
 * Pure: a fund whose stocks are mostly equity futures and swaps, with bonds and cash behind them. By its holdings alone it
 * reads as a balanced, bond or cash fund, and among those its returns are no fair comparison. When the holdings placed it
 * there and its stock exposure in all (stocks held less stocks sold short plus equity futures and swaps at their size,
 * long less short) reaches derivStockFundMinExposurePct, it goes with the alternative funds. It never goes to a stock
 * group: the test of what a fund holds would charge it for its bonds there. Left alone: a fund placed by its name or
 * index, a balanced fund that calls itself an allocation fund, a bond or cash fund whose own index is a bond index (its
 * swaps are on bond funds), and a report with an equity future or swap that could not be read.
 */
export function stocksThroughDerivatives(f: FundFacts, s: Settings['peers'], placed: PeerDecision): PeerDecision | null {
  const m = f.mix; const e = f.derivExposure;
  if (!m || !e || !Number.isFinite(e.eqNet) || !Number.isFinite(e.shortEq) || (e.unreadEq ?? 0) > 0 || f.isTargetDate || f.isMoneyMarket) return null;
  if (placed.rule !== 'holdings') return null;
  const balanced = placed.code.startsWith('ALLOC_');
  if (!balanced && !/^(BOND_(?!MUNI)|CASH$)/.test(placed.code)) return null;
  if (balanced && ALLOCATION_NAME_WORDS.test(plainText(f.name) ?? '')) return null;
  if (!balanced && [f.indexTracked, f.narrowIndex, f.broadIndex].some((x) => /^(BOND_|CASH$)/.test(peerGroupForIndexName(x) ?? ''))) return null;
  const total = m.equityPct - e.shortEq + e.eqNet;
  if (e.eqNet < s.derivStockFundMinDerivPct || total < s.derivStockFundMinExposurePct) return null;
  const pct = (x: number) => `${x.toFixed(0)}%`;
  return { code: 'ALTERNATIVES', rule: 'holdings', reason: `${pct(m.equityPct)} of its net assets are stocks it holds, and equity futures and swaps add ${pct(e.eqNet)}, counted at their size: a stock exposure of ${pct(total)}, with bonds and cash behind it. It is no ${balanced ? 'balanced' : 'bond'} fund` };
}

/**
 * Pure: a fund of options on stocks that keeps its money in Treasury bills. A bill filed as a bond is a bond here, not
 * cash, so the test of equity derivatives against cash doesn't see it and it reads as a short-term bond fund. Left
 * alone: a fund whose own index is a bond or cash index.
 */
export function optionsAgainstBills(f: FundFacts, placed: PeerDecision): PeerDecision | null {
  const m = f.mix; const d = f.durationYears;
  if (!m || placed.rule !== 'holdings' || placed.code !== 'BOND_SHORT' || (f.equityDerivCount ?? 0) < 3 || m.equityPct >= 10) return null;
  if (d === null || d === undefined || d > 1 || (f.govtPct ?? 0) < 85) return null;
  if ([f.indexTracked, f.narrowIndex, f.broadIndex].some((x) => /^(BOND_|CASH$)/.test(peerGroupForIndexName(x) ?? ''))) return null;
  return { code: 'ALTERNATIVES', rule: 'holdings', reason: `${f.equityDerivCount} equity derivative positions held against government bonds of ${d.toFixed(1)} years: an options-based or defined-outcome strategy`, altSource: { via: 'holdings' } };
}

const STRATEGY_ALLOCATION = /\b(equit\w*|stocks?)\W+(?:and|or|and\/or)\W+(fixed[- ]income|bonds?)\b|\b(fixed[- ]income|bond|treasury)\w*\W+(etfs|funds)\b/i;
export function strategyTextAllocation(f: FundFacts, s: Settings['peers'], placed: PeerDecision): PeerDecision | null {
  const m = f.mix; const text = f.strategyText;
  if (!m || typeof text !== 'string' || !/^(US_|GLOBAL$|INTL_)/.test(placed.code) || (m.fundOfFundsPct ?? 0) < 50 || f.isTargetDate || f.isMoneyMarket) return null;
  if (m.equityPct < 10 || m.equityPct + m.bondPct + m.cashPct < s.fundOfFundsAllocationMinReadPct) return null;
  if (STOCK_WORDS.test(plainText(f.name) ?? '')) return null;
  const w = STRATEGY_ALLOCATION.exec(text);
  if (!w) return null;
  const a = allocationDecision(f, s, m);
  if (!a.code.startsWith('ALLOC_')) return null;
  return { ...a, rule: 'holdings', reason: `${a.reason}; ${(m.fundOfFundsPct ?? 0).toFixed(0)}% of its holdings are other funds, and its prospectus strategy names "${w[0].replace(/\s+/g, ' ')}": an allocation fund` };
}

const COIN_WORDS = /\b(bitcoin|ether|ethereum|crypto|cryptocurrency|solana|xrp|doge|dogecoin|litecoin|cardano|avalanche|chainlink|polkadot|sui)\b/i;
export function digitalAssetFund(f: FundFacts, placed: PeerDecision): PeerDecision | null {
  const name = plainText(f.name) ?? ''; const w = COIN_WORDS.exec(name) ?? COIN_WORDS.exec(plainText(f.indexTracked) ?? '');
  if (!w || !f.mix || f.isMoneyMarket || f.isTargetDate || f.mix.equityPct >= 50 || leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) return null;
  if (!/^(COMMODITIES|ALTERNATIVES|ALT_DERIVATIVE_INCOME|ALT_DEFINED_OUTCOME|BOND_SHORT|CASH|OTHER)$/.test(placed.code)) return null;
  return { code: 'ALT_DIGITAL_ASSETS', rule: 'name', reason: `"${w[1]}" in its own name or index, with ${(f.mix?.equityPct ?? 0).toFixed(0)}% in stocks: a fund that holds digital assets` };
}
const PREFERRED_WORDS = /\bpreferreds?\b/i;
export const TACTICAL_NAME = /\btactical(ly)?\b/i;
export const TACTICAL_NOT = /\b(equity|equities|dividends?|sectors?|income|yield|beta|enhanced|stocks?)\b/i;
export const TACTICAL_FOF_NAME = /\bdynamic (asset )?allocation\b|\bthermostat\b|\ball[- ]asset\b/i;
export const TACTICAL_BOND_NAME = /\b(bonds?|municipal|muni|tax[- ]free|tax[- ]exempt|credit|fixed[- ]income|treasur(y|ies)|government|mortgage|high yield|floating|loans?)\b/i;
export function tacticalAllocationFund(f: FundFacts, placed: PeerDecision): PeerDecision | null {
  const name = plainText(f.name) ?? '';
  if (!name || placed.code === 'ALLOC_TACTICAL' || f.isMoneyMarket || f.isTargetDate || f.isIndex) return null;
  if (!/^(US_|INTL_|GLOBAL$|EMERGING|ALLOC_|OTHER$|CASH$)/.test(placed.code) || TACTICAL_BOND_NAME.test(name)) return null;
  if (leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) return null;
  const fof = (f.mix?.fundOfFundsPct ?? 0) >= 50;
  if (!((f.mix?.equityPct ?? 0) >= 10 || fof)) return null;
  const word = !TACTICAL_NOT.test(name) && TACTICAL_NAME.exec(name)?.[0] || (fof ? (TACTICAL_FOF_NAME.exec(name)?.[0] ?? null) : null);
  if (!word) return null;
  return { code: 'ALLOC_TACTICAL', rule: 'name', reason: `"${word}" in its own name: a tactical allocation fund, whose mix of stocks, bonds and cash moves by design, ranked with the other tactical allocation funds` };
}
export function preferredStockFund(f: FundFacts, placed: PeerDecision): PeerDecision | null {
  const name = plainText(f.name) ?? '';
  if (!PREFERRED_WORDS.test(name) || f.isMoneyMarket || f.isTargetDate || placed.code === 'PREFERRED' || /^(MONEY_MARKET|CASH$|TDF_|BOND_MUNI)/.test(placed.code) || leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) return null;
  return { code: 'PREFERRED', rule: 'name', reason: '"Preferred" in its own name: a preferred stock fund, ranked with the other preferred stock funds' };
}
const OVERLAY_NAME_WORDS = /\b(return[- ]stacked|stacked|efficient core|fusion)\b/i;
export const OVERLAY_MIN_TOTAL_PCT = 140;
export const OVERLAY_MIN_CLASS_PCT = 15;
export const OVERLAY_MIN_CORE_PCT = 40;
export const OVERLAY_MIN_OTHER_PCT = 50;
export const OVERLAY_MAX_READING_PCT = 500;
/**
 * Pure: futures and swaps in words, as counted: the long ones and the short ones of the given readings, each at its
 * size.
 */
export function overlayWords(xs: readonly number[]): string {
  const long = xs.filter((x) => x > 0).reduce((a, x) => a + x, 0); const short = -xs.filter((x) => x < 0).reduce((a, x) => a + x, 0);
  const pct = (x: number) => `${x.toFixed(0)}%`;
  if (long > 0 && short > 0) return `${pct(long)} long and ${pct(short)} short through futures and swaps, counted at their size`;
  if (short > 0) return `${pct(short)} short through futures and swaps, counted at its size`;
  return long > 0 ? `${pct(long)} long through futures and swaps` : 'none through futures and swaps';
}
export function multiAssetOverlayFund(f: FundFacts, placed: PeerDecision): PeerDecision | null {
  const m = f.mix; const e = f.derivExposure;
  const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  if (!m || !e || !fin(e.eqNet) || !fin(e.rateNet) || !fin(e.creditNet) || !fin(e.commNet) || (e.unreadEq ?? 0) > 0 || f.isMoneyMarket || f.isTargetDate) return null;
  if ([e.eqNet, e.rateNet, e.creditNet, e.commNet].some((x) => Math.abs(x) > OVERLAY_MAX_READING_PCT)) return null;
  if (placed.code === 'ALT_MULTI_ASSET_OVERLAY' || isTradingGroup(placed.code) || placed.altSource?.via === 'inverse-holdings' || /^(MONEY_MARKET|CASH$|TDF_|BOND_MUNI)/.test(placed.code) || leverageMarks([f.name, f.indexTracked, f.narrowIndex]).strong) return null;
  const pct = (x: number) => `${x.toFixed(0)}%`;
  const stocks = m.equityPct + Math.abs(e.eqNet); const bonds = m.bondPct + Math.abs(e.rateNet) + Math.abs(e.creditNet); const comm = Math.abs(e.commNet);
  const total = stocks + bonds + comm;
  const classes = [stocks, bonds, comm].filter((x) => x >= OVERLAY_MIN_CLASS_PCT).length;
  const said = `stocks ${pct(stocks)} (${pct(m.equityPct)} held; ${overlayWords([e.eqNet])}), bonds ${pct(bonds)} (${pct(m.bondPct)} held; ${overlayWords([e.rateNet, e.creditNet])}), commodities ${pct(comm)} (${overlayWords([e.commNet])}): ${pct(total)} of its net assets in all`;
  const w = OVERLAY_NAME_WORDS.exec(plainText(f.name) ?? '');
  if (w && classes >= 2 && total >= OVERLAY_MIN_TOTAL_PCT)
    return { code: 'ALT_MULTI_ASSET_OVERLAY', rule: 'name', reason: `"${w[1]}" in its own name, and its latest report's exposure reads ${said}: a multi-asset overlay fund` };
  const other = Math.abs(e.rateNet) + Math.abs(e.creditNet) + comm;
  if (/^(US_|INTL_|GLOBAL$|EMERGING|SECTOR|REAL_ESTATE|ALLOC_)/.test(placed.code) && m.equityPct >= OVERLAY_MIN_CORE_PCT && other >= OVERLAY_MIN_OTHER_PCT && m.equityPct + other >= OVERLAY_MIN_TOTAL_PCT)
    return { code: 'ALT_MULTI_ASSET_OVERLAY', rule: 'holdings', reason: `its latest report holds ${pct(m.equityPct)} in stocks with futures and swaps on bonds, credit and commodities laid over them, ${pct(other)} of its net assets counted at their size (${said}): a multi-asset overlay fund` };
  return null;
}
const METALS_WORDS = /\b(lithium|copper|uranium|battery|batteries|rare earths?|steel|base metals|metals? (?:and|&) mining|miners)\b/i;
const PRECIOUS_WORDS = /\b(gold|silver|precious|platinum|palladium)\b/i;
const ALT_ENERGY_WORDS = /\b(solar|clean energy|renewables?|wind|hydrogen|nuclear|clean power|green energy|energy transition|alternative energy|clean ?tech)\b/i;
export function metalsEnergySector(f: FundFacts, placed: PeerDecision): PeerDecision | null {
  if (!/^SECTOR(_NATURAL_RESOURCES|_ENERGY)?$/.test(placed.code)) return null;
  const name = plainText(f.name) ?? '';
  const m = !PRECIOUS_WORDS.test(name) ? METALS_WORDS.exec(name) : null;
  if (m) return { code: 'SECTOR_INDUSTRIAL_METALS', rule: 'name', reason: `sector: industrial metals and mining, by "${m[1]}" in its name` };
  const e = !/natural resources/i.test(name) ? ALT_ENERGY_WORDS.exec(name) : null;
  if (e) return { code: 'SECTOR_ALTERNATIVE_ENERGY', rule: 'name', reason: `sector: alternative energy, by "${e[1]}" in its name` };
  return null;
}

const FOREIGN_BOND_WORDS = /\b(international|global|world|ex[- ]?u\.?s\.?a?|non[- ]?u\.?s|emerging|EM|euro|europe(an)?|asia|china|japan|latin america)\b/i;
const FOREIGN_WORD_FAMILIES = /\bglobal\s+x\b|\bu\.?\s?s\.?\s+global\s+investors\b|\bglobal\s+atlantic\b/gi;
/** Pure: the fund's own name or index says it invests abroad, family names set aside. */
function saysForeignOwnWords(f: FundFacts): boolean {
  const own = (t: string | null | undefined) => (plainText(t) ?? '').replace(FOREIGN_WORD_FAMILIES, ' ');
  return FOREIGN_BOND_WORDS.test(`${own(f.name)} | ${own(f.indexTracked)}`);
}

/** Pure: a peer group's name in lower case, for a reason ("U.S. government bonds"); the code when it is not a group. */
const groupWords = (code: string): string => { const g = PEER_GROUPS.find((x) => x.code === code); return g ? g.name.charAt(0).toLowerCase() + g.name.slice(1) : code; };

const withSectorSource = (d: PeerDecision, src: SectorSource): PeerDecision => (d.code === 'SECTOR' ? { ...d, sectorSource: src }
  : d.code === 'ALTERNATIVES' && src.via !== 'holdings' && src.via !== 'commodity' ? { ...d, altSource: { via: src.via, text: src.text ?? null } } : d);

/**
 * Pure: the allocation group of a fund the ladder reads as an allocation fund, by its stock share and its foreign share.
 */
function allocationDecision(f: FundFacts, s: Settings['peers'], m: AssetMix): PeerDecision {
  const equityShare = (m.equityPct / Math.max(1, m.equityPct + m.bondPct + (s.allocationShareBasis === 'stocks-bonds' ? 0 : m.cashPct))) * 100;
  const shareWords = s.allocationShareBasis === 'stocks-bonds' ? 'stocks and bonds' : 'stocks, bonds and cash';
  const lt = f.longerTerm;
  const longShare = lt?.equityShare ?? null; const longForeign = lt?.foreignPct ?? null;
  const share = longShare ?? equityShare; const foreign = longForeign ?? m.foreignPct;
  const bucket = allocationBucket(share, s.allocationEquityBands);
  const basis = longShare !== null ? `; over ${lt!.mixReports} holdings reports (about three years) stocks averaged ${longShare.toFixed(1)}% of ${shareWords}${longForeign !== null ? ` and foreign issuers ${longForeign.toFixed(1)}%` : ''}` : `; stocks are ${equityShare.toFixed(1)}% of ${shareWords}`;
  const saysGlobal = /\b(global|world|international)\b/i.test(f.name ?? '');
  if (bucket.startsWith('ALLOC_') && (foreign >= s.allocationGlobalMinForeignPct || (saysGlobal && foreign >= s.allocationGlobalNamedMinForeignPct)))
    return { code: 'ALLOC_GLOBAL', rule: 'holdings', reason: `${m.equityPct.toFixed(0)}% stocks, ${m.bondPct.toFixed(0)}% bonds; ${m.foreignPct.toFixed(0)}% of them outside the U.S.${foreign < s.allocationGlobalMinForeignPct ? ' and the fund calls itself global' : ''}${basis}` };
  return { code: bucket, rule: 'holdings', reason: `${m.equityPct.toFixed(0)}% stocks, ${m.bondPct.toFixed(0)}% bonds${basis}` };
}

/** Pure: for a fund the ladder reads as an alternative fund by `alt`, the group it goes to instead, or null. */
function alternativesOut(f: FundFacts, alt: string): PeerDecision | null {
  const m = f.mix;
  if (!m) return null;
  const texts = [f.name, f.isIndex ? f.indexTracked : f.narrowIndex];
  if (texts.some((t) => !!t && !!altOfText(t).group)) return null;
  const marks = leverageMarks([f.name, f.indexTracked, f.narrowIndex]);
  if (marks.strong || marks.weak) return null;
  const name = plainText(f.name) ?? '';
  const mandate = NONTRADITIONAL_MANDATE.exec(name); const bond = NONTRADITIONAL_BOND_WORDS.exec(name);
  if (mandate && bond && m.bondPct + m.cashPct >= 60 && m.equityPct < 10)
    return { code: 'BOND_MULTISECTOR', rule: 'name', reason: `"${alt}" in the fund's name or index; its own name says "${mandate[1]}" of "${bond[1]}", and ${(m.bondPct + m.cashPct).toFixed(0)}% of its holdings are bonds and cash, under 10% stocks: a bond fund with an absolute-return or long-short mandate; ranked with the multi-sector and flexible bond funds` };
  return null;
}

/**
 * The ladder itself; it reads municipal bonds as one kind ("BOND_MUNI"), which assignPeerGroup then places by maturity
 * and state.
 */
/**
 * An index that names a size and no style ("US Cash Cows 100"), in a report that compares the fund with the value or growth
 * half of the same size: that style, when the fund's stocks do not contradict it.
 */
function styledLikeComparison(f: FundFacts, s: Settings['peers'], tracked: string): string {
  const [size, narrow] = [/^US_(LARGE|MID|SMALL)_BLEND$/.exec(tracked)?.[1], peerGroupForIndexName(f.narrowIndex)];
  const own = f.longerTerm?.styleScore ?? f.styleScore;
  if (s.ownStocksBeforeWholeMarket !== true || !size || isWholeUsMarket(f.indexTracked) || f.narrowIndex === f.indexTracked || own === null) return tracked;
  const style = narrow === `US_${size}_VALUE` ? 'VALUE' : narrow === `US_${size}_GROWTH` ? 'GROWTH' : null;
  const centre = styleCentreFor(size as SizeBucket, s.styleBlendCentres);
  return style && (style === 'GROWTH' ? own > centre : own < centre) ? `US_${size}_${style}` : tracked;
}

/**
 * An additional index that names a size and no style, of a fund whose own name says value or growth: that style, when the
 * fund's stocks lie beyond the blend band on the same side.
 */
function ownStyle(f: FundFacts, s: Settings['peers'], g: string): PeerDecision | null {
  const size = /^US_(LARGE|MID|SMALL)_BLEND$/.exec(g)?.[1] as SizeBucket | undefined;
  const style = styleNamed(f.name); const own = f.longerTerm?.styleScore ?? f.styleScore;
  if (s.ownStocksBeforeWholeMarket !== true || !size || !style || own === null) return null;
  const past = own - styleCentreFor(size, s.styleBlendCentres);
  if ((style === 'GROWTH' ? past : -past) <= s.valueGrowthNeutralBand) return null;
  return { code: `US_${size}_${style}`, rule: 'narrow-index', reason: `Additional index in the shareholder report: "${f.narrowIndex}"; ${style.toLowerCase()} by its own name, and its stocks say the same` };
}

/** Years of duration under which a fund's bonds can't be those of a long-term bond index. */
const LONG_INDEX_MIN_DURATION = 5;
/** Commodity futures and swaps under this share of net assets, at the size of their positions, don't make a commodity fund. */
const COMMODITY_FUTURES_MIN_PCT = 15;
/** From this share on, commodity futures and swaps beside inflation-protected bonds are more than a side of a bond fund. */
const COMMODITY_FUTURES_BEFORE_TIPS_PCT = 30;
/** A taxable municipal bond pays interest that is taxed, at the yields of other high-grade bonds: a tax-free fund is no fair comparison. */
const TAXABLE_MUNICIPAL = /\btaxable municipals?\b|\bbuild america bonds?\b/i;

function placeByRules(f: FundFacts, s: Settings['peers']): PeerDecision {
  const m = f.mix;
  // 1. Target-date funds by vintage (bond funds that mature in a stated year are not target-date funds, nor is a fund of
  // bonds alone)
  const bondsAlone = !!m && m.bondPct >= 80 && m.equityPct < 5 && m.equityPct + m.bondPct + m.cashPct >= 90;
  const vintage = bondsAlone ? null : parseVintage(f.name);
  if ((f.isTargetDate && !isTargetMaturityBond(f.name)) || (vintage !== null && /target|retire|lifepath|freedom|pathway|smartretirement|lifecycle|college|index.*20\d\d/i.test(f.name ?? ''))) {
    if (vintage !== null) return { code: targetDateGroupCode(vintage), rule: 'target-date', reason: `Target-date fund, vintage ${vintage === 0 ? 'retirement income' : vintage} from the name${vintage !== 0 && standardVintage(vintage) !== vintage ? `, grouped with the ${standardVintage(vintage)} vintage` : ''}` };
  }
  if (f.isTargetDate && !bondsAlone && !f.isMoneyMarket && vintage === null && !isTargetMaturityBond(f.name) && !NOT_TARGET_DATE.test(f.name ?? '') && !/\b(19|20)\d\d\b/.test(f.name ?? ''))
    return { code: targetDateGroupCode(0), rule: 'target-date', reason: 'Target-date fund by its SEC census filing, with no year in its name: the series\' retirement fund' };
  const read = m ? m.equityPct + m.bondPct + m.cashPct : 0;
  if (s.targetDateSeriesByName === true && f.targetDateSeries && !f.isMoneyMarket && m && read >= 50 && (100 * m.equityPct) / read >= s.targetDateSeriesMinStockPct) {
    const t = f.targetDateSeries; const v = t.vintage;
    const marked = typeof t.marked === 'number' ? `${t.marked} of whose funds are` : 'whose funds include';
    const holds = `; it holds ${m.equityPct.toFixed(0)}% stocks, ${m.bondPct.toFixed(0)}% bonds and ${m.cashPct.toFixed(0)}% cash, as a target-date fund holds stocks, bonds and cash`;
    const reason = v === 0
      ? `Target-date fund: the retirement-income fund of the "${t.series}" series, by its name with no year in it, ${marked} target-date funds by their SEC census filings${holds}`
      : `Target-date fund, vintage ${v} from the name, as a fund of the "${t.series}" series, ${marked} target-date funds by their SEC census filings${standardVintage(v) !== v ? `, grouped with the ${standardVintage(v)} vintage` : ''}${holds}`;
    return { code: targetDateGroupCode(v), rule: 'target-date', reason };
  }
  // 2. Money market funds by the N-CEN flag, before any name rule
  if (f.isMoneyMarket) return { code: 'MONEY_MARKET', rule: 'flags', reason: 'Money market fund (N-CEN); compared with other money market funds' };
  // 3. Strategies named for what they do: leveraged, inverse, options-based, buffer, long/short; commodities
  const alt = alternativeNamed(f.name, f.indexTracked) ?? (f.isIndex ? null : alternativeNamed(null, f.narrowIndex));
  if (alt) {
    const out = s.alternativesBoundary === true ? alternativesOut(f, alt) : null;
    if (out) return out;
    const y = s.strategyWordsYieldToHoldings === true ? strategyWordYields(f, s, alt) : null;
    if (y) return y;
    return { code: 'ALTERNATIVES', rule: 'name', reason: `"${alt}" in the fund's name or index: an options-based, buffer, leveraged, inverse or long/short strategy`, altSource: alternativeNamed(f.name) ? { via: 'name', text: f.name } : alternativeNamed(null, f.indexTracked) ? { via: 'index', text: f.indexTracked } : { via: 'narrow-index', text: f.narrowIndex } };
  }
  if (s.alternativesBoundary === true) {
    for (const [text, via] of [[f.name, 'name'], [f.indexTracked, 'index'], ...(f.isIndex ? [] : [[f.narrowIndex, 'narrow-index']])] as Array<[string | null, 'name' | 'index' | 'narrow-index']>) {
      const w = text ? ALT_WORD_FORMS.exec((plainText(text) ?? '').replace(NOT_ALTERNATIVE_ALL, ' ')) : null;
      if (w) return { code: 'ALTERNATIVES', rule: 'name', reason: `"${w[1]}" in the fund's name or index: an options-based, buffer, leveraged, inverse or long/short strategy`, altSource: { via, text } };
    }
    const af = f.fullMix?.altFundsPct; const kinds = f.fullMix?.altKinds ?? [];
    if (typeof af === 'number' && Number.isFinite(af) && af > s.multistrategyMinAltFundsPct && strategiesHeld(kinds) >= 2) {
      const share = besideLine(af, s.multistrategyMinAltFundsPct); const line = s.multistrategyMinAltFundsPct;
      const reason = kinds.length === 1 && kinds[0] === 'ALT_MULTISTRATEGY'
        ? `${share}% of its holdings are in multistrategy funds by their own names, each of two or more alternative strategies, over the ${line}% in alternative strategies a multistrategy fund holds: an alternative fund`
        : `${share}% of its holdings are alternative funds of two or more strategies by their own names (${kinds.map(altWords).join('; ')}), over the ${line}% in alternative strategies a multistrategy fund holds: an alternative fund`;
      return { code: 'ALTERNATIVES', rule: 'holdings', reason, altSource: { via: 'alt-funds' } };
    }
  }
  const com = commodityNamed(f.name, f.indexTracked) ?? (f.isIndex ? null : commodityNamed(null, f.narrowIndex));
  if (com && m && m.equityPct >= 50) return { code: 'SECTOR', rule: 'name', reason: `"${com}" in the fund's name, but ${m.equityPct.toFixed(0)}% stocks: a fund of commodity producers (sector)`, sectorSource: { via: 'commodity', text: commodityNamed(f.name) ? f.name : commodityNamed(null, f.indexTracked) ? f.indexTracked : f.narrowIndex } };
  if (com) return { code: 'COMMODITIES', rule: 'name', reason: `"${com}" in the fund's name or index: a commodity fund` };
  // 3b. Convertible securities funds by name; "convertible arbitrage" went to Alternatives above
  if (/\bconvertibles?\b/i.test(f.name ?? '') && !/non[- ]?convertible/i.test(f.name ?? '')) return { code: 'CONVERTIBLES', rule: 'name', reason: '"Convertible" in the fund\'s name: a convertible securities fund' };
  const ownCash = m ? m.cashPct - (f.mmfCashPct ?? 0) : 0;
  // 3. Holdings that say the same thing: options or other equity derivatives held against cash (buffer and
  // defined-outcome funds), commodity futures held against cash or short bonds
  if (m && (f.equityDerivCount ?? 0) >= 3 && ownCash >= 70 && m.equityPct < 10) return { code: 'ALTERNATIVES', rule: 'holdings', reason: `${f.equityDerivCount} equity derivative positions held against ${ownCash.toFixed(0)}% cash: an options-based or defined-outcome strategy`, altSource: { via: 'holdings' } };
  // a few futures beside a bond fund's bonds make it no commodity fund: their size decides where it could be read
  const commodityPct = typeof f.derivExposure?.commGross === 'number' && Number.isFinite(f.derivExposure.commGross) ? f.derivExposure.commGross : null;
  if (m && (f.commodityDerivCount ?? 0) >= 3 && m.equityPct < 20 && !(commodityPct !== null && commodityPct < COMMODITY_FUTURES_MIN_PCT)) {
    if (s.tipsBeforeCommodityFutures === true && !(commodityPct !== null && commodityPct >= COMMODITY_FUTURES_BEFORE_TIPS_PCT) && m.bondPct >= 60 && m.equityPct < 10 && (f.tipsPct ?? 0) >= 50 && !/commodit/i.test(f.name ?? ''))
      return { code: 'BOND_TIPS', rule: 'holdings', reason: `${f.tipsPct!.toFixed(0)}% of its bonds are inflation-protected and ${m.bondPct.toFixed(0)}% of its holdings are bonds: inflation-protected bonds, whatever its ${f.commodityDerivCount} commodity futures positions` };
    return { code: 'COMMODITIES', rule: 'holdings', reason: `${f.commodityDerivCount} commodity futures positions held against cash and short bonds` };
  }
  if (m && m.bondPct >= 60 && m.equityPct < 10 && (f.muniPct ?? 0) >= 50) {
    const taxable = [f.name, f.indexTracked, f.narrowIndex, f.broadIndex].map((x) => TAXABLE_MUNICIPAL.exec(plainText(x) ?? '')?.[0]).find(Boolean);
    if (taxable) return { code: 'BOND_CORE', rule: 'holdings', reason: `${f.muniPct!.toFixed(0)}% of its bonds are municipal bonds, and its name or index says "${taxable}": their interest is taxed, so it is placed with the core bond funds and not with the tax-free ones` };
    const reads = (t: string | null | undefined) => peerGroupForIndexName(t) === 'BOND_MUNI';
    const idx = f.isIndex ? [f.indexTracked, f.broadIndex].find(reads) : undefined;
    if (idx) return { code: 'BOND_MUNI', rule: 'index', reason: `Index fund tracking "${idx}"` };
    if (f.isIndex && reads(f.name)) return { code: 'BOND_MUNI', rule: 'index', reason: `Index fund; group read from the fund name "${f.name}"` };
    if (reads(f.narrowIndex)) return { code: 'BOND_MUNI', rule: 'narrow-index', reason: `Additional index in the shareholder report: "${f.narrowIndex}"` };
    const named = f.isIndex || f.indexTracked || f.broadIndex || f.narrowIndex;
    return { code: 'BOND_MUNI', rule: 'holdings', reason: named ? `${f.muniPct!.toFixed(0)}% of its bonds are municipal bonds, so it is placed with the municipal bond funds whatever its index or name suggests` : `${f.muniPct!.toFixed(0)}% municipal bonds` };
  }
  // 4. Index funds by the index tracked (from filings), else by the index named in the fund's own name 3b2. A sector or
  // industry named in the fund's own name beats a broad market index its report happens to list ("Gold Miners ETF" with
  // the S&P 500 as its broad-based index)
  const sectorInName = sectorNamed(f.name);
  if (sectorInName && (!m || m.equityPct >= 50 || (m.equityPct + m.bondPct + m.cashPct) < 50)) return { code: 'SECTOR', rule: 'name', reason: `"${sectorInName}" in the fund's name: a sector or industry fund`, sectorSource: { via: 'name', text: f.name } };
  // 3c. Stock funds concentrated in one sector by holdings; an index fund whose index names a recognized market segment
  // is placed by that index first, so a growth index that happens to be half technology stays a growth fund real estate
  // keeps its own group and its own line (half the stock book, like the name-based REIT test); any other single sector
  // needs peers.sectorMinPct
  const sectorLine = (top: string | null | undefined) => (top === 'Real estate' ? 50 : s.sectorMinPct);
  const sectorByHoldings = m && m.equityPct >= 50 && !!f.sectorTop && (f.sectorConcentration ?? 0) >= sectorLine(f.sectorTop);
  // a plain broad market index (the S&P 500, a total market index) listed by a fund that is concentrated in one sector
  // is the report's broad-based index, not the fund's own; a size or style index is a real segment even when it is heavy
  // in one sector
  const broadButConcentrated = (g: string | null) => g === 'US_LARGE_BLEND' && !!f.sectorTop && (f.sectorConcentration ?? 0) >= sectorLine(f.sectorTop);
  const seg = (g: string | null) => (g && !broadButConcentrated(g) ? g : null);
  // an index name that says no more than "stocks" names no part of the market; the fund's own stocks say more. Nor does
  // the name of an index that picks its stocks by dividends, sales, cash flow, price rise or swings, when it says no style:
  // the high dividends of the S&P 500 are not the S&P 500
  // (a fund of funds has no size of its own on file; its shares by asset class and country speak for its stocks, but
  // not against the index it tracks, which may hold other funds next month)
  const stocksSpeak = f.sizePercentile !== null || (m?.fundOfFundsPct ?? 0) >= 50;
  const picked = (name: string | null): boolean => PICKED_INDEX.test(name ?? '') && /^US_\w+_BLEND$/.test(peerGroupForIndexName(name) ?? '');
  const onlyStocksSaid = (name: string | null): boolean => s.ownStocksBeforeWholeMarket === true && !!m && m.equityPct >= 50 && (f.isIndex ? f.sizePercentile !== null : stocksSpeak) && (saysOnlyStocks(name) || picked(name));
  // the name of an index fund that says a part of the market counts more than the whole market its report is shown against
  const nameSaysPart = s.ownStocksBeforeWholeMarket === true && f.isIndex === true && isWholeUsMarket(f.indexTracked) && /^US_(?!LARGE_BLEND)/.test(segmentNamed(f.name) ?? '');
  const trackedGroup = onlyStocksSaid(f.indexTracked) || nameSaysPart ? null : peerGroupForIndexName(f.indexTracked);
  const segmentIndex = f.isIndex && (seg(trackedGroup) ?? (s.ownStocksBeforeWholeMarket === true ? null : seg(peerGroupForIndexName(f.broadIndex))) ?? seg(peerGroupForIndexName(f.name)) ?? (STYLE_INDEX_WORDS.test(f.indexTracked ?? '') || STYLE_INDEX_WORDS.test(f.name ?? '') ? 'style' : null));
  if (sectorByHoldings && !segmentIndex) {
    // real estate has its own group; every other single sector is Sector and specialty
    if (f.sectorTop === 'Real estate') return { code: 'REAL_ESTATE', rule: 'holdings', reason: `${f.sectorConcentration!.toFixed(0)}% of stock holdings in real estate (issuer SIC codes)` };
    return { code: 'SECTOR', rule: 'holdings', reason: `${f.sectorConcentration!.toFixed(0)}% of stock holdings in one sector (${f.sectorTop ?? 'by issuer SIC code'})`, sectorSource: { via: 'holdings' } };
  }
  const mostlyBonds = !!m && m.bondPct >= 60 && m.equityPct < 10;
  const dur = f.durationYears;
  // a long-term index over bonds of a short duration is another fund's index
  const notLong = (g: string | null) => g === 'BOND_LONG' && mostlyBonds && typeof dur === 'number' && Number.isFinite(dur) && dur >= 1 && dur < LONG_INDEX_MIN_DURATION && f.derivCount === 0;
  // a fund that holds a good part in bonds too is no plain stock fund, whatever stock index its report names;
  // an index of one sector or of real estate still says what it is
  const stocksAlone = (g: string, x: AssetMix): boolean => x.equityPct >= 40 && (s.ownStocksBeforeWholeMarket !== true || x.bondPct < 25 || /^(SECTOR|REAL_ESTATE)/.test(g));
  const agrees = (g: string | null): g is string => !!g && !broadButConcentrated(g) && !notLong(g) && (!m || (/^(US_|INTL|EMERGING|GLOBAL|SECTOR|REAL_ESTATE)/.test(g) ? stocksAlone(g, m) || m.equityPct + m.bondPct + m.cashPct < 50 : /^(BOND_|CASH$|MONEY)/.test(g) ? (m.bondPct + m.cashPct >= 40 && (s.ownStocksBeforeWholeMarket !== true || m.equityPct < 30)) || m.equityPct + m.bondPct + m.cashPct < 50 : /^ALLOC_/.test(g) ? !mostlyBonds : true));
  // an index the fund is only compared with places no fund whose stocks are elsewhere: a foreign index none that holds
  // half or more in U.S. stocks and is shown against a U.S. market, a world index none under the line of U.S. or of
  // emerging-market stock funds, a U.S. index none that holds most of its stocks abroad
  const usShare = s.ownStocksBeforeWholeMarket === true && m && m.equityPct >= 50 ? usShareOfStocks(f) : null;
  const elsewhere = (g: string): boolean => usShare !== null && (/^(INTL|EMERGING)/.test(g) ? usShare >= 50 && !/^(INTL|EMERGING|GLOBAL)/.test(peerGroupForIndexName(f.broadIndex) ?? '')
    : g === 'GLOBAL' ? usShare > s.domesticStockMinUsPct || m!.emergingPct >= 50 : /^US_/.test(g) && usShare < 50);
  const compares = (g: string | null): g is string => agrees(g) && !elsewhere(g);
  const saysForeign = FOREIGN_BOND_WORDS.test(`${plainText(f.name) ?? ''} | ${plainText(f.indexTracked) ?? ''}`);
  const hyByName = /high[- ]?yield/i.test(f.name ?? '');
  const hyByHoldings = (f.highYieldPct ?? 0) >= 50;
  const highYieldBond = (code: string, why: string): PeerDecision | null => {
    if (!/^BOND_/.test(code) || code === 'BOND_HIGH_YIELD' || code === 'BOND_MUNI' || !(hyByName || hyByHoldings) || (m && m.bondPct + m.cashPct < 50)) return null;
    return { code: 'BOND_HIGH_YIELD', rule: why.startsWith('Additional index') ? 'narrow-index' : 'index', reason: `${why}, which reads as ${groupWords(code)}, but ${hyByName ? 'its name says high yield' : `${(f.highYieldPct ?? 0).toFixed(0)}% of its bonds are bank loans or high-coupon corporates`}: high-yield bonds` };
  };
  /** The group an index or name gives a bond fund, after the two holdings tests. */
  const bondFirst = (code: string, why: string): PeerDecision | null => highYieldBond(code, why) ?? foreignBond(code, why);
  const BL = taxableBondLines(s);
  const byCurrency = BL.securitizedByCurrency && typeof f.foreignPctByCurrency === 'number' && Number.isFinite(f.foreignPctByCurrency) ? ' (securitized bonds counted by their currency)' : '';
  const foreignBond = (code: string, why: string): PeerDecision | null => {
    // under the stock funds' line, only by the fund's own words, family names set aside
    if (!m || !(m.foreignPct >= BL.internationalMinPct ? saysForeign : saysForeignOwnWords(f)) || !/^BOND_(?!INTL$|HIGH_YIELD$|MUNI$)/.test(code) || m.bondPct + m.cashPct < 50 || m.foreignPct < BL.foreignMinPct) return null;
    const hy = (f.highYieldPct ?? 0) >= 50 || /high[- ]?yield/i.test(f.name ?? '');
    return { code: hy ? 'BOND_HIGH_YIELD' : 'BOND_INTL', rule: 'index', reason: `${why}, which reads as ${groupWords(code)}, but ${m.foreignPct.toFixed(0)}% of its holdings are foreign issuers${byCurrency}: ${hy ? 'high yield by its name or holdings' : 'international and global bonds'}${s.globalBondLine === true ? `; the global bond line is ${BL.foreignMinPct}% foreign issuers` : ''}` };
  };
  // "target risk", "balanced", "conservative" in an index say an allocation fund, not how much it holds in stocks: the
  // band and the global group come from its holdings
  const allocationByHoldings = (g: string, rule: 'index' | 'narrow-index', why: string): PeerDecision | null => {
    if (g !== 'ALLOC_BALANCED' || !m || read < s.lookThroughMinReadPct || m.equityPct < 5) return null;
    const a = allocationDecision(f, s, m);
    return a.code.startsWith('ALLOC_') ? { ...a, rule, reason: `${why}, an allocation index; ${a.reason}` } : null;
  };
  // an index fund whose own index names no group: its name comes before the broad index of its report, which only says
  // against which market it is shown, and the U.S. market as a whole says less of its stocks than the stocks themselves
  let holdingsBeforeBroad = false;
  if (f.isIndex) {
    const tracked = trackedGroup; const broad = peerGroupForIndexName(f.broadIndex);
    const ownName = s.ownStocksBeforeWholeMarket === true && !agrees(tracked) && !onlyStocksSaid(f.name) ? segmentNamed(f.name) : null;
    // then the narrower index of its report, when that is no whole market
    const compared = s.ownStocksBeforeWholeMarket === true && !agrees(tracked) && !agrees(ownName) && f.narrowIndex !== f.indexTracked && !isWholeUsMarket(f.narrowIndex) ? segmentNamed(f.narrowIndex) : null;
    holdingsBeforeBroad = s.ownStocksBeforeWholeMarket === true && !agrees(tracked) && !agrees(ownName) && !compares(compared) && broad === 'US_LARGE_BLEND' && !!m && m.equityPct >= 50 && stocksSpeak;
    const g = agrees(tracked) ? styledLikeComparison(f, s, tracked) : agrees(ownName) || holdingsBeforeBroad ? null : compares(compared) ? compared : compares(broad) ? broad : null;
    const byTracked = agrees(tracked);
    const from = byTracked ? f.indexTracked : g === compared ? f.narrowIndex : f.broadIndex;
    if (g === 'INTL') {
      const own = from;
      const region = regionByHoldings(f, s);
      if (region) return { code: 'INTL_REGION', rule: 'index', reason: `Index fund tracking "${own}"; ${region}` };
      const ig = internationalGroup(f, s, byTracked ? own : null);
      return { code: ig.code, rule: 'index', reason: `Index fund tracking "${own}": ${ig.how}` };
    }
    const why = byTracked && g !== tracked ? `Index fund tracking "${from}"; its report compares it with "${f.narrowIndex}", and its stocks do not contradict that style`
      : g !== null && g === compared && !byTracked ? `Index fund; its report compares it with "${from}"` : `Index fund tracking "${from}"`;
    if (g) return allocationByHoldings(g, 'index', why) ?? bondFirst(g, why) ?? withSectorSource({ code: g, rule: 'index', reason: why }, { via: 'index', text: from });
    const byName = holdingsBeforeBroad || onlyStocksSaid(f.name) ? null : peerGroupForIndexName(f.name);
    if (byName === 'INTL' && agrees(byName)) {
      const region = regionByHoldings(f, s);
      if (region) return { code: 'INTL_REGION', rule: 'index', reason: `Index fund; ${region}` };
      const ig = internationalGroup(f, s, f.name);
      return { code: ig.code, rule: 'index', reason: `Index fund; group read from the fund name "${f.name}": ${ig.how}` };
    }
    if (byName && byName !== 'OTHER' && agrees(byName)) return allocationByHoldings(byName, 'index', `Index fund; group read from the fund name "${f.name}"`) ?? bondFirst(byName, `Index fund; group read from the fund name "${f.name}"`) ?? withSectorSource({ code: byName, rule: 'index', reason: `Index fund; group read from the fund name "${f.name}"` }, { via: 'index', text: f.name });
  }
  // 5. Sector and industry funds by name (holdings carry no industry codes in the public filings)
  const sector = sectorNamed(f.name, f.isIndex ? f.indexTracked : null);
  if (sector && (!m || m.equityPct >= 50 || (m.equityPct + m.bondPct + m.cashPct) < 50)) return { code: 'SECTOR', rule: 'name', reason: `"${sector}" in the fund's name${f.isIndex && f.indexTracked ? ' or index' : ''}: a sector or industry fund`, sectorSource: { via: 'name', text: f.name } };
  // 6. Active funds by the narrower index from the shareholder report
  let intermediateByIndex = false;
  // some families give every index of a report as an additional one: when a report names no other, the whole U.S. market
  // is the index it is shown against, and the fund's stocks say more
  const onlyWholeMarket = s.ownStocksBeforeWholeMarket === true && !f.isIndex && !!m && m.equityPct >= 50 && stocksSpeak && (!f.broadIndex || f.broadIndex === f.narrowIndex) && isWholeUsMarket(f.narrowIndex);
  if (f.narrowIndex && !onlyWholeMarket && !onlyStocksSaid(f.narrowIndex) && !(holdingsBeforeBroad && peerGroupForIndexName(f.narrowIndex) === 'US_LARGE_BLEND')) {
    const g = peerGroupForIndexName(f.narrowIndex);
    if (g === 'INTL' && compares(g)) {
      const region = regionByHoldings(f, s);
      if (region) return { code: 'INTL_REGION', rule: 'narrow-index', reason: `Additional index in the shareholder report: "${f.narrowIndex}"; ${region}` };
      if (m && m.emergingPct >= 50) return { code: 'EMERGING', rule: 'holdings', reason: `${m.emergingPct.toFixed(0)}% emerging-market issuers` };
      const ig = internationalGroup(f, s, f.narrowIndex);
      return { code: ig.code, rule: 'narrow-index', reason: `Additional index in the shareholder report: "${f.narrowIndex}": ${ig.how}` };
    }
    if ((g === 'BOND_CORE' || g === 'BOND_CORE_PLUS') && !f.isIndex && agrees(g) && m && m.bondPct >= 60 && m.equityPct < 10) intermediateByIndex = true;
    // a high-yield index beside a bond fund's own index says a part of what it holds, not what it is
    else if (g === 'BOND_HIGH_YIELD' && !f.isIndex && m && m.bondPct >= 60 && typeof f.highYieldPct === 'number' && f.highYieldPct < 15 && !/high[- ]?(yield|income)|loan|floating|junk/i.test(f.name ?? '')) { /* its holdings decide */ }
    else if (compares(g)) return ownStyle(f, s, g) ?? allocationByHoldings(g, 'narrow-index', `Additional index in the shareholder report: "${f.narrowIndex}"`) ?? highYieldBond(g, `Additional index in the shareholder report: "${f.narrowIndex}"`) ?? withSectorSource({ code: g, rule: 'narrow-index', reason: `Additional index in the shareholder report: "${f.narrowIndex}"` }, { via: 'narrow-index', text: f.narrowIndex });
  }
  // 7. Holdings-based classification
  if (!m) return { code: 'OTHER', rule: 'unassigned', reason: 'No holdings or index information' };
  const investable = m.equityPct + m.bondPct + m.cashPct;
  if (investable < 50) return { code: 'OTHER', rule: 'unassigned', reason: `Only ${investable.toFixed(0)}% in stocks, bonds and cash` };
  const equityShare = (m.equityPct / Math.max(1, m.equityPct + m.bondPct + (s.allocationShareBasis === 'stocks-bonds' ? 0 : m.cashPct))) * 100;
  if (ownCash >= 80 && m.equityPct < 5 && m.bondPct < 20 && (f.shortDerivCount ?? 0) > 0 && (f.equityDerivCount ?? 0) > 0) return { code: 'ALTERNATIVES', rule: 'holdings', reason: `${ownCash.toFixed(0)}% cash held against short equity derivative positions (an inverse fund)`, altSource: { via: 'inverse-holdings' } };
  if (ownCash >= 80 && m.equityPct < 5 && m.bondPct < 20) return { code: 'CASH', rule: 'holdings', reason: `${ownCash.toFixed(0)}% cash and short-term instruments` };
  // allocation funds: a real mix of stocks and bonds
  const allocationToday = m.equityPct >= 10 && m.bondPct >= 15 && equityShare < 88;
  const multiAsset = !allocationToday && s.allocationMultiAssetBand === true && m.equityPct >= 10 && m.bondPct >= s.allocationMultiAssetMinBondPct && investable >= s.allocationMultiAssetMinReadPct ? multiAssetNamed(f) : null;
  const banded = allocationToday || multiAsset ? allocationDecision(f, s, m) : null;
  if (banded && (allocationToday || banded.code.startsWith('ALLOC_'))) {
    const a = banded;
    if (!multiAsset) return a;
    const said = multiAsset.where === 'name' ? `"${multiAsset.word}" in its name` : `its index "${multiAsset.word}" is an allocation index`;
    const placedBy = a.code === 'ALLOC_GLOBAL' ? 'placed with the allocation funds by its stock and foreign shares, the over 85% band open to it' : 'placed in the allocation band for its stock share, the over 85% band included';
    return { ...a, reason: `${a.reason}; ${said}, read here as a fund investing in several asset classes: ${placedBy}` };
  }
  if (m.bondPct >= 60 && m.equityPct < 10) {
    if ((f.tipsPct ?? 0) >= 50) return { code: 'BOND_TIPS', rule: 'holdings', reason: `${f.tipsPct!.toFixed(0)}% inflation-protected bonds` };
    if ((f.muniPct ?? 0) >= 50) return { code: 'BOND_MUNI', rule: 'holdings', reason: `${f.muniPct!.toFixed(0)}% municipal bonds` };
    const hy = f.highYieldPct ?? null;
    if (hy !== null && hy >= 50) return { code: 'BOND_HIGH_YIELD', rule: 'holdings', reason: `${hy.toFixed(0)}% of bonds are bank loans or corporates with coupons of 6.5% or more (below-investment-grade proxy)` };
    if (f.highYieldHint && (hy === null || hy >= 25)) return { code: 'BOND_HIGH_YIELD', rule: 'holdings', reason: `High-yield or floating-rate fund by name${hy !== null ? `, ${hy.toFixed(0)}% of bonds in loans or high-coupon corporates` : ''}` };
    if (m.foreignPct >= BL.internationalMinPct) return { code: 'BOND_INTL', rule: 'holdings', reason: `${m.foreignPct.toFixed(0)}% foreign issuers${byCurrency}` };
    if (s.globalBondLine === true && m.foreignPct >= BL.foreignMinPct && saysForeignOwnWords(f)) return { code: 'BOND_INTL', rule: 'holdings', reason: `${m.foreignPct.toFixed(0)}% foreign issuers${byCurrency} and its name or index says it invests abroad: international and global bonds at ${BL.foreignMinPct}% or more, the line for global bond funds` };
    const bg = bondGroup(f, s, intermediateByIndex);
    return { code: bg.code, rule: 'holdings', reason: `${m.bondPct.toFixed(0)}% bonds: ${bg.how}` };
  }
  if (m.equityPct >= 50) {
    if (m.realEstatePct >= 50) return { code: 'REAL_ESTATE', rule: 'holdings', reason: `${m.realEstatePct.toFixed(0)}% real estate securities` };
    if (!segmentIndex && f.sectorTop && (f.sectorConcentration ?? 0) >= sectorLine(f.sectorTop)) return withSectorSource({ code: f.sectorTop === 'Real estate' ? 'REAL_ESTATE' : 'SECTOR', rule: 'holdings', reason: `${f.sectorConcentration!.toFixed(0)}% of stock holdings in one sector (${f.sectorTop})` }, { via: 'holdings' });
    if (m.emergingPct >= 50) return { code: 'EMERGING', rule: 'holdings', reason: `${m.emergingPct.toFixed(0)}% emerging-market issuers` };
    const usStocks = s.publishedRegionLines === true ? usShareOfStocks(f) : null;
    if (usStocks !== null) {
      if (usStocks < s.internationalStockMaxUsPct) {
        const under = `${besideLine(usStocks, s.internationalStockMaxUsPct)}% of its stocks are U.S. companies, under the ${s.internationalStockMaxUsPct}% ${s.calibratedPlacement === true ? 'line the placement formula uses for' : 'line for'} a foreign stock fund`;
        const region = regionByHoldings(f, s);
        if (region) return { code: 'INTL_REGION', rule: 'holdings', reason: `${under}; ${region}` };
        const ig = internationalGroup(f, s);
        return { code: ig.code, rule: 'holdings', reason: `${under}, ${m.emergingPct.toFixed(0)}% emerging: ${ig.how}` };
      }
      if (usStocks <= s.domesticStockMinUsPct) {
        // (a share just under the U.S. line, 74.8, is not printed as the line itself; the line is global, both ends
        // included)
        const us = usStocks === s.domesticStockMinUsPct ? usStocks.toFixed(0) : besideLine(usStocks, s.domesticStockMinUsPct);
        const decimals = us.includes('.') ? us.split('.')[1]!.length : 0;
        return { code: 'GLOBAL', rule: 'holdings', reason: `${us}% of its stocks are U.S. companies, ${(100 - usStocks).toFixed(decimals)}% foreign: global stocks, as ${s.calibratedPlacement === true ? 'the placement formula expects' : 'the lines expect'} a global stock fund to hold ${s.internationalStockMaxUsPct}% to ${s.domesticStockMinUsPct}% in U.S. stocks` };
      }
    } else if (m.foreignPct >= s.foreignMinPctForInternational) {
      const region = regionByHoldings(f, s);
      if (region) return { code: 'INTL_REGION', rule: 'holdings', reason: `${m.foreignPct.toFixed(0)}% foreign issuers; ${region}` };
      const ig = internationalGroup(f, s);
      return { code: ig.code, rule: 'holdings', reason: `${m.foreignPct.toFixed(0)}% foreign issuers, ${m.emergingPct.toFixed(0)}% emerging: ${ig.how}` };
    } else if (m.usPct < s.usMinPctForDomestic) return { code: 'GLOBAL', rule: 'holdings', reason: `${m.usPct.toFixed(0)}% U.S., ${m.foreignPct.toFixed(0)}% foreign` };
    const lt = f.longerTerm;
    const useLong = !!lt && lt.sizePercentile !== null && lt.sizePercentile !== undefined;
    const sizeP = useLong ? (lt!.sizePercentile as number) : f.sizePercentile;
    const styleS = useLong ? (lt!.styleScore ?? f.styleScore) : f.styleScore;
    const current = usBoxOf(f.currentGroup);
    const sizeM = s.peerChangeMarginPoints ?? 0; const styleM = s.peerChangeStyleMargin ?? 0;
    const size = sizeP === null ? 'LARGE' : sizeWithMargin(sizeP, s.sizeCutoffsPct, current?.size ?? null, sizeM);
    const centre = styleCentreFor(size, s.styleBlendCentres);
    let style = styleWithMargin(styleS, s.valueGrowthNeutralBand, centre, current && current.size === size ? current.style : null, styleM);
    const plainSize = sizeP === null ? 'LARGE' : sizeBucketFromPercentile(sizeP, s.sizeCutoffsPct);
    const plainStyle = styleBucketFromScore(styleS, s.valueGrowthNeutralBand, styleCentreFor(plainSize, s.styleBlendCentres));
    const held = current && (size !== plainSize || style !== plainStyle)
      ? `; kept ${boxWords(size, style)}: the position is not yet more than ${sizeM} percentile point${sizeM === 1 ? '' : 's'} or ${styleM} of style past the line (margin before a group changes)` : '';
    const named = styleNamed(f.name, f.narrowIndex);
    let evidence = '';
    if (named && named !== style && (styleS === null || (named === 'GROWTH' ? styleS >= centre : styleS <= centre))) { style = named; evidence = `; ${named.toLowerCase()} by its own name or index, which the holdings do not contradict`; }
    const fig = (p: number | null, t: number | null) => `size percentile ${p === null ? 'unknown' : p.toFixed(0)}, style score ${t === null ? 'unknown' : t.toFixed(2)}`;
    const basis = useLong ? `over ${lt!.styleReports} holdings reports (about three years, in today's terms) ${fig(sizeP, styleS)}; latest report ${fig(f.sizePercentile, f.styleScore)}` : `${fig(f.sizePercentile, f.styleScore)} (latest report; too few earlier reports on file for a three-year position)`;
    return { code: `US_${size}_${style}`, rule: 'holdings', reason: `U.S. stocks; ${basis} (blend is within ${s.valueGrowthNeutralBand.toFixed(2)} of ${centre.toFixed(2)} for this size)${evidence}${evidence ? '' : held}` };
  }
  return { code: 'OTHER', rule: 'unassigned', reason: `Mixed holdings: ${m.equityPct.toFixed(0)}% stocks, ${m.bondPct.toFixed(0)}% bonds, ${m.cashPct.toFixed(0)}% cash` };
}

export function consolidateGroups(
  counts: Record<string, number>,
  minFunds: number,
  parent: (code: string) => string | null,
  /** where a group goes when its parent cannot take it; only a group that has the minimum by itself is taken */
  otherwise: (code: string) => string | null = () => null,
): { merged: Record<string, string>; flagged: string[] } {
  const merged: Record<string, string> = {};
  const flagged: string[] = [];
  for (const [code, n] of Object.entries(counts)) {
    if (n >= minFunds) continue;
    const p = parent(code);
    const o = otherwise(code);
    if (p && (counts[p] ?? 0) + n >= minFunds) merged[code] = p;
    else if (o && (counts[o] ?? 0) >= minFunds) merged[code] = o;
    else flagged.push(code);
  }
  return { merged, flagged };
}

/**
 * Pure: the target-date group five years later. A target-date group under the minimum joins the group five years
 * earlier (parentGroup); the earliest year on file has none before it and joins the next one.
 */
export function laterTargetDateGroup(code: string): string | null {
  const m = /^TDF_(\d{4})$/.exec(code);
  return m ? `TDF_${Number(m[1]) + 5}` : null;
}

/** Parent group used when a group is too small. */
export function parentGroup(code: string): string | null {
  const m = /^US_(LARGE|MID|SMALL)_(VALUE|BLEND|GROWTH)$/.exec(code);
  if (m) return m[2] === 'BLEND' ? (m[1] === 'LARGE' ? null : 'US_LARGE_BLEND') : `US_${m[1]}_BLEND`;
  if (code.startsWith('TDF_')) {
    const v = Number(code.slice(4));
    if (v === 0) return null;
    return `TDF_${v - 5}`;
  }
  const map: Record<string, string | null> = {
    MONEY_MARKET: 'CASH', US_MID_BLEND: 'US_LARGE_BLEND', US_SMALL_BLEND: 'US_MID_BLEND', EMERGING: 'INTL_LARGE_BLEND', GLOBAL: 'US_LARGE_BLEND',
    INTL_LARGE_VALUE: 'INTL_LARGE_BLEND', INTL_LARGE_GROWTH: 'INTL_LARGE_BLEND', INTL_SMALL_MID_VALUE: 'INTL_SMALL_MID_BLEND', INTL_SMALL_MID_GROWTH: 'INTL_SMALL_MID_BLEND', INTL_SMALL_MID_BLEND: 'INTL_LARGE_BLEND', INTL_REGION: 'INTL_LARGE_BLEND', INTL_LARGE_BLEND: null,
    BOND_CORE_PLUS: 'BOND_CORE', BOND_CORPORATE: 'BOND_CORE', BOND_GOVERNMENT: 'BOND_CORE', ALLOC_GLOBAL: 'ALLOC_BALANCED',
    REAL_ESTATE: 'SECTOR', SECTOR: 'US_LARGE_BLEND', COMMODITIES: 'OTHER', ALTERNATIVES: 'OTHER', CONVERTIBLES: 'BOND_MULTISECTOR', BOND_SHORT: 'BOND_CORE', BOND_LONG: 'BOND_CORE', BOND_HIGH_YIELD: 'BOND_MULTISECTOR', BOND_TIPS: 'BOND_CORE',
    BOND_INTL: 'BOND_MULTISECTOR', BOND_MUNI: 'BOND_CORE', BOND_MULTISECTOR: 'BOND_CORE',
    BOND_MUNI_NATIONAL_SHORT: 'BOND_MUNI_NATIONAL_INTERMEDIATE', BOND_MUNI_NATIONAL_LONG: 'BOND_MUNI_NATIONAL_INTERMEDIATE', BOND_MUNI_NATIONAL_INTERMEDIATE: 'BOND_CORE',
    BOND_MUNI_STATE_SHORT: 'BOND_MUNI_NATIONAL_SHORT', BOND_MUNI_STATE_INTERMEDIATE: 'BOND_MUNI_NATIONAL_INTERMEDIATE', BOND_MUNI_STATE_LONG: 'BOND_MUNI_NATIONAL_LONG',
    BOND_MUNI_CA_INTERMEDIATE: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_CA_LONG: 'BOND_MUNI_STATE_LONG', BOND_MUNI_NY_INTERMEDIATE: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_NY_LONG: 'BOND_MUNI_STATE_LONG',
    BOND_MUNI_MA: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_MN: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_NJ: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_OH: 'BOND_MUNI_STATE_INTERMEDIATE', BOND_MUNI_PA: 'BOND_MUNI_STATE_INTERMEDIATE',
    BOND_MUNI_HIGH_YIELD: 'BOND_MUNI_NATIONAL_INTERMEDIATE',
    ...Object.fromEntries(SECTOR_GROUPS.filter((c) => c !== 'SECTOR').map((c) => [c, 'SECTOR'])),
    ...Object.fromEntries(ALT_GROUPS.filter((c) => c !== 'ALTERNATIVES').map((c) => [c, isTradingGroup(c) && c !== 'ALT_LEVERAGED_OTHER' ? 'ALT_LEVERAGED_OTHER' : 'ALTERNATIVES'])),
    PREFERRED: 'BOND_CORPORATE',
    ALT_MULTI_ASSET_OVERLAY: 'ALT_MACRO',
    ALLOC_TACTICAL: 'ALLOC_BALANCED',
    ALLOC_CONSERVATIVE: 'ALLOC_MODERATE', ALLOC_MODERATE: 'ALLOC_BALANCED',
    ALLOC_GROWTH: 'ALLOC_BALANCED', ALLOC_AGGRESSIVE: 'ALLOC_GROWTH', CASH: null, BOND_CORE: null, US_LARGE_BLEND: null, ALLOC_BALANCED: null, OTHER: null,
  };
  return map[code] ?? null;
}
