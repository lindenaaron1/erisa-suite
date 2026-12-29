import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DataTable, type Column, type DataTableProps } from '../ui';
import { fitColumns } from '../lib/fit';

/** `drop`: the column goes when there is no room for it; the highest number goes first. */
export type Col<R> = Column<R> & { readonly drop?: number };
type Props<R> = Omit<DataTableProps<R>, 'columns' | 'widths' | 'onWidthsChange'> & { readonly columns: ReadonlyArray<Col<R>> };
/** The headings of the columns that have no room. */
const gone = <R,>(all: ReadonlyArray<Col<R>>, shown: ReadonlyArray<Col<R>>): string => all.filter((c) => !shown.includes(c)).map((c) => c.label).filter(Boolean).join(', ');

/** What the ticks and the menu of a row take. */
const TICKS = 36;
const MENU = 48;

/** The list table, always as wide as its place. */
export function Table<R>({ columns, ...p }: Props<R>) {
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(1100);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = (): void => setRoom(el.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const extra = (p.onSelectedChange ? TICKS : 0) + (p.rowActions ? MENU : 0);
  // The column the rows are sorted by always stays.
  const by = p.sort?.column;
  const wanted = useMemo(() => columns.map((c) => (c.id === by ? { ...c, drop: undefined } : c)), [columns, by]);
  const fitted = useMemo(() => fitColumns(wanted, room - extra), [wanted, room, extra]);
  const left = gone(wanted, fitted.columns);
  return <div ref={box} className="es-table"><DataTable {...p} columns={fitted.columns} widths={fitted.widths} />{left ? <p className="es-weak es-small es-left-out">In a wider window you also see: {left}.</p> : null}</div>;
}
