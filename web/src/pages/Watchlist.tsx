import { useState } from 'react';
import { Badge, Button, Card, ListHeader, Modal, RadioGroup, Section, Textarea, type LookupItem } from '../ui';
import { get, post } from '../lib/api';
import { useGet, useTitle, useWork } from '../lib/hooks';
import { groupRepeats } from '../lib/lists';
import { date, fundNameOf, fundTitle, num, pct, plainDates, plural, whole } from '../lib/show';
import type { Candidate, ScoreReview, WatchItem } from '../lib/types';
import { DECISIONS, DECISION_NOTE, FUND_TYPE, PROGRAM, REVIEW_STATUS, WATCH_STATUS, explain, noteProblem, readable } from '../lib/words';
import { FundName, FundPicker, Score, Tests } from '../parts/fund';
import { useLeave } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

const OTHERS: ReadonlyArray<Col<Candidate>> = [
  { id: 'ticker', label: 'Ticker', render: (c) => c.ticker ?? '—', width: 84, noMenu: true },
  { id: 'name', label: 'Fund', render: (c) => <FundName id={c.class_id} ticker={c.ticker} name={c.name} />, minWidth: 180, noMenu: true },
  { id: 'score', label: 'Fund Score', render: (c) => <Score value={c.score} />, align: 'center', width: 100, noMenu: true },
  { id: 'expense', label: 'Expense ratio', render: (c) => pct(c.net_expense_ratio), align: 'right', width: 116, noMenu: true },
  { id: 'r3', label: '3 years', helpText: explain('percentile'), render: (c) => whole(c.rank3y), align: 'right', width: 100, noMenu: true },
  { id: 'r5', label: '5 years', helpText: explain('percentile'), render: (c) => whole(c.rank5y), align: 'right', width: 100, noMenu: true },
  { id: 'years', label: 'Age', render: (c) => (c.years === null ? '—' : `${num(c.years)} yr`), align: 'right', width: 76, noMenu: true },
];

const asChoice = (c: Candidate): LookupItem => ({ id: c.class_id, label: fundTitle(c.ticker, c.name), icon: 'standard:investment_account' });
/** What a decision changes apart from the entry itself. */
const EFFECT: Record<string, string> = { replace: 'Your plan changes too: this fund leaves it today, and the new fund joins today unless your plan has it already.', remove: 'Your plan changes too: this fund leaves it today.' };

function Entry({ item, onClose, onDone }: { readonly item: WatchItem; readonly onClose: () => void; readonly onDone: () => void }) {
  const [decision, setDecision] = useState<string>('monitor');
  const [note, setNote] = useState('');
  const [other, setOther] = useState<LookupItem | null>(null);
  const [tried, setTried] = useState(false);
  const [found, setFound] = useState(item.replacements);
  const [showTests, setShowTests] = useState(false);
  const { busy, run } = useWork();
  const problem = noteProblem(note, DECISION_NOTE);
  const noFund = decision === 'replace' && !other ? 'Choose the fund that takes its place.' : null;
  const open = item.status === 'watch';
  const past = groupRepeats(item.notes ?? []);
  const { leave, question } = useLeave(note.trim() !== '' || other !== null, onClose);
  const save = async (): Promise<void> => {
    setTried(true);
    if (problem || noFund) return;
    if (await run('decide', async () => {
      const r = await post<{ closed?: boolean }>(`/api/watchlist/${item.id}/notes`, { decision, note: note.trim(), ...(decision === 'replace' && other ? { replacement_class_id: other.id } : {}) });
      return r.closed ? 'Saved. The entry is closed.' : 'Saved.';
    })) { onDone(); onClose(); }
  };
  const search = (): void => { void run('search', async () => { setFound(await get<WatchItem['replacements']>(`/api/watchlist/${item.id}/replacements`)); return 'The search is done.'; }); };
  return (
    <><Modal title={fundTitle(item.ticker, item.fund_name)} size="medium" onClose={leave} footer={open ? <><Button onClick={leave}>Not now</Button><Button variant="brand" disabled={busy !== null} onClick={() => void save()}>Save the decision</Button></> : <Button variant="brand" onClick={onClose}>Close</Button>}>
      <div className="es-details">
        <div><p>{plainDates(item.reason_opened) || 'It failed a test.'}</p><p className="es-weak">{[WATCH_STATUS[item.status] ?? readable(item.status), `since the screen of ${date(item.opened_quarter)}`, FUND_TYPE[item.fund_type ?? '']].filter(Boolean).join(' · ')}{item.closed_reason ? `. ${item.closed_reason}` : ''}</p></div>
        {open ? (
          <div className="es-form">
            <RadioGroup label="Your decision" value={decision} onChange={setDecision} options={DECISIONS} />
            {EFFECT[decision] ? <p>{EFFECT[decision]}</p> : null}
            {decision === 'replace' ? <FundPicker label="Replaced by" required value={other} onChange={setOther} hint="Any fund will do. The search below shows funds that pass." error={tried ? noFund : null} /> : null}
            <Textarea label="Reason" required rows={3} value={note} onChange={setNote} hint={`At least ${DECISION_NOTE} characters. It is kept with the date.`} error={tried ? problem : null} />
          </div>
        ) : null}
        <div>
          <div className="es-row es-row_between"><h3 className="es-part">Other funds of the same peer group that pass</h3>{open ? <Button disabled={busy !== null} onClick={search}>{busy === 'search' ? 'Searching...' : found ? 'Search again' : 'Search now'}</Button> : null}</div>
          {found?.candidates.length ? <><p className="es-weak es-small">Searched on {date(found.created_at)}. A starting point for your own research, not advice.</p><Table label="Other funds" columns={decision === 'replace' ? [...OTHERS.filter((c) => c.id !== 'r5' && c.id !== 'years'), { id: 'choose', label: 'Choose', render: (c) => <Button aria-label={`Choose ${c.ticker ?? fundNameOf(c.name)}`} onClick={() => setOther(asChoice(c))}>Choose</Button>, width: 100, noMenu: true }] : OTHERS} rows={found.candidates} rowId={(c) => c.class_id} /></> : <p className="es-weak">{found ? 'No fund of the group passes every test.' : 'Not searched yet.'}</p>}
        </div>
        {past.length ? <div><h3 className="es-part">Earlier decisions</h3>{past.map((n) => <div key={n.id} className="es-alert"><strong>{DECISIONS.find((d) => d.value === n.decision)?.label ?? readable(n.decision)}</strong><span>{n.note}</span><span className="es-weak es-small">{date(n.created_at)}{n.times > 1 ? `, saved ${n.times} times` : ''}</span></div>)}</div> : null}
        <Section title="Tests of the last screen" open={showTests} onToggle={setShowTests}><Tests tests={item.latest_tests} /></Section>
      </div>
    </Modal>{question}</>
  );
}

