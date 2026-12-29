import { Link } from 'react-router-dom';
import { Card, ListHeader } from '../ui';
import { useGet, useTitle } from '../lib/hooks';
import { date, money, pct } from '../lib/show';
import type { ManualFund } from '../lib/types';
import { FUND_TYPE, VEHICLE, explain, readable } from '../lib/words';
import { Score } from '../parts/fund';
import { Await, Empty, Terms } from '../parts/states';
import { Table, type Col } from '../parts/table';

const COLUMNS: ReadonlyArray<Col<ManualFund>> = [
  { id: 'name', label: 'Fund', render: (m) => <Link to={`/manual-funds/${m.id}`}><strong>{m.name}</strong></Link>, text: (m) => m.name, minWidth: 190, wrap: true, noMenu: true },
  { id: 'id', label: 'Short name', render: (m) => m.identifier ?? '—', width: 104, drop: 3, noMenu: true },
  { id: 'kind', label: 'Kind', render: (m) => VEHICLE[m.vehicle] ?? readable(m.vehicle), text: (m) => VEHICLE[m.vehicle] ?? readable(m.vehicle), width: 140, wrap: true, noMenu: true },
  { id: 'group', label: 'Peer group', helpText: explain('peers'), render: (m) => m.group_name ?? '—', text: (m) => m.group_name ?? '', width: 150, wrap: true, noMenu: true },
  { id: 'as', label: 'Tested as', render: (m) => FUND_TYPE[m.fund_type] ?? '—', width: 124, wrap: true, drop: 2, noMenu: true },
  { id: 'expense', label: 'Expense ratio', helpText: explain('expense'), render: (m) => pct(m.net_expense_ratio), align: 'right', width: 136, noMenu: true },
  { id: 'assets', label: 'Net assets', render: (m) => money(m.net_assets), align: 'right', width: 104, drop: 4, noMenu: true },
  { id: 'sheet', label: 'Fact sheet of', render: (m) => date(m.fact_sheet_date), width: 116, drop: 1, noMenu: true },
  { id: 'score', label: 'Fund Score', helpText: explain('score'), render: (m) => <Score value={m.score} />, align: 'center', width: 118, noMenu: true },
];

export function ManualFunds() {
  useTitle('Manual funds');
  const funds = useGet<ManualFund[]>('/api/manual-funds');
  const add = <Link className="slds-button slds-button_brand" to="/manual-funds/new">Type in a fund</Link>;
  return (
    <>
      <ListHeader icon="standard:form" objectLabel="Funds" title="Manual funds" status="Funds that you type in from their fact sheets" actions={add} />
      <Await of={funds} what="the manual funds">{(all) => (
        <Card flush={all.length > 0}>{all.length ? <Table label="Manual funds" columns={COLUMNS} rows={all} rowId={(m) => String(m.id)} /> : <Empty picture="tasks" title="No manual funds yet" action={add}>Some funds of a plan do not report to the SEC, such as collective investment trusts and stable value accounts. Type them in from their fact sheets, and the program screens them with the others.</Empty>}</Card>
      )}</Await>
      <Terms ids={['manual', 'peers', 'expense', 'score']} />
    </>
  );
}
