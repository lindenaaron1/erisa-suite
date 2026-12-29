// Shares the room of a table out among its columns.

export interface FitColumn { readonly id: string; readonly width?: number; readonly minWidth?: number; /** Goes when there is no room; the highest number goes first. */ readonly drop?: number }
export interface Fitted<C> { readonly columns: C[]; readonly widths: Record<string, number> }

const LEAST = 100;
const needs = (c: FitColumn): number => c.width ?? c.minWidth ?? LEAST;

/** A column without a width grows with the room. If no column may grow, all of them do. */
export function fitColumns<C extends FitColumn>(all: readonly C[], room: number): Fitted<C> {
  let columns = [...all];
  const sum = (): number => columns.reduce((n, c) => n + needs(c), 0);
  while (sum() > room) {
    const next = columns.reduce<C | null>((a, c) => (c.drop !== undefined && (a === null || c.drop > a.drop!) ? c : a), null);
    if (!next) break;
    columns = columns.filter((c) => c !== next);
  }
  const left = Math.max(0, Math.floor(room) - sum());
  const loose = columns.some((c) => c.width === undefined) ? columns.filter((c) => c.width === undefined) : columns;
  const weight = loose.reduce((n, c) => n + needs(c), 0);
  const widths: Record<string, number> = {};
  let given = 0;
  for (const c of columns) {
    const more = loose.includes(c) ? Math.floor((left * needs(c)) / weight) : 0;
    given += more;
    widths[c.id] = needs(c) + more;
  }
  const last = loose.at(-1);
  if (last) widths[last.id]! += left - given;
  return { columns, widths };
}