function Review({ r, onClose, onDone }: { readonly r: ScoreReview; readonly onClose: () => void; readonly onDone: () => void }) {
  const [decision, setDecision] = useState<'retain' | 'watchlist'>('retain');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, run } = useWork();
  const problem = noteProblem(note, DECISION_NOTE);
  const open = r.status === 'open';
  const { leave, question } = useLeave(note.trim() !== '', onClose);
  const save = async (): Promise<void> => { setTried(true); if (!problem && await run('decide', async () => { await post(`/api/score-reviews/${r.id}/decision`, { decision, note: note.trim() }); return 'Saved.'; })) { onDone(); onClose(); } };
  return (
    <><Modal title={fundTitle(r.ticker, r.fund_name)} size="small" onClose={leave} footer={open ? <><Button onClick={leave}>Not now</Button><Button variant="brand" disabled={busy !== null} onClick={() => void save()}>Save</Button></> : <Button variant="brand" onClick={onClose}>Close</Button>}>
      <div className="es-form">
        <div className="es-row"><Score value={r.score} large /><span>This index fund passes its other tests, but its Fund Score is above {num(r.score_limit ?? null)}. That can happen because index funds do not try to beat their peers. Look at it and decide.</span></div>
        {open ? <><RadioGroup label="Your decision" value={decision} onChange={setDecision} options={[{ value: 'retain', label: 'Keep the fund' }, { value: 'watchlist', label: 'Put it on the watchlist' }]} /><Textarea label="Reason" required rows={3} value={note} onChange={setNote} hint={`At least ${DECISION_NOTE} characters.`} error={tried ? problem : null} /></>
          : <div className="es-note"><strong>{r.decision === 'retain' ? 'Kept' : r.decision === 'watchlist' ? 'Put on the watchlist' : REVIEW_STATUS[r.status] ?? readable(r.status)}</strong>{r.decided_at ? `, ${date(r.decided_at)}` : ''}<div>{r.decision_note}</div></div>}
      </div>
    </Modal>{question}</>
  );
}

