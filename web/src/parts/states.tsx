import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, Illustration, InlineAlert, Spinner } from '../ui';
import { useProgram, type Loaded } from '../lib/hooks';
import { dataComing, loadLine } from '../lib/load';
import { TERMS, type TermId } from '../lib/words';

/** The meaning of the words a page uses, each in one sentence. */
export function Terms({ ids }: { readonly ids: readonly TermId[] }) {
  return (
    <dl className="es-terms" aria-label="What the words mean">
      {ids.map((id) => <div key={id}><dt>{TERMS[id][0]}</dt><dd>{TERMS[id][1]}</dd></div>)}
    </dl>
  );
}

/** Nothing here: because the data is still on its way, or because there is nothing. */
export function Empty({ title, children, action, waitsForData = false, picture = 'none' }: { readonly title: string; readonly children?: ReactNode; readonly action?: ReactNode; readonly waitsForData?: boolean; readonly picture?: 'tasks' | 'events' | 'none' }) {
  const { load } = useProgram();
  if (waitsForData && dataComing(load) && load?.state !== 'failed') {
    return (
      <Illustration picture="none" title="This data is still coming" action={<p className="es-gap-top"><Link to="/jobs">See the progress</Link></p>}>
        {load?.usable ? 'The program is still filling in older history. This part appears by itself when it is ready.' : 'The first load is not done yet. This part fills by itself when the data is here.'}
      </Illustration>
    );
  }
  return <Illustration picture={picture} title={title} action={action ? <div className="es-gap-top">{action}</div> : undefined}>{children}</Illustration>;
}

export function Fault({ text, again }: { readonly text: string; readonly again?: () => void }) {
  return <InlineAlert variant="error"><span className="es-fault">{text} {again ? <Button variant="base" onClick={again}>Try again</Button> : null}</span></InlineAlert>;
}
/** Waiting, a fault with "Try again", or the content. */
export function Await<T>({ of, children, what = 'this page' }: { readonly of: Loaded<T>; readonly children: (data: T) => ReactNode; readonly what?: string }) {
  if (of.data !== null) return <>{of.error ? <Fault text={of.error} again={of.reload} /> : null}{children(of.data)}</>;
  if (of.error) return <Card><Fault text={of.error} again={of.reload} /></Card>;
  return <div className="es-wait"><Spinner label={`Loading ${what}`} /></div>;
}

/** The line about the first load that stands at the top of each page until it is done. */
export function LoadNotice() {
  const { load } = useProgram();
  const line = loadLine(load);
  if (!line) return null;
  return <div className="es-notice"><InlineAlert variant={line.variant}><span><strong>{line.title}</strong> {line.text} <Link to="/jobs">See the progress</Link></span></InlineAlert></div>;
}
