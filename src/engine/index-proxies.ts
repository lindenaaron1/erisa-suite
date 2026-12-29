// Index name -> the ETF that tracks that same index, for the index-fund tests (3-year shortfall and tracking error).
// This is separate from the peer-group benchmark used for alpha, because the 0.35%-a-year test only makes sense against
// the fund's own index. Pure.

/** `words`: words that may stand in a name of this same index although its label here doesn't have them. */
export interface IndexProxy { match: RegExp; not?: RegExp; ticker: string; index: string; words?: string }

/**
 * Pure: an entry whose fund follows a different index (its label says "stands in"). Its result is shown for information
 * only and never decides an index test.
 */
export const isStandIn = (p: { index: string }): boolean => /stands in/i.test(p.index);

/** Pure: every dash and minus sign read as a hyphen, so "1–3 Year" (an en dash) is "1-3 Year". */
export const normalizeDashes = (s: string): string => s.replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-');

export const INDEX_PROXIES: IndexProxy[] = [
  // completion and extended-market indexes (the U.S. market without the S&P 500) come first: their names also contain
  // "total stock market", and a total-market fund is not their index
  { match: /s&p completion/i, ticker: 'VXF', index: 'S&P Completion' },
  { match: /completion|extended market/i, ticker: 'VXF', index: 'S&P Completion (stands in for other U.S. completion and extended-market indexes)' },
  { match: /s&p 500 value/i, ticker: 'IVE', index: 'S&P 500 Value' },
  { match: /s&p 500 growth/i, ticker: 'IVW', index: 'S&P 500 Growth' },
  { match: /s&p 500(?!.*(value|growth|equal|low vol|dividend))/i, ticker: 'IVV', index: 'S&P 500' },
  { match: /s&p (mid[- ]?cap )?400 value/i, ticker: 'IJJ', index: 'S&P MidCap 400 Value' },
  { match: /s&p (mid[- ]?cap )?400 growth/i, ticker: 'IJK', index: 'S&P MidCap 400 Growth' },
  { match: /s&p (mid[- ]?cap )?400/i, ticker: 'IJH', index: 'S&P MidCap 400' },
  { match: /s&p (small[- ]?cap )?600 value/i, ticker: 'IJS', index: 'S&P SmallCap 600 Value' },
  { match: /s&p (small[- ]?cap )?600 growth/i, ticker: 'IJT', index: 'S&P SmallCap 600 Growth' },
  { match: /s&p (small[- ]?cap )?600/i, ticker: 'IJR', index: 'S&P SmallCap 600' },
  { match: /s&p (total market|tmi)/i, ticker: 'ITOT', index: 'S&P Total Market' },
  { match: /s&p 900 value/i, ticker: 'IUSV', index: 'S&P 900 Value' },
  { match: /s&p 900 growth/i, ticker: 'IUSG', index: 'S&P 900 Growth' },
  { match: /russell 1000 value/i, ticker: 'IWD', index: 'Russell 1000 Value' },
  { match: /russell 1000 growth/i, ticker: 'IWF', index: 'Russell 1000 Growth' },
  { match: /russell 1000(?!.*(value|growth))/i, ticker: 'IWB', index: 'Russell 1000' },
  { match: /russell mid[- ]?cap value/i, ticker: 'IWS', index: 'Russell Midcap Value' },
  { match: /russell mid[- ]?cap growth/i, ticker: 'IWP', index: 'Russell Midcap Growth' },
  { match: /russell mid[- ]?cap/i, ticker: 'IWR', index: 'Russell Midcap' },
  { match: /russell 2000 value/i, ticker: 'IWN', index: 'Russell 2000 Value' },
  { match: /russell 2000 growth/i, ticker: 'IWO', index: 'Russell 2000 Growth' },
  { match: /russell 2000(?!.*(value|growth))/i, ticker: 'IWM', index: 'Russell 2000' },
  { match: /russell 3000 value/i, ticker: 'IUSV', index: 'Russell 3000 Value (S&P 900 Value stands in)' },
  { match: /russell 3000 growth/i, ticker: 'IUSG', index: 'Russell 3000 Growth (S&P 900 Growth stands in)' },
  { match: /russell 3000/i, ticker: 'IWV', index: 'Russell 3000' },
  // CRSP size and style indexes, each with the fund that tracks it
  { match: /crsp (u\.?s\.? )?large[- ]?cap growth/i, ticker: 'VUG', index: 'CRSP US Large Cap Growth' },
  { match: /crsp (u\.?s\.? )?large[- ]?cap value/i, ticker: 'VTV', index: 'CRSP US Large Cap Value' },
  { match: /crsp (u\.?s\.? )?large[- ]?cap/i, ticker: 'VV', index: 'CRSP US Large Cap' },
  { match: /crsp (u\.?s\.? )?mid[- ]?cap growth/i, ticker: 'VOT', index: 'CRSP US Mid Cap Growth' },
  { match: /crsp (u\.?s\.? )?mid[- ]?cap value/i, ticker: 'VOE', index: 'CRSP US Mid Cap Value' },
  { match: /crsp (u\.?s\.? )?mid[- ]?cap/i, ticker: 'VO', index: 'CRSP US Mid Cap' },
  { match: /crsp (u\.?s\.? )?small[- ]?cap growth/i, ticker: 'VBK', index: 'CRSP US Small Cap Growth' },
  { match: /crsp (u\.?s\.? )?small[- ]?cap value/i, ticker: 'VBR', index: 'CRSP US Small Cap Value' },
  { match: /crsp (u\.?s\.? )?small[- ]?cap/i, ticker: 'VB', index: 'CRSP US Small Cap' },
  { match: /dow jones u\.?s\.? total stock market|crsp us total market|wilshire 5000|total (u\.?s\.? )?(stock )?market|u\.?s\.? total investable market/i, ticker: 'VTI', index: 'CRSP US Total Market (stands in for other total-market indexes)' },
  { match: /fidelity global ex u\.?s\.? index/i, ticker: 'VXUS', index: 'FTSE Global All Cap ex US (stands in for the Fidelity Global ex U.S. Index)' },
  { match: /msci eafe value/i, ticker: 'EFV', index: 'MSCI EAFE Value' },
  { match: /msci eafe growth/i, ticker: 'EFG', index: 'MSCI EAFE Growth' },
  { match: /nasdaq[- ]?100/i, ticker: 'QQQ', index: 'Nasdaq-100' },
  // real estate: each index with its own fund; the MSCI US REIT Index and the Dow Jones Select indexes have no entry (no
  // fund here tracks them)
  { match: /msci u\.?s\.? (imi|investable market) real estate/i, ticker: 'VNQ', index: 'MSCI US Investable Market Real Estate 25/50', words: 'imi' },
  { match: /dow jones u\.?s\.? real estate/i, ticker: 'IYR', index: 'Dow Jones U.S. Real Estate' },
  { match: /ftse developed all cap ex[- ]?u\.?s/i, ticker: 'VEA', index: 'FTSE Developed All Cap ex US' },
  { match: /ftse all[- ]world ex[- ]?u\.?s/i, not: /small/i, ticker: 'VEU', index: 'FTSE All-World ex US' },
  { match: /ftse developed ex[- ]?u\.?s/i, not: /small/i, ticker: 'VEA', index: 'FTSE Developed All Cap ex US (stands in for FTSE Developed ex US)' },
  { match: /ftse emerging/i, ticker: 'VWO', index: 'FTSE Emerging Markets All Cap China A Inclusion' },
  { match: /ftse global all cap ex[- ]?u\.?s/i, ticker: 'VXUS', index: 'FTSE Global All Cap ex US' },
  { match: /msci eafe(?!.*small)/i, not: /minimum vol|quality|momentum|esg|screened|select|\bimi\b/i, ticker: 'EFA', index: 'MSCI EAFE' },
  { match: /msci eafe small/i, ticker: 'SCZ', index: 'MSCI EAFE Small Cap' },
  { match: /msci emerging markets (imi|investable market)/i, ticker: 'IEMG', index: 'MSCI Emerging Markets IMI', words: 'investable market' },
  { match: /msci emerging markets/i, not: /small|value|growth|minimum vol|quality|momentum|esg|screened|select|asia|latin|europe|\bex\b/i, ticker: 'EEM', index: 'MSCI Emerging Markets' },
  { match: /msci acwi ex[- ]?usa? (imi|investable market)/i, ticker: 'IXUS', index: 'MSCI ACWI ex USA IMI', words: 'investable market' },
  { match: /msci acwi ex[- ]?usa?/i, ticker: 'ACWX', index: 'MSCI ACWI ex USA' },
  { match: /msci acwi(?! ex)/i, not: /\bimi\b|small|value|growth|minimum vol|low carbon|quality|momentum|esg|screened|select|real estate/i, ticker: 'ACWI', index: 'MSCI ACWI' },
  { match: /msci world(?! ex)/i, not: /real estate|small|value|growth|minimum vol|quality|momentum|esg|screened|select/i, ticker: 'URTH', index: 'MSCI World' },
  { match: /bloomberg (barclays )?(u\.?s\.? )?aggregate( bond)?( float adjusted)?/i, ticker: 'AGG', index: 'Bloomberg U.S. Aggregate' },
  { match: /bloomberg.*(government|gov)\/credit[^,;]*\b1-5 (year|yr)|bloomberg.*\b1-5 (year|yr)[^,;]*(government|gov)\/credit/i, ticker: 'BSV', index: 'Bloomberg U.S. 1-5 Year Government/Credit', words: 'gov' },
  { match: /bloomberg.*(tips|inflation[- ](protected|linked)).*0-5 (year|yr)|bloomberg.*0-5 (year|yr).*(tips|inflation[- ](protected|linked))/i, ticker: 'VTIP', index: 'Bloomberg U.S. TIPS 0-5 Year', words: 'treasury inflation protected linked securities' },
  { match: /(tips|inflation[- ](protected|linked)).*0-5 (year|yr)|0-5 (year|yr).*(tips|inflation[- ](protected|linked))/i, ticker: 'STIP', index: 'ICE U.S. Treasury 0-5 Year Inflation Linked Bond', words: 'bofa protected securities tips' },
  { match: /bloomberg (barclays )?(u\.?s\.? )?(treasury )?inflation[- ](protected|linked)|tips/i, not: /\d+\s*-\s*\d+\s*(year|yr)|\d+\+\s*(year|yr)/i, ticker: 'SCHP', index: 'Bloomberg U.S. Treasury Inflation-Protected Securities (Series-L)', words: 'linked tips' },
  { match: /treasury[^,;]*\b1-3 (year|yr)|\b1-3 (year|yr)[^,;]*treasury/i, not: /inflation|tips/i, ticker: 'SHY', index: 'ICE U.S. Treasury 1-3 Year', words: 'bloomberg bofa ftse solactive' },
  { match: /bloomberg (barclays )?(u\.?s\.? )?1-3 year (government\/credit|gov\/credit|treasury)/i, ticker: 'SHY', index: 'ICE U.S. Treasury 1-3 Year (stands in)' },
  { match: /bloomberg (barclays )?(u\.?s\.? )?(corporate )?high[- ]yield/i, ticker: 'HYG', index: 'Markit iBoxx USD Liquid High Yield (stands in)' },
  { match: /bloomberg (barclays )?(u\.?s\.? )?long (government\/credit|credit|treasury)|20\+ year treasury/i, ticker: 'TLT', index: 'ICE U.S. Treasury 20+ Year (stands in)' },
  { match: /bloomberg (barclays )?global aggregate ex[- ]?usd(?=.*\bhedged)/i, ticker: 'BNDX', index: 'Bloomberg Global Aggregate ex-USD Hedged' },
  { match: /bloomberg[^,;]*(1-3 month[^,;]*(treasury bill|t-bill)|(treasury bill|t-bill)[^,;]*1-3 month)/i, ticker: 'BIL', index: 'Bloomberg 1-3 Month T-Bill', words: 'treasury' },
  { match: /t-bill|treasury bill/i, ticker: 'BIL', index: 'Bloomberg 1-3 Month T-Bill (stands in for other Treasury bill indexes)' },
  // the all-maturity Treasury fund stands in only for an all-maturity government index: a named maturity band has no
  // entry here
  { match: /bloomberg (barclays )?(u\.?s\.? )?(government|treasury)(?!.*inflation)/i, not: /\d+\s*-\s*\d+\s*(year|yr)|\d+\+\s*(year|yr)|\bstrips\b|floating|duration|intermediate|short|long|\/credit|\bbills?\b|\bmonths?\b/i, ticker: 'GOVT', index: 'ICE U.S. Treasury Core (stands in)' },
  { match: /bloomberg (barclays )?(u\.?s\.? )?(mbs|mortgage)/i, ticker: 'MBB', index: 'Bloomberg U.S. MBS', words: 'mortgage backed securities' },
  { match: /bloomberg (barclays )?(u\.?s\.? )?corporate/i, not: /intermediate|short|long|\d\s*-\s*\d+\s*(year|yr)|\b20\d\d\b|aaa|maturity|high[- ]yield/i, ticker: 'LQD', index: 'Markit iBoxx USD Liquid Investment Grade (stands in)' },
  { match: /bloomberg (barclays )?municipal/i, ticker: 'MUB', index: 'ICE AMT-Free US National Municipal (stands in)' },
];

