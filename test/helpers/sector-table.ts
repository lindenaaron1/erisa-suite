import type { FundFacts } from '../../src/engine/classify.js';

type Mix = NonNullable<FundFacts['mix']>;
export const mix = (o: Partial<Mix> = {}): Mix => ({ equityPct: 97, bondPct: 0, cashPct: 3, otherPct: 0, usPct: 98, foreignPct: 2, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
export const facts = (over: Partial<FundFacts>): FundFacts => ({
  name: 'Test Fund', isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null,
  mix: mix(), sizePercentile: 10, styleScore: 0, avgYearsToMaturity: null, highYieldPct: null, highYieldHint: false, muniPct: null, tipsPct: null,
  sectorConcentration: null, sectorTop: null, durationYears: null, derivCount: 0, equityDerivCount: 0, commodityDerivCount: 0, shortDerivCount: 0, holdingsCount: 100,
  ...over,
} as FundFacts);

export interface TableRow { id: string; f: Partial<FundFacts>; off: string; want: string }

const bonds = mix({ equityPct: 0, bondPct: 96, cashPct: 4 });

export const SECTOR_TABLE: TableRow[] = [
  { id: 'commodity gold', f: { name: 'Acme Gold and Precious Metals Fund', mix: mix({ equityPct: 90, cashPct: 10 }) }, off: 'SECTOR', want: 'SECTOR_PRECIOUS_METALS' },
  { id: 'commodity crude oil', f: { name: 'Acme Global Crude Oil Fund', mix: mix({ equityPct: 60, cashPct: 40 }) }, off: 'SECTOR', want: 'SECTOR_ENERGY' },
  { id: 'commodity bitcoin', f: { name: 'Acme Bitcoin Fund', mix: mix({ equityPct: 80, cashPct: 20 }) }, off: 'SECTOR', want: 'SECTOR_DIGITAL_ASSETS' },
  { id: 'commodity agriculture', f: { name: 'Acme Agriculture Fund', mix: mix({ equityPct: 70, cashPct: 30 }) }, off: 'SECTOR', want: 'SECTOR' },
  { id: 'name software', f: { name: 'Acme Select Software and IT Services Portfolio' }, off: 'SECTOR', want: 'SECTOR_TECHNOLOGY' },
  { id: 'name health care', f: { name: 'Acme Health Care Fund' }, off: 'SECTOR', want: 'SECTOR_HEALTH' },
  { id: 'name pharmaceuticals index', f: { name: 'Acme Pharmaceuticals ETF', isIndex: true, mix: mix({ equityPct: 89, cashPct: 11 }), sizePercentile: 87, styleScore: 0.18 }, off: 'SECTOR', want: 'SECTOR_HEALTH' },
  { id: 'name MLP and energy infrastructure', f: { name: 'Acme MLP & Energy Infrastructure ETF', isIndex: true }, off: 'SECTOR', want: 'SECTOR_ENERGY_LP' },
  { id: 'name infrastructure', f: { name: 'Acme Global Listed Infrastructure Portfolio' }, off: 'SECTOR', want: 'SECTOR_INFRASTRUCTURE' },
  { id: 'name utilities', f: { name: 'Acme Utilities Fund' }, off: 'SECTOR', want: 'SECTOR_UTILITIES' },
  { id: 'name banking', f: { name: 'Acme Select Banking Portfolio' }, off: 'SECTOR', want: 'SECTOR_FINANCIAL' },
  { id: 'name natural resources, energy holdings', f: { name: 'Acme Select Natural Resources Portfolio', sectorTop: 'Energy', sectorConcentration: 81 }, off: 'SECTOR', want: 'SECTOR_ENERGY' },
  { id: 'name natural resources, materials holdings', f: { name: 'Acme Natural Resources Fund', sectorTop: 'Materials', sectorConcentration: 60 }, off: 'SECTOR', want: 'SECTOR_NATURAL_RESOURCES' },
  { id: 'name gold miners, broad S&P 500 index', f: { name: 'Acme Gold Miners ETF', isIndex: true, indexTracked: 'S&P 500 Total Return Index' }, off: 'SECTOR', want: 'SECTOR_PRECIOUS_METALS' },
  { id: 'name bitcoin miners', f: { name: 'Acme Bitcoin Miners ETF', isIndex: true }, off: 'SECTOR', want: 'SECTOR_DIGITAL_ASSETS' },
  { id: 'name copper miners, materials holdings', f: { name: 'Acme Copper Miners ETF', isIndex: true, sectorTop: 'Materials', sectorConcentration: 85 }, off: 'SECTOR', want: 'SECTOR_NATURAL_RESOURCES' },
  { id: 'name two groups', f: { name: 'Acme Health Care and Technology Fund', sectorTop: 'Technology', sectorConcentration: 60 }, off: 'SECTOR', want: 'SECTOR' },
  { id: 'name water, industrials holdings', f: { name: 'Acme Water Resources Fund', sectorTop: 'Industrials', sectorConcentration: 72 }, off: 'SECTOR', want: 'SECTOR_INDUSTRIALS' },
  { id: 'name consumer staples', f: { name: 'Acme Consumer Staples Fund' }, off: 'SECTOR', want: 'SECTOR_CONSUMER_STAPLES' },
  { id: 'name consumer discretionary', f: { name: 'Acme Consumer Discretionary Fund' }, off: 'SECTOR', want: 'SECTOR_CONSUMER_DISCRETIONARY' },
  { id: 'name communication services', f: { name: 'Acme Communication Services Fund' }, off: 'SECTOR', want: 'SECTOR_COMMUNICATIONS' },
  { id: 'name sponsor word removed', f: { name: 'Lincoln Financial Global Technology Fund' }, off: 'SECTOR', want: 'SECTOR_TECHNOLOGY' },
  { id: 'name blockchain', f: { name: 'Acme Blockchain Economy ETF', isIndex: true }, off: 'SECTOR', want: 'SECTOR_DIGITAL_ASSETS' },
  { id: 'name aerospace and defense', f: { name: 'Acme Aerospace & Defense ETF', isIndex: true }, off: 'SECTOR', want: 'SECTOR_INDUSTRIALS' },
  { id: 'name cannabis, no holdings sector', f: { name: 'Acme Cannabis ETF', isIndex: true }, off: 'SECTOR', want: 'SECTOR' },
  { id: 'name cannabis, real estate holdings', f: { name: 'Acme Cannabis Fund', sectorTop: 'Real estate', sectorConcentration: 75 }, off: 'SECTOR', want: 'SECTOR' },
  { id: 'name cannabis, energy 70.0', f: { name: 'Acme Cannabis Fund', sectorTop: 'Energy', sectorConcentration: 70 }, off: 'SECTOR', want: 'SECTOR_ENERGY' },
  { id: 'name cannabis, energy 69.9', f: { name: 'Acme Cannabis Fund', sectorTop: 'Energy', sectorConcentration: 69.9 }, off: 'SECTOR', want: 'SECTOR' },
  { id: 'tracked index semiconductor', f: { name: 'Acme Sector ETF', isIndex: true, indexTracked: 'PHLX Semiconductor Sector Index' }, off: 'SECTOR', want: 'SECTOR_TECHNOLOGY' },
  { id: 'broad index health care', f: { name: 'Acme Sector ETF', isIndex: true, indexTracked: 'Proprietary Composite', broadIndex: 'S&P Health Care Select Sector Index' }, off: 'SECTOR', want: 'SECTOR_HEALTH' },
  { id: 'additional index technology', f: { name: 'Acme Opportunity Fund', narrowIndex: 'S&P North American Technology Sector Index' }, off: 'SECTOR', want: 'SECTOR_TECHNOLOGY' },
  { id: 'Select Sector materials', f: { name: 'The Materials Select Sector SPDR Fund', isIndex: true, indexTracked: 'Materials Select Sector Index' }, off: 'SECTOR', want: 'SECTOR_NATURAL_RESOURCES' },
  { id: 'holdings health care', f: { name: 'Breakthrough Medicine Fund', sectorTop: 'Health care', sectorConcentration: 82 }, off: 'SECTOR', want: 'SECTOR_HEALTH' },
  { id: 'holdings technology, unrecognized index', f: { name: 'Smart Theme Index Fund', isIndex: true, indexTracked: 'Proprietary Theme Composite', sectorTop: 'Technology', sectorConcentration: 71 }, off: 'SECTOR', want: 'SECTOR_TECHNOLOGY' },
  { id: 'holdings technology, Dow Jones broad index', f: { name: 'Acme Innovators Fund', broadIndex: 'Dow Jones Industrial Average', sectorTop: 'Technology', sectorConcentration: 72 }, off: 'SECTOR', want: 'SECTOR_TECHNOLOGY' },
  { id: 'holdings energy 70.0', f: { name: 'Acme Fund', sectorTop: 'Energy', sectorConcentration: 70 }, off: 'SECTOR', want: 'SECTOR_ENERGY' },
  { id: 'holdings gold name off the commodity path', f: { name: 'Acme Global Gold Equity Fund', sectorTop: 'Materials', sectorConcentration: 85 }, off: 'SECTOR', want: 'SECTOR_PRECIOUS_METALS' },
  { id: 'not: REIT fund', f: { name: 'Acme REIT Index Fund', isIndex: true, indexTracked: 'MSCI US IMI Real Estate 25/50 Index', mix: mix({ realEstatePct: 97 }) }, off: 'REAL_ESTATE', want: 'REAL_ESTATE' },
  { id: 'not: growth fund 65% technology', f: { name: 'Acme Growth Fund', sectorTop: 'Technology', sectorConcentration: 65, styleScore: 0.3 }, off: 'US_LARGE_GROWTH', want: 'US_LARGE_GROWTH' },
  { id: 'not: holdings energy 69.9', f: { name: 'Acme Fund', sectorTop: 'Energy', sectorConcentration: 69.9 }, off: 'US_LARGE_BLEND', want: 'US_LARGE_BLEND' },
  { id: 'not: growth index fund 74% technology', f: { name: 'Acme Large Growth Index Fund', isIndex: true, indexTracked: 'Russell 1000 Growth Index', sectorTop: 'Technology', sectorConcentration: 74 }, off: 'US_LARGE_GROWTH', want: 'US_LARGE_GROWTH' },
  { id: 'not: 3X technology bull', f: { name: 'Acme Daily Technology Bull 3X Shares', isIndex: true }, off: 'ALTERNATIVES', want: 'ALTERNATIVES' },
  { id: 'not: municipal fund', f: { name: 'Acme Tax-Free Bond Fund', mix: bonds, muniPct: 99, avgYearsToMaturity: 14 }, off: 'BOND_MUNI_NATIONAL_LONG', want: 'BOND_MUNI_NATIONAL_LONG' },
  { id: 'not: convertible fund', f: { name: 'Acme Convertible Securities Fund', mix: mix({ equityPct: 20, bondPct: 75, cashPct: 5 }) }, off: 'CONVERTIBLES', want: 'CONVERTIBLES' },
  { id: 'not: gold trust', f: { name: 'Acme Gold Trust', mix: mix({ equityPct: 0, cashPct: 5, otherPct: 95 }) }, off: 'COMMODITIES', want: 'COMMODITIES' },
  { id: 'not: energy bond fund', f: { name: 'Acme Energy Income Bond Fund', mix: bonds, avgYearsToMaturity: 7, durationYears: 5 }, off: 'BOND_CORE', want: 'BOND_CORE' },
];
