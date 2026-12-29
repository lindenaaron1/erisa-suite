import { Link } from 'react-router-dom';
import { Badge, Button, Card, ConfirmModal, Icon, InlineAlert, ProgressBar } from '../ui';
import { useState } from 'react';
import { post } from '../lib/api';
import { useProgram, useWork } from '../lib/hooks';
import { currentStep, stagePercent, stepCount, stepShare, worksAlready } from '../lib/load';
import { duration } from '../lib/show';
import type { LoadState, LoadStep } from '../lib/types';

const STATE: Record<LoadState['state'], { readonly label: string; readonly tone: 'default' | 'success' | 'warning' | 'error' }> = {
  'not-started': { label: 'Not started', tone: 'default' }, running: { label: 'Running', tone: 'default' }, paused: { label: 'Paused', tone: 'warning' }, failed: { label: 'Stopped', tone: 'error' }, done: { label: 'Done', tone: 'success' },
};
const mark = (s: LoadStep) => (s.state === 'done' ? <Icon name="utility:success" size="x-small" variant="success" title="Done" /> : s.state === 'failed' ? <Icon name="utility:error" size="x-small" variant="error" title="Stopped" />
  : s.state === 'skipped' ? <Icon name="utility:dash" size="x-small" title="Left out" /> : <span className={`es-dot${s.state === 'running' ? ' es-dot_running' : ''}`} role="img" aria-label={s.state === 'running' ? 'Running' : 'Waiting'} />);

function Steps({ steps, stage }: { readonly steps: readonly LoadStep[]; readonly stage: 1 | 2 }) {
  return (
    <ul className="es-steps">
      {steps.filter((s) => s.stage === stage).map((s) => (
        <li key={s.id} className={`es-step es-step_${s.state}`}>
          {mark(s)}
          <span>{s.label}</span>
          {s.state === 'running' || s.state === 'failed' ? <ProgressBar value={stepShare(s) * 100} label={s.label} /> : <span />}
          <span className="es-weak">{stepCount(s)}</span>
          <span className="es-weak es-step-time">{s.seconds === null ? '' : duration(s.seconds)}</span>
          {s.message ? <span className="es-step-note">{s.message}</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** The first load: its steps, how far they are, the time gone, and what a person can do already. */
export function LoadProgress({ short }: { readonly short?: boolean }) {
  const { load, reloadLoad } = useProgram();
  const { busy, run } = useWork();
  const [again, setAgain] = useState(false);
  if (!load) return null;
  const act = (what: 'start' | 'pause' | 'retry'): void => { void run(what, async () => { await post(`/api/load/${what}`); reloadLoad(); }); };
  const state = STATE[load.state];
  const now = currentStep(load);
  const stage = load.stage ?? 1;
  const percent = load.state === 'done' ? 100 : stagePercent(load.steps, stage);
  const actions = (
    <div className="es-actions">
      {load.state === 'running' || load.retryAt ? <Button icon="utility:pause" onClick={() => act('pause')} disabled={busy !== null}>Pause</Button> : null}
      {load.state === 'paused' || load.state === 'not-started' ? <Button variant="brand" icon="utility:play" onClick={() => act('start')} disabled={busy !== null}>{load.state === 'paused' ? 'Go on' : 'Start'}</Button> : null}
      {load.state === 'failed' ? <Button variant="brand" icon="utility:refresh" onClick={() => act('retry')} disabled={busy !== null}>Try again</Button> : null}
      {load.state === 'done' && !short ? <Button icon="utility:refresh" onClick={() => setAgain(true)} disabled={busy !== null}>Load everything again</Button> : null}
    </div>
  );
  return (
    <Card title={<span className="es-row">First load <Badge tone={state.tone}>{state.label}</Badge></span>} actions={actions}>
      <div className="es-stack">
        {load.state === 'failed' ? <InlineAlert variant="error"><span><strong>The load stopped{now && !load.message ? ` at "${now.label}"` : ''}.</strong> {load.message ?? now?.message ?? ''} What is loaded so far is kept.</span></InlineAlert> : null}
        {load.state === 'paused' ? <InlineAlert variant="warning">{load.message ?? 'The load is paused. What is loaded so far is kept.'}</InlineAlert> : null}
        {load.state === 'running' && load.message ? <InlineAlert variant="info">{load.message}</InlineAlert> : null}
        {load.state === 'done' ? <p>All data is here. The program keeps it up to date by itself{load.elapsedSeconds ? `. The first load took ${duration(load.elapsedSeconds)}` : ''}.</p> : (
          <div>
            <div className="es-row es-row_between"><strong>{stage === 1 ? 'Part 1 of 2: funds, newest holdings, returns and first scores' : 'Part 2 of 2: older history'}</strong><span className="es-weak">{percent}% · time gone {duration(load.elapsedSeconds)}</span></div>
            <div className="es-gap-top"><ProgressBar value={percent} label={`Part ${stage} of the first load`} /></div>
            <p className="es-weak es-gap-top">{now && load.state === 'running' ? `Now: ${now.label}. ` : ''}{stage === 1 ? (load.state === 'running' ? 'You can close this page. The load goes on while the program is open.' : 'Fund Scores come at the end of this part.') : 'The program is ready to use. Scores are worked out again when the history is complete.'}</p>
          </div>
        )}
        {short || !load.steps?.length ? null : (
          <>
            <section aria-label="Steps of part 1"><h3 className="es-part">Part 1</h3><Steps steps={load.steps} stage={1} /></section>
            <section aria-label="Steps of part 2"><h3 className="es-part">Part 2</h3><Steps steps={load.steps} stage={2} /></section>
          </>
        )}
        {load.state === 'done' ? null : (
          <section aria-label="What already works">
            <h3 className="es-part">What already works</h3>
            <ul className="es-works">{worksAlready(load).map((w) => <li key={w.label}>{w.ready ? <Icon name="utility:success" size="x-small" variant="success" title="Works" /> : <Icon name="utility:clock" size="x-small" title="Not yet" />}{w.ready ? <Link to={w.to}>{w.label}</Link> : <span className="es-weak">{w.label}: not yet</span>}</li>)}</ul>
          </section>
        )}
        {short ? <Link to="/jobs">See every step</Link> : null}
      </div>
      {again ? <ConfirmModal title="Load everything again?" confirmLabel="Load again" busy={busy !== null} onCancel={() => setAgain(false)} onConfirm={() => { setAgain(false); act('start'); }}>This can take hours. Your plan, lists and notes stay as they are.</ConfirmModal> : null}
    </Card>
  );
}
