import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, ListHeader, Textarea } from '../ui';
import { download } from '../lib/api';
import { useGet, useProgram, useTitle, useWork } from '../lib/hooks';
import { countResults } from '../lib/plan';
import { month, plural } from '../lib/show';
import type { PlanScreen } from '../lib/types';
import { SAFE_SENTENCE } from '../lib/words';
import { Await, Empty } from '../parts/states';

export function Reports() {
  useTitle('Reports');
  const screen = useGet<PlanScreen>('/api/plan/screen');
  const { setup } = useProgram();
  const [notes, setNotes] = useState('');
  const { busy, run } = useWork();
  const pdf = (): void => { void run('pdf', async () => `${await download('/api/plan/report', 'erisa-suite-report.pdf', 'POST', { notes: notes.trim() })} is downloaded.`); };
  const excel = (): void => { void run('excel', async () => `${await download('/api/plan/results.xlsx', 'erisa-suite-results.xlsx')} is downloaded.`); };
  return (
    <>
      <ListHeader icon="standard:report" objectLabel="My Plan" title="Reports" status="The screen of your plan, to keep or to print" />
      <Await of={screen} what="your plan's screen">{(s) => {
        if (s.rows.length === 0) return <Card><Empty picture="tasks" waitsForData={false} title="There is nothing to report yet" action={<Link className="slds-button slds-button_brand" to="/plan?add=1">Add funds</Link>}>Add the funds of your plan. The report shows how they do in the screen.</Empty></Card>;
        const c = countResults(s.rows);
        return (
          <div className="es-cols">
            <Card title="Screening report (PDF)">
              <div className="es-form">
                <p>One report about the whole line-up: each fund with its Fund Score, its result, the reasons, and better-scoring funds of the same peer group.</p>
                <p className="es-weak">{plural(s.rows.length, 'fund')}: {c.pass} pass, {plural(c.look, 'needs a look', 'need a look')}, {c.fail} fail{c.none ? `, ${c.none} without a score` : ''}.{s.asOf ? ` Data through ${month(s.asOf)}.` : ''} <Link to="/plan?tab=screen">See the screen</Link></p>
                <Textarea label="Notes for the report" rows={8} maxLength={8000} value={notes} onChange={setNotes} hint="For example what you discussed and decided. The notes are printed in the report. They are not saved here." />
                <div className="es-row"><Button variant="brand" icon="utility:download" disabled={busy !== null} onClick={pdf}>{busy === 'pdf' ? 'Making the report...' : 'Download the report'}</Button></div>
              </div>
            </Card>
            <div className="es-stack">
              <Card title="Results in Excel">
                <div className="es-form">
                  <p>The same results as a table, to sort and to work with.</p>
                  <div className="es-row"><Button icon="utility:download" disabled={busy !== null} onClick={excel}>{busy === 'excel' ? 'Making the file...' : 'Download Excel'}</Button></div>
                </div>
              </Card>
              <div className="es-note" role="note"><p>{SAFE_SENTENCE}</p><p>A pass is not a decision. Write down what else you looked at, and why you decided.</p>{setup.tiingo === 'set' ? <p>This can hold figures from Tiingo. Ask Tiingo before you give it to anybody outside your firm.</p> : null}</div>
            </div>
          </div>
        );
      }}</Await>
    </>
  );
}
