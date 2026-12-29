import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, Input, ListHeader, Modal, Tabs, Textarea } from '../ui';
import { post, runTask } from '../lib/api';
import { useGet, useTitle, useWork } from '../lib/hooks';
import { notFound, splitPicks, tickerText, type AddedFunds } from '../lib/lists';
import { behind, date, fundNameOf, money, month, num, pct, plainDates, plural } from '../lib/show';
import type { BestFunds, BestPick, ListSummary, PopularIndex } from '../lib/types';
import { explain, readable } from '../lib/words';
import { FundName, Score } from '../parts/fund';
import { useLeave } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

function NewList({ onClose }: { readonly onClose: () => void }) {
  const go = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [text, setText] = useState('');
  const { busy, run } = useWork();
  const { leave, question } = useLeave(Boolean(name.trim() || description.trim() || text.trim()), onClose);
  const save = (): void => {
    void run('new', async () => {
      const r = await post<AddedFunds & { readonly id: number }>('/api/lists', { name: name.trim(), description: description.trim() || undefined, text: tickerText(text.trim()) || undefined });
      const lost = notFound(text, r);
      void go(`/lists/${r.id}`);
      return lost.length ? { warning: `The list is made. Not found: ${lost.join(', ')}.` } : 'The list is made.';
    });
  };
  return (
    <><Modal title="New list" size="small" onClose={leave} footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={!name.trim() || busy !== null} onClick={save}>Make the list</Button></>}>
      <div className="es-form">
        <Input label="Name" required autoFocus value={name} onChange={setName} placeholder="Funds to look at" />
        <Input label="What it is for" value={description} onChange={setDescription} />
        <Textarea label="Tickers" rows={4} value={text} onChange={setText} hint="Optional. Separate them with spaces, commas or new lines." />
      </div>
    </Modal>{question}</>
  );
}

const CHANGE: Record<string, string> = { added: 'New', replaced: 'Changed', removed: 'Taken out', kept: 'Same' };
const change = (c: string | null) => (c && c !== 'kept' && c !== 'empty' ? <Badge tone={c === 'removed' ? 'warning' : 'success'}>{CHANGE[c] ?? readable(c)}</Badge> : <span className="es-weak">{CHANGE[c ?? ''] ?? '—'}</span>);

function Best() {
  const best = useGet<BestFunds>('/api/best-funds');
  const { busy, run } = useWork();
  const again = (): void => { void run('best', async () => { await runTask('/api/best-funds/rebuild'); await best.fresh(); return 'The list is made again.'; }); };
  const columns: ReadonlyArray<Col<BestPick>> = [
    { id: 'group', label: 'Peer group', helpText: explain('peers'), render: (p) => p.group_name, text: (p) => p.group_name, width: 180, wrap: true, noMenu: true },
    { id: 'ticker', label: 'Ticker', render: (p) => p.ticker ?? '—', width: 84, noMenu: true },
    { id: 'name', label: 'Fund', render: (p) => (p.class_id ? <FundName id={p.class_id} ticker={p.ticker} name={p.fund_name} className={p.class_name} /> : <span className="es-weak">No fund passes</span>), minWidth: 190, wrap: true, noMenu: true },
    { id: 'score', label: 'Fund Score', helpText: explain('score'), render: (p) => <Score value={p.score} />, align: 'center', width: 118, noMenu: true },
    { id: 'expense', label: 'Expense ratio', helpText: explain('expense'), render: (p) => <span title={`Middle of the group: ${pct(p.group_median_expense)}`}>{pct(p.net_expense_ratio)}</span>, align: 'right', width: 136, noMenu: true },
    { id: 'assets', label: 'Net assets', render: (p) => money(p.net_assets), align: 'right', width: 104, drop: 2, noMenu: true },
    { id: 'change', label: 'Since last time', render: (p) => <span title={p.change_reason ?? undefined}>{change(p.change)}{p.prior_ticker && p.change === 'replaced' ? ` was ${p.prior_ticker}` : ''}</span>, width: 150, wrap: true, noMenu: true },
    { id: 'reason', label: 'Why this fund', render: (p) => plainDates(p.reason), text: (p) => plainDates(p.reason), wrap: true, minWidth: 180, drop: 1, noMenu: true },
  ];
  return (
    <Await of={best} what="the best funds">{(b) => {
      const { filled, empty, changed } = splitPicks(b.picks);
      return (
        <Card title="Best fund of each peer group" flush actions={<div className="es-actions">{b.list_id ? <Link className="slds-button slds-button_neutral" to={`/lists/${b.list_id}`}>Open as a list</Link> : null}<Button icon="utility:refresh" disabled={busy !== null} onClick={again}>{busy ? 'Working...' : 'Make it again'}</Button></div>}>
          <p className="es-pad">For each peer group, the fund that passes the screen with the best Fund Score and a low cost. The program makes this list every month. It is a starting point for your own research, not advice.{b.run ? ` Data of ${month(b.run.as_of_month)}: ${plural(filled.length, 'group')} with a fund, ${num(empty.length)} without, ${plural(changed.length, 'change')}.` : ''}</p>
          {b.picks.length ? <Table label="Best fund of each peer group" columns={columns} rows={[...filled, ...empty]} rowId={(p) => p.group_code} /> : <Empty waitsForData title="Not made yet" action={<Button onClick={again} disabled={busy !== null}>Make it now</Button>}>The program makes this list when the first scores are there.</Empty>}
        </Card>
      );
    }}</Await>
  );
}

