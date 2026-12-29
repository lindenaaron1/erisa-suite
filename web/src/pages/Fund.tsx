import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, Card, CheckboxToggle, Input, LineChart, MenuButton, Modal, RecordHeader, Tabs } from '../ui';
import { del, put } from '../lib/api';
import { useGet, useProgram, useTitle, useWork } from '../lib/hooks';
import { MARKS, byYear, growth, marksIn } from '../lib/returns';
import { alertTitle, beganOn, classBeyond, date, feeWords, fundNameOf, month, money, moneyOn, num, pct, plainDates, points, sentence, share, sureWords } from '../lib/show';
import type { FundScore, FundSheet, IndexInfo, ManualFund, Monitoring } from '../lib/types';
import { FUND_TYPE, VEHICLE, explain, readable, styleWords } from '../lib/words';
import { AddToList, PlanButton } from '../parts/add';
import { Points, Score, ScreenResult } from '../parts/fund';
import { useLeave } from '../parts/leave';
import { PlatformsCard } from '../parts/platforms';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

const Facts = ({ rows }: { readonly rows: ReadonlyArray<readonly [string, React.ReactNode]> }) => <dl className="es-facts">{rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;

function Overview({ f, classId, manual }: { readonly f: FundSheet; readonly classId: string; readonly manual: ManualFund | undefined }) {
  const p = f.profile;
  const kind = manual ? VEHICLE[manual.vehicle] ?? readable(manual.vehicle) : f.is_etf ? [f.is_index === null ? null : styleWords(f.is_index), 'ETF'].filter(Boolean).join(', ') : styleWords(f.is_index);
  const classes: ReadonlyArray<Col<FundSheet['classes'][number]>> = [
    { id: 'ticker', label: 'Ticker', render: (c) => c.ticker ?? '—', width: 90, noMenu: true },
    { id: 'name', label: 'Share class', render: (c) => (c.class_id === classId ? <strong>{c.class_name ?? c.class_id} (this one)</strong> : <Link to={`/funds/${encodeURIComponent(c.class_id)}`}>{c.class_name ?? c.class_id}</Link>), minWidth: 160, noMenu: true },
    { id: 'expense', label: 'Expense ratio', helpText: explain('expense'), render: (c) => pct(c.net_expense_ratio), align: 'right', width: 140, noMenu: true },
    { id: 'low', label: '', render: (c) => (c.is_lowest_cost ? <Badge tone="success">Lowest cost</Badge> : null), width: 130, noMenu: true },
  ];
  return (
    <div className="es-halves">
      <div className="es-stack">
        <Card title="About the fund"><Facts rows={[
          ['Company', f.adviser ?? '—'],
          ['Began', f.inception_date ? beganOn(f.inception_date, f.inception_at_latest) : f.returns[0] ? `Not on record. Returns are on file since ${month(f.returns[0].month)}.` : 'Not on record'],
          ['Kind', kind],
          ['Index', [...new Set([f.index_tracked ?? f.broad_index, f.narrow_index].filter(Boolean))].join('; ') || '—'],
          ['Expense ratio', <>{pct(f.net_expense_ratio)}{f.gross_expense_ratio !== null && f.gross_expense_ratio !== f.net_expense_ratio ? <span className="es-weak"> ({pct(f.gross_expense_ratio)} before discounts)</span> : null}</>],
          ['12b-1 fee', feeWords(f.fee_12b1)],
          ['Net assets', moneyOn(f.net_assets, f.net_assets_date)],
          ['Peer group', <>{f.group_name ?? '—'}{f.peer_reason ? <div className="es-weak es-small">{plainDates(f.peer_reason)}</div> : null}</>],
        ]} /></Card>
        <Card title="Share classes" flush>{f.classes.length ? <Table label="Share classes" columns={classes} rows={f.classes} rowId={(c) => c.class_id} /> : <Empty title="No other share classes" />}</Card>
      </div>
      <div className="es-stack">
        <Card title="What it holds">{p ? <Facts rows={[
          ['Stocks', share(p.equity_pct)], ['Bonds', share(p.bond_pct)], ['Cash', share(p.cash_pct)],
          ['In the U.S.', share(p.us_pct)], ['Foreign', share(p.foreign_pct)], ['Emerging markets', share(p.emerging_pct)],
          ...(f.us_figures_note ? [['Size and style', f.us_figures_note] as const] : [
            ['Company size', p.size_percentile === null ? '—' : `${num(p.size_percentile)} on a scale where 0 is the largest companies`] as const,
            ['Value or growth', p.style_score === null ? '—' : `${num(p.style_score, 2)} (below 0 leans to value, above 0 to growth)`] as const,
          ]),
          ...(p.avg_years_to_maturity === null ? [] : [['Years until its bonds are due', num(p.avg_years_to_maturity, 1)] as const]),
          ['Number of holdings', num(p.holdings_count)],
          ...(f.lending_collateral_note ? [['Lent securities', f.lending_collateral_note] as const] : []),
        ]} /> : <Empty waitsForData title="No holdings on file">The fund has not reported its holdings to the SEC yet.</Empty>}</Card>
        <Card title="Managers">{f.managers?.length ? <ul className="es-list">{f.managers.map((m) => <li key={`${m.name} ${m.left ?? ''}`}>{m.name}{m.left ? ' (has left)' : m.start_year ? `, since ${m.start_year}` : ''}{sureWords(m.confidence) ? <span className="es-weak"> ({sureWords(m.confidence)})</span> : null}</li>)}</ul> : <Empty waitsForData title="No managers on file" />}</Card>
      </div>
    </div>
  );
}

function ScoreTab({ f, classId }: { readonly f: FundSheet; readonly classId: string }) {
  const past = useGet<FundScore[]>(`/api/funds/${encodeURIComponent(classId)}/scores`);
  const { minMonths } = useProgram();
  const s = f.score;
  if (!s) return <Card><Empty waitsForData title="No Fund Score yet">A Fund Score needs {minMonths} months of returns.</Empty></Card>;
  const line = [...(past.data ?? [])].filter((x) => x.score !== null).sort((a, b) => a.as_of.localeCompare(b.as_of));
  const m = s.measures;
  return (
    <div className="es-stack">
      <div className="es-cols">
        <Card title="Fund Score">
          {s.scored ? <div className="es-row"><Score value={s.score} large /><div>{points(s.points)} points, data of {month(s.as_of)}<div className="es-weak es-small">Average Fund Score over 1 year {num(f.rollups?.avg_12)}, 3 years {num(f.rollups?.avg_36)}, 5 years {num(f.rollups?.avg_60)}</div></div></div> : <p>This fund has no Fund Score. {sentence(plainDates(s.unscored_reason) || 'There is not enough data')}</p>}
          {f.popular_index_note ? <p className="es-weak es-gap-top">{f.popular_index_note}</p> : null}
          {line.length > 1 ? <div className="es-gap-top"><LineChart title="Fund Score over time (lower is better)" height={200} legend="none" categories={line.map((x) => month(x.as_of))} series={[{ name: 'Fund Score', values: line.map((x) => x.score!) }]} valueLabel="Fund Score" format={(n) => num(n)} /></div> : null}
        </Card>
        <Card title="Behind the score">{m ? <Facts rows={[['1-year return', pct(m.ret1y)], ['3-year return, each year', pct(m.ret3y)], ['5-year return, each year', pct(m.ret5y)], ['Alpha, 3 years', pct(m.alpha3y)], ['Sharpe ratio, 3 years', num(m.sharpe3y, 2)]]} /> : <p className="es-weak">No figures yet.</p>}</Card>
      </div>
      {s.criteria?.length ? <Card title="Points behind the Fund Score" flush><Points criteria={s.criteria} /></Card> : null}
      <Terms ids={['score', 'points', 'percentile', 'alpha', 'sharpe', 'tenure']} />
    </div>
  );
}

const SHORT = 5;
const NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function Returns({ f }: { readonly f: FundSheet }) {
  const [all, setAll] = useState(false);
  if (f.returns.length === 0) return <Card><Empty waitsForData title="No returns on file">The program has no monthly returns for this fund.</Empty></Card>;
  const years = byYear(f.returns);
  const shown = all ? years : years.slice(0, SHORT);
  const g = growth(f.returns);
  return (
    <div className="es-stack">
      {g.values.length > 1 ? <Card title="What $10,000 became"><LineChart height={240} legend="none" categories={g.categories} series={[{ name: 'Value', values: g.values }]} format={(n) => money(n)} formatFull={(n) => money(n)} footer="With all payouts put back in, after the fund's own costs. Past returns do not tell what comes next." /></Card> : null}
      <Card title="Return of each month (%)" flush actions={years.length > SHORT ? <Button onClick={() => setAll(!all)}>{all ? `Show the last ${SHORT} years` : `Show all ${years.length} years`}</Button> : undefined}>
        <Table label="Return of each month" rows={shown} rowId={(y) => y.year} columns={[
          { id: 'year', label: 'Year', render: (y) => <strong>{y.year}</strong>, width: 58, noMenu: true },
          ...NAMES.map((n, i) => ({ id: n, label: n, align: 'right' as const, noMenu: true, minWidth: 63, render: (y: (typeof years)[number]) => { const r = y.months[i]; return r ? `${pct(r.ret).replace('%', '')}${MARKS[r.source ?? '']?.mark ?? ''}` : ''; } })),
          { id: 'total', label: 'Whole year', align: 'right', noMenu: true, render: (y) => <strong>{y.total === null ? '' : pct(y.total).replace('%', '')}</strong>, width: 92 },
        ]} />
        {marksIn(f.returns.filter((r) => shown.some((y) => r.month.startsWith(y.year)))).map((k) => <p key={k} className="es-pad es-weak es-small es-gap-top">{MARKS[k]!.mark} {MARKS[k]!.text}</p>)}
      </Card>
    </div>
  );
}

function IndexEditor({ info, classId, onClose, onDone }: { readonly info: IndexInfo; readonly classId: string; readonly onClose: () => void; readonly onDone: () => void }) {
  const [name, setName] = useState(info.index_tracked ?? '');
  const [ticker, setTicker] = useState(info.index_proxy_ticker ?? '');
  const [note, setNote] = useState(info.index_note ?? '');
  const { busy, run } = useWork();
  const url = `/api/funds/${encodeURIComponent(classId)}/index`;
  const { leave, question } = useLeave(name !== (info.index_tracked ?? '') || ticker !== (info.index_proxy_ticker ?? '') || note !== (info.index_note ?? ''), onClose);
  const save = async (): Promise<void> => { if (await run('save', async () => { const r = await put<IndexInfo>(url, { index_name: name.trim(), proxy_ticker: ticker.trim().toUpperCase() || null, note: note.trim() }); return r?.warning ? { warning: `Saved. ${r.warning}` } : 'Saved. The tests use this index from now on.'; })) { onDone(); onClose(); } };
  const back = async (): Promise<void> => { if (await run('back', async () => { await del(url); return "Back to the index in the fund's filings."; })) { onDone(); onClose(); } };
  return (
    <><Modal title="Index of this fund" size="small" onClose={leave} footerStart={info.index_tracked_source === 'manual' ? <Button disabled={busy !== null} onClick={() => void back()}>Use the filings again</Button> : undefined}
      footer={<><Button onClick={leave}>Cancel</Button><Button variant="brand" disabled={busy !== null || name.trim().length < 4} onClick={() => void save()}>Save</Button></>}>
      <div className="es-form">
        <p>Filings sometimes name the index in a way the program cannot read. Type it as it stands in the prospectus.</p>
        <Input label="Index" required value={name} onChange={setName} error={name.trim().length < 4 ? 'At least 4 characters.' : null} />
        <Input label="ETF that follows the same index" value={ticker} onChange={setTicker} hint="Its ticker. The fund is measured against it. Leave it empty to let the program choose." />
        <Input label="Note" value={note} onChange={setNote} hint="For example where you read it." />
      </div>
    </Modal>{question}</>
  );
}

function Watch({ classId, ticker, isIndex, classes }: { readonly classId: string; readonly classes: FundSheet['classes']; readonly ticker: string | null; readonly isIndex: boolean | null }) {
  const id = encodeURIComponent(classId);
  const mon = useGet<Monitoring>(`/api/funds/${id}/monitoring`);
  const index = useGet<IndexInfo>(`/api/funds/${id}/index`);
  const [edit, setEdit] = useState(false);
  const { run } = useWork();
  const flip = (enabled: boolean): void => { void run('watch', async () => { await put(`/api/funds/${id}/watch`, { enabled }); mon.reload(); return enabled ? 'Daily alerts are on for this fund.' : 'The switch is off.'; }); };
  const through = { plan: 'your plan', list: 'a list', switch: 'the switch below' };
  return (
    <Await of={mon} what="the alerts of this fund">{(m) => (
      <div className="es-halves">
        <div className="es-stack">
          <Card title="Daily alerts">
            <div className="es-form">
              <p>{m.monitored ? `This fund is checked once a day while the program is open, because of ${[...new Set(m.sources.map((s) => through[s]))].join(' and ')}.` : 'This fund is not checked by itself.'}</p>
              <CheckboxToggle label="Check it even when it is in no plan or list" checked={m.watch?.enabled ?? false} onChange={flip} onText="On" offText="Off" />
              <p className="es-weak es-small">Funds of your plan, and of lists with daily alerts on, are always checked.</p>
              {m.alerts.length ? <ul className="es-list">{m.alerts.map((a) => <li key={a.id}>{date(a.alert_date)}: {alertTitle({ ticker, title: a.title })} ({a.status})</li>)}</ul> : <p className="es-weak">No alerts for this fund.</p>}
            </div>
          </Card>
          <Card title="Where you use it">{m.holders.length ? <ul className="es-list">{m.holders.map((h) => <li key={`${h.kind}${h.id}${h.class_id}`}>{h.kind === 'list' ? <Link to={`/lists/${h.id}`}>{h.name}</Link> : <Link to="/plan">{h.name}</Link>}{h.same_class ? '' : `, as ${h.ticker ?? 'another share class'}`}</li>)}</ul> : <p className="es-weak">Not in your plan and not on a list.</p>}</Card>
        </div>
        <div className="es-stack">
          <Card title="Index it is measured against" actions={index.data ? <Button onClick={() => setEdit(true)}>Change</Button> : undefined}>
            {index.data ? <Facts rows={[
              ['Index', <>{index.data.index_tracked ?? '—'} <span className="es-weak">{index.data.index_tracked_source === 'manual' ? `(typed in${index.data.index_set_at ? ` ${date(index.data.index_set_at)}` : ''})` : index.data.index_tracked ? '(from its filings)' : ''}</span></>],
              ['Measured with', index.data.proxy_label ?? (index.data.peer_benchmark ? `${index.data.peer_benchmark}, the benchmark of its peer group` : 'No fund known for this index')],
              ...(index.data.index_note ? [['Note', index.data.index_note] as const] : []),
              ...(index.data.filing_names.length ? [['Names in filings', index.data.filing_names.map((n) => n.index_name).join('; ')] as const] : []),
            ]} /> : <p className="es-weak">{index.error ?? 'Loading...'}</p>}
            {isIndex !== false ? null : <p className="es-weak es-small es-gap-top">This is an active fund. The index is for information only.</p>}
          </Card>
          <PlatformsCard classId={classId} classes={classes} />
          <Card title="Earlier screens" flush={m.screening.length > 0}>
            {m.screening.length ? <Table label="Earlier screens" rows={m.screening} rowId={(r) => `${r.quarter_end}${r.plan_name ?? r.list_name ?? ''}`} columns={[
              { id: 'q', label: 'Quarter ending', render: (r) => date(r.quarter_end), width: 130, noMenu: true },
              { id: 'where', label: 'Where', render: (r) => r.plan_name ?? r.list_name ?? '', text: (r) => r.plan_name ?? r.list_name ?? '', minWidth: 110, wrap: true, noMenu: true },
              { id: 'type', label: 'Tested as', render: (r) => FUND_TYPE[r.fund_type ?? ''] ?? '—', width: 130, wrap: true, noMenu: true },
              { id: 'result', label: 'Result', render: (r) => <ScreenResult passed={r.passed} tests={r.tests} />, width: 130, noMenu: true },
            ]} /> : <Empty title="Not screened yet">Funds of your plan and of your lists are screened.</Empty>}
          </Card>
        </div>
        {edit && index.data ? <IndexEditor info={index.data} classId={classId} onClose={() => setEdit(false)} onDone={index.reload} /> : null}
      </div>
    )}</Await>
  );
}

export function Fund() {
  const { classId = '' } = useParams();
  const id = encodeURIComponent(classId);
  const go = useNavigate();
  const fund = useGet<FundSheet>(`/api/funds/${id}`);
  const typed = useGet<ManualFund[]>('/api/manual-funds');
  const [tab, setTab] = useState('overview');
  const [add, setAdd] = useState<'list' | null>(null);
  useTitle(fund.data ? fund.data.ticker ?? fundNameOf(fund.data.fund_name) : 'Fund');
  if (fund.status === 404) return <Card><Empty waitsForData title="This fund is not in the program" action={<Link to="/funds">Search all funds</Link>}>Check the ticker, or search for the name.</Empty></Card>;
  const manual = typed.data?.find((m) => m.class_id === classId);
  return (
    <Await of={fund} what="the fund">{(f) => (
      <>
        <RecordHeader icon="standard:investment_account" objectLabel={f.ticker ? `Fund · ${f.ticker}` : 'Fund'} title={fundNameOf(f.fund_name, f.ticker ?? classId)} afterTitle={manual ? <Badge tone="lightest">Typed in</Badge> : undefined} actions={(
          <div className="es-actions">
            {manual ? <Button onClick={() => void go(`/manual-funds/${manual.id}`)}>Open the entry</Button> : null}
            <Button onClick={() => void go(`/compare?classes=${id}`)}>Compare</Button>
            <MenuButton label="Add" items={[{ id: 'list', label: 'Add to a list' }]} icon="utility:down" variant="border-filled" onSelect={() => setAdd('list')} />
            <PlanButton id={classId} name={fundNameOf(f.fund_name, f.ticker ?? classId)} />
          </div>
        )} fields={[
          { id: 'score', label: 'Fund Score', value: <Score value={f.score?.scored ? f.score.score : null} /> },
          { id: 'class', label: 'Share class', value: classBeyond(f.fund_name, f.class_name) || '—' },
          { id: 'group', label: 'Peer group', value: f.group_name ?? '—' },
          { id: 'cost', label: 'Expense ratio', value: pct(f.net_expense_ratio) },
          { id: 'assets', label: 'Net assets', value: money(f.net_assets) },
          { id: 'ret', label: '3-year return, each year', value: pct(f.score?.measures?.ret3y) },
        ]} />
        <Tabs label="Fund" value={tab} onChange={setTab} tabs={[
          { id: 'overview', label: 'Overview', content: <div className="es-stack"><Overview f={f} classId={classId} manual={manual} /><Terms ids={['score', 'peers', 'expense', 'shareClass', 'fee12b1', 'netAssets']} /></div> },
          { id: 'score', label: 'Fund Score', content: <ScoreTab f={f} classId={classId} /> },
          { id: 'returns', label: 'Returns', content: <Returns f={f} /> },
          { id: 'watch', label: 'Alerts and index', content: <Watch classId={classId} ticker={f.ticker} isIndex={f.is_index} classes={f.classes} /> },
        ]} />
        {add === 'list' ? <AddToList ids={[classId]} onClose={() => setAdd(null)} /> : null}
      </>
    )}</Await>
  );
}
