// Which of the index names in a fund's filings is shown and used as its index. A report often gives several: the index
// of the whole market, an index of the fund's own part of it, and names its tables only use inside the file.
import { query, type Queryable } from '../db/pool.js';
import { isWholeUsMarket, saysOnlyStocks, segmentNamed } from '../engine/classify.js';

export interface IndexName { index_kind: string; index_name: string }

/** A pattern of texts that are a footnote, a kind of return or a mark inside the file, not an index. */
export const NOT_AN_INDEX_NAME = String.raw`^based ?on|market price|\mnav\M|after tax|before tax|sales charge`;
/** A mark of the file's own tables ("Index34Member", "cik0000000000_SP500Index311Member") or the fund's own line at market prices ("Acme Value ETF Market"). */
export const FILE_MARK = '^(cik[0-9]+_|index_|index[0-9]+)|member$|etf[ (]*(at )?market( price\\)?)?$';

const WHOLE_MARKET = /broad market|aggregate|universal|total (stock )?market|acwi|msci world|wilshire/i;
/** The world index in words. A comparison made for the fund ("60% MSCI All Country World Index / 40% ...") is not one market. */
const WORLD_IN_WORDS = /all country world|\bac world\b/i;
const MIXED = /\d ?%|\bblended\b/i;
/** What a name of an index says besides the index: "Total Return", "TR USD", a trade mark. */
const BESIDES = /[®™℠]|\b(total return|gross|net|tr|usd|unhedged|price)\b/gi;
/** The name of a whole market comes after a narrower one of the same report. "S&P 500 Dividend Aristocrats" is narrower. */
const whole = (name: string): boolean => ((WHOLE_MARKET.test(name) || (WORLD_IN_WORDS.test(name) && !MIXED.test(name))) && !/\b(growth|value)\b/i.test(name)) || isWholeUsMarket(name.replace(BESIDES, ' ').replace(/\s+/g, ' '));

const COMMON = new Set(['the', 'and', 'index', 'fund', 'funds', 'etf', 'trust', 'total', 'return', 'net', 'gross', 'usd', 'inc', 'with', 'no', 'series', 'portfolio']);
const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().replace(/\b(large|mid|small|micro|mega)-?cap\b/g, '$1 cap').split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !COMMON.has(w)));
/** How many words an index name shares with the name of the fund. */
function shared(name: string, fund: string): number {
  const own = wordsOf(fund);
  return [...wordsOf(name)].filter((w) => own.has(w)).length;
}

/** The first of the names by the figures given for each, smallest first; names that are equal stay in their order. */
function firstBy(names: IndexName[], figures: (n: IndexName) => number[]): string | null {
  let best: { name: string; at: number[] } | null = null;
  for (const n of names) {
    const at = figures(n);
    const i = best ? at.findIndex((x, k) => x !== best!.at[k]) : 0;
    if (!best || (i >= 0 && at[i]! < best.at[i]!)) best = { name: n.index_name, at };
  }
  return best?.name ?? null;
}

/**
 * Pure: the narrower index of a report, from its additional indexes, the newest first. One that only says that it holds
 * stocks comes after one that says more.
 */
export function narrowIndexOf(names: IndexName[]): string | null {
  return firstBy(names.filter((n) => n.index_kind === 'additional'), (n) => [whole(n.index_name) ? 1 : 0, saysOnlyStocks(n.index_name) ? 1 : 0]);
}

/**
 * Pure: the index an index fund follows, from all names of its filings, the newest first. The additional indexes of the
 * report come first, then those of the prospectus, then the broad one. Before the whole market comes a broad index that
 * names a part of it: in the fund's own words, or beside the whole market as the additional one. Some companies file the
 * fund's own index as the broad one and one to compare it with as the additional one: a broad index in the fund's own words
 * then comes first of all. A broad index does so only while no other name of the filings says more of the fund's words:
 * "Bloomberg US Treasury Index" stands behind "Bloomberg US Treasury 10 Year Duration Index" of the prospectus. Among
 * equals the one that shares most words with the fund's name.
 */
export function trackedIndexOf(names: IndexName[], fund: string): string | null {
  const besideWhole = names.some((n) => n.index_kind === 'additional' && whole(n.index_name));
  const part = (name: string): boolean => /^US_(?!LARGE_BLEND)/.test(segmentNamed(name) ?? '');
  const mostShared = (kind: string): number => Math.max(0, ...names.filter((n) => n.index_kind === kind).map((n) => shared(n.index_name, fund)));
  const prospectus = mostShared('prospectus');
  const ownBroad = (n: IndexName): boolean => n.index_kind === 'broad' && !whole(n.index_name) && ((shared(n.index_name, fund) >= 2 && shared(n.index_name, fund) >= prospectus) || (besideWhole && part(n.index_name)));
  const compared = mostShared('additional');
  const ownWords = (n: IndexName): boolean => n.index_kind === 'broad' && !whole(n.index_name) && shared(n.index_name, fund) >= Math.max(3, compared + 2, prospectus);
  const place = (n: IndexName): number => (ownWords(n) ? -1 : n.index_kind === 'additional' ? (whole(n.index_name) ? 2 : 0) : ownBroad(n) ? 1 : n.index_kind === 'prospectus' ? 3 : 4);
  return firstBy(names, (n) => [place(n), -shared(n.index_name, fund), saysOnlyStocks(n.index_name) ? 1 : 0, whole(n.index_name) ? 1 : 0]);
}

/** The part of a question that leaves out names no index has; $1 is `NOT_AN_INDEX_NAME`, $2 `FILE_MARK`. */
const CAN_BE_TRACKED = `n.index_kind IN ('additional', 'prospectus', 'broad') AND n.index_name ~ '[a-z]' AND length(n.index_name) >= 6 AND n.index_name !~* $1 AND n.index_name !~* $2`;
export const NEWEST_FIRST = 'COALESCE(n.filed, n.period_end) DESC NULLS LAST, n.loaded_at DESC, n.index_name';

/** The names of one fund, or of every index fund, that can be the index it follows. `real` is one more condition on n. */
export function namesToFollow(db: Queryable, seriesId: string | null, real: string): Promise<Array<IndexName & { series_id: string; fund: string }>> {
  return query(
    `SELECT n.series_id, f.name AS fund, n.index_kind, n.index_name FROM index_names n JOIN funds f ON f.series_id = n.series_id
     WHERE ${CAN_BE_TRACKED} AND ${real} AND (($3::text IS NULL AND f.is_index IS TRUE) OR n.series_id = $3) ORDER BY n.series_id, ${NEWEST_FIRST}`, [NOT_AN_INDEX_NAME, FILE_MARK, seriesId], db);
}
