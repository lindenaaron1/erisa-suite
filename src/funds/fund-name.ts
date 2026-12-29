// The SEC's lists name some funds by their number only: until a report brings the name, a plain stand-in is shown.

/** Pure: the fund's name, or "Unnamed fund (TICKER)". */
export function fundName(name: string | null | undefined, ticker: string | null | undefined, id: string): string {
  return name?.trim() || `Unnamed fund (${ticker || id})`;
}

/** The same in SQL: `f` is the funds table, `sc` the share classes, `id` what to show without a ticker. */
export function fundNameSql(o: { f?: string; sc?: string; id: string }): string {
  return `COALESCE(NULLIF(btrim(${o.f ?? 'f'}.name), ''), 'Unnamed fund (' || COALESCE(${o.sc ?? 'sc'}.ticker, ${o.id}) || ')')`;
}

/**
 * The text a search looks through: the fund's name, share class and ticker, and its company, which many funds don't have
 * in their name. American Funds is the name on the funds of Capital Research and Management.
 */
export const SEARCH_TEXT_SQL = `concat_ws(' ', f.name, sc.class_name, sc.ticker, f.adviser_name, CASE WHEN f.adviser_name ILIKE 'capital research and management%' THEN 'American Funds' END)`;

/** The words of a search as patterns: every word must stand somewhere in the text, in any order. */
export const searchPatterns = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean).slice(0, 12).map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);
