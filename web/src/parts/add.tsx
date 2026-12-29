import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Combobox, DatePicker, Modal } from '../ui';
import { post } from '../lib/api';
import { useGet, useWork } from '../lib/hooks';
import { planDay, planWhen } from '../lib/plan';
import { plural } from '../lib/show';
import type { ListSummary, Plan } from '../lib/types';

export function AddToList({ ids, onClose, onDone }: { readonly ids: readonly string[]; readonly onClose: () => void; readonly onDone?: () => void }) {
  const lists = useGet<ListSummary[]>('/api/lists');
  const [list, setList] = useState<string | null>(null);
  const { busy, run } = useWork();
  const add = async (): Promise<void> => {
    if (await run('add', async () => {
      const r = await post<{ added: unknown[]; already: unknown[] }>(`/api/lists/${list}/items`, { class_ids: ids });
      return r.added.length ? `${plural(r.added.length, 'fund')} added${r.already.length ? `, ${r.already.length} already on the list` : ''}.` : 'Already on that list.';
    })) { onDone?.(); onClose(); }
  };
  return (
    <Modal title={`Add ${plural(ids.length, 'fund')} to a list`} size="small" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="brand" disabled={!list || busy !== null} onClick={() => void add()}>Add</Button></>}>
      {lists.data?.length === 0 ? <p>You have no lists yet. <Link to="/lists?new=1">Make a list</Link></p>
        : <Combobox label="List" options={(lists.data ?? []).map((l) => ({ value: String(l.id), label: `${l.name} (${plural(l.items, 'fund')})` }))} value={list} onChange={setList} autoFocus />}
    </Modal>
  );
}

function AddToPlan({ id, name, day, onClose, onDone }: { readonly id: string; readonly name: string; readonly day: string; readonly onClose: () => void; readonly onDone?: () => void }) {
  const [from, setFrom] = useState<string | null>(day);
  const { busy, run } = useWork();
  const add = async (): Promise<void> => { if (await run('add', async () => { await post('/api/plan/funds', { classId: id, from }); return 'Added to your plan.'; })) { onDone?.(); onClose(); } };
  return (
    <Modal title="Add to your plan" size="small" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="brand" disabled={busy !== null} onClick={() => void add()}>Add</Button></>}>
      <div className="es-form"><p>{name}</p><DatePicker label="In the plan since" value={from} onChange={setFrom} /></div>
    </Modal>
  );
}

/** Adds a fund to the plan, or says that it is there already. */
export function PlanButton({ id, name }: { readonly id: string; readonly name: string }) {
  const plan = useGet<Plan>('/api/plan');
  const [open, setOpen] = useState(false);
  if (plan.data?.funds.some((f) => f.classId === id && planWhen(f, planDay(plan.data)) !== 'past')) return <Link className="slds-button slds-button_neutral" to="/plan">In your plan</Link>;
  return (
    <>
      <Button variant="brand" icon="utility:add" onClick={() => setOpen(true)}>Add to my plan</Button>
      {open ? <AddToPlan id={id} name={name} day={planDay(plan.data)} onClose={() => setOpen(false)} onDone={plan.reload} /> : null}
    </>
  );
}