export function Watchlist() {
  useTitle('Watchlist');
  const [show, setShow] = useState<'open' | 'all'>('open');
  const items = useGet<WatchItem[]>(`/api/watchlist?status=${show === 'open' ? 'watch' : ''}`);
  const reviews = useGet<ScoreReview[]>(`/api/score-reviews?status=${show === 'open' ? 'open' : ''}`);
  const [one, setOne] = useState<WatchItem | null>(null);
  const [review, setReview] = useState<ScoreReview | null>(null);
  const again = (): void => { items.reload(); reviews.reload(); };
  const columns: ReadonlyArray<Col<WatchItem>> = [
    { id: 'ticker', label: 'Ticker', render: (i) => i.ticker ?? '—', width: 84, noMenu: true },
    { id: 'name', label: 'Fund', render: (i) => <Button variant="base" className="es-left" onClick={() => setOne(i)}>{fundNameOf(i.fund_name, i.ticker)}</Button>, text: (i) => fundNameOf(i.fund_name, i.ticker), minWidth: 170, wrap: true, noMenu: true },
    { id: 'why', label: 'Why', render: (i) => plainDates(i.reason_opened), text: (i) => plainDates(i.reason_opened), wrap: true, minWidth: 218, noMenu: true },
    { id: 'since', label: 'Since', helpText: 'The end of the quarter in whose screen it first failed.', render: (i) => date(i.opened_quarter), width: 118, drop: 1, noMenu: true },
    { id: 'status', label: 'Status', render: (i) => <Badge tone={i.status === 'watch' ? 'warning' : 'default'}>{WATCH_STATUS[i.status] ?? readable(i.status)}</Badge>, width: 184, noMenu: true },
    { id: 'last', label: 'Last decision', render: (i) => { const n = i.notes?.filter((x) => x.author !== PROGRAM).at(-1); return n ? `${DECISIONS.find((d) => d.value === n.decision)?.label ?? readable(n.decision)}, ${date(n.created_at)}` : 'None yet'; }, width: 150, wrap: true, noMenu: true },
    { id: 'go', label: '', render: (i) => <Button onClick={() => setOne(i)} aria-label={`${i.status === 'watch' ? 'Decide about' : 'Open'} ${i.ticker ?? fundNameOf(i.fund_name)}`}>{i.status === 'watch' ? 'Decide' : 'Open'}</Button>, width: 110, noMenu: true },
  ];
  return (
    <>
      <ListHeader icon="standard:visits" objectLabel="Monitoring" title="Watchlist" status={items.data ? `${plural(items.data.length, 'fund')}${show === 'open' ? ' waiting for your decision' : ''}` : ''}
        actions={<RadioGroup label="Show" hideLabel look="button" value={show} onChange={setShow} options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} />} />
      <Await of={items} what="the watchlist">{(all) => (
        <Card flush={all.length > 0} title="Failed a test">{all.length ? <Table label="Watchlist" columns={columns} rows={all} rowId={(i) => String(i.id)} />
          : <Empty waitsForData={show === 'open'} title={show === 'open' ? 'No fund waits for a decision' : 'The watchlist is empty'}>When a fund of your plan fails a test, it appears here.</Empty>}</Card>
      )}</Await>
      {reviews.data?.length ? (
        <Card flush title="Index funds with a high Fund Score">
          <Table label="Index funds with a high Fund Score" rows={reviews.data} rowId={(r) => String(r.id)} columns={[
            { id: 'ticker', label: 'Ticker', render: (r) => r.ticker ?? '—', width: 84, noMenu: true },
            { id: 'name', label: 'Fund', render: (r) => <Button variant="base" className="es-left" onClick={() => setReview(r)}>{fundNameOf(r.fund_name, r.ticker)}</Button>, text: (r) => fundNameOf(r.fund_name, r.ticker), minWidth: 180, wrap: true, noMenu: true },
            { id: 'score', label: 'Fund Score', helpText: explain('score'), render: (r) => <Score value={r.score} />, align: 'center', width: 118, noMenu: true },
            { id: 'limit', label: 'Limit', render: (r) => num(r.score_limit ?? null), align: 'right', width: 90, noMenu: true },
            { id: 'q', label: 'Quarter ending', render: (r) => date(r.quarter_end), width: 140, noMenu: true },
            { id: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'open' ? 'warning' : 'default'}>{REVIEW_STATUS[r.status] ?? readable(r.status)}</Badge>, width: 184, noMenu: true },
            { id: 'go', label: '', render: (r) => <Button onClick={() => setReview(r)} aria-label={`${r.status === 'open' ? 'Decide about' : 'Open'} ${r.ticker ?? fundNameOf(r.fund_name)}`}>{r.status === 'open' ? 'Decide' : 'Open'}</Button>, width: 110, noMenu: true },
          ]} />
        </Card>
      ) : null}
      <Terms ids={['watchlist', 'screen', 'score', 'percentile']} />
      {one ? <Entry item={one} onClose={() => setOne(null)} onDone={again} /> : null}
      {review ? <Review r={review} onClose={() => setReview(null)} onDone={again} /> : null}
    </>
  );
}
