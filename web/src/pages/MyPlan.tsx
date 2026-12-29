import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, ConfirmModal, DatePicker, InlineAlert, Input, Modal, RecordHeader, Tabs, Textarea, type LookupItem } from '../ui';
import { del, download, patch, post, put, runTask, words } from '../lib/api';
import { useGet, useTitle, useWork } from '../lib/hooks';
import { byNeed, countResults, datesProblem, earlierWords, placeWords, planChanges, planDay, planWhen, removeWords, whyWords } from '../lib/plan';
import { date, fundNameOf, fundTitle, month, pct, plainDates, plural, points, whole } from '../lib/show';
import type { BetterFund, Plan, PlanFund, PlanScreen, ScreenRow } from '../lib/types';
import { compareLink, tickersIn } from '../lib/universe';
import { ROLE, explain } from '../lib/words';
import { FundName, FundsPicker, Result, Score } from '../parts/fund';
import { useLeave } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

const WHEN = { now: { label: 'In the plan', tone: 'success' }, later: { label: 'Starts later', tone: 'default' }, past: { label: 'No longer in the plan', tone: 'default' } } as const;

function AddFunds({ day, onClose, onDone }: { readonly day: string; readonly onClose: () => void; readonly onDone: () => void }) {
  const [picked, setPicked] = useState<readonly LookupItem[]>([]);
  const [text, setText] = useState('');
  const [from, setFrom] = useState<string | null>(day);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<ReadonlyArray<{ readonly what: string; readonly why: string }>>([]);
  const [stopped, setStopped] = useState<string | null>(null);
  const stop = useRef(false);
  useEffect(() => { stop.current = false; return () => { stop.current = true; }; }, []);
  const { leave, question } = useLeave(picked.length > 0 || text.trim() !== '', onClose);
  const tickers = tickersIn(text);
  const count = picked.length + tickers.length;
  const add = async (): Promise<void> => {
    const todo = [...picked.map((p) => ({ what: p.label, body: { classId: p.id } })), ...tickers.map((t) => ({ what: t, body: { ticker: t } }))];
    const bad: Array<{ what: string; why: string }> = [];
    let done = 0;
    stop.current = false;
    setStopped(null);
    for (const [i, t] of todo.entries()) {
      if (stop.current) break;
      done += 1;
      setBusy(`${i + 1} of ${todo.length}`);
      try { await post('/api/plan/funds', { ...t.body, from }); } catch (e) { bad.push({ what: t.what, why: words(e) }); }
    }
    setBusy(null);
    onDone();
    if (bad.length === 0 && done === todo.length) { onClose(); return; }
    const open = todo.slice(done);
    if (open.length) setStopped(`Stopped. ${plural(done - bad.length, 'fund is', 'funds are')} added, ${plural(open.length, 'fund is', 'funds are')} not.`);
    setFailed(bad);
    setPicked(picked.filter((p) => open.some((o) => 'classId' in o.body && o.body.classId === p.id)));
    setText([...bad, ...open].filter((b) => tickers.includes(b.what)).map((b) => b.what).join(' '));
  };
  return (
    <><Modal title="Add funds to your plan" size="record" onClose={() => { if (busy) stop.current = true; else leave(); }} footer={<><Button onClick={() => { if (busy) stop.current = true; else leave(); }}>{busy ? 'Stop' : 'Cancel'}</Button><Button variant="brand" disabled={count === 0 || busy !== null} onClick={() => void add()}>{busy ? `Adding ${busy}...` : count > 1 ? `Add ${count} funds` : 'Add'}</Button></>}>
      <div className="es-form">
        <FundsPicker label="Find funds" value={picked} onChange={setPicked} autoFocus />
        <Textarea label="Or paste tickers" rows={3} value={text} onChange={setText} hint="From your plan's fund list. Separate them with spaces, commas or new lines." />
        <DatePicker label="In the plan since" value={from} onChange={setFrom} hint="If you do not know the day, leave today's date." />
        {stopped ? <InlineAlert variant="warning">{stopped}</InlineAlert> : null}
        {failed.length ? <InlineAlert variant="error"><div><strong>{plural(failed.length, 'fund')} could not be added.</strong><ul className="es-list">{failed.map((f) => <li key={f.what}>{f.what}: {f.why}</li>)}</ul></div></InlineAlert> : null}
      </div>
    </Modal>{question}</>
  );
}

