// Pasted fund lists: turn free text (one ticker per line, comma separated, copied out of a recordkeeper's menu with
// names and percentages) into a clean list of tickers or SEC class IDs. Pure; no database.

const CLASS_ID = /^C\d{9}$/i;
const SERIES_ID = /^S\d{9}$/i;
// Mutual fund tickers are five letters ending in X; ETF tickers are one to five letters; some carry a dot or dash suffix
// (BRK.B). Manual-fund identifiers are allowed up to 12 characters.
const TICKER = /^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/;
const MANUAL_ID = /^[A-Z0-9]{3,12}$/;

/**
 * Pure: a stock holding's ticker as the SEC's company list writes it, so the holding can be matched to its company.
 * Filers write a share class with a slash or a dot ("BRK/B", "BRK.B") where the SEC list has a dash ("BRK-B"), and some
 * add a U.S. exchange code ("NVDA US", "AMZN UW").
 */
export function stockTickerForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim().toUpperCase().replace(/\s+U[SNWQAR]$/, '');
  const m = /^([A-Z]{1,6})[/.]([A-Z]{1,2})$/.exec(t);
  return m ? `${m[1]}-${m[2]}` : t;
}
export const stockTickerSql = (col: string): string => `regexp_replace(regexp_replace(upper(trim(${col})), '\\s+U[SNWQAR]$', ''), '^([A-Z]{1,6})[/.]([A-Z]{1,2})$', '\\1-\\2')`;

export interface ParsedToken { token: string; kind: 'ticker' | 'class' | 'series' | 'manual' }

/**
 * A filed ticker field as a ticker: 1 to 6 letters, parentheses and spaces stripped; placeholders ("N/A", "NONE") and
 * internal codes are null.
 */
export function cleanTicker(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.replace(/[()\s]/g, '').toUpperCase();
  return /^[A-Z]{1,6}$/.test(t) && t !== 'NONE' && t !== 'NA' ? t : null;
}

/**
 * Pure: the text is a plain list of identifiers a person typed, not a menu copied with names and percentages: every
 * piece could be an identifier and none is a word that fund names carry.
 */
export function isPlainList(text: string): boolean {
  const pieces = text.split(/[\s,;|/]+/).filter(Boolean);
  return pieces.length > 0 && pieces.every((p) => /^[A-Za-z][A-Za-z0-9.-]{0,11}$/.test(p)) && !/\b(funds?|index|trust|class|shares?)\b/i.test(text);
}

/**
 * Pure: a pasted text as identifiers, in order, without doubles. In a plain list small letters count as tickers, and
 * the pieces that cannot be an identifier come back in `skipped` (in capitals), so the person is told that nothing
 * was found for them. A copied menu has no skipped pieces: its other words are the funds' names.
 */
export function readTickerList(text: string): { tokens: ParsedToken[]; skipped: string[] } {
  const out: ParsedToken[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const plain = isPlainList(text);
  const push = (token: string, kind: ParsedToken['kind']) => { if (!seen.has(token)) { seen.add(token); out.push({ token, kind }); } };
  const skip = (token: string) => { if (plain && !seen.has(token) && !skipped.includes(token)) skipped.push(token); };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    // In a pasted menu the tickers are upper case while the fund names are mixed case, so on a mixed-case line only
    // all-caps words count; a ticker in parentheses, "(RGAGX)", wins outright.
    const lineAllCaps = !/[a-z]/.test(line);
    const paren = [...line.matchAll(/\(([A-Za-z]{2,5}(?:[.-][A-Za-z]{1,2})?)\)/g)].map((m) => m[1]!.toUpperCase()).filter((t) => TICKER.test(t) && !STOP_WORDS.has(t));
    if (paren.length) { for (const t of paren) push(t, 'ticker'); continue; }
    const pieces = line.split(/[,\t;|/]+|\s+/).filter(Boolean);
    const single = pieces.length === 1; // a lone token is a ticker whatever its case
    for (const piece of pieces) {
      const raw = piece.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, '');
      const t = raw.toUpperCase();
      if (!t) continue;
      if (CLASS_ID.test(t)) { push(t, 'class'); continue; }
      if (SERIES_ID.test(t)) { push(t, 'series'); continue; }
      if (/^\d+(\.\d+)?%?$/.test(t)) continue; // percentages and numbers
      const allCaps = !/[a-z]/.test(raw);
      if (TICKER.test(t) && t.length >= 2 && !STOP_WORDS.has(t) && (lineAllCaps || allCaps || single || plain)) { push(t, 'ticker'); continue; }
      if (/^[A-Z]+[0-9]+[A-Z0-9]*$/.test(t) && MANUAL_ID.test(t) && (allCaps || plain)) { push(t, 'manual'); continue; } // CIT-style identifiers such as RET2040
      skip(t);
    }
  }
  return { tokens: out, skipped };
}