/**
 * An index built on another index by a strategy or a variation (covered calls on the S&P 500, a duration-targeted
 * Treasury index, an "enhanced yield" aggregate, a local-currency version) is a different index: the plain index's fund
 * is not its proxy, so such a name gets none.
 */
const DERIVED_INDEX = /buy[- ]?write|put[- ]?write|collar|buffer|protective put|tail risk|risk managed|covered call|leveraged|inverse|\b[23]x\b|enhanced|\bduration\b|local currency|ex[- ]china|high beta|low volatility|equal weight/i;

/** Words that say nothing about which index it is: how its return is counted, how it is capped for a fund, who spliced it. */
const PLAIN_WORDS = new Set('the index indexes indices total return returns tr ntr gtr nr nd net gross reinvested price only usd us unhedged stock stocks composite float adjusted ric capped 40 act daily barclays spliced blended sm tm r'.split(' '));
const BOND_WORDS = new Set(['bond', 'bonds']);
const BOND_INDEX = /treasury|aggregate|government|mbs|tips|t-bill|inflation/i;
/** Words a fund adds to the name of its index. */
const FUND_WORDS = new Set('etf et fund funds trust portfolio account master series class profund equity exchange traded v.i.s v.i vis vi'.split(' '));
/** Words before the index in a fund's name that make it another fund than one that simply follows that index. */
const OTHER_FUND = /ultra|\b(short|inverse|bear|hedged|equal|equally|weighted|screened|esg|select|climate|sustainable|ibonds|term|income|yield|dividend|active|international|buffered?|ex)\b/i;