function EditFund({ fund, onClose, onDone }: { readonly fund: PlanFund; readonly onClose: () => void; readonly onDone: () => void }) {
  const [from, setFrom] = useState(fund.from);
  const [to, setTo] = useState(fund.to);
  const [note, setNote] = useState(fund.note ?? '');
  const { busy, run } = useWork();
  const problem = datesProblem(from, to);
  const { leave, question } = useLeave(from !== fund.from || to !== fund.to || note !== (fund.note ?? ''), onClose);
  const save = async (): Promise<void> => { if (await run('save', async () => { await patch(`/api/plan/funds/${encodeURIComponent(fund.classId)}`, { from, to, note: note.trim() || null }); return 'Saved.'; })) { onDone(); onClose(); } };
  return (
    <><Modal title={fund.ticker ?? fundNameOf(fund.name)} size="small" onClose={leave} footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={problem !== null || busy !== null} onClick={() => void save()}>Save</Button></>}>
      <div className="es-form">
        <div className="es-fields">
          <DatePicker label="First day in the plan" value={from} onChange={setFrom} />
          <DatePicker label="Left the plan on" value={to} onChange={setTo} error={problem} hint="The first day it was no longer in the plan. Empty while it is in the plan." />
        </div>
        <Textarea label="Note" rows={3} value={note} onChange={setNote} />
      </div>
    </Modal>{question}</>
  );
}

function EditPlan({ plan, onClose, onDone }: { readonly plan: Plan; readonly onClose: () => void; readonly onDone: () => void }) {
  const [name, setName] = useState(plan.name);
  const [notes, setNotes] = useState(plan.notes ?? '');
  const { busy, run } = useWork();
  const { leave, question } = useLeave(name !== plan.name || notes !== (plan.notes ?? ''), onClose);
  const save = async (): Promise<void> => { if (await run('save', async () => { await put('/api/plan', planChanges(plan, name, notes)); return 'Saved.'; })) { onDone(); onClose(); } };
  return (
    <><Modal title="Your plan" size="small" onClose={leave} footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={!name.trim() || busy !== null} onClick={() => void save()}>Save</Button></>}>
      <div className="es-form">
        <Input label="Name of the plan" required value={name} onChange={setName} error={name.trim() ? null : 'Enter a name.'} />
        <Textarea label="Notes" rows={5} value={notes} onChange={setNotes} hint="For yourself. The report has its own notes." />
      </div>
    </Modal>{question}</>
  );
}

