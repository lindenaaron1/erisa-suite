import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, Card, Combobox, ConfirmModal, DatePicker, InlineAlert, Input, ListHeader, MenuButton, RecordHeader, Section, Textarea } from '../ui';
import { del, post, put } from '../lib/api';
import { useGet, useLater, useProgram, useTitle, useWork } from '../lib/hooks';
import { EMPTY_MANUAL, bodyFrom, formFrom, manualProblems, mixOf, type ManualForm } from '../lib/manual';
import { date, month, moneyOn, num, pct, plainDates, plural, share, whole } from '../lib/show';
import type { ManualDetail, PeerGroup } from '../lib/types';
import { FUND_TYPE, VEHICLE, explain, readable } from '../lib/words';
import { PlanButton } from '../parts/add';
import { Score, ScreenResult, Tests } from '../parts/fund';
import { useLeave, useLeavePage } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';

type Keys<T> = { [K in keyof ManualForm]: ManualForm[K] extends T ? (T extends ManualForm[K] ? K : never) : never }[keyof ManualForm];

function Editor({ start, id, onCancel, onSaved }: { readonly start: ManualForm; readonly id: number | null; readonly onCancel: () => void; readonly onSaved: (id: number) => void }) {
  const [f, setF] = useState(start);
  const [tried, setTried] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const groups = useGet<PeerGroup[]>('/api/peer-groups');
  const code = useLater(f.peer_group_code, 100);
  const peers = useGet<{ peers: number; median_expense: number | null; median_ret3y: number | null; as_of_month: string | null }>(code ? `/api/manual-funds/peer-summary?group=${encodeURIComponent(code)}` : null);
  const { busy, run } = useWork();
  const wrong = manualProblems(f);
  const { minMonths } = useProgram();
  const typed = useMemo(() => JSON.stringify(f) !== JSON.stringify(start), [f, start]);
  const page = useLeavePage(typed);
  const cancel = useLeave(typed, () => { page.free(); onCancel(); });
  const set = <K extends keyof ManualForm>(k: K, v: ManualForm[K]): void => setF((s) => ({ ...s, [k]: v }));
  const text = (k: Keys<string>, label: string, more: { hint?: string; required?: boolean; placeholder?: string } = {}) => <Input label={label} value={f[k]} onChange={(v) => set(k, v)} error={tried ? wrong[k] : null} {...more} />;
  const figure = (k: Keys<number | null>, label: string, hint?: string) => <Input type="number" scale={4} label={label} value={f[k]} onChange={(v) => set(k, v)} hint={hint} error={tried ? wrong[k] : null} />;
  const day = (k: Keys<string | null>, label: string) => <DatePicker label={label} value={f[k]} onChange={(v) => set(k, v)} />;
  const area = (k: Keys<string>, label: string, hint: string) => <Textarea label={label} rows={4} value={f[k]} onChange={(v) => set(k, v)} hint={hint} error={tried ? wrong[k] : null} />;
  const suggest = (): void => { void run('suggest', async () => { const s = await post<{ code: string; name: string; reason: string }>('/api/manual-funds/suggest-group', { name: f.name, fund_type: f.fund_type, holdings_mix: mixOf(f), index_name: f.index_name || null }); set('peer_group_code', s.code); setWhy(`${s.name}: ${s.reason}`); }); };
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setTried(true);
    if (Object.keys(wrong).length) return;
    let saved = id;
    if (await run('save', async () => { if (id === null) saved = (await post<{ id: number }>('/api/manual-funds', bodyFrom(f))).id; else await put(`/api/manual-funds/${id}`, bodyFrom(f)); return 'The fund is saved.'; }) && saved !== null) { page.free(); onSaved(saved); }
  };
  return (
    <Card>
      <form className="es-form" onSubmit={(e) => void save(e)} noValidate>
        <p>Type the figures as they stand on the fact sheet. Costs, returns and holdings are in percent: 0.45 means 0.45%.</p>
        <Section title="The fund"><div className="es-fields">
          <div className="es-two">{text('name', 'Name', { required: true })}</div>
          <Combobox label="Kind" value={f.vehicle} options={['cit', 'stable_value', 'separate_account', 'other'].map((v) => ({ value: v, label: VEHICLE[v]! }))} onChange={(v) => set('vehicle', v ?? 'cit')} />
          {text('identifier', 'Short name', { hint: 'Like a ticker. Optional.' })}{text('cusip', 'CUSIP')}{text('trustee', 'Trustee', { hint: 'The bank or trust company.' })}{text('manager_firm', 'Company that manages it')}{day('inception_date', 'Began on')}
        </div></Section>
        <Section title="How it is compared"><div className="es-fields">
          <Combobox label="Kind of fund" helpText="Each kind of fund has its own tests." value={f.fund_type} options={Object.entries(FUND_TYPE).map(([value, label]) => ({ value, label }))} onChange={(v) => set('fund_type', v ?? 'active')} />
          <div className="es-two"><Combobox label="Peer group" helpText={explain('peers')} required searchable placeholder="Choose a group" value={f.peer_group_code || null} options={(groups.data ?? []).map((g) => ({ value: g.code, label: g.name }))} onChange={(v) => { set('peer_group_code', v ?? ''); setWhy(null); }} error={tried ? wrong.peer_group_code : null} /></div>
          {f.fund_type === 'index' ? <>{text('index_name', 'Index it follows')}{text('index_proxy_ticker', 'ETF on the same index', { hint: 'Its ticker.' })}</> : null}
          <div className="es-wide es-row"><Button onClick={suggest} disabled={busy !== null || !f.name.trim()}>Suggest a group</Button><span className="es-weak" role="status">{why ?? (peers.data ? `${plural(peers.data.peers, 'fund')} in this group. In the middle: cost ${pct(peers.data.median_expense)}, 3-year return ${pct(peers.data.median_ret3y)}.` : 'From the name and what the fund holds.')}</span></div>
        </div></Section>
        <Section title="Cost and size"><div className="es-fields">
          {figure('net_expense_ratio', 'Expense ratio (%)')}{figure('gross_expense_ratio', 'Before discounts (%)')}{figure('management_fee', 'Management fee (%)')}{figure('net_assets_m', 'Net assets ($ million)')}{day('net_assets_date', 'Net assets on')}{day('fact_sheet_date', 'Date of the fact sheet')}
          <div className="es-two">{text('fact_sheet_source', 'Where the fact sheet is from')}</div>
        </div></Section>
        <Section title="Returns, each year (%)"><div className="es-fields">
          {figure('ret1y', '1 year')}{figure('ret3y', '3 years')}{figure('ret5y', '5 years')}{figure('ret10y', '10 years')}{figure('since_inception', 'Since it began')}
          <div className="es-two">{area('calendar_text', 'Calendar years', 'One on each line, like: 2025 12.3')}</div>
          <div className="es-two">{area('monthly_text', 'Months', 'One on each line, like: 2026-01 1.23. With ' + minMonths + ' months the fund gets a Fund Score.')}</div>
        </div></Section>
        <Section title="What it holds (%)"><div className="es-fields">
          {figure('equity_pct', 'Stocks')}{figure('bond_pct', 'Bonds')}{figure('cash_pct', 'Cash')}{figure('other_pct', 'Other')}{figure('us_pct', 'In the U.S.')}{figure('foreign_pct', 'Foreign')}{figure('emerging_pct', 'Emerging markets')}
        </div></Section>
        <Section title="Managers and notes"><div className="es-fields">
          <div className="es-two">{area('managers_text', 'Managers', 'One on each line, like: Pat Example, 2015')}</div><div className="es-two">{area('notes', 'Notes', 'For yourself.')}</div>
        </div></Section>
        {tried && Object.keys(wrong).length ? <InlineAlert variant="error">Look at the fields marked in red.</InlineAlert> : null}
        <div className="es-row es-row_end"><Button onClick={cancel.leave}>Cancel</Button><Button type="submit" variant="brand" disabled={busy !== null}>{busy === 'save' ? 'Saving...' : 'Save the fund'}</Button></div>
      </form>
      {page.question}{cancel.question}
    </Card>
  );
}

