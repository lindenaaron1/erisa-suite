import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, Combobox, ConfirmModal, InlineAlert, ListHeader, Modal, SearchInput, Textarea, type Sort } from '../ui';
import { del, post, runTask } from '../lib/api';
import { useGet, useTitle, useWork } from '../lib/hooks';
import { date, fundNameOf, money, num, pct, plainDates, plural } from '../lib/show';
import type { PeerCoverage, PeerGroup, PeerMember, PeerOverride } from '../lib/types';
import { ASSET_CLASS, DECISION_NOTE, explain, noteProblem, readable, styleWords } from '../lib/words';
import { FundName } from '../parts/fund';
import { useLeave } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

function Move({ fund, from, groups, onClose, onDone }: { readonly fund: PeerMember; readonly from: string; readonly groups: readonly PeerGroup[]; readonly onClose: () => void; readonly onDone: () => void }) {
  const [to, setTo] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const { leave, question } = useLeave(to !== null || reason.trim() !== '', onClose);
  const { busy, run } = useWork();
  const problem = noteProblem(reason, DECISION_NOTE);
  const save = async (): Promise<void> => { setTried(true); if (to && !problem && await run('move', async () => { await post('/api/peer-groups/overrides', { series_id: fund.series_id, group_code: to, reason: reason.trim() }); return 'The fund is moved. Its Fund Score follows with the next scores.'; })) { onDone(); onClose(); } };
  return (
    <><Modal title={`Move ${fund.ticker ?? fundNameOf(fund.name)}`} size="small" onClose={leave} footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={busy !== null} onClick={() => void save()}>Move</Button></>}>
      <div className="es-form">
        <p>The program chose the group from the fund&apos;s holdings{fund.peer_reason ? `: ${plainDates(fund.peer_reason)}` : '.'}</p>
        <Combobox label="New peer group" required searchable value={to} onChange={setTo} error={tried && !to ? 'Choose the group it belongs to.' : null} options={groups.filter((g) => g.code !== from).map((g) => ({ value: g.code, label: g.name }))} />
        <Textarea label="Reason" required rows={3} value={reason} onChange={setReason} hint={`At least ${DECISION_NOTE} characters. It stays with the fund.`} error={tried ? problem : null} />
      </div>
    </Modal>{question}</>
  );
}

const SHOWN = 100;
function Members({ group, groups, onClose, onMoved }: { readonly group: PeerGroup; readonly groups: readonly PeerGroup[]; readonly onClose: () => void; readonly onMoved: () => void }) {
  const members = useGet<PeerMember[]>(`/api/peer-groups/${encodeURIComponent(group.code)}/members`);
  const [text, setText] = useState('');
  const [most, setMost] = useState(SHOWN);
  const [move, setMove] = useState<PeerMember | null>(null);
  const columns: ReadonlyArray<Col<PeerMember>> = [
    { id: 'ticker', label: 'Ticker', render: (m) => m.ticker ?? '—', width: 84, noMenu: true },
    { id: 'name', label: 'Fund', render: (m) => (m.class_id ? <FundName id={m.class_id} ticker={m.ticker} name={m.name} /> : fundNameOf(m.name, m.ticker)), text: (m) => fundNameOf(m.name, m.ticker), minWidth: 180, wrap: true, noMenu: true },
    { id: 'kind', label: 'Kind', render: (m) => styleWords(m.is_index), width: 104, noMenu: true },
    { id: 'expense', label: 'Expense ratio', render: (m) => pct(m.net_expense_ratio), align: 'right', width: 120, noMenu: true },
    { id: 'assets', label: 'Net assets', render: (m) => money(m.latest_net_assets), align: 'right', width: 110, drop: 1, noMenu: true },
    { id: 'months', label: 'History', helpText: explain('history'), render: (m) => (m.history_months === null ? '—' : plural(m.history_months, 'month')), align: 'right', width: 120, noMenu: true },
    { id: 'why', label: 'Why it is here', render: (m) => plainDates(m.peer_reason), text: (m) => plainDates(m.peer_reason), wrap: true, minWidth: 200, noMenu: true },
  ];
  return (
    <Card title={group.name} flush actions={<div className="es-actions"><SearchInput label="Find in this group" placeholder="Find in this group" value={text} onChange={(v) => { setText(v); setMost(SHOWN); }} /><Button onClick={onClose}>Back to all groups</Button></div>}>
      <Await of={members} what="the funds of the group">{(all) => {
        const q = text.trim().toLowerCase();
        const found = q ? all.filter((m) => `${m.ticker ?? ''} ${fundNameOf(m.name, m.ticker)}`.toLowerCase().includes(q)) : all;
        return found.length ? (
          <>
            <Table label={`Funds of ${group.name}`} columns={columns} rows={found.slice(0, most)} rowId={(m) => m.series_id} rowActions={(m) => [{ id: 'move', label: 'Move to another group', onSelect: () => setMove(m) }]} />
            {found.length > most ? <div className="es-tools es-row_end"><span className="es-weak">{num(most)} of {num(found.length)} shown</span><Button onClick={() => setMost(most + SHOWN)}>Show more</Button></div> : null}
          </>
        ) : <Empty waitsForData={!q} title={q ? 'No fund of this group fits' : 'No funds in this group'} />;
      }}</Await>
      {move ? <Move fund={move} from={group.code} groups={groups} onClose={() => setMove(null)} onDone={() => { members.reload(); onMoved(); }} /> : null}
    </Card>
  );
}

const classOf = (g: PeerGroup): string => ASSET_CLASS[g.asset_class] ?? readable(g.asset_class);
const benchmarkOf = (g: PeerGroup): string => (g.benchmark_name ? `${g.benchmark_name}${g.benchmark_ticker ? ` (${g.benchmark_ticker})` : ''}` : g.benchmark_ticker ?? '—');

