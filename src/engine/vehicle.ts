/** A share class name that says it is the exchange-traded class ("ETF Shares", "ETF Class", "ETF"). */
export const ETF_CLASS_NAME = /\bETF\b/i;

/**
 * Whether a share class is an ETF, from its series' mark, its own name and its siblings' names. Null when the series'
 * mark is unknown.
 */
export function classIsEtf(seriesIsEtf: boolean | null | undefined, className: string | null | undefined, siblingNames: ReadonlyArray<string | null | undefined>): boolean | null {
  if (seriesIsEtf === null || seriesIsEtf === undefined) return null;
  if (!seriesIsEtf) return false;
  if (className && ETF_CLASS_NAME.test(className)) return true;
  return !siblingNames.some((n) => !!n && ETF_CLASS_NAME.test(n));
}

/**
 * The class's vehicle: 'etf' or 'mutual_fund' for a registered fund by classIsEtf; a manual entry's own vehicle as
 * stored.
 */
export function classVehicle(seriesVehicle: string | null | undefined, isEtfClass: boolean | null): string | null {
  if (seriesVehicle !== 'etf' && seriesVehicle !== 'mutual_fund') return seriesVehicle ?? null;
  if (isEtfClass === null) return seriesVehicle;
  return isEtfClass ? 'etf' : 'mutual_fund';
}

export function classIsEtfSql(sc = 'sc', f = 'f'): string {
  return `(CASE WHEN ${f}.is_etf IS NULL THEN NULL WHEN ${f}.is_etf = false THEN false WHEN ${sc}.class_name ~* '\\mETF\\M' THEN true ELSE NOT EXISTS (SELECT 1 FROM share_classes etf_sib WHERE etf_sib.series_id = ${sc}.series_id AND etf_sib.class_id <> ${sc}.class_id AND etf_sib.class_name ~* '\\mETF\\M') END)`;
}

/** The class's vehicle in SQL, as classVehicle. */
export function classVehicleSql(sc = 'sc', f = 'f'): string {
  return `(CASE WHEN ${f}.vehicle IN ('etf', 'mutual_fund') AND ${f}.is_etf IS NOT NULL THEN CASE WHEN ${classIsEtfSql(sc, f)} THEN 'etf' ELSE 'mutual_fund' END ELSE ${f}.vehicle END)`;
}