function Popular() {
  const popular = useGet<PopularIndex>('/api/popular-index');
  const { busy, run } = useWork();
  const again = (): void => { void run('popular', async () => { await runTask('/api/popular-index/rebuild'); await popular.fresh(); return 'The list is made again.'; }); };
  type Row = PopularIndex['indexes'][number];
  const columns: ReadonlyArray<Col<Row>> = [
    { id: 'index', label: 'Index', render: (i) => i.index_label, text: (i) => i.index_label, width: 180, wrap: true, noMenu: true },
    { id: 'ticker', label: 'Ticker', render: (i) => i.pick?.ticker ?? '—', width: 84, noMenu: true },
    { id: 'name', label: 'Fund', render: (i) => (i.pick ? <FundName id={i.pick.class_id} ticker={i.pick.ticker} name={i.pick.fund_name} className={i.pick.class_name} /> : <span className="es-weak">No fund yet</span>), minWidth: 190, wrap: true, noMenu: true },
    { id: 'expense', label: 'Expense ratio', helpText: explain('expense'), render: (i) => pct(i.pick?.net_expense_ratio), align: 'right', width: 136, noMenu: true },
    { id: 'diff', label: 'Difference', helpText: explain('tracking'), render: (i) => behind(i.pick?.tracking_diff), align: 'right', width: 122, noMenu: true },
    { id: 'next', label: 'Next best', render: (i) => (i.runners_up.length ? i.runners_up.map((r, n) => <span key={r.class_id}>{n ? ', ' : ''}<Link to={`/funds/${encodeURIComponent(r.class_id)}`} title={fundNameOf(r.fund_name, r.ticker)}>{r.ticker ?? fundNameOf(r.fund_name)}</Link></span>) : '—'), width: 140, noMenu: true },
    { id: 'reason', label: 'Why this fund', render: (i) => plainDates(i.pick?.reason ?? i.reason), text: (i) => plainDates(i.pick?.reason ?? i.reason), wrap: true, minWidth: 180, noMenu: true, drop: 1 },
  ];
  return (
    <Await of={popular} what="the index funds">{(p) => (
      <div className="es-stack">
        <Card title="Index funds of well-known indexes" flush actions={<div className="es-actions">{p.list_id ? <Link className="slds-button slds-button_neutral" to={`/lists/${p.list_id}`}>Open as a list</Link> : null}<Button icon="utility:refresh" disabled={busy !== null} onClick={again}>{busy ? 'Working...' : 'Make it again'}</Button></div>}>
          <p className="es-pad">{p.indexes.some((i) => (i.measured ?? 0) >= 2) || !p.indexes.length ? 'For each index, the fund that followed it most closely at a low cost.' : 'For each index, a fund that follows it at a low cost.'}{p.indexes.some((i) => i.pick && (i.measured ?? 0) < 2) ? ' For some indexes only one fund could be measured so far; the funds\' yearly reports to the SEC must cover three years.' : ''}{p.run?.finished_at ? ` Made on ${date(p.run.finished_at)}.` : ''}</p>
          {p.indexes.length ? <Table label="Index funds of well-known indexes" columns={columns} rows={p.indexes} rowId={(i) => i.index_key} /> : <Empty waitsForData title="Not made yet" action={<Button onClick={again} disabled={busy !== null}>Make it now</Button>} />}
        </Card>
        <Terms ids={['indexFund', 'tracking', 'expense']} />
      </div>
    )}</Await>
  );
}

