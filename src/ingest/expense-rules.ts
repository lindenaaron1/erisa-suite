import type { Settings } from '../config/settings.js';

/** How far two figures of a fee table may be apart and still agree (0.0005 = 0.05 percentage points; each line is rounded to 0.01). */
export const FEE_TABLE_LINE = 0.0005;
/** A yearly cost of 15% or more after the waiver is a figure in the wrong unit (0.45 written for 0.45%), not a cost. The total before a waiver can be that high in a fund's first year. */
export const FEE_TABLE_MOST = 0.15;
/** The same slip shows lower down when the management fee alone is that high (0.05 written for 0.05%, read as 5%): no fund on file asks 4% for its management. */
export const FEE_TABLE_FEE_MOST = 0.04;

export interface ExpenseRuleOpts {
  /** data.expenseGrossLessWaiver: no net ratio but a waiver line: the gross less the waiver */
  grossLessWaiver: boolean;
  /** data.expenseWaiverEndDropped: a waiver whose stated end date has passed: the gross */
  waiverEndDropped: boolean;
}

/** The two rules' settings, read from the settings in force. */
export function expenseRuleOpts(s: Settings): ExpenseRuleOpts {
  return { grossLessWaiver: s.data.expenseGrossLessWaiver === true, waiverEndDropped: s.data.expenseWaiverEndDropped === true };
}

/**
 * Pure: the SQL expression for a fee table row's figure, with `alias` the row's table alias ('' for none). The waiver is
 * stored with either sign (filers write it as a negative line or as a positive amount), so its size is abs(waiver); a
 * waiver no smaller than the gross ratio is taken as a misfiled line and not used. "Has passed" is read against the
 * database's date on the day of the load (CURRENT_DATE): the rule takes effect at the next risk/return load after the
 * end date.
 */
export function classExpenseFigureSql(alias: string, o: ExpenseRuleOpts): string {
  const c = (col: string) => (alias ? `${alias}.${col}` : col);
  const base = `COALESCE(${c('net_expense_ratio')}, ${c('gross_expense_ratio')})`;
  const whens: string[] = [];
  if (o.waiverEndDropped) whens.push(`WHEN ${c('waiver_end_date')} < CURRENT_DATE AND ${c('gross_expense_ratio')} IS NOT NULL THEN ${c('gross_expense_ratio')}`);
  if (o.grossLessWaiver) whens.push(`WHEN ${c('net_expense_ratio')} IS NULL AND ${c('gross_expense_ratio')} IS NOT NULL AND COALESCE(${c('waiver')}, 0) <> 0 AND abs(${c('waiver')}) < ${c('gross_expense_ratio')} THEN ${c('gross_expense_ratio')} - abs(${c('waiver')})`);
  // no net figure and a total no fund can ask: what the waiver leaves of it
  if (!o.grossLessWaiver) whens.push(`WHEN ${c('net_expense_ratio')} IS NULL AND ${c('gross_expense_ratio')} >= ${FEE_TABLE_MOST} AND abs(COALESCE(${c('waiver')}, 0)) < ${c('gross_expense_ratio')} THEN ${c('gross_expense_ratio')} - abs(COALESCE(${c('waiver')}, 0))`);
  // a net figure of zero that its own table contradicts: the total less the waiver is what the table says
  whens.push(`WHEN ${c('net_expense_ratio')} = 0 AND ${c('gross_expense_ratio')} - abs(COALESCE(${c('waiver')}, 0)) > ${FEE_TABLE_LINE} THEN ${c('gross_expense_ratio')} - abs(COALESCE(${c('waiver')}, 0))`);
  return `(CASE ${whens.join(' ')} ELSE ${base} END)`;
}

