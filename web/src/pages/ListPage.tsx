import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Card, CheckboxToggle, Combobox, ConfirmModal, InlineAlert, Input, MenuButton, Modal, RecordHeader, Textarea, type LookupItem } from '../ui';
import { del, download, post, put, runTask } from '../lib/api';
import { useGet, useTitle, useWork } from '../lib/hooks';
import { madeByProgram, notFound, tickerText, type AddedFunds } from '../lib/lists';
import { screenWord } from '../lib/score';
import { date, fundNameOf, money, pct, plural } from '../lib/show';
import type { ListDetail, ListItem } from '../lib/types';
import { COMPARE_MOST, compareLink } from '../lib/universe';
import { FUND_TYPE, explain } from '../lib/words';
import { FundName, FundsPicker, Score, ScreenResult, Tests } from '../parts/fund';
import { useLeave } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

function AddFunds({ id, onClose, onDone }: { readonly id: string; readonly onClose: () => void; readonly onDone: () => void }) {
  const [picked, setPicked] = useState<readonly LookupItem[]>([]);
  const [text, setText] = useState('');
  const [missing, setMissing] = useState<readonly string[]>([]);
  const { busy, run } = useWork();
  const { leave, question } = useLeave(picked.length > 0 || text.trim() !== '', onClose);
  const add = async (): Promise<void> => {
    let lost: readonly string[] = [];
    const ok = await run('add', async () => {
      let count = 0;
      if (picked.length) count += (await post<AddedFunds>(`/api/lists/${id}/items`, { class_ids: picked.map((p) => p.id) })).added?.length ?? 0;
      if (text.trim()) {
        const r = await post<AddedFunds>(`/api/lists/${id}/items`, { text: tickerText(text) });
        count += r.added?.length ?? 0;
        lost = notFound(text, r);
      }
      return `${plural(count, 'fund')} added.`;
    });
    if (!ok) return;
    onDone();
    if (lost.length) { setPicked([]); setText(''); setMissing(lost); } else onClose();
  };
  return (
    <><Modal title="Add funds to the list" size="record" onClose={leave} footer={<><Button onClick={leave}>{missing.length ? 'Close' : 'Cancel'}</Button><Button variant="brand" disabled={busy !== null || (!picked.length && !text.trim())} onClick={() => void add()}>Add</Button></>}>
      <div className="es-form">
        <FundsPicker label="Find funds" value={picked} onChange={setPicked} autoFocus />
        <Textarea label="Or paste tickers" rows={3} value={text} onChange={setText} hint="Separate them with spaces, commas or new lines." />
        {missing.length ? <InlineAlert variant="warning">Not found: {missing.join(', ')}. The other funds are added.</InlineAlert> : null}
      </div>
    </Modal>{question}</>
  );
}
function EditList({ list, onClose, onDone }: { readonly list: ListDetail['list']; readonly onClose: () => void; readonly onDone: () => void }) {
  const [name, setName] = useState(list.name);
  const [description, setDescription] = useState(list.description ?? '');
  const [monitored, setMonitored] = useState(list.monitored);
  const { busy, run } = useWork();
  const { leave, question } = useLeave(name !== list.name || description !== (list.description ?? ''), onClose);
  const own = !madeByProgram(list.purpose);
  const save = async (): Promise<void> => { if (await run('save', async () => { await put(`/api/lists/${list.id}`, own ? { name: name.trim(), description: description.trim(), monitored } : { monitored }); return 'Saved.'; })) { onDone(); onClose(); } };
  return (
    <><Modal title="List" size="small" onClose={leave} footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={!name.trim() || busy !== null} onClick={() => void save()}>Save</Button></>}>
      <div className="es-form">{own ? <><Input label="Name" required value={name} onChange={setName} /><Input label="What it is for" value={description} onChange={setDescription} /></> : null}<CheckboxToggle label="Check its funds every day" checked={monitored} onChange={setMonitored} onText="On" offText="Off" /></div>
    </Modal>{question}</>
  );
}
function TestAs({ id, item, onClose, onDone }: { readonly id: string; readonly item: ListItem; readonly onClose: () => void; readonly onDone: () => void }) {
  const [type, setType] = useState<string | null>(item.fund_type_override);
  const { busy, run } = useWork();
  const save = async (): Promise<void> => { if (await run('save', async () => { await put(`/api/lists/${id}/items/${item.id}`, { fund_type: type }); return 'Saved. It counts from the next screen.'; })) { onDone(); onClose(); } };
  return (
    <Modal title={`Test ${item.ticker ?? fundNameOf(item.name)} as`} size="small" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="brand" disabled={busy !== null} onClick={() => void save()}>Save</Button></>}>
      <Combobox label="Kind of fund" value={type} noneOption="Let the program decide" placeholder="Let the program decide" options={Object.entries(FUND_TYPE).map(([value, label]) => ({ value, label }))} onChange={setType} hint="Each kind of fund has its own tests." />
    </Modal>
  );
}