const BETTER: ReadonlyArray<Col<BetterFund>> = [
  { id: 'ticker', label: 'Ticker', render: (b) => b.ticker ?? '—', width: 84, noMenu: true },
  { id: 'name', label: 'Fund', render: (b) => <FundName id={b.classId} ticker={b.ticker} name={b.name} />, noMenu: true, minWidth: 200, wrap: true },
  { id: 'score', label: 'Fund Score', render: (b) => <Score value={b.score} />, align: 'center', width: 110, noMenu: true },
  { id: 'expense', label: 'Expense ratio', render: (b) => pct(b.expense), align: 'right', width: 120, noMenu: true },
];
const POINTS: ReadonlyArray<Col<ScreenRow['points'][number]>> = [
  { id: 'label', label: 'What is checked', render: (p) => p.label, text: (p) => p.label, noMenu: true, minWidth: 200 },
  { id: 'points', label: 'Points', render: (p) => <strong>{points(p.points)}</strong>, align: 'right', width: 90, noMenu: true },
  { id: 'percentile', label: 'Percentile', helpText: explain('percentile'), render: (p) => whole(p.percentile), align: 'right', width: 120, noMenu: true },
];
function Why({ row, onClose }: { readonly row: ScreenRow; readonly onClose: () => void }) {
  const go = useNavigate();
  return (
    <Modal title={fundTitle(row.ticker, row.name)} size="medium" onClose={onClose} footer={(
      <><Button onClick={() => void go(`/funds/${encodeURIComponent(row.classId)}`)}>Open the fund</Button>
        {row.better.length ? <Button variant="brand" data-autofocus onClick={() => void go(compareLink([row.classId, ...row.better.slice(0, 3).map((b) => b.classId)]))}>Compare with better-scoring funds</Button> : <Button variant="brand" data-autofocus onClick={onClose}>Close</Button>}</>
    )}>
      <div className="es-details">
        <div className="es-row"><Score value={row.score} large /><Result value={row.result} /><span className="es-weak">{row.peerGroup ?? 'No peer group'}{row.rank === null ? '' : ` · place ${placeWords(row)} among its share classes`}</span></div>
        <div><h3 className="es-part">Why</h3>{row.reasons.length ? <ul className="es-list">{row.reasons.map((r) => <li key={r}>{plainDates(r)}</li>)}</ul> : <p>{whyWords(row) || 'No reason is on file.'}</p>}</div>
        {row.remarks.length ? <div><h3 className="es-part">Also to know</h3><ul className="es-list">{row.remarks.map((r) => <li key={r}>{plainDates(r)}.</li>)}</ul></div> : null}
        <div><h3 className="es-part">Points behind the Fund Score</h3>{row.points.length ? <Table label="Points behind the Fund Score" columns={POINTS} rows={row.points} rowId={(p) => p.label} /> : <p className="es-weak">There is no Fund Score for this fund, so there are no points.</p>}</div>
        <div>
          <h3 className="es-part">Better-scoring funds of the same peer group</h3>
          <p className="es-weak es-small">{explain('better')}</p>
          {row.better.length ? <div className="es-gap-top"><Table label="Better-scoring funds" columns={BETTER} rows={row.better} rowId={(b) => b.classId} /></div> : <p>{row.score === null ? 'The fund has no score to compare yet.' : 'No fund of the group with a better score was found.'}</p>}
        </div>
      </div>
    </Modal>
  );
}

