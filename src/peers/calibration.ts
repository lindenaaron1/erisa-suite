import type { Settings } from '../config/settings.js';

export const CALIBRATED_LINES = {
  valueGrowthNeutralBand: 0.12,
  allocationGlobalMinForeignPct: 25,
  allocationGlobalNamedMinForeignPct: 15,
  domesticStockMinUsPct: 80,
  internationalStockMaxUsPct: 25,
  intlLargeMaxPct: 80,
  intlStyleNeutralBand: 0.3,
  bondCorePlusMinPct: 6,
  bondMultisectorMinPlusPct: 25,
  bondMultisectorMinHighYieldPct: 25,
  bondCorporateMinPct: 60,
  globalBondMinForeignPct: 25,
} as const;
export const STYLE_CENTRE_SHIFT = -0.04;
/** the line among sector groups only (the entry into the sector funds keeps peers.sectorMinPct) */
export const CALIBRATED_SECTOR_SPLIT_PCT = 60;

type Peers = Settings['peers'];
/** The score job's style lines: the placement of the peer run in use decides. */
export function styleLinesFor<P extends Peers>(peers: P, runSettings: Record<string, unknown> | null | undefined): P {
  if (runSettings?.calibratedPlacement !== true) return peers;
  const c = withCalibratedLines({ ...peers, calibratedPlacement: true });
  const num = (k: string) => (typeof runSettings[k] === 'number' ? (runSettings[k] as number) : undefined);
  const stored = Object.fromEntries(['valueGrowthNeutralBand', 'intlLargeMaxPct', 'intlStyleNeutralBand'].map((k) => [k, num(k)]).filter(([, v]) => v !== undefined));
  return { ...c, ...stored };
}

export function withCalibratedLines<P extends Peers>(s: P): P {
  if (s.calibratedPlacement !== true) return s;
  const c = s.styleBlendCentres;
  const shift = (x: number) => Math.round((x + STYLE_CENTRE_SHIFT) * 1000) / 1000;
  return { ...s, ...CALIBRATED_LINES, sectorSplitMinPct: CALIBRATED_SECTOR_SPLIT_PCT, ...(c ? { styleBlendCentres: { large: shift(c.large), mid: shift(c.mid), small: shift(c.small) } } : {}) };
}

const STOP = new Set(['FUND', 'FUNDS', 'ETF', 'TRUST', 'THE', 'OF', 'AND', '&', 'CLASS', 'INC', 'PORTFOLIO', 'SERIES', 'SHARES', 'I', 'A', 'C', 'R6', 'INSTITUTIONAL', 'INVESTOR', 'ADMIRAL', 'INDEX']);
/** a name's words and two-word phrases, upper case */
export function nameTokens(name: string | null | undefined): Set<string> {
  const w = String(name ?? '').toUpperCase().replace(/[^A-Z0-9&\-+/ ]/g, ' ').split(/\s+/).filter((x) => x && !STOP.has(x));
  const out = new Set(w);
  for (let i = 0; i + 1 < w.length; i++) out.add(`${w[i]} ${w[i + 1]}`);
  return out;
}