/** Pure: a name without codes, marks and remarks in brackets; a remark that changes the index ("Hedged") stays. */
export const indexNameInWords = (s: string): string => normalizeDashes(s)
  .replace(/&amp;/gi, '&').replace(/&#x?[0-9a-f]+;|&[a-z]+;|[\u00ae\u2120\u2122\u00a9\u00a0]/gi, ' ').replace(/(?<=[a-z)])(?:SM|TM)\b/g, ' ')
  .replace(/\(([^)]*)\)/g, (_, x: string) => (/\bhedged|equal[- ]weight/i.test(x) ? ` ${x} ` : ' '))
  .replace(/\s+/g, ' ').trim().replace(/(\bindex) \d{1,3}$/i, '$1'); // the number of a footnote

const wordsOf = (s: string): string[] => s.toLowerCase().replace(/\bu\.?\s?s\.?(?:a\.?)?(?=[^a-z]|$)/g, 'us').replace(/\b(mid|small|large)[- ]cap/g, '$1cap').replace(/\b(?:years|yrs?)\b/g, 'year')
  .split(/[\s,;:/-]+/).map((w) => w.replace(/^[."']+|[."']+$/g, '')).filter(Boolean);

/** Pure: does a name hold nothing but this index, in other words: no word that makes it a variation of the index? */
function sameIndex(name: string, p: IndexProxy, more: ReadonlySet<string> | null = null): boolean {
  const own = new Set([...wordsOf(p.index.replace(/[()]/g, ' ')), ...(p.words ?? '').split(' ')]);
  return wordsOf(name).every((w) => own.has(w) || PLAIN_WORDS.has(w) || (BOND_WORDS.has(w) && BOND_INDEX.test(p.index)) || more?.has(w) === true);
}

export interface IndexFund { ticker: string; index: string; standIn: boolean }

/** The entry for a name. `variation`: the name holds an index of the table, but as a part of another index. */
function find(name: string | null | undefined, isFundName: boolean): { fund: IndexFund | null; variation: boolean } {
  // "S&P 500 Index/SSGA Large Cap Index" is one fund's index of today and the ones before it
  const s = name ? indexNameInWords(name).split(/\bindex ?\//i)[0]! : '';
  if (!s) return { fund: null, variation: false };
  if (DERIVED_INDEX.test(s)) return { fund: null, variation: true };
  for (const p of INDEX_PROXIES) {
    const m = p.match.exec(s);
    if (!m || p.not?.test(s)) continue;
    const standIn = isStandIn(p);
    // an ETF on a different index decides nothing anyway
    const same = standIn || (isFundName ? !OTHER_FUND.test(s.slice(0, m.index)) && sameIndex(s.slice(m.index), p, FUND_WORDS) : sameIndex(s, p));
    return same ? { fund: { ticker: p.ticker, index: p.index, standIn }, variation: false } : { fund: null, variation: true };
  }
  return { fund: null, variation: false };
}

/**
 * Pure: the ETF that tracks the named index, or null when none is known. The whole name counts: "S&P 500 Momentum Index"
 * or "Russell 1000 Technology Index" is another index than the one it is built on, and a fund on it would fail a tracking
 * test against the plain index's ETF however well it follows its own.
 */
export const indexProxyFor = (indexName: string | null | undefined): IndexFund | null => find(indexName, false).fund;

/**
 * Pure: the ETF that tracks a fund's index: by the index on file; by the fund's own name ("iShares Russell 2000 ETF") only
 * when no index is on file or the one on file isn't in the table at all.
 */
export function indexProxyOfFund(f: { index: string | null | undefined; name: string | null | undefined }): IndexFund | null {
  const byIndex = find(f.index, false);
  return byIndex.fund ?? (byIndex.variation ? null : find(f.name, true).fund);
}

/** Pure: is this ETF one that the table gives (and so one that the program, not a person, may have chosen)? */
export const isTableEtf = (ticker: string): boolean => INDEX_PROXIES.some((p) => p.ticker === ticker);