function Screen({ onAdd, hasFunds }: { readonly onAdd: () => void; readonly hasFunds: boolean }) {
  const screen = useGet<PlanScreen>(hasFunds ? '/api/plan/screen' : null);
  const { busy, run } = useWork();
  const [why, setWhy] = useState<ScreenRow | null>(null);
  const rows = useMemo(() => byNeed(screen.data?.rows ?? []), [screen.data]);
  if (!hasFunds) return <Card><Empty picture="tasks" title="No funds to screen yet" action={<Button variant="brand" onClick={onAdd}>Add funds</Button>}>Add the funds of your plan first.</Empty></Card>;
  const start = (): void => { void run('screen', async () => { await runTask('/api/plan/screen/run'); await screen.fresh(); return 'The screen is done.'; }); };
  const columns: ReadonlyArray<Col<ScreenRow>> = [
    { id: 'ticker', label: 'Ticker', render: (r) => r.ticker ?? '—', width: 80, noMenu: true },
    { id: 'name', label: 'Fund', render: (r) => <FundName id={r.classId} ticker={r.ticker} name={r.name} />, minWidth: 170, wrap: true, noMenu: true },
    { id: 'group', label: 'Peer group', helpText: explain('peers'), render: (r) => r.peerGroup ?? '—', text: (r) => r.peerGroup ?? '', width: 160, wrap: true, drop: 1, noMenu: true },
    { id: 'score', label: 'Fund Score', helpText: explain('score'), render: (r) => <Score value={r.score} />, align: 'center', width: 120, noMenu: true },
    { id: 'place', label: 'Place', helpText: 'Its place by Fund Score among the scored share classes of its peer group. A fund can have several share classes, and those with the same points share a place.', render: placeWords, text: placeWords, wrap: true, width: 124, drop: 2, noMenu: true },
    { id: 'result', label: 'Result', render: (r) => <Result value={r.result} />, width: 118, noMenu: true },
    { id: 'reasons', label: 'Why', render: whyWords, text: whyWords, wrap: true, minWidth: 230, drop: 1, noMenu: true },
    { id: 'better', label: 'Better-scoring', helpText: explain('better'), render: (r) => <Button variant="base" aria-label={`Details of ${r.ticker ?? fundNameOf(r.name)}`} onClick={() => setWhy(r)}>{r.better.length ? `${plural(r.better.length, 'fund')}` : 'Details'}</Button>, width: 134, noMenu: true },
  ];
  return (
    <Await of={screen} what="the screen">{(s) => {
      const c = countResults(s.rows);
      return (
        <div className="es-stack">
          <Card flush title="Screen of the whole line-up" actions={<div className="es-actions"><Button icon="utility:refresh" disabled={busy !== null} onClick={start}>{busy === 'screen' ? 'Screening...' : 'Screen now'}</Button></div>}>
            {rows.length ? <p className="es-pad">{s.basis ? `${s.basis} ` : s.asOf ? `Data through ${month(s.asOf)}. ` : ''}{plural(c.pass, 'fund passes', 'funds pass')}, {plural(c.look, 'needs a look', 'need a look')}, {plural(c.fail, 'fails', 'fail')}{c.none ? `, ${plural(c.none, 'has no score yet', 'have no score yet')}` : ''}.</p> : null}
            {rows.length ? <Table label="Screen of your plan" columns={columns} rows={rows} rowId={(r) => r.classId} /> : <Empty waitsForData title="Not screened yet" action={<Button variant="brand" onClick={start} disabled={busy !== null}>Screen now</Button>}>The screen checks every fund of your plan with the same tests.</Empty>}
          </Card>
          <Terms ids={['screen', 'score', 'peers', 'points', 'percentile', 'better']} />
          {why ? <Why row={why} onClose={() => setWhy(null)} /> : null}
        </div>
      );
    }}</Await>
  );
}

