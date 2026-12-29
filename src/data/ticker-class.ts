/**
 * Which share class a ticker means when several on file carry it: an active fund's before one that has closed, then an
 * ETF's, then the lowest number. Whoever stores something under a ticker and whoever reads it use this one order, so both
 * mean the same class. `fund` and `cls` are the names of the two tables in the query.
 */
export const tickerClassOrder = (fund = 'f', cls = 'sc'): string => `(${fund}.status = 'active') IS TRUE DESC, (${fund}.is_etf IS TRUE) DESC, ${cls}.class_id`;