/** Split pasted text into candidate identifiers, in order, without duplicates. */
export function parseTickerList(text: string): ParsedToken[] {
  return readTickerList(text).tokens;
}

// Common words that look like tickers when a line of names is pasted.
const STOP_WORDS = new Set(['FUND', 'FUNDS', 'TDF', 'MMF', 'NAV', 'YTD', 'QTR', 'YR', 'YRS', 'BP', 'USD', 'LLC', 'INC', 'CO', 'LP', 'TR', 'CL', 'SH', 'SHS', 'INDEX', 'CLASS', 'SHARE', 'SHARES', 'INST', 'ADMIRAL', 'INVESTOR', 'THE', 'AND', 'OF', 'TRUST', 'BOND', 'STOCK', 'GROWTH', 'VALUE', 'TOTAL', 'US', 'USA', 'CORE', 'PLUS', 'INCOME', 'EQUITY', 'CAP', 'MID', 'SMALL', 'LARGE', 'INTL', 'INT', 'TARGET', 'RET', 'MARKET', 'MONEY', 'GOV', 'GOVT', 'TIPS', 'REIT', 'ETF', 'MF', 'CIT', 'SV', 'PCT', 'BPS', 'ER', 'NET', 'GROSS', 'TIER', 'ROLE', 'NAME', 'TICKER', 'MENU', 'YES', 'NO', 'NA', 'N', 'A', 'I', 'R', 'K', 'Z', 'Y', 'INV', 'ADM', 'SEL', 'SVC', 'ADV', 'RETAIL', 'PLAN', 'QDIA', 'DATE', 'SERIES', 'BLEND', 'ALL', 'WORLD', 'GLOBAL', 'EMERGING', 'MARKETS', 'DEVELOPED', 'HIGH', 'YIELD', 'SHORT', 'LONG', 'TERM', 'REAL', 'ESTATE', 'STABLE', 'PRESERVATION', 'CAPITAL', 'ANNUAL', 'FEE', 'FEES', 'OPTION', 'OPTIONS', 'LINEUP', 'WITH', 'FOR', 'BY', 'TO', 'IN', 'ON', 'AT', 'VS', 'OR', 'PER', 'FROM']);

/** Only the plain tickers from a parsed list. */
export function tickersOnly(tokens: ParsedToken[]): string[] {
  return tokens.filter((t) => t.kind === 'ticker' || t.kind === 'manual').map((t) => t.token);
}

export interface FundFlags { is_target_date?: boolean | null; is_money_market?: boolean | null; is_index?: boolean | null; name?: string | null; vehicle?: string | null; manual_fund_type?: string | null }
export type FundType = 'active' | 'index' | 'cash' | 'target_date';

export function inferFundType(f: FundFlags): FundType {
  if (f.manual_fund_type && ['active', 'index', 'cash', 'target_date'].includes(f.manual_fund_type)) return f.manual_fund_type as FundType;
  if (f.is_target_date) return 'target_date';
  if (f.vehicle === 'stable_value' || f.is_money_market) return 'cash';
  if (/target\s*(date|retirement)|retirement\s*20\d\d|lifepath|freedom\s*20\d\d|smartretirement/i.test(f.name ?? '') && /20\d\d|income/i.test(f.name ?? '')) return 'target_date';
  if (/money market|stable value|capital preservation|treasury only|cash reserves/i.test(f.name ?? '')) return 'cash';
  if (f.is_index) return 'index';
  return 'active';
}

/** The target-date suite name: the fund name without its vintage or the word Fund. */
export function suiteNameOf(name: string | null | undefined): string | null {
  if (!name) return null;
  const s = name.replace(/\b(19|20)\d\d\b/g, ' ').replace(/\b(income|today)\b/gi, ' ').replace(/\b(fund|portfolio|trust|series|class|shares?|inv|investor|admiral|institutional|inst|adm|k|r\d|i)\b/gi, ' ').replace(/[-–:,()]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s || null;
}
