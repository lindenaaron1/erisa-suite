import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, ButtonIcon, Card, Combobox, ConfirmModal, DatePicker, Input, ListHeader, Modal, Pill, TextCombobox, type Sort } from '../ui';
import { del, download, post } from '../lib/api';
import { useGet, useProgram, useTitle, useWork } from '../lib/hooks';
import { beganOn, feeWords, fundNameOf, fundTitle, month, money, num, pct, plural, whole } from '../lib/show';
import type { ListSummary, SavedScreen, UniverseOptions, UniverseResult, UniverseRow } from '../lib/types';
import { COMPARE_MOST, NO_FILTERS, activeCount, compareLink, filterPairs, filterWords, filtersFrom, hiddenCount, rangeWords, sortFrom, type Filters } from '../lib/universe';
import { FUND_TYPE, VEHICLE, explain, readable } from '../lib/words';
import { AddToList } from '../parts/add';
import { FundName, Score, ScreenResult, Tests } from '../parts/fund';
import { useLeave } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

const PAGE = 50;
const LAST = 'erisa-funds-last';
const remembered = (): string => { try { return sessionStorage.getItem(LAST) ?? ''; } catch { return ''; } };

const opt = (pairs: ReadonlyArray<readonly [string, string]>) => pairs.map(([value, label]) => ({ value, label }));
const KINDS = opt([['any', 'All kinds'], ['mutual_fund', 'Mutual funds'], ['etf', 'ETFs'], ['money_market', 'Money market funds'], ['target_date', 'Target-date funds'], ['cit', 'Typed in by hand']]);
const STYLES = opt([['any', 'Index and active'], ['index', 'Index funds'], ['active', 'Active funds']]);
const RESULTS = opt([['any', 'Any result'], ['pass', 'Pass'], ['fail', 'Fail'], ['not_evaluated', 'Data missing']]);
const CLASSES = opt([['any', 'All share classes'], ['lowest_cost', 'Only the lowest cost'], ['with_ticker', 'Only with a ticker']]);
const FEES = opt([['any', 'With or without'], ['no', 'Without'], ['yes', 'With']]);

function MoreFilters({ f, set, lists, families }: { readonly f: Filters; readonly set: (k: string, v: string) => void; readonly lists: readonly ListSummary[]; readonly families: readonly string[] }) {
  // percentages take two decimals; scores, percentiles, millions and years are whole numbers
  const number = (k: string, label: string, scale = 0) => <Input key={k} type="number" label={label} scale={scale} min={0} value={f[k] === '' ? null : Number(f[k])} onChange={(v) => set(k, v === null ? '' : String(v))} />;
  const only = f.listId ? `list:${f.listId}` : f.inPlan ? 'plan' : 'all';
  return (
    <div className="es-fields es-more">
      <Combobox label="Look in" value={only} options={[{ value: 'all', label: 'All funds' }, { value: 'plan', label: 'My plan' }, ...lists.map((l) => ({ value: `list:${l.id}`, label: l.name }))]} onChange={(v) => { set('listId', v?.startsWith('list:') ? v.slice(5) : ''); set('inPlan', v === 'plan' ? 'true' : ''); }} />
      <TextCombobox label="Fund company" suggestions={families} value={f.family ?? ''} onChange={(v) => set('family', v)} />
      {number('scoreMin', 'Fund Score from')}{number('scoreMax', 'Fund Score to')}
      <Combobox label="Funds without a score" value={f.includeUnscored ?? 'true'} options={opt([['true', 'Show'], ['false', 'Leave out']])} onChange={(v) => set('includeUnscored', v ?? 'true')} />
      {number('expenseMin', 'Expense ratio from (%)', 2)}{number('expenseMax', 'Expense ratio to (%)', 2)}{number('expenseRankMax', 'Cost percentile, at most')}
      {number('rank1yMax', '1-year percentile, at most')}{number('rank3yMax', '3-year percentile, at most')}{number('rank5yMax', '5-year percentile, at most')}
      {number('assetsMin', 'Net assets from ($ million)')}{number('assetsMax', 'Net assets to ($ million)')}
      {number('tenureMin', 'Manager tenure, at least (years)')}{number('minYears', 'Age, at least (years)')}
      <DatePicker label="Began on or after" value={f.inceptionAfter || null} onChange={(v) => set('inceptionAfter', v ?? '')} />
      <DatePicker label="Began before" value={f.inceptionBefore || null} onChange={(v) => set('inceptionBefore', v ?? '')} />
      <Combobox label="Share classes" value={f.shareClass ?? 'any'} options={CLASSES} onChange={(v) => set('shareClass', v ?? 'any')} />
      <Input label="Share class name has" value={f.className ?? ''} onChange={(v) => set('className', v)} />
      <Combobox label="12b-1 fee" helpText={explain('fee12b1')} value={f.fee12b1 ?? 'any'} options={FEES} onChange={(v) => set('fee12b1', v ?? 'any')} />
      <Input label="Exactly these tickers" value={f.tickers ?? ''} onChange={(v) => set('tickers', v)} placeholder="AAAAX, BBBBX" />
      <Combobox label="Funds that stopped reporting" value={f.status ?? 'active'} options={opt([['active', 'Leave out'], ['all', 'Show']])} onChange={(v) => set('status', v ?? 'active')} />
    </div>
  );
}

