// Pure: extend a young share class's return history with the returns of its sibling with the longest record, adjusted for
// the difference in annual expense ratios (expense drag is spread evenly by month).
export interface ExtensionInput {
  youngFirstMonth: string | null;
  youngExpenseRatio: number | null; // fraction per year
  oldExpenseRatio: number | null;
  siblingReturns: Array<{ month: string; ret: number }>; // the own returns of the class with the longest record
}

export interface ExtendedReturn { month: string; ret: number; adjustment: number }

export function extendHistory(input: ExtensionInput): ExtendedReturn[] {
  if (input.youngFirstMonth === null) return [];
  const adj = input.youngExpenseRatio !== null && input.oldExpenseRatio !== null ? (input.youngExpenseRatio - input.oldExpenseRatio) / 12 : 0;
  const out: ExtendedReturn[] = [];
  for (const r of input.siblingReturns) {
    if (r.month >= input.youngFirstMonth) continue;
    out.push({ month: r.month, ret: Number((r.ret - adj).toFixed(10)), adjustment: -adj });
  }
  return out.sort((a, b) => a.month.localeCompare(b.month));
}