export function PeerGroups() {
  useTitle('Peer groups');
  const [params, setParams] = useSearchParams();
  const groups = useGet<PeerGroup[]>('/api/peer-groups');
  const coverage = useGet<PeerCoverage>('/api/peer-groups/coverage');
  const overrides = useGet<PeerOverride[]>('/api/peer-groups/overrides');
  const [text, setText] = useState('');
  const [sort, setSort] = useState<Sort>({ column: 'name', direction: 'asc' });
  const [again, setAgain] = useState(false);
  const { busy, run } = useWork();
  // The server keeps the group of a fund typed in by hand (series MS…) in the same place; that one is changed on its own page.
  const moved = (overrides.data ?? []).filter((o) => o.active !== false && !/^MS\d/.test(o.series_id));
  const rows = useMemo(() => {
    const q = text.trim().toLowerCase();
    const s = sort.direction === 'asc' ? 1 : -1;
    return (groups.data ?? []).filter((g) => !q || `${g.name} ${classOf(g)}`.toLowerCase().includes(q))
      .sort((a, b) => s * (sort.column === 'funds' ? a.funds - b.funds : sort.column === 'history' ? a.with_history - b.with_history : sort.column === 'class' ? classOf(a).localeCompare(classOf(b)) || a.name.localeCompare(b.name) : a.name.localeCompare(b.name)));
  }, [groups.data, text, sort]);
  const nameOf = (code: string): string => groups.data?.find((g) => g.code === code)?.name ?? code;
  const show = (code: string): void => setParams({ group: code });
  const columns: ReadonlyArray<Col<PeerGroup>> = [
    { id: 'name', label: 'Peer group', sortable: true, render: (g) => <Button variant="base" onClick={() => show(g.code)}>{g.name}</Button>, text: (g) => g.name, minWidth: 240, noMenu: true },
    { id: 'class', label: 'Kind', sortable: true, render: classOf, text: classOf, width: 150, noMenu: true },
    { id: 'funds', label: 'Funds', sortable: true, render: (g) => num(g.funds), align: 'right', width: 110, noMenu: true },
    { id: 'history', label: 'With enough history', sortable: true, helpText: explain('history'), render: (g) => num(g.with_history), align: 'right', width: 200, noMenu: true },
    { id: 'benchmark', label: 'Benchmark', helpText: 'The fund that stands for the group\'s index. Alpha is measured against the broad index of the asset class instead; a fund\'s Fund Score tab names it.', render: benchmarkOf, text: benchmarkOf, width: 230, wrap: true, drop: 1, noMenu: true },
  ];
  const s = coverage.data?.summary;
  const chosen = groups.data?.find((g) => g.code === params.get('group'));
  return (
    <>
      <ListHeader icon="standard:groups" objectLabel="Funds" title="Peer groups" status={s ? `${plural(s.funds ?? 0, 'fund')} in ${plural(s.groups ?? 0, 'group')}${s.unassigned ? `, ${num(s.unassigned)} without a group` : ''}${coverage.data?.finished_at ? `. Sorted into groups on ${date(coverage.data.finished_at)}` : ''}` : explain('peers')} actions={<Button icon="utility:refresh" disabled={busy !== null} onClick={() => setAgain(true)}>{busy === 'again' ? 'Working...' : 'Sort the funds again'}</Button>} />
      {chosen ? <Members key={chosen.code} group={chosen} groups={groups.data ?? []} onClose={() => setParams({})} onMoved={() => { overrides.reload(); groups.reload(); }} /> : (
        <Await of={groups} what="the peer groups">{(all) => (
          <Card flush title="All peer groups" actions={<SearchInput label="Find a group" placeholder="Find a group" value={text} onChange={setText} />}>
            {rows.length ? <Table label="Peer groups" columns={columns} rows={rows} rowId={(g) => g.code} sort={sort} onSort={setSort} /> : <Empty waitsForData={all.length === 0} title="No group fits">Try a shorter word.</Empty>}
          </Card>
        )}</Await>
      )}
      {moved.length ? (
        <Card title="Funds you moved" flush>
          <Table label="Funds you moved" rows={moved} rowId={(o) => o.series_id} columns={[
            { id: 'name', label: 'Fund', render: (o) => o.name ?? o.series_id, text: (o) => o.name ?? o.series_id, minWidth: 220, noMenu: true },
            { id: 'to', label: 'Moved to', render: (o) => nameOf(o.group_code), width: 230, noMenu: true },
            { id: 'why', label: 'Reason', render: (o) => o.reason, text: (o) => o.reason, wrap: true, minWidth: 220, noMenu: true },
            { id: 'when', label: 'On', render: (o) => date(o.created_at), width: 130, noMenu: true },
          ]} rowActions={(o) => [{ id: 'undo', label: 'Move it back', onSelect: () => void run('undo', async () => { await del(`/api/peer-groups/overrides/${encodeURIComponent(o.series_id)}`); overrides.reload(); return 'The fund goes back with the next sorting.'; }) }]} />
        </Card>
      ) : null}
      {overrides.error ? <InlineAlert variant="error">{overrides.error}</InlineAlert> : null}
      <Terms ids={['peers', 'expense', 'netAssets', 'history']} />
      {again ? <ConfirmModal title="Sort the funds again?" confirmLabel="Sort again" onCancel={() => setAgain(false)} onConfirm={() => { setAgain(false); void run('again', async () => { await runTask('/api/jobs/universe'); await Promise.all([groups.fresh(), coverage.fresh()]); return 'The funds are sorted into their groups.'; }); }}>The program looks at the newest holdings of every fund and sorts it into its group. This takes some minutes. The program does the same by itself every month.</ConfirmModal> : null}
    </>
  );
}
