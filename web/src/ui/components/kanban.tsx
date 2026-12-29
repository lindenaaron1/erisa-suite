import type { ReactNode } from 'react';
import { DragArea, DropLine, useDraggable, useDroppable } from '../core/dnd';
import { cx } from '../core/cx';
import { Icon } from '../icons/Icon';
import { MenuButton, type MenuEntry } from './menu';

export interface KanbanCard {
  readonly id: string;
  readonly title: string;
  readonly href?: string;
  /** Lines under the name (Stage, Close Date). */
  readonly lines?: readonly ReactNode[];
  readonly actions?: readonly MenuEntry[];
  /** Shown right of the name (a warning, for example). */
  readonly mark?: ReactNode;
}
export interface KanbanColumn {
  readonly id: string;
  readonly label: string;
  /** All cards of the column, also those not loaded. */
  readonly count: number;
  /** "$12,500", large above the first cards. */
  readonly summary?: string;
  readonly cards: readonly KanbanCard[];
}
export interface KanbanBoardProps {
  readonly columns: readonly KanbanColumn[];
  readonly onMove: (cardId: string, toColumn: string, fromColumn: string) => void;
  readonly onOpen?: (cardId: string) => void;
  readonly selected?: string | null;
  readonly onSelect?: (cardId: string) => void;
  readonly canMove?: boolean;
}

interface CardData { readonly kanbanColumn: string }

/** Columns as blue arrows "Contacted (1)"; dragging a card to another column changes the field. */
export function KanbanBoard({ columns, onMove, onOpen, selected, onSelect, canMove = true }: KanbanBoardProps) {
  const cards = new Map(columns.flatMap((c) => c.cards.map((k) => [k.id, k] as const)));
  return (
    <DragArea preview={(s) => { const k = cards.get(s.id); return k ? <CardBody card={k} /> : s.label; }}>
      <div className="sf-kanban" role="list" aria-label="Kanban">
        {columns.map((c, i) => <Column key={c.id} column={c} first={i === 0} last={i === columns.length - 1} onMove={onMove} onOpen={onOpen} selected={selected} onSelect={onSelect} canMove={canMove} />)}
      </div>
    </DragArea>
  );
}

function Column({ column, first, last, onMove, canMove, ...rest }: Omit<KanbanBoardProps, 'columns'> & { readonly column: KanbanColumn; readonly first: boolean; readonly last: boolean }) {
  const drop = useDroppable({
    id: `kanban-${column.id}`, label: `${column.label} column`, axis: 'none',
    accepts: (d) => typeof (d as CardData).kanbanColumn === 'string',
    onDrop: (s) => { const from = (s.data as CardData).kanbanColumn; if (from !== column.id) onMove(s.id, column.id, from); },
  });
  return (
    <section className="sf-kanban-column" role="listitem" aria-label={`${column.label} (${column.count})`}>
      <h3 className={cx('sf-kanban-head', first && 'sf-kanban-head_first', last && 'sf-kanban-head_last')}><span className="slds-truncate" title={column.label}>{`${column.label}   (${column.count})`}</span></h3>
      {column.summary === undefined ? null : <div className="sf-kanban-sum">{column.summary}</div>}
      <div className={cx('sf-kanban-cards', drop.isOver && 'sf-kanban-cards_over')} {...drop.dropProps}>
        {column.cards.map((k) => <Card key={k.id} card={k} column={column.id} canMove={canMove} {...rest} />)}
        {drop.isOver ? <DropLine /> : null}
      </div>
    </section>
  );
}

function Card({ card, column, canMove, onOpen, selected, onSelect }: { readonly card: KanbanCard; readonly column: string; readonly canMove?: boolean } & Pick<KanbanBoardProps, 'onOpen' | 'selected' | 'onSelect'>) {
  const drag = useDraggable({ id: card.id, label: card.title, data: { kanbanColumn: column } satisfies CardData }, !canMove);
  return (
    <div {...drag.itemProps} {...drag.handleProps} className={cx('sf-kanban-card', drag.dragging && 'sf-dragging', selected === card.id && 'sf-kanban-card_selected')} onClick={() => onSelect?.(card.id)}>
      <CardBody card={card} onOpen={onOpen} />
      {card.actions?.length ? <span className="sf-kanban-menu"><MenuButton icon="utility:down" variant="border-filled" size="x-small" label={`More options for ${card.title}`} items={card.actions} /></span> : null}
    </div>
  );
}

function CardBody({ card, onOpen }: { readonly card: KanbanCard; readonly onOpen?: (id: string) => void }) {
  return (
    <>
      <span className="sf-kanban-grip"><Icon name="utility:drag_and_drop" size="xx-small" /></span>
      <div className="sf-kanban-title"><a href={card.href ?? '#'} title={card.title} draggable={false} onClick={(e) => { if (onOpen) { e.preventDefault(); onOpen(card.id); } else if (!card.href) e.preventDefault(); }}>{card.title}</a>{card.mark}</div>
      {card.lines?.map((l, i) => <div key={i} className="sf-kanban-line">{l}</div>)}
    </>
  );
}
