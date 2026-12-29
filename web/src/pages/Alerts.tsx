import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, Combobox, InlineAlert, ListHeader, Modal, RadioGroup, Textarea, useToast } from '../ui';
import { post, runTask } from '../lib/api';
import { useGet, useProgram, useTitle, useWork } from '../lib/hooks';
import { alertTitle, date, plainDates, plural } from '../lib/show';
import type { AlertRow } from '../lib/types';
import { ALERT_KIND, ALERT_NOTE, OUTCOMES, noteProblem, readable } from '../lib/words';
import { useLeave } from '../parts/leave';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

function One({ a, onClose, onDone }: { readonly a: AlertRow; readonly onClose: () => void; readonly onDone: () => void }) {
  const [outcome, setOutcome] = useState<string>('no action');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, run } = useWork();
  const problem = noteProblem(note, ALERT_NOTE);
  const open = a.status === 'open';
  const save = async (): Promise<void> => { setTried(true); if (!problem && await run('close', async () => { await post(`/api/alerts/${a.id}/close`, { outcome, note: note.trim() }); return 'The alert is closed.'; })) { onDone(); onClose(); } };
  const url = a.evidence?.url;
  const { leave, question } = useLeave(note.trim() !== '', onClose);
  return (
    <><Modal title={alertTitle(a)} size="small" onClose={leave} footer={open ? <><Button onClick={leave}>Not now</Button><Button variant="brand" disabled={busy !== null} onClick={() => void save()}>Close the alert</Button></> : <Button variant="brand" onClick={onClose}>Close</Button>}>
      <div className="es-form">
        <div><p className="es-weak">{[a.ticker, a.fund_name, ALERT_KIND[a.kind] ?? readable(a.kind), date(a.alert_date)].filter(Boolean).join(' · ')}</p><p className="es-gap-top">{plainDates(a.detail)}</p>{a.likely_event && a.likely_event !== 'other' ? <p className="es-gap-top">Likely about: {a.likely_event}</p> : null}{url && /^https?:/i.test(url) ? <p className="es-gap-top"><a href={url} target="_blank" rel="noreferrer">Read the filing{a.evidence?.form ? ` (form ${a.evidence.form})` : ''}</a></p> : null}</div>
        {open ? <><Combobox label="What you decided" value={outcome} options={OUTCOMES} onChange={(v) => setOutcome(v ?? 'no action')} /><Textarea label="Note" required rows={4} value={note} onChange={setNote} hint={`What you found, in at least ${ALERT_NOTE} characters.`} error={tried ? problem : null} /></>
          : <div className="es-note"><strong>{OUTCOMES.find((o) => o.value === a.outcome)?.label ?? readable(a.outcome)}</strong>, {date(a.closed_at)}<div>{a.note}</div></div>}
      </div>
    </Modal>{question}</>
  );
}

export function Alerts() {
  useTitle('Alerts');
  const { reloadAlerts } = useProgram();
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const alerts = useGet<AlertRow[]>(`/api/alerts?status=${status}&limit=300`);
  const prices = useGet<{ note: string | null }>('/api/alerts/prices');
  // The address names the open alert, so that Home can lead to it.
  const [params, setParams] = useSearchParams();
  const wanted = params.get('open');
  const here = alerts.data?.find((a) => String(a.id) === wanted) ?? null;
  // An alert that was closed since the link to it was made is looked for among the closed ones.
  const closed = useGet<AlertRow[]>(wanted !== null && status === 'open' && alerts.data !== null && !here ? '/api/alerts?status=closed&limit=300' : null);
  const one = here ?? closed.data?.find((a) => String(a.id) === wanted) ?? null;
  const setOne = (a: AlertRow | null): void => setParams(a ? { open: String(a.id) } : {}, { replace: true });
  // An alert that is nowhere: say so, and take its number out of the address.
  const gone = wanted !== null && !one && alerts.data !== null && !alerts.loading && (status === 'closed' || closed.data !== null || closed.error !== null);
  const toast = useToast();
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (!gone || told.current === wanted) return;
    told.current = wanted;
    toast({ title: 'This alert is no longer open.', variant: 'info' });
    setParams({}, { replace: true });
  }, [gone, wanted, toast, setParams]);
  const { busy, run } = useWork();
  const again = (): void => { alerts.reload(); reloadAlerts(); };
  const columns: ReadonlyArray<Col<AlertRow>> = [
    { id: 'date', label: 'Date', render: (a) => date(a.alert_date), width: 116, drop: 2, noMenu: true },
    { id: 'ticker', label: 'Ticker', render: (a) => a.ticker ?? '—', width: 84, noMenu: true },
    { id: 'title', label: 'Alert', render: (a) => <Button variant="base" className="es-left" onClick={() => setOne(a)}>{alertTitle(a)}</Button>, text: alertTitle, wrap: true, minWidth: 200, noMenu: true },
    { id: 'kind', label: 'Kind', render: (a) => <span className="es-row">{a.severity === 'urgent' ? <Badge tone="error">Urgent</Badge> : null}<Badge>{ALERT_KIND[a.kind] ?? readable(a.kind)}</Badge></span>, width: 190, drop: 1, noMenu: true },
    { id: 'detail', label: 'What happened', render: (a) => plainDates(a.detail), text: (a) => plainDates(a.detail), wrap: true, minWidth: 230, noMenu: true },
    ...(status === 'closed' ? [{ id: 'note', label: 'Your note', render: (a: AlertRow) => a.note ?? '', text: (a: AlertRow) => a.note ?? '', wrap: true, minWidth: 180, noMenu: true }] : []),
  ];
  return (
    <>
      <ListHeader icon="standard:announcement" objectLabel="Monitoring" title="Alerts" status={alerts.data ? `${plural(alerts.data.length, `${status} alert`)}` : ''} actions={<div className="es-actions"><RadioGroup label="Show" hideLabel look="button" value={status} onChange={setStatus} options={[{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }]} /><Button icon="utility:refresh" disabled={busy !== null} onClick={() => void run('check', async () => { await runTask('/api/jobs/alerts'); await alerts.fresh(); reloadAlerts(); return 'The daily check is done.'; })}>{busy === 'check' ? 'Checking...' : 'Check now'}</Button></div>} />
      {prices.data?.note ? <InlineAlert variant="warning">{prices.data.note}</InlineAlert> : null}
      <Await of={alerts} what="the alerts">{(all) => <Card flush={all.length > 0}>{all.length ? <Table label="Alerts" columns={columns} rows={all} rowId={(a) => String(a.id)} />
        : <Empty waitsForData={status === 'open'} title={status === 'open' ? 'No open alerts' : 'No closed alerts yet'} action={status === 'open' ? <Link to="/plan">See your plan</Link> : undefined}>While it is open, the program checks the funds of your plan and of your lists once a day. What it missed while it was closed, it checks when you open it again. An alert never changes your plan by itself.</Empty>}</Card>}</Await>
      <Terms ids={['alert', 'trackingError']} />
      {one ? <One a={one} onClose={() => setOne(null)} onDone={again} /> : null}
    </>
  );
}