function Details({ r, onClose }: { readonly r: UniverseRow; readonly onClose: () => void }) {
  const go = useNavigate();
  const managers = Array.isArray(r.manager_names) ? r.manager_names.join(', ') : r.manager_names;
  const facts: ReadonlyArray<readonly [string, string]> = [
    ['Company', r.family ?? '—'], ['Kind', [FUND_TYPE[r.fund_type ?? ''], r.vehicle ? VEHICLE[r.vehicle] ?? readable(r.vehicle) : null].filter(Boolean).join(', ') || '—'], ['Began', beganOn(r.inception_date, r.inception_at_least || r.inception_from_data || r.inception_of_other_class)],
    ['Returns each year', `1 year ${pct(r.ret1y)}, 3 years ${pct(r.ret3y)}, 5 years ${pct(r.ret5y)}`], ['Percentiles', `1 year ${whole(r.rank1y)}, 3 years ${whole(r.rank3y)}, 5 years ${whole(r.rank5y)}, cost ${whole(r.expense_rank)}`],
    ['12b-1 fee', feeWords(r.fee_12b1)], ['Managers', `${managers || '—'}${r.manager_tenure_years === null ? '' : ` (longest ${num(r.manager_tenure_years, 1)} years)`}`],
  ];
  return (
    <Modal title={fundTitle(r.ticker, r.name)} size="medium" onClose={onClose} footer={<><Button onClick={onClose}>Close</Button><Button variant="brand" data-autofocus onClick={() => void go(`/funds/${encodeURIComponent(r.class_id)}`)}>Open the fund</Button></>}>
      <div className="es-details"><dl className="es-facts">{facts.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl><h3 className="es-part">Tests of the screen</h3><Tests tests={r.ips_tests} flags={r.ips_flags} /></div>
    </Modal>
  );
}

function SaveScreen({ onSave, onClose }: { readonly onSave: (name: string) => Promise<boolean>; readonly onClose: () => void }) {
  const [name, setName] = useState('');
  const { leave, question } = useLeave(name.trim() !== '', onClose);
  const go = async (e?: FormEvent): Promise<void> => { e?.preventDefault(); if (name.trim() && await onSave(name.trim())) onClose(); };
  return <><Modal title="Save these filters" size="small" onClose={leave} footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={!name.trim()} onClick={() => void go()}>Save</Button></>}><form onSubmit={(e) => void go(e)}><Input label="Name" required autoFocus value={name} onChange={setName} placeholder="Low-cost index funds" /></form></Modal>{question}</>;
}

