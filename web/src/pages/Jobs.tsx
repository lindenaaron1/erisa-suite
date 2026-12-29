import { Badge, Card, InlineAlert, ListHeader, ProgressBar } from '../ui';
import { useGet, useTitle } from '../lib/hooks';
import { runWords } from '../lib/lists';
import { date, dateTime, month, num } from '../lib/show';
import type { Bundle, JobRun, Scheduler } from '../lib/types';
import { readable } from '../lib/words';
import { LoadProgress } from '../parts/load';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

const STATUS: Record<string, { readonly label: string; readonly tone: 'success' | 'warning' | 'error' | 'default' }> = {
  ok: { label: 'Done', tone: 'success' }, done: { label: 'Done', tone: 'success' }, pass: { label: 'New enough', tone: 'success' }, warning: { label: 'Getting old', tone: 'warning' }, partial: { label: 'Not complete', tone: 'warning' },
  fail: { label: 'Too old', tone: 'error' }, failed: { label: 'Failed', tone: 'error' }, error: { label: 'Failed', tone: 'error' }, running: { label: 'Running', tone: 'default' }, interrupted: { label: 'Stopped', tone: 'warning' },
};
const Status = ({ value }: { readonly value: string | null }) => { const s = value ? STATUS[value] ?? { label: readable(value), tone: 'default' as const } : { label: 'Not run yet', tone: 'default' as const }; return <Badge tone={s.tone}>{s.label}</Badge>; };

const BUNDLES: ReadonlyArray<Col<Bundle>> = [
  { id: 'label', label: 'Job', render: (b) => <strong>{b.label}</strong>, text: (b) => b.label, width: 100, noMenu: true },
  { id: 'what', label: 'What it does', render: (b) => b.what, text: (b) => b.what, wrap: true, minWidth: 210, noMenu: true },
  { id: 'schedule', label: 'When', render: (b) => b.schedule, text: (b) => b.schedule, wrap: true, width: 150, noMenu: true },
  { id: 'last', label: 'Last run', render: (b) => dateTime(b.last_finished ?? b.last_started), wrap: true, width: 160, noMenu: true },
  { id: 'result', label: 'Result', render: (b) => <Status value={b.running ? 'running' : b.last_status} />, width: 124, noMenu: true },
  { id: 'next', label: 'Next run', render: (b) => <>{dateTime(b.next_due)} {b.overdue ? <Badge tone="warning">Late</Badge> : null}</>, width: 160, wrap: true, noMenu: true },
];
const RUNS: ReadonlyArray<Col<JobRun>> = [
  { id: 'job', label: 'Job', render: (j) => readable(j.job), text: (j) => readable(j.job), width: 180, wrap: true, noMenu: true },
  { id: 'start', label: 'Started', render: (j) => dateTime(j.started_at), width: 172, noMenu: true },
  { id: 'end', label: 'Finished', render: (j) => dateTime(j.finished_at), width: 172, drop: 1, noMenu: true },
  { id: 'status', label: 'Result', render: (j) => <Status value={j.status} />, width: 130, noMenu: true },
  { id: 'words', label: 'Details', render: (j) => runWords(j), text: (j) => runWords(j), wrap: true, minWidth: 240, noMenu: true },
];

export function Jobs() {
  useTitle('Jobs');
  const jobs = useGet<Scheduler>('/api/scheduler');
  return (
    <>
      <ListHeader icon="standard:process" objectLabel="Program" title="Jobs and data" status="What the program loads, when, and how new the data is" />
      <LoadProgress />
      <Await of={jobs} what="the jobs">{(d) => {
        const trouble = d.bundles.filter((b) => b.overdue || b.last_status === 'failed');
        return (
          <>
            {trouble.length ? <InlineAlert variant="warning"><span><strong>Look at this:</strong> {trouble.map((b) => `${b.label} ${b.last_status === 'failed' ? `failed${b.last_message ? ` (${b.last_message})` : ''}` : 'is late'}`).join('; ')}. The program tries again by itself.</span></InlineAlert> : null}
            <Card title="How new the data is" flush>
              {d.freshness?.items.length ? <Table label="How new the data is" rows={d.freshness.items} rowId={(i) => i.key} columns={[
                { id: 'label', label: 'Data', render: (i) => <strong>{i.label}</strong>, text: (i) => i.label, width: 220, wrap: true, noMenu: true },
                { id: 'value', label: 'Newest', render: (i) => (/^\d{4}-\d{2}-\d{2}/.test(i.value ?? '') ? date(i.value) : i.value ?? '—'), width: 150, noMenu: true },
                { id: 'status', label: 'Result', render: (i) => <Status value={i.status} />, width: 150, noMenu: true },
                { id: 'detail', label: 'Note', render: (i) => i.detail ?? '', text: (i) => i.detail ?? '', wrap: true, minWidth: 240, noMenu: true },
              ]} /> : <Empty waitsForData title="Not checked yet">The program checks this once a day.</Empty>}
              {d.prices ? <div className="es-pad es-gap-top"><div className="es-row es-row_between"><span>Prices at the end of {month(d.prices.month)}: {num(d.prices.loaded)} of {num(d.prices.expected)} funds</span><span className="es-weak">{num(d.prices.no_data)} not offered by Tiingo, {num(d.prices.errors)} with an error</span></div><div className="es-gap-top"><ProgressBar label={`Prices at the end of ${month(d.prices.month)}`} value={d.prices.expected ? (d.prices.loaded / d.prices.expected) * 100 : 0} /></div></div> : null}
            </Card>
            <Card title="Jobs that run by themselves" flush>{d.bundles.length ? <Table label="Jobs that run by themselves" columns={BUNDLES} rows={d.bundles} rowId={(b) => b.bundle} /> : <Empty title="No jobs yet" />}</Card>
            <Card title="Last runs" flush>{d.jobs.length ? <Table label="Last runs" columns={RUNS} rows={d.jobs.slice(0, 40)} rowId={(j) => String(j.id)} height={d.jobs.length > 12 ? 480 : undefined} /> : <Empty title="Nothing has run yet" />}</Card>
          </>
        );
      }}</Await>
      <Terms ids={['freshness']} />
    </>
  );
}