function Own({ onNew }: { readonly onNew: () => void }) {
  const lists = useGet<ListSummary[]>('/api/lists');
  const columns: ReadonlyArray<Col<ListSummary>> = [
    { id: 'name', label: 'List', render: (l) => <Link to={`/lists/${l.id}`}><strong>{l.name}</strong></Link>, text: (l) => l.name, minWidth: 180, wrap: true, noMenu: true },
    { id: 'what', label: 'What it is for', render: (l) => l.description ?? l.purpose ?? '', text: (l) => l.description ?? l.purpose ?? '', minWidth: 160, wrap: true, drop: 1, noMenu: true },
    { id: 'items', label: 'Funds', render: (l) => num(l.items), align: 'right', width: 90, noMenu: true },
    { id: 'failing', label: 'Fail', render: (l) => num(l.failing), align: 'right', width: 80, noMenu: true },
    { id: 'screened', label: 'Last screened quarter ended', render: (l) => date(l.last_screened_quarter), width: 196, noMenu: true },
    { id: 'watch', label: 'Daily alerts', render: (l) => (l.monitored ? 'On' : 'Off'), width: 120, noMenu: true },
  ];
  return <Await of={lists} what="your lists">{(l) => <Card flush={l.length > 0}>{l.length ? <Table label="Lists" columns={columns} rows={l} rowId={(x) => String(x.id)} /> : <Empty picture="tasks" title="You have no lists yet" action={<Button variant="brand" onClick={onNew}>New list</Button>}>A list keeps funds together, for example the ones you want to look at closer. Its funds are screened and checked like those of your plan.</Empty>}</Card>}</Await>;
}

export function Lists() {
  useTitle('Lists');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'own';
  const making = params.get('new') === '1';
  const open = (): void => setParams({ ...(tab === 'own' ? {} : { tab }), new: '1' }, { replace: true });
  const close = (): void => setParams(tab === 'own' ? {} : { tab }, { replace: true });
  return (
    <>
      <ListHeader icon="standard:related_list" objectLabel="Funds" title="Lists" status="Your own lists, and two that the program makes" actions={<Button variant="brand" icon="utility:add" onClick={open}>New list</Button>} />
      <Tabs label="Lists" value={tab} onChange={(t) => setParams(t === 'own' ? {} : { tab: t }, { replace: true })} tabs={[
        { id: 'own', label: 'Lists', content: <Own onNew={open} /> }, { id: 'best', label: 'Best funds', content: <div className="es-stack"><Best /><Terms ids={['score', 'peers', 'expense', 'screen']} /></div> }, { id: 'popular', label: 'Popular index funds', content: <Popular /> },
      ]} />
      {making ? <NewList onClose={close} /> : null}
    </>
  );
}