/** Pure: the same rule on one fee table's figures (for the tests); `today` is YYYY-MM-DD. */
export function classExpenseFigure(t: { net: number | null; gross: number | null; waiver: number | null; waiverEnd: string | null }, o: ExpenseRuleOpts, today: string): number | null {
  if (o.waiverEndDropped && t.waiverEnd !== null && t.waiverEnd < today && t.gross !== null) return t.gross;
  if (o.grossLessWaiver && t.net === null && t.gross !== null && t.waiver !== null && t.waiver !== 0 && Math.abs(t.waiver) < t.gross) return t.gross - Math.abs(t.waiver);
  if (t.net === null && t.gross !== null && t.gross >= FEE_TABLE_MOST && Math.abs(t.waiver ?? 0) < t.gross) return t.gross - Math.abs(t.waiver ?? 0);
  if (t.net === 0 && t.gross !== null && t.gross - Math.abs(t.waiver ?? 0) > FEE_TABLE_LINE) return t.gross - Math.abs(t.waiver ?? 0);
  return t.net ?? t.gross;
}

/**
 * Pure: the SQL expression that is true when a filing's fee table for a class cannot be right, with `alias` the row's
 * table alias ('' for none). Either the cost it leaves the investor is FEE_TABLE_MOST or more, or it is
 * FEE_TABLE_FEE_MOST or more and nearly all of it is the management fee, or both of these are the case:
 *   the total is lower than the management fee and the other expenses together (a total is the sum of its lines), and
 *   the net figure does not follow from the total: it is neither the total less the waiver nor the total plus what the
 *   adviser takes back.
 * One of the two alone is most often a single line under the wrong tag, with the total and the net figure right (a
 * management fee written as 65 for 0.65%, for example). Both together mean that the total, and with it the table, is
 * not the class's: a table tagged net 0.00% and total 0.01% over lines of 0.50% and 0.07%.
 */
export function feeTableDoubtfulSql(alias: string): string {
  const c = (col: string) => (alias ? `${alias}.${col}` : col);
  const parts = `(GREATEST(COALESCE(${c('management_fee')}, 0), 0) + GREATEST(COALESCE(${c('other_expenses')}, 0), 0))`;
  const waiver = `abs(COALESCE(${c('waiver')}, 0))`;
  const cost = `COALESCE(${c('net_expense_ratio')}, ${c('gross_expense_ratio')} - CASE WHEN ${waiver} < ${c('gross_expense_ratio')} THEN ${waiver} ELSE 0 END)`;
  return `(COALESCE(${cost} >= ${FEE_TABLE_MOST}, false) OR COALESCE(${cost} >= ${FEE_TABLE_FEE_MOST} AND ${c('management_fee')} >= 0.9 * ${cost}, false) OR ${c('net_expense_ratio')} IS NOT NULL AND ${c('gross_expense_ratio')} IS NOT NULL AND ${c('gross_expense_ratio')} < ${parts} - ${FEE_TABLE_LINE}
    AND abs(${c('net_expense_ratio')} - (${c('gross_expense_ratio')} - ${waiver})) > ${FEE_TABLE_LINE} AND abs(${c('net_expense_ratio')} - (${c('gross_expense_ratio')} + ${waiver})) > ${FEE_TABLE_LINE})`;
}

/** Pure: the same test on one fee table's figures (for the tests). */
export function feeTableDoubtful(t: { net: number | null; gross: number | null; managementFee: number | null; otherExpenses: number | null; waiver: number | null }): boolean {
  const cost = t.net ?? (t.gross === null ? null : t.gross - (Math.abs(t.waiver ?? 0) < t.gross ? Math.abs(t.waiver ?? 0) : 0));
  if (cost !== null && (cost >= FEE_TABLE_MOST || (cost >= FEE_TABLE_FEE_MOST && t.managementFee !== null && t.managementFee >= 0.9 * cost))) return true;
  if (t.net === null || t.gross === null) return false;
  const parts = Math.max(t.managementFee ?? 0, 0) + Math.max(t.otherExpenses ?? 0, 0);
  const waiver = Math.abs(t.waiver ?? 0);
  return t.gross < parts - FEE_TABLE_LINE && Math.abs(t.net - (t.gross - waiver)) > FEE_TABLE_LINE && Math.abs(t.net - (t.gross + waiver)) > FEE_TABLE_LINE;
}