export function Funds() {
  useTitle('Funds');
  const go = useNavigate();
  const { load } = useProgram();
  const [params, setParams] = useSearchParams();
  // The address holds the filters, so that the back button works. Without any, the last ones of this window come back.
  useEffect(() => { if ([...params.keys()].length === 0 && remembered()) setParams(new URLSearchParams(remembered()), { replace: true }); }, [params, setParams]);
  const applied = useMemo(() => filtersFrom(params.entries()), [params]);
  const sort = sortFrom(params.get('sort'), params.get('dir'));
  const offset = Math.max(0, Number(params.get('offset')) || 0);
  const [draft, setDraft] = useState<Filters>(applied);
  useEffect(() => setDraft(applied), [applied]);
  const [more, setMore] = useState(false);
  // Filters that are at work must be in sight, also when they come from a saved set or from last time.
  const hidden = hiddenCount(applied);
  useEffect(() => { if (hidden > 0) setMore(true); }, [hidden]);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [open, setOpen] = useState<UniverseRow | null>(null);
  const [ask, setAsk] = useState<'list' | 'save' | null>(null);
  const [gone, setGone] = useState<SavedScreen | null>(null);
  const { busy, run } = useWork();

  const query = new URLSearchParams([...filterPairs(applied), ['sort', sort.column], ['dir', sort.direction]]).toString();
  const found = useGet<UniverseResult>(`/api/universe?${query}&limit=${PAGE}&offset=${offset}`);
  const options = useGet<UniverseOptions>('/api/universe/options');
  const saved = useGet<SavedScreen[]>('/api/screens');
  const lists = useGet<ListSummary[]>('/api/lists');
  const goto = (f: Filters, s: Sort = sort, at = 0): void => {
    const next = new URLSearchParams([...filterPairs(f), ['sort', s.column], ['dir', s.direction], ...(at ? [['offset', String(at)] as [string, string]] : [])]);
    try { sessionStorage.setItem(LAST, next.toString()); } catch { /* the window keeps nothing */ }
    setParams(next);
  };
  const set = (k: string, v: string): void => setDraft((d) => ({ ...d, [k]: v }));
  const submit = (e: FormEvent): void => { e.preventDefault(); goto(draft); };
  const save = (name: string) => run('save', async () => { await post('/api/screens', { name, filters: Object.fromEntries(filterPairs(applied)), sort_key: sort.column, sort_dir: sort.direction }); saved.reload(); return 'The filters are saved.'; });

  const columns: ReadonlyArray<Col<UniverseRow>> = [
    { id: 'ticker', label: 'Ticker', sortable: true, render: (r) => r.ticker ?? '—', width: 88 },
    { id: 'name', label: 'Fund', sortable: true, render: (r) => <FundName id={r.class_id} ticker={r.ticker} name={r.name} className={r.class_name} manual={r.is_manual} vehicle={r.vehicle} cheapest={r.is_lowest_cost} />, minWidth: 190, wrap: true },
    { id: 'group_name', label: 'Peer group', sortable: true, helpText: explain('peers'), render: (r) => r.group_name ?? '—', text: (r) => r.group_name ?? '', width: 158, wrap: true },
    { id: 'net_expense_ratio', label: 'Expense ratio', sortable: true, helpText: explain('expense'), render: (r) => pct(r.net_expense_ratio), align: 'right', width: 146 },
    { id: 'score', label: 'Fund Score', sortable: true, helpText: explain('score'), render: (r) => <Score value={r.scored ? r.score : null} />, align: 'center', width: 146 },
    { id: 'rank3y', label: '3 years', sortable: true, helpText: `Percentile of its 3-year return. ${explain('percentile')}`, render: (r) => whole(r.rank3y), align: 'right', width: 100, drop: 2 },
    { id: 'rank5y', label: '5 years', sortable: true, helpText: `Percentile of its 5-year return. ${explain('percentile')}`, render: (r) => whole(r.rank5y), align: 'right', width: 100, drop: 3 },
    { id: 'latest_net_assets', label: 'Net assets', sortable: true, render: (r) => money(r.latest_net_assets), align: 'right', width: 112, drop: 4 },
    { id: 'years', label: 'Age', sortable: true, render: (r) => (r.years === null ? '—' : `${num(r.years, 0)} yr`), align: 'right', width: 72, drop: 5 },
    { id: 'ips_passed', label: 'Screen', sortable: true, helpText: explain('screen'), render: (r) => <Button variant="base" onClick={() => setOpen(r)} aria-label={`Tests of ${r.ticker ?? fundNameOf(r.name)}`}><ScreenResult passed={r.ips_tests?.length ? r.ips_passed : null} tests={r.ips_tests} /></Button>, width: 130 },
  ];
  const o = options.data;
  const names = { group: (code: string) => o?.groups.find((g) => g.code === code)?.name ?? code, list: (id: string) => lists.data?.find((l) => String(l.id) === id)?.name ?? id };
  const said = filterWords(applied, names);
  const total = found.data?.total ?? 0;
  const pager = total > PAGE ? (
    <div className="es-row"><span className="es-weak">{rangeWords(offset, PAGE, total)}</span>
      <ButtonIcon icon="utility:chevronleft" label="Previous page" variant="border-filled" disabled={offset === 0 || found.loading} onClick={() => goto(applied, sort, Math.max(0, offset - PAGE))} />
      <ButtonIcon icon="utility:chevronright" label="Next page" variant="border-filled" disabled={offset + PAGE >= total || found.loading} onClick={() => goto(applied, sort, offset + PAGE)} />
    </div>
  ) : <span className="es-weak">{found.data ? rangeWords(0, PAGE, total) : ''}</span>;
  return (
    <>
      <ListHeader icon="standard:investment_account" objectLabel="Funds" title="All funds" status={o ? `${plural(Object.values(o.counts).reduce((a, b) => a + b, 0), 'share class', 'share classes')}${o.as_of_month ? `, scores through ${month(o.as_of_month)}` : ''}` : ''}
        actions={<div className="es-actions"><Button icon="utility:download" disabled={busy !== null || total === 0} onClick={() => void run('excel', async () => `${await download(`/api/universe/export.xlsx?${query}&limit=20000`, 'funds.xlsx')} is downloaded.`)}>{busy === 'excel' ? 'Making the file...' : 'Excel'}</Button><Button onClick={() => setAsk('save')} disabled={activeCount(applied) === 0}>Save filters</Button></div>} />
      <Card>
        <form onSubmit={submit} className="es-form">
          <div className="es-fields">
            <Input label="Name, company or ticker" value={draft.text ?? ''} onChange={(v) => set('text', v)} />
            <Combobox label="Kind" value={draft.kind ?? 'any'} options={KINDS} onChange={(v) => set('kind', v ?? 'any')} />
            <Combobox label="Index or active" value={draft.management ?? 'any'} options={STYLES} onChange={(v) => set('management', v ?? 'any')} />
            <Combobox label="Peer group" searchable noneOption="All peer groups" placeholder="All peer groups" value={draft.groups || null} options={(o?.groups ?? []).map((g) => ({ value: g.code, label: `${g.name} (${num(g.funds)})` }))} onChange={(v) => set('groups', v ?? '')} />
            <Combobox label="Result of the screen" value={draft.ipsResult ?? 'any'} options={RESULTS} onChange={(v) => set('ipsResult', v ?? 'any')} />
          </div>
          {more ? <MoreFilters f={draft} set={set} lists={lists.data ?? []} families={o?.families ?? []} /> : null}
          <div className="es-row"><Button type="submit" variant="brand">Show funds</Button><Button onClick={() => setMore(!more)} aria-expanded={more}>{more ? 'Fewer filters' : hidden ? `More filters (${hidden} in use)` : 'More filters'}</Button><Button variant="base" onClick={() => { setMore(false); goto(NO_FILTERS, { column: 'score', direction: 'asc' }); }}>Clear</Button>
            {(saved.data ?? []).length ? <span className="es-row"><span className="es-weak">Saved:</span>{saved.data!.map((s) => <span key={s.id} className="es-saved"><Button variant="base" title={filterWords(filtersFrom(Object.entries(s.filters)), names).join(', ') || undefined} onClick={() => goto(filtersFrom(Object.entries(s.filters)), sortFrom(s.sort_key, s.sort_dir))}>{s.name}</Button><ButtonIcon icon="utility:close" label={`Delete the saved filters ${s.name}`} size="xx-small" onClick={() => setGone(s)} /></span>)}</span> : null}
          </div>
        </form>
      </Card>
      <Await of={found} what="the funds">{(r) => (
        <Card flush>
          <div className="es-tools">
            <span role="status">{said.length ? `Shown: ${said.join(', ')}. ` : 'All funds. '}{found.loading ? 'Loading...' : ''}</span>
            <div className="es-row">
              {picked.length ? <><Pill label={`${picked.length} chosen`} onRemove={() => setPicked([])} /><Button disabled={picked.length < 2 || picked.length > COMPARE_MOST} title={picked.length > COMPARE_MOST ? `At most ${COMPARE_MOST} funds` : undefined} onClick={() => void go(compareLink(picked))}>Compare</Button><Button onClick={() => setAsk('list')}>Add to a list</Button></> : <span className="es-weak">Tick 2 to {COMPARE_MOST} funds to compare them.</span>}
              {pager}
            </div>
          </div>
          {r.rows.length ? <Table label="Funds" columns={columns} rows={r.rows} rowId={(x) => x.class_id} sort={sort} onSort={(s) => goto(applied, s)} selected={picked} onSelectedChange={setPicked} loading={found.loading} />
            : <Empty waitsForData={activeCount(applied) === 0 || !load?.usable} title="No fund fits these filters" action={<Button onClick={() => goto(NO_FILTERS)}>Clear the filters</Button>}>Try fewer filters, or a shorter name.</Empty>}
          {r.rows.length > 15 ? <div className="es-tools es-row_end">{pager}</div> : null}
        </Card>
      )}</Await>
      <Terms ids={['score', 'peers', 'expense', 'percentile', 'shareClass', 'indexFund', 'active', 'netAssets']} />
      {open ? <Details r={open} onClose={() => setOpen(null)} /> : null}
      {ask === 'list' ? <AddToList ids={picked} onClose={() => setAsk(null)} onDone={() => setPicked([])} /> : null}
      {ask === 'save' ? <SaveScreen onSave={save} onClose={() => setAsk(null)} /> : null}
      {gone ? <ConfirmModal title={`Delete "${gone.name}"?`} confirmLabel="Delete" destructive onCancel={() => setGone(null)} onConfirm={() => { const s = gone; setGone(null); void run('delete', async () => { await del(`/api/screens/${s.id}`); saved.reload(); return 'Deleted.'; }); }}>The funds themselves stay.</ConfirmModal> : null}
    </>
  );
}