export function MyPlan() {
  useTitle('My Plan');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'screen' ? 'screen' : 'funds';
  const adding = params.get('add') === '1';
  const plan = useGet<Plan>('/api/plan');
  const { busy, run } = useWork();
  const [edit, setEdit] = useState<PlanFund | 'plan' | null>(null);
  const [gone, setGone] = useState<PlanFund | null>(null);
  const go = (next: Record<string, string>): void => setParams(next, { replace: true });
  const add = (): void => go({ ...(tab === 'screen' ? { tab } : {}), add: '1' });
  const day = planDay(plan.data);
  const columns: ReadonlyArray<Col<PlanFund>> = [
    { id: 'ticker', label: 'Ticker', render: (f) => f.ticker ?? '—', width: 90, noMenu: true },
    { id: 'name', label: 'Fund', render: (f) => <FundName id={f.classId} ticker={f.ticker} name={f.name} />, minWidth: 200, wrap: true, noMenu: true },
    { id: 'group', label: 'Peer group', helpText: explain('peers'), render: (f) => f.peerGroup ?? '—', text: (f) => f.peerGroup ?? '', width: 170, wrap: true, noMenu: true, drop: 1 },
    { id: 'role', label: 'Kind', render: (f) => ROLE[f.role] ?? f.role, width: 104, drop: 2, noMenu: true },
    { id: 'from', label: 'First day', render: (f) => <>{date(f.from)}{f.earlier.length ? <div className="es-weak es-small">Before: {earlierWords(f)}</div> : null}</>, text: (f) => date(f.from), wrap: true, width: 112, noMenu: true },
    { id: 'to', label: 'Left on', helpText: 'The first day it was no longer in the plan.', render: (f) => date(f.to), width: 112, noMenu: true },
    { id: 'when', label: 'Now', render: (f) => { const w = WHEN[planWhen(f, day)]; return <Badge tone={w.tone}>{w.label}</Badge>; }, width: 164, noMenu: true },
    { id: 'note', label: 'Note', render: (f) => f.note ?? '', text: (f) => f.note ?? '', wrap: true, minWidth: 140, noMenu: true },
  ];
  const remove = async (f: PlanFund): Promise<void> => { setGone(null); if (await run('remove', async () => { await del(`/api/plan/funds/${encodeURIComponent(f.classId)}`); return `${f.ticker ?? fundNameOf(f.name)} is removed.`; })) plan.reload(); };
  return (
    <Await of={plan} what="your plan">{(p) => (
      <>
        <RecordHeader icon="standard:strategy" objectLabel="My Plan" title={p.name} actions={(
          <div className="es-actions">
            <Button onClick={() => setEdit('plan')}>Edit</Button>
            <Button icon="utility:download" disabled={busy !== null || p.funds.length === 0} onClick={() => void run('excel', async () => `${await download('/api/plan/results.xlsx', 'erisa-suite-results.xlsx')} is downloaded.`)}>Excel</Button>
            <Link className="slds-button slds-button_neutral" to="/reports">Report</Link>
            <Button variant="brand" icon="utility:add" onClick={add}>Add funds</Button>
          </div>
        )} fields={[
          { id: 'now', label: 'Funds in the plan now', value: p.funds.filter((f) => planWhen(f, day) === 'now').length },
          ...(p.funds.some((f) => planWhen(f, day) === 'later') ? [{ id: 'later', label: 'Funds that start later', value: p.funds.filter((f) => planWhen(f, day) === 'later').length }] : []),
          { id: 'past', label: 'Earlier funds', value: p.funds.filter((f) => planWhen(f, day) === 'past').length },
          { id: 'notes', label: 'Notes', value: p.notes || 'None' },
        ]} />
        <Tabs label="My Plan" value={tab} onChange={(t) => go(t === 'screen' ? { tab: 'screen' } : {})} tabs={[
          {
            id: 'funds', label: 'Funds', content: (
              <div className="es-stack">
                <Card flush={p.funds.length > 0} title="Funds of your plan">
                  {p.funds.length ? (
                    <Table label="Funds of your plan" columns={columns} rows={p.funds} rowId={(f) => f.classId} rowActions={(f) => [
                      { id: 'edit', label: 'Dates and note', onSelect: () => setEdit(f) }, { id: 'remove', label: 'Remove', destructive: true, onSelect: () => setGone(f) },
                    ]} />
                  ) : <Empty picture="tasks" title="Your plan has no funds yet" action={<Button variant="brand" onClick={add}>Add funds</Button>}>Add the funds that people in your plan can choose. Take the tickers from the fund list of your plan.</Empty>}
                </Card>
                <Terms ids={['peers', 'targetDate', 'shareClass']} />
              </div>
            ),
          },
          { id: 'screen', label: 'Screen', content: <Screen key={p.funds.map((f) => f.classId).join()} onAdd={add} hasFunds={p.funds.length > 0} /> },
        ]} />
        {adding ? <AddFunds day={day} onClose={() => go(tab === 'screen' ? { tab } : {})} onDone={plan.reload} /> : null}
        {edit === 'plan' ? <EditPlan plan={p} onClose={() => setEdit(null)} onDone={plan.reload} /> : edit ? <EditFund fund={edit} onClose={() => setEdit(null)} onDone={plan.reload} /> : null}
        {gone ? <ConfirmModal title={`Remove ${gone.ticker ?? fundNameOf(gone.name)}?`} confirmLabel={removeWords(gone, day).label} destructive={removeWords(gone, day).erase} onCancel={() => setGone(null)} onConfirm={() => { if (removeWords(gone, day).erase) void remove(gone); else { setEdit(gone); setGone(null); } }}>{removeWords(gone, day).text}</ConfirmModal> : null}
      </>
    )}</Await>
  );
}