export function ListPage() {
  const { id = '' } = useParams();
  const go = useNavigate();
  const list = useGet<ListDetail>(`/api/lists/${encodeURIComponent(id)}`);
  useTitle(list.data?.list.name ?? 'List');
  const { busy, run } = useWork();
  const [open, setOpen] = useState<'add' | 'edit' | 'delete' | null>(null);
  // the id only: the window shows the row as it is in the list now, also after a new screen
  const [tests, setTests] = useState<string | null>(null);
  const [as, setAs] = useState<ListItem | null>(null);
  const [picked, setPicked] = useState<readonly string[]>([]);
  if (list.status === 404) return <Card><Empty title="This list does not exist" action={<Link to="/lists">See all lists</Link>} /></Card>;
  const columns: ReadonlyArray<Col<ListItem>> = [
    { id: 'ticker', label: 'Ticker', render: (i) => i.ticker ?? '—', width: 84, noMenu: true },
    { id: 'name', label: 'Fund', render: (i) => <FundName id={i.class_id} ticker={i.ticker} name={i.name} className={i.class_name} manual={i.is_manual} vehicle={i.vehicle} cheapest={i.is_lowest_cost} />, minWidth: 190, wrap: true, noMenu: true },
    { id: 'group', label: 'Peer group', helpText: explain('peers'), render: (i) => i.group_name ?? '—', text: (i) => i.group_name ?? '', width: 158, wrap: true, noMenu: true },
    { id: 'expense', label: 'Expense ratio', helpText: explain('expense'), render: (i) => pct(i.net_expense_ratio), align: 'right', width: 136, noMenu: true },
    { id: 'score', label: 'Fund Score', helpText: explain('score'), render: (i) => <Score value={i.score} />, align: 'center', width: 118, noMenu: true },
    { id: 'ret', label: '3 years', helpText: 'Return each year, over 3 years.', render: (i) => pct(i.ret3y), align: 'right', width: 100, drop: 2, noMenu: true },
    { id: 'assets', label: 'Net assets', render: (i) => money(i.latest_net_assets), align: 'right', width: 104, drop: 3, noMenu: true },
    { id: 'as', label: 'Tested as', render: (i) => FUND_TYPE[i.fund_type_override ?? i.screened_as ?? ''] ?? '—', width: 120, wrap: true, drop: 1, noMenu: true },
    { id: 'result', label: 'Screen', helpText: explain('screen'), render: (i) => <Button variant="base" onClick={() => setTests(i.class_id)} aria-label={`Tests of ${i.ticker ?? fundNameOf(i.name)}`}><ScreenResult passed={i.passed} tests={i.tests} /></Button>, width: 122, noMenu: true },
  ];
  return (
    <Await of={list} what="the list">{(d) => (
      <>
        <RecordHeader icon="standard:related_list" objectLabel="List" title={d.list.name} actions={(
          <div className="es-actions">
            {picked.length ? <Button disabled={picked.length < 2 || picked.length > COMPARE_MOST} onClick={() => void go(compareLink(picked))}>Compare {picked.length}</Button> : null}
            <Button icon="utility:refresh" disabled={busy !== null || d.items.length === 0} onClick={() => void run('screen', async () => { await runTask(`/api/lists/${d.list.id}/screen`); await list.fresh(); return 'The screen is done.'; })}>{busy === 'screen' ? 'Screening...' : 'Screen now'}</Button>
            <Button icon="utility:download" disabled={busy !== null || d.items.length === 0} onClick={() => void run('excel', async () => `${await download(`/api/lists/${d.list.id}/export.xlsx`, 'list.xlsx')} is downloaded.`)}>Excel</Button>
            {madeByProgram(d.list.purpose) ? null : <Button variant="brand" icon="utility:add" onClick={() => setOpen('add')}>Add funds</Button>}
            <MenuButton label="More" icon="utility:down" variant="border-filled" items={madeByProgram(d.list.purpose) ? [{ id: 'edit', label: 'Daily alerts' }] : [{ id: 'edit', label: 'Edit the list' }, { id: 'delete', label: 'Delete the list', destructive: true }]} onSelect={(x) => setOpen(x as 'edit' | 'delete')} />
          </div>
        )} fields={[
          { id: 'n', label: 'Funds', value: d.items.length }, { id: 'fail', label: 'Fail', value: d.items.filter((i) => screenWord(i.passed, i.tests).label === 'Fail').length },
          { id: 'q', label: 'Last screened quarter ended', value: date(d.last_screened_quarter) }, { id: 'm', label: 'Daily alerts', value: d.list.monitored ? 'On' : 'Off' }, { id: 'd', label: 'What it is for', value: d.list.description || d.list.purpose || '—' },
        ]} />
        {madeByProgram(d.list.purpose) ? <InlineAlert variant="info">The program makes this list again after every new Fund Score. To keep funds together yourself, tick them on the Funds page and add them to a list of your own.</InlineAlert> : null}
        <Card flush={d.items.length > 0}>
          {d.items.length ? <div className="es-table-card"><Table label={d.list.name} columns={columns} rows={d.items} rowId={(i) => i.class_id} selected={picked} onSelectedChange={setPicked} rowActions={(i) => [
            { id: 'tests', label: 'See the tests', onSelect: () => setTests(i.class_id) }, ...(madeByProgram(d.list.purpose) ? [] : [{ id: 'as', label: 'Test it as another kind', onSelect: () => setAs(i) },
            { id: 'remove', label: 'Take it off the list', destructive: true, onSelect: () => void run('remove', async () => { await del(`/api/lists/${d.list.id}/items/${i.id}`); setPicked((p) => p.filter((x) => x !== i.class_id)); list.reload(); return `${i.ticker ?? fundNameOf(i.name)} is off the list.`; }) }]),
          ]} /></div> : <Empty picture="tasks" title="The list is empty" action={<Button variant="brand" onClick={() => setOpen('add')}>Add funds</Button>}>Add funds by name, or paste their tickers.</Empty>}
        </Card>
        <Terms ids={['score', 'peers', 'expense', 'screen']} />
        {open === 'add' ? <AddFunds id={id} onClose={() => setOpen(null)} onDone={list.reload} /> : null}
        {open === 'edit' ? <EditList list={d.list} onClose={() => setOpen(null)} onDone={list.reload} /> : null}
        {open === 'delete' ? <ConfirmModal title={`Delete "${d.list.name}"?`} confirmLabel="Delete" destructive busy={busy !== null} onCancel={() => setOpen(null)} onConfirm={() => void run('delete', async () => { await del(`/api/lists/${d.list.id}`); void go('/lists'); return 'The list is deleted.'; })}>The funds themselves stay.</ConfirmModal> : null}
        {d.items.filter((i) => i.class_id === tests).slice(0, 1).map((i) => <Modal key={i.class_id} title={`Tests of ${i.ticker ?? fundNameOf(i.name)}`} size="medium" onClose={() => setTests(null)} footer={<Button variant="brand" data-autofocus onClick={() => setTests(null)}>Close</Button>}><Tests tests={i.tests} flags={i.flags} /></Modal>)}
        {as ? <TestAs id={id} item={as} onClose={() => setAs(null)} onDone={list.reload} /> : null}
      </>
    )}</Await>
  );
}
