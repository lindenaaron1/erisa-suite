import { useNavigate, Link } from 'react-router-dom';
import { Badge, Button, Card, HomeHeader, Icon, InlineAlert } from '../ui';
import { useGet, useProgram, useTitle } from '../lib/hooks';
import { dataComing } from '../lib/load';
import { whyWords } from '../lib/plan';
import { alertTitle, date, month, plural } from '../lib/show';
import type { Home as HomeData } from '../lib/types';
import { ALERT_KIND, SAFE_SENTENCE, explain, readable } from '../lib/words';
import { FundName, Result, Score } from '../parts/fund';
import { LoadProgress } from '../parts/load';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

type Row = HomeData['funds'][number];
const COLUMNS: ReadonlyArray<Col<Row>> = [
  { id: 'ticker', label: 'Ticker', render: (f) => f.ticker ?? '—', width: 84, noMenu: true },
  { id: 'name', label: 'Fund', render: (f) => <FundName id={f.classId} ticker={f.ticker} name={f.name} />, noMenu: true, minWidth: 160, wrap: true },
  { id: 'score', label: 'Fund Score', helpText: explain('score'), render: (f) => <Score value={f.score} />, width: 120, align: 'center', noMenu: true },
  { id: 'result', label: 'Result', render: (f) => <Result value={f.result} />, width: 116, noMenu: true },
  { id: 'reasons', label: 'Why', render: whyWords, text: whyWords, wrap: true, noMenu: true, minWidth: 230, drop: 1 },
];

const Tile = ({ n, label, tone }: { readonly n: number; readonly label: string; readonly tone?: 'pass' | 'fail' }) => <div className={`es-tile${tone && n > 0 ? ` es-tile_${tone}` : ''}`}><b>{n}</b><span>{label}</span></div>;

export function Home() {
  useTitle('Home');
  const go = useNavigate();
  const { load } = useProgram();
  const home = useGet<HomeData>('/api/home');
  return (
    <>
      <HomeHeader objectLabel="Home" title={home.data?.plan?.name ?? 'Your plan'} status={home.data ? (home.data.dataDate ? `Fund data through ${month(home.data.dataDate)}` : 'No fund data yet') : ''}
        actions={home.data?.funds.length ? <><Button onClick={() => void go('/plan')}>My Plan</Button><Button variant="brand" onClick={() => void go('/reports')}>Make a report</Button></> : undefined} />
      <div className="es-note" role="note">
        <strong>Screen and monitor your own plan&apos;s funds.</strong> {SAFE_SENTENCE} The program does not lower that responsibility. Its data can be late or wrong, so check important figures at the source.
      </div>
      {dataComing(load) ? <LoadProgress short={load?.usable} /> : null}
      <Await of={home} what="your plan">{(h) => (
        <>
          {h.funds.length > 0 ? (
            <section className="es-tiles" aria-label="Results of the last screen">
              <Tile n={h.counts.pass} label={h.counts.pass === 1 ? 'fund passes' : 'funds pass'} tone="pass" />
              <Tile n={h.counts.look} label={h.counts.look === 1 ? 'fund needs a look' : 'funds need a look'} />
              <Tile n={h.counts.fail} label={h.counts.fail === 1 ? 'fund fails' : 'funds fail'} tone="fail" />
              <Tile n={h.counts.noScore} label={h.counts.noScore === 1 ? 'fund has no score yet' : 'funds have no score yet'} />
            </section>
          ) : null}
          <div className="es-cols">
            <Card title="Funds of your plan" flush={h.funds.length > 0} actions={h.funds.length ? <Link to="/plan?tab=screen">See the whole screen</Link> : undefined}>
              {h.funds.length > 0 ? <Table label="Funds of your plan" columns={COLUMNS} rows={h.funds} rowId={(f) => f.classId} /> : (
                <Empty picture="tasks" title="Add the funds of your plan" action={<Button variant="brand" onClick={() => void go('/plan?add=1')}>Add funds</Button>}>Type a name or paste the tickers from your plan&apos;s fund list. The program then screens them and keeps an eye on them.</Empty>
              )}
            </Card>
            <Card title={h.openAlerts > 0 ? `Alerts (${h.openAlerts} open)` : 'Alerts'} actions={h.openAlerts > 0 ? <Link to="/alerts">See all</Link> : undefined}>
              {h.priceNote ? <InlineAlert variant="warning">{h.priceNote}</InlineAlert> : null}
              {h.alerts.length === 0 ? (
                <Empty title="No open alerts" waitsForData={h.funds.length > 0 && !load?.usable}>{explain('alert')}</Empty>
              ) : h.alerts.map((a) => (
                <div key={a.id} className="es-alert">
                  <span className="es-row"><Icon name="utility:notification" size="x-small" /><Link to={`/alerts?open=${a.id}`}><strong>{[a.ticker, alertTitle(a)].filter(Boolean).join(' · ')}</strong></Link>{a.severity === 'urgent' ? <Badge tone="error">Urgent</Badge> : null}</span>
                  <span className="es-weak es-small">{ALERT_KIND[a.kind] ?? readable(a.kind)} · {date(a.alert_date)}</span>
                </div>
              ))}
              {h.openAlerts > h.alerts.length ? <p className="es-weak es-gap-top">And {plural(h.openAlerts - h.alerts.length, 'more alert')}.</p> : null}
            </Card>
          </div>
          <Terms ids={['score', 'peers', 'screen', 'points', 'expense', 'percentile']} />
        </>
      )}</Await>
    </>
  );
}
