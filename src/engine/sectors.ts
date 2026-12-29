// Broad sectors from the SEC's Standard Industrial Classification codes. EDGAR assigns one SIC code to every registrant
// (free, in the company's filing index and in the financial statement data sets), which is the only industry code the
// public record carries for the companies that funds hold.
export type Sector =
  | 'Technology' | 'Health care' | 'Financials' | 'Energy' | 'Utilities' | 'Real estate' | 'Materials'
  | 'Industrials' | 'Consumer discretionary' | 'Consumer staples' | 'Communication';

export const SECTORS: Sector[] = ['Technology', 'Health care', 'Financials', 'Energy', 'Utilities', 'Real estate', 'Materials', 'Industrials', 'Consumer discretionary', 'Consumer staples', 'Communication'];

const inRange = (s: number, a: number, b: number) => s >= a && s <= b;

/**
 * Pure: the broad sector for a SIC code, or null when the code is unknown, blank or a holding company / fund shell (6770
 * blank checks, 6189 asset-backed, 6798 is a REIT and counts as real estate).
 */
export function sectorForSic(sic: number | string | null | undefined): Sector | null {
  const s = typeof sic === 'string' ? Number(sic) : sic;
  if (s === null || s === undefined || !Number.isFinite(s) || s <= 0) return null;
  // shells, blank checks, asset-backed issuers and trusts carry no industry
  if (s === 6770 || s === 6189 || s === 8880 || s === 8888 || s === 9995 || s === 6795) return null;
  // internet media and platforms file under 7370 (computer programming and data processing, n.e.c.): Alphabet, Meta and
  // the social and streaming platforms, which the usual broad schemes count as communication rather than technology
  if (s === 7370) return 'Communication';
  // real estate: REITs, operators, developers
  if (s === 6798 || inRange(s, 6500, 6553)) return 'Real estate';
  // technology: computers and office equipment, semiconductors and electronic components, software and computer services
  if (inRange(s, 3570, 3579) || inRange(s, 3670, 3679) || inRange(s, 7370, 7379) || s === 3661 || s === 3663 || s === 3669 || s === 3695 || s === 3812 || s === 3823 || s === 3825 || s === 3826 || s === 3827 || s === 3829 || s === 3861 || s === 7372 || s === 7373 || s === 7374) return 'Technology';
  // health care: drugs, medical devices and supplies, health services, laboratories
  if (inRange(s, 2830, 2836) || inRange(s, 3840, 3851) || inRange(s, 8000, 8099) || s === 5047 || s === 5122 || s === 8731) return 'Health care';
  // communication: telephone and broadcasting, cable, publishing, motion pictures, advertising
  if (inRange(s, 4810, 4899) || inRange(s, 2710, 2741) || inRange(s, 7810, 7841) || s === 7310 || s === 7311 || s === 7389) return 'Communication';
  // energy: oil and gas extraction and services, petroleum refining, pipelines, coal
  if (inRange(s, 1300, 1389) || inRange(s, 2900, 2999) || inRange(s, 4600, 4619) || inRange(s, 1200, 1241) || s === 5171 || s === 5172) return 'Energy';
  // utilities: electric, gas, water, sanitary
  if (inRange(s, 4900, 4991)) return 'Utilities';
  if (inRange(s, 6000, 6411) || inRange(s, 6700, 6799)) return 'Financials';
  // materials: metal mining, chemicals (not drugs), paper, glass, steel and other metals, building materials
  if (inRange(s, 1000, 1099) || inRange(s, 1400, 1499) || inRange(s, 2800, 2829) || inRange(s, 2840, 2899) || inRange(s, 2600, 2679) || inRange(s, 3200, 3299) || inRange(s, 3300, 3399) || inRange(s, 2400, 2439) || s === 3081 || s === 3086 || s === 3089) return 'Materials';
  // consumer staples: food, beverages, tobacco, household products, drug and grocery stores
  if (inRange(s, 2000, 2099) || inRange(s, 2100, 2199) || s === 2840 || s === 2841 || s === 2842 || s === 2844 || inRange(s, 5140, 5149) || inRange(s, 5400, 5499) || s === 5912 || s === 5411 || s === 5331 || s === 5399) return 'Consumer staples';
  // consumer discretionary: autos, apparel, furniture, leisure, retail, restaurants, hotels, personal services
  if (inRange(s, 2300, 2399) || inRange(s, 2500, 2599) || inRange(s, 3000, 3089) || inRange(s, 3100, 3199) || inRange(s, 3630, 3652) || inRange(s, 3710, 3716) || inRange(s, 3750, 3751) || inRange(s, 3900, 3999) || inRange(s, 5000, 5099) || inRange(s, 5100, 5199) || inRange(s, 5200, 5999) || inRange(s, 7000, 7299) || inRange(s, 7500, 7699) || inRange(s, 7900, 7999) || inRange(s, 5810, 5813)) return 'Consumer discretionary';
  // industrials: construction, machinery and equipment, aerospace, electrical equipment, transportation, wholesale
  // durables, business services
  if (inRange(s, 1500, 1799) || inRange(s, 3400, 3569) || inRange(s, 3580, 3629) || inRange(s, 3690, 3699) || inRange(s, 3720, 3749) || inRange(s, 3760, 3799) || inRange(s, 3800, 3839) || inRange(s, 3850, 3899) || inRange(s, 4000, 4599) || inRange(s, 4700, 4789) || inRange(s, 7300, 7369) || inRange(s, 7380, 7389) || inRange(s, 8700, 8744) || inRange(s, 2700, 2799) || inRange(s, 2200, 2299) || inRange(s, 2440, 2499) || inRange(s, 8100, 8699) || inRange(s, 8745, 8999) || inRange(s, 100, 999)) return 'Industrials';
  return null;
}

/** Pure: a company name reduced to its distinguishing words, for matching a holding's issuer name to a registrant. */
export function normalizeIssuerName(name: string | null | undefined): string | null {
  if (!name) return null;
  let s = name.toUpperCase().replace(/&AMP;/g, '&').replace(/&/g, ' AND ').replace(/[.,'`"()\[\]\/\\-]/g, ' ');
  // share-class and security descriptors that are not part of the company name
  s = s.replace(/\b(CLASS|CL|SERIES|SER) [A-Z0-9]{1,3}\b/g, ' ').replace(/\b(COMMON|ORDINARY|ORD|SHARES?|SHS|STOCK|STK|ADR|ADS|GDR|REG|REGISTERED|NEW|OLD|NPV|NON VOTING|VOTING|SPONSORED|UNSPONSORED|DEPOSITARY RECEIPTS?|REIT|USD|US|THE)\b/g, ' ');
  // corporate suffixes
  s = s.replace(/\b(INCORPORATED|INC|CORPORATION|CORP|COMPANY|CO|LIMITED|LTD|PLC|LLC|LP|L P|SA|S A|NV|N V|AG|SE|SPA|S P A|AB|AS|ASA|OYJ|BV|KK|KGAA|HOLDINGS?|HLDGS?|GROUP|GRP|TRUST|TR|PUBLIC|BHD|BERHAD|TBK|PT|PTE|GMBH|SARL|SAB DE CV|DE CV|CV|SAB)\b/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s.length >= 3 ? s : null;
}