export const LEARNED_WORDS: ReadonlyArray<readonly [string, string]> = [
  ["BUFFER -", "ALT_DEFINED_OUTCOME"],
  ["MONEY MARKET", "MONEY_MARKET"],
  ["VEST U", "ALT_DEFINED_OUTCOME"],
  ["MARKETS EQUITY", "EMERGING"],
  ["INNOVATOR U", "ALT_DEFINED_OUTCOME"],
  ["POWER BUFFER", "ALT_DEFINED_OUTCOME"],
  ["GOVERNMENT MONEY", "MONEY_MARKET"],
  ["ALLIANZIM U", "ALT_DEFINED_OUTCOME"],
  ["MODERATE BUFFER", "ALT_DEFINED_OUTCOME"],
  ["LEVERAGE", "ALT_LEVERAGED_EQUITY"],
  ["LEVERAGE 2X", "ALT_LEVERAGED_EQUITY"],
  ["2050", "TDF_2050"],
  ["OCTOBER", "ALT_DEFINED_OUTCOME"],
  ["2065", "TDF_2065"],
  ["PROTECTION -", "ALT_DEFINED_OUTCOME"],
  ["PGIM S&P", "ALT_DEFINED_OUTCOME"],
  ["2045", "TDF_2045"],
  ["2030", "TDF_2030"],
  ["2040", "TDF_2040"],
  ["2055", "TDF_2055"],
  ["2035", "TDF_2035"],
  ["COMMODITY", "COMMODITIES"],
  ["JANUARY", "ALT_DEFINED_OUTCOME"],
  ["JULY", "ALT_DEFINED_OUTCOME"],
  ["APRIL", "ALT_DEFINED_OUTCOME"],
  ["2060", "TDF_2060"],
  ["- OCTOBER", "ALT_DEFINED_OUTCOME"],
  ["2070", "TDF_2070"],
  ["EQUITY BUFFER", "ALT_DEFINED_OUTCOME"],
  ["500 BUFFER", "ALT_DEFINED_OUTCOME"],
  ["2025", "TDF_2025"],
  ["COMMODITY STRATEGY", "COMMODITIES"],
  ["- JULY", "ALT_DEFINED_OUTCOME"],
  ["- JANUARY", "ALT_DEFINED_OUTCOME"],
  ["- APRIL", "ALT_DEFINED_OUTCOME"],
  ["SEPTEMBER", "ALT_DEFINED_OUTCOME"],
  ["DECEMBER", "ALT_DEFINED_OUTCOME"],
  ["MAX", "ALT_DEFINED_OUTCOME"],
  ["MAX BUFFER", "ALT_DEFINED_OUTCOME"],
  ["JUNE", "ALT_DEFINED_OUTCOME"],
  ["MARCH", "ALT_DEFINED_OUTCOME"],
  ["WEEKLYPAY", "ALT_LEVERAGED_OTHER"],
  ["2020", "TDF_2020"],
  ["MARKETS DEBT", "BOND_INTL"],
  ["EQUITY DEFINED", "ALT_DEFINED_OUTCOME"],
  ["DEFINED PROTECTION", "ALT_DEFINED_OUTCOME"],
  ["ASIA", "INTL_REGION"],
  ["- SEPTEMBER", "ALT_DEFINED_OUTCOME"],
  ["NOVEMBER", "ALT_DEFINED_OUTCOME"],
  ["- DECEMBER", "ALT_DEFINED_OUTCOME"],
  ["FEBRUARY", "ALT_DEFINED_OUTCOME"],
  ["MAY", "ALT_DEFINED_OUTCOME"],
  ["2X SHORT", "ALT_INVERSE_EQUITY"],
  ["- JUNE", "ALT_DEFINED_OUTCOME"],
  ["- MARCH", "ALT_DEFINED_OUTCOME"],
  ["ALT", "ALT_DEFINED_OUTCOME"],
  ["STRUCTURED ALT", "ALT_DEFINED_OUTCOME"],
  ["ALT PROTECTION", "ALT_DEFINED_OUTCOME"],
  ["LOCAL", "BOND_INTL"],
  ["AUGUST", "ALT_DEFINED_OUTCOME"],
  ["DEEP BUFFER", "ALT_DEFINED_OUTCOME"],
  ["- NOVEMBER", "ALT_DEFINED_OUTCOME"],
  ["SOS", "ALT_DEFINED_OUTCOME"],
  ["PACER SWAN", "ALT_DEFINED_OUTCOME"],
  ["SWAN SOS", "ALT_DEFINED_OUTCOME"],
  ["YIELD CORPORATE", "BOND_HIGH_YIELD"],
  ["- AUGUST", "ALT_DEFINED_OUTCOME"],
  ["- FEBRUARY", "ALT_DEFINED_OUTCOME"],
  ["- MAY", "ALT_DEFINED_OUTCOME"],
  ["EQUITY MODERATE", "ALT_DEFINED_OUTCOME"],
  ["BUFFER 12", "ALT_DEFINED_OUTCOME"],
  ["PENNSYLVANIA", "BOND_MUNI_PA"],
  ["INTERNATIONAL BOND", "BOND_INTL"],
  ["2015", "TDF_2015"],
  ["REIT", "REAL_ESTATE"],
  ["BUFFER10", "ALT_DEFINED_OUTCOME"],
  ["MID-CAP GROWTH", "US_MID_GROWTH"],
  ["1X", "ALT_INVERSE_EQUITY"],
  ["BEAR 1X", "ALT_INVERSE_EQUITY"],
  ["FRANKLIN FTSE", "INTL_REGION"],
  ["BUFFER 20", "ALT_DEFINED_OUTCOME"],
  ["12 -", "ALT_DEFINED_OUTCOME"],
  ["OUTCOME", "ALT_DEFINED_OUTCOME"],
  ["AUTOCALLABLE", "ALT_DERIVATIVE_INCOME"],
  ["JERSEY", "BOND_MUNI_NJ"],
  ["NEW JERSEY", "BOND_MUNI_NJ"],
  ["2010", "TDF_2010"],
  ["ALTERNATIVES", "ALT_MULTISTRATEGY"],
  ["INNOVATOR INTERNATIONAL", "ALT_DEFINED_OUTCOME"],
  ["VEST NASDAQ-100", "ALT_DEFINED_OUTCOME"],
  ["EX-CHINA", "EMERGING"],
  ["MARKETS BOND", "BOND_INTL"],
  ["SCIENCES", "SECTOR_HEALTH"],
  ["GLOBAL ALLOCATION", "ALLOC_GLOBAL"],
  ["ULTRASECTOR", "ALT_LEVERAGED_EQUITY"],
  ["ULTRASECTOR PROFUND", "ALT_LEVERAGED_EQUITY"],
  ["DEVELOPED POWER", "ALT_DEFINED_OUTCOME"],
  ["EQUITY DEEP", "ALT_DEFINED_OUTCOME"],
  ["SOS MODERATE", "ALT_DEFINED_OUTCOME"],
  ["ENHANCE", "ALT_DEFINED_OUTCOME"],
  ["ENHANCE MODERATE", "ALT_DEFINED_OUTCOME"],
  ["20 -", "ALT_DEFINED_OUTCOME"],
  ["MARKETS EX-CHINA", "EMERGING"],
  ["TREASURY MONEY", "MONEY_MARKET"],
  ["GLOBAL INFRASTRUCTURE", "SECTOR_INFRASTRUCTURE"],
  ["MUNICIPAL MONEY", "MONEY_MARKET"],
  ["MARKETS LOCAL", "BOND_INTL"],
  ["LOCAL CURRENCY", "BOND_INTL"],
  ["CAP POWER", "ALT_DEFINED_OUTCOME"],
  ["BUFFER20", "ALT_DEFINED_OUTCOME"],
  ["EQUITY ENHANCE", "ALT_DEFINED_OUTCOME"],
  ["- 1", "ALT_DEFINED_OUTCOME"],
  ["1 YR", "ALT_DEFINED_OUTCOME"],
  ["TRUESHARES STRUCTURED", "ALT_DEFINED_OUTCOME"],
  ["STRUCTURED OUTCOME", "ALT_DEFINED_OUTCOME"],
  ["DUAL", "ALT_DEFINED_OUTCOME"],
  ["EQUITY DUAL", "ALT_DEFINED_OUTCOME"],
  ["DUAL DIRECTIONAL", "ALT_DEFINED_OUTCOME"],
  ["SPDR PREMIUM", "ALT_DERIVATIVE_INCOME"],
  ["BUFFER", "ALT_DEFINED_OUTCOME"],
  ["MONEY", "MONEY_MARKET"],
  ["BULL 2X", "ALT_LEVERAGED_EQUITY"],
  ["ALLIANZIM", "ALT_DEFINED_OUTCOME"],
  ["2X LONG", "ALT_LEVERAGED_EQUITY"],
  ["STRUCTURED", "ALT_DEFINED_OUTCOME"],
  ["YIELDBOOST", "ALT_DERIVATIVE_INCOME"],
  ["GRANITESHARES YIELDBOOST", "ALT_DERIVATIVE_INCOME"],
  ["ESTATE SECURITIES", "REAL_ESTATE"],
  ["GLOBAL EQUITY", "GLOBAL"],
  ["INDIA", "INTL_REGION"],
];

export function learnedWordGroup(name: string | null | undefined, code: string, classOf: (code: string) => string | null): { word: string; group: string } | null {
  const cls = classOf(code);
  if (!cls || cls === 'target_date' || cls === 'cash') return null;
  const tk = nameTokens(name);
  // "Markets Equity" was learned from emerging-market funds; "Developed Markets Equity" and "International Markets
  // Equity" are other markets
  const otherMarkets = /\b(?:developed|international) markets equity\b/i.test(name ?? '');
  const hit = LEARNED_WORDS.find(([w]) => tk.has(w) && !(otherMarkets && w === 'MARKETS EQUITY'));
  if (!hit || hit[1] === code || classOf(hit[1]) !== cls) return null;
  return { word: hit[0], group: hit[1] };
}