function Shown({ d, onEdit }: { readonly d: ManualDetail; readonly onEdit: () => void }) {
  const go = useNavigate();
  const { busy, run } = useWork();
  const [open, setOpen] = useState<'delete' | null>(null);
  const { minMonths } = useProgram();
  const m = d.fund;
  const t = m.trailing_returns ?? {};
  const h = m.holdings_mix;
  const rows: ReadonlyArray<readonly [string, React.ReactNode]> = [
    ['Kind', `${VEHICLE[m.vehicle] ?? readable(m.vehicle)}${m.cusip ? `, CUSIP ${m.cusip}` : ''}`], ['Trustee', m.trustee ?? '—'], ['Managed by', m.manager_firm ?? '—'], ['Began', date(m.inception_date)],
    ['Expense ratio', `${pct(m.net_expense_ratio)}${m.gross_expense_ratio === null ? '' : ` (${pct(m.gross_expense_ratio)} before discounts)`}`], ['Management fee', pct(m.management_fee)], ['Net assets', moneyOn(m.net_assets, m.net_assets_date)],
    ['Returns each year', `1 year ${pct(t.ret1y)}, 3 years ${pct(t.ret3y)}, 5 years ${pct(t.ret5y)}, 10 years ${pct(t.ret10y)}`], ['Holds', h ? `Stocks ${share(h.equity_pct)}, bonds ${share(h.bond_pct)}, cash ${share(h.cash_pct)}, foreign ${share(h.foreign_pct)}` : '—'],
    ['Managers', (m.managers ?? []).map((x) => `${x.name}${x.since_year ? ` (since ${x.since_year})` : ''}`).join('; ') || '—'],
    ['Months of returns', d.monthly_returns.length ? `${d.monthly_returns.length}, from ${month(d.monthly_returns[0]!.month)} to ${month(d.monthly_returns.at(-1)!.month)}` : 'None. Its percentiles come from the yearly returns.'],
    ['Fact sheet', `${date(m.fact_sheet_date)}${m.fact_sheet_source ? `, ${m.fact_sheet_source}` : ''}`], ['Where you use it', d.holders.map((x) => x.name).join('; ') || 'Nowhere yet'], ...(m.notes ? [['Notes', m.notes] as const] : []),
  ];
  return (
    <>
      <RecordHeader icon="standard:form" objectLabel="Manual fund" title={m.name} afterTitle={<Badge tone="lightest">Typed in</Badge>} actions={(
        <div className="es-actions"><Button onClick={() => void go(`/funds/${encodeURIComponent(m.class_id)}`)}>Fund page</Button><Button onClick={() => void go(`/compare?classes=${encodeURIComponent(m.class_id)}`)}>Compare</Button><Button onClick={onEdit}>Edit</Button><PlanButton id={m.class_id} name={m.name} />
          <MenuButton label="More" icon="utility:down" variant="border-filled" items={[{ id: 'delete', label: 'Delete', destructive: true }]} onSelect={() => setOpen('delete')} /></div>
      )} fields={[
        { id: 'score', label: 'Fund Score', value: <Score value={d.score?.scored ? d.score.score : null} /> }, { id: 'group', label: 'Peer group', value: m.group_name ?? '—' }, { id: 'as', label: 'Tested as', value: FUND_TYPE[m.fund_type] ?? '—' }, { id: 'result', label: 'Screen', value: <ScreenResult passed={d.screening?.passed} tests={d.screening?.tests} /> },
      ]} />
      <div className="es-halves">
        <Card title="From the fact sheet"><dl className="es-facts">{rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></Card>
        <Card title={`Compared with ${m.group_name ?? 'its peer group'}`}>
          {d.facts ? <p className="es-lead">Percentiles among {plural(d.facts.peers, 'fund')}: 1 year {whole(d.facts.rank1y)}, 3 years {whole(d.facts.rank3y)}, 5 years {whole(d.facts.rank5y)}, cost {whole(d.facts.expensePercentile)}. <span className="es-weak">{plainDates(d.facts.note)}</span></p> : null}
          {d.screening ? <><p className="es-weak es-lead">Tests of the quarter ending {date(d.screening.quarter_end)}{d.screening.as_of_month ? `, against Fund Scores through ${month(d.screening.as_of_month)}` : ''}.</p><Tests tests={d.screening.tests} flags={d.screening.flags} /></> : <Empty waitsForData title="Not screened yet" />}
          {d.score?.scored ? null : <p className="es-weak es-gap-top">There is no Fund Score yet. It needs {minMonths} months of returns; this fund has {num(d.monthly_returns.length)}.</p>}
        </Card>
      </div>
      <Terms ids={['manual', 'percentile', 'peers', 'expense']} />
      {open === 'delete' ? <ConfirmModal title={`Delete ${m.name}?`} confirmLabel="Delete" destructive busy={busy !== null} onCancel={() => setOpen(null)} onConfirm={() => { void run('delete', async () => { await del(`/api/manual-funds/${m.id}`); void go('/manual-funds'); return 'The fund is deleted.'; }).then(() => setOpen(null)); }}>Take it out of your plan and lists first.</ConfirmModal> : null}
    </>
  );
}

export function ManualFundPage() {
  const { id = '' } = useParams();
  const go = useNavigate();
  const fresh = id === 'new';
  const found = useGet<ManualDetail>(fresh ? null : `/api/manual-funds/${encodeURIComponent(id)}`);
  const [edit, setEdit] = useState(false);
  useEffect(() => setEdit(false), [id]);
  useTitle(fresh ? 'New manual fund' : found.data?.fund.name ?? 'Manual fund');
  if (fresh) return <><ListHeader icon="standard:form" objectLabel="Manual funds" title="Type in a fund" status={explain('manual')} /><Editor start={EMPTY_MANUAL} id={null} onCancel={() => void go('/manual-funds')} onSaved={(n) => void go(`/manual-funds/${n}`, { replace: true })} /></>;
  if (found.status === 404) return <Card><Empty title="This manual fund does not exist" action={<Link to="/manual-funds">See all manual funds</Link>} /></Card>;
  return (
    <Await of={found} what="the fund">{(d) => (edit
      ? <><ListHeader icon="standard:form" objectLabel="Manual funds" title={d.fund.name} status="Change the entry" /><Editor start={formFrom(d)} id={d.fund.id} onCancel={() => setEdit(false)} onSaved={() => { setEdit(false); found.reload(); }} /></>
      : <Shown d={d} onEdit={() => setEdit(true)} />)}</Await>
  );
}
