// Which recordkeepers offer a fund, typed in by the person: a card for the fund page.
import { useState } from 'react';
import { Button, Card, Combobox, Input, Modal, TextCombobox } from '../ui';
import { put } from '../lib/api';
import { useGet, useWork } from '../lib/hooks';
import type { FundPlatforms, FundSheet, PlatformEntry } from '../lib/types';
import { useLeave } from './leave';
import { Table } from './table';

const OFFERED = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: 'unknown', label: 'Not checked yet' }];
const wordOf = (available: boolean | null): string => (available === null ? 'unknown' : available ? 'yes' : 'no');
type Classes = FundSheet['classes'];
const className = (classes: Classes, id: string | null): string => { const c = classes.find((x) => x.class_id === id); return c ? [c.ticker, c.class_name].filter(Boolean).join(', ') || c.class_id : id ?? ''; };

function Editor({ classId, classes, entries, index, onClose, onDone }: { readonly classId: string; readonly classes: Classes; readonly entries: readonly PlatformEntry[]; /** Null: a new one. */ readonly index: number | null; readonly onClose: () => void; readonly onDone: () => void }) {
  const old = index === null ? null : entries[index] ?? null;
  const [name, setName] = useState(old?.platform ?? '');
  const [offered, setOffered] = useState(wordOf(old?.available ?? null));
  const [there, setThere] = useState<string | null>(old?.class_id ?? null);
  const [note, setNote] = useState(old?.note ?? '');
  const known = useGet<string[]>('/api/platforms');
  const { busy, run } = useWork();
  const { leave, question } = useLeave(name !== (old?.platform ?? '') || offered !== wordOf(old?.available ?? null) || there !== (old?.class_id ?? null) || note !== (old?.note ?? ''), onClose);
  const send = async (what: string, platforms: readonly PlatformEntry[], done: string): Promise<void> => { if (await run(what, async () => { await put(`/api/funds/${encodeURIComponent(classId)}/platforms`, { platforms }); return done; })) { onDone(); onClose(); } };
  const save = (): Promise<void> => {
    const entry: PlatformEntry = { platform: name.trim(), available: offered === 'unknown' ? null : offered === 'yes', class_id: there, note: note.trim() || null };
    return send('save', old ? entries.map((e) => (e === old ? entry : e)) : [...entries, entry], 'Saved.');
  };
  const options = [...classes.map((c) => ({ value: c.class_id, label: className(classes, c.class_id) })), ...(there && !classes.some((c) => c.class_id === there) ? [{ value: there, label: there }] : [])];
  return (
    <><Modal title={old ? 'Change the recordkeeper' : 'Add a recordkeeper'} size="small" onClose={leave} footerStart={old ? <Button disabled={busy !== null} onClick={() => void send('remove', entries.filter((e) => e !== old), 'Removed.')}>Remove</Button> : undefined}
      footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={busy !== null || !name.trim()} onClick={() => void save()}>Save</Button></>}>
      <div className="es-form">
        <TextCombobox label="Recordkeeper" required maxLength={120} suggestions={known.data ?? []} value={name} onChange={setName} />
        <Combobox label="Offers this fund" value={offered} options={OFFERED} onChange={(v) => setOffered(v ?? 'unknown')} />
        <Combobox label="Share class there" noneOption="Not known" value={there} options={options} onChange={setThere} />
        <Input label="Note" value={note} onChange={setNote} hint="For example who told you, and when." />
      </div>
    </Modal>{question}</>
  );
}

export function PlatformsCard({ classId, classes }: { readonly classId: string; readonly classes: Classes }) {
  const list = useGet<FundPlatforms>(`/api/funds/${encodeURIComponent(classId)}/platforms`);
  const [edit, setEdit] = useState<number | null | 'new'>(null);
  const entries = list.data?.platforms;
  return (
    <Card title="Available on platform" actions={entries ? <Button onClick={() => setEdit('new')}>Add</Button> : undefined}>
      <p className="es-weak es-small">A recordkeeper is the company that keeps the accounts of a plan. Its platform doesn't offer every fund. Write down here what you found out.</p>
      {!entries ? <p className="es-weak">{list.error ?? 'Loading...'}</p> : entries.length === 0 ? <p className="es-gap-top">Nothing written down yet.</p> : (
        <Table label="Available on platform" rows={entries.map((e, i) => ({ ...e, i }))} rowId={(e) => e.platform} columns={[
          { id: 'platform', label: 'Recordkeeper', render: (e) => e.platform, minWidth: 100, wrap: true, noMenu: true },
          { id: 'offered', label: 'Offered', render: (e) => OFFERED.find((o) => o.value === wordOf(e.available))!.label, width: 100, wrap: true, noMenu: true },
          { id: 'class', label: 'Share class there', render: (e) => className(classes, e.class_id) || '—', minWidth: 90, wrap: true, noMenu: true },
          { id: 'note', label: 'Note', render: (e) => e.note ?? '', minWidth: 90, wrap: true, noMenu: true },
          { id: 'edit', label: 'Change', render: (e) => <Button aria-label={`Change ${e.platform}`} onClick={() => setEdit(e.i)}>Change</Button>, width: 90, noMenu: true },
        ]} />
      )}
      {edit !== null && entries ? <Editor classId={classId} classes={classes} entries={entries} index={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={list.reload} /> : null}
    </Card>
  );
}
