import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, ListHeader, type LookupItem } from '../ui';
import { get } from '../lib/api';
import { useGet, useTitle } from '../lib/hooks';
import { TEST_WORDS, criterionResult, testWord } from '../lib/score';
import { began, classBeyond, date, feeWords, fundNameOf, fundTitle, moneyOn, month, num, pct, plainDates, points, share, whole } from '../lib/show';
import type { CompareFund, CompareResult, FundSheet, Test } from '../lib/types';
import { COMPARE_MOST } from '../lib/universe';
import { FUND_TYPE, VEHICLE, styleWords } from '../lib/words';
import { AddToList } from '../parts/add';
import { FundsPicker, Score, ScreenResult } from '../parts/fund';
import { Await, Empty, Terms } from '../parts/states';

type Cell = (f: CompareFund) => ReactNode;
interface Line { readonly label: string; readonly cell: Cell; /** Marks the best figure of the line. */ readonly best?: { readonly of: (f: CompareFund) => number | null | undefined; readonly low?: boolean } }
interface Part { readonly title: string; readonly lines: readonly Line[] }

const rankOf = (f: CompareFund, key: string): number | null => f.score?.criteria?.find((c) => c.key === key)?.rank ?? null;
const testsOf = (f: CompareFund): readonly Test[] => f.screening?.tests ?? [];

/** Every line of the table, in parts. */
function parts(funds: readonly CompareFund[]): Part[] {
  const criteria = [...new Map(funds.flatMap((f) => f.score?.criteria ?? []).map((c) => [c.key, c.label])).entries()];
  const tests = [...new Set(funds.flatMap((f) => testsOf(f).map((t) => t.label)))];
  const ret = (label: string, key: 'ret1y' | 'ret3y' | 'ret5y'): Line => ({ label, cell: (f) => pct(f.score?.measures?.[key]), best: { of: (f) => f.score?.measures?.[key] } });
  const rank = (label: string, key: string): Line => ({ label, cell: (f) => whole(rankOf(f, key)), best: { of: (f) => rankOf(f, key), low: true } });
  return [
    { title: 'Fund Score', lines: [
      { label: 'Fund Score (lower is better)', cell: (f) => (f.score?.scored ? <Score value={f.score.score} /> : <span className="es-weak">{plainDates(f.score?.unscored_reason) || 'No score yet'}</span>), best: { of: (f) => (f.score?.scored ? f.score.score : null), low: true } },
      { label: 'Points', cell: (f) => points(f.score?.points), best: { of: (f) => f.score?.points, low: true } },
      { label: 'Average Fund Score over 1, 3 and 5 years', cell: (f) => (f.rollups ? [f.rollups.avg_12, f.rollups.avg_36, f.rollups.avg_60].map((n) => num(n)).join(' / ') : '—') },
    ] },
    { title: 'Cost', lines: [
      { label: 'Expense ratio', cell: (f) => pct(f.net_expense_ratio), best: { of: (f) => f.net_expense_ratio, low: true } },
      { label: 'Before discounts', cell: (f) => pct(f.gross_expense_ratio) },
      { label: '12b-1 fee', cell: (f) => feeWords(f.fee_12b1) },
      rank('Cost percentile', 'expense'),
      { label: 'Cheapest share class of the fund', cell: (f) => { const low = f.classes?.find((c) => c.class_id === f.class_id)?.is_lowest_cost; return low === null || low === undefined ? '—' : low ? 'Yes' : 'No'; } },
    ] },
    { title: 'Returns and risk', lines: [
      ret('1-year return', 'ret1y'), ret('3-year return, each year', 'ret3y'), ret('5-year return, each year', 'ret5y'),
      rank('1-year percentile', 'ret1y'), rank('3-year percentile', 'ret3y'), rank('5-year percentile', 'ret5y'),
      { label: 'Alpha, 3 years', cell: (f) => pct(f.score?.measures?.alpha3y), best: { of: (f) => f.score?.measures?.alpha3y } },
      { label: 'Sharpe ratio, 3 years', cell: (f) => num(f.score?.measures?.sharpe3y, 2), best: { of: (f) => f.score?.measures?.sharpe3y } },
    ] },
    { title: 'About the fund', lines: [
      { label: 'Share class', cell: (f) => classBeyond(f.fund_name, f.class_name) || '—' },
      { label: 'Company', cell: (f) => f.adviser ?? '—' },
      { label: 'Kind', cell: (f) => [f.is_manual ? `${VEHICLE[f.vehicle ?? 'cit'] ?? 'Other'}, typed in` : VEHICLE[f.vehicle ?? ''] ?? (f.is_etf ? 'ETF' : f.is_etf === false ? 'Mutual fund' : null), f.is_index === null ? null : `${styleWords(f.is_index)}${f.is_index && (f.index_tracked ?? f.broad_index) ? `: ${f.index_tracked ?? f.broad_index}` : ''}`].filter(Boolean).join('. ') || 'Not known' },
      { label: 'Tested as', cell: (f) => FUND_TYPE[f.fund_type ?? ''] ?? '—' },
      { label: 'Peer group', cell: (f) => f.group_name ?? '—' },
      { label: 'Began', cell: (f) => began(f.inception_date, f.screening) },
      { label: 'Net assets', cell: (f) => moneyOn(f.net_assets, f.net_assets_date) },
      { label: 'Managers', cell: (f) => f.managers?.filter((m) => !m.left).map((m) => `${m.name}${m.start_year ? ` (since ${m.start_year})` : ''}`).join('; ') || '—' },
      { label: 'Where you use it', cell: (f) => f.holders?.map((h) => h.name).join('; ') || 'Nowhere yet' },
    ] },
    { title: 'What it holds', lines: [
      { label: 'Stocks / bonds / cash', cell: (f) => (f.profile ? [f.profile.equity_pct, f.profile.bond_pct, f.profile.cash_pct].map((n) => share(n)).join(' / ') : '—') },
      { label: 'U.S. / foreign / emerging markets', cell: (f) => (f.profile ? [f.profile.us_pct, f.profile.foreign_pct, f.profile.emerging_pct].map((n) => share(n)).join(' / ') : '—') },
      { label: 'Company size (0 is largest)', cell: (f) => (f.us_figures_note ? 'Not shown for a foreign fund' : num(f.profile?.size_percentile)) },
      { label: 'Value (below 0) or growth (above 0)', cell: (f) => (f.us_figures_note ? 'Not shown for a foreign fund' : num(f.profile?.style_score, 2)) },
      { label: 'Years until its bonds are due', cell: (f) => num(f.profile?.avg_years_to_maturity, 1) },
      { label: 'Number of holdings', cell: (f) => num(f.profile?.holdings_count) },
      ...(funds.some((f) => f.lending_collateral_note) ? [{ label: 'Lent securities', cell: (f: CompareFund) => f.lending_collateral_note ?? '—' }] : []),
    ] },
    { title: 'Points behind the Fund Score', lines: criteria.map(([key, label]) => ({ label, cell: (f) => { const c = f.score?.criteria?.find((x) => x.key === key); if (!c) return '—'; const r = criterionResult(c); return <><Badge tone={r.tone}>{r.label}</Badge> {c.points ? `${points(c.points)} points` : ''}<div className="es-weak es-small">{c.note}</div></>; } })) },
    { title: 'Tests of the screen', lines: [
      { label: 'Result', cell: (f) => <ScreenResult passed={f.screening?.passed} tests={f.screening?.tests} /> },
      ...tests.map((label) => ({ label, cell: (f: CompareFund) => { const t = testsOf(f).find((x) => x.label === label); if (!t) return <span className="es-weak">Not for this kind of fund</span>; const w = TEST_WORDS[testWord(t)]; return <><Badge tone={w.tone}>{w.label}</Badge><div className="es-weak es-small">{t.note}</div></>; } })),
    ] },
  ];
}
/** The best figure of a line, when at least two funds have one and they differ. */
function bestOf(line: Line, funds: readonly CompareFund[]): number | null {
  const all = funds.map((f) => line.best?.of(f)).filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (all.length < 2 || new Set(all).size < 2) return null;
  return line.best!.low ? Math.min(...all) : Math.max(...all);
}

function Table({ funds }: { readonly funds: readonly CompareFund[] }) {
  return (
    <div className="es-compare">
      <table aria-label="Funds side by side" style={{ minWidth: 200 + funds.length * 170 }}>
        <thead><tr><th style={{ width: 200 }}><span className="es-hidden">What</span></th>{funds.map((f) => <th key={f.class_id} scope="col"><Link to={`/funds/${encodeURIComponent(f.class_id)}`}><strong>{f.ticker ?? fundNameOf(f.fund_name)}</strong></Link>{f.ticker ? <div>{fundNameOf(f.fund_name, f.ticker)}</div> : null}</th>)}</tr></thead>
        {parts(funds).filter((p) => p.lines.length > 0).map((p) => (
          <tbody key={p.title}>
            <tr className="es-compare-part"><th colSpan={funds.length + 1} scope="rowgroup">{p.title}</th></tr>
            {p.lines.map((l) => { const best = l.best ? bestOf(l, funds) : null; return (
              <tr key={l.label}><th scope="row">{l.label}</th>{funds.map((f) => { const top = best !== null && l.best!.of(f) === best; return <td key={f.class_id} className={top ? 'es-best' : undefined}>{l.cell(f)}{top ? <span className="es-hidden"> (best)</span> : null}</td>; })}</tr>
            ); })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

export function Compare() {
  useTitle('Compare');
  const [params, setParams] = useSearchParams();
  const ids = useMemo(() => [...new Set((params.get('classes') ?? '').split(',').map((s) => s.trim()).filter(Boolean))].slice(0, COMPARE_MOST), [params]);
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const [list, setList] = useState(false);
  const key = ids.map(encodeURIComponent).join(',');
  const found = useGet<CompareResult>(ids.length >= 2 ? `/api/compare?classes=${key}` : null);
  // A fund that came with the address has no name yet. Each is asked for once.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const id of ids) if (!(id in names) && !asked.current.has(id)) { asked.current.add(id); void get<FundSheet>(`/api/funds/${encodeURIComponent(id)}`).then((f) => setNames((n) => ({ ...n, [id]: fundTitle(f.ticker, f.fund_name) })), () => setNames((n) => ({ ...n, [id]: id }))); }
  }, [ids, names]);
  const set = (next: readonly LookupItem[]): void => {
    setNames((n) => ({ ...n, ...Object.fromEntries(next.map((i) => [i.id, i.label])) }));
    setParams(next.length ? { classes: next.slice(0, COMPARE_MOST).map((i) => i.id).join(',') } : {});
  };
  return (
    <>
      <ListHeader icon="standard:metrics" objectLabel="Funds" title="Compare" status={found.data ? [found.data.as_of_month ? `Scores through ${month(found.data.as_of_month)}` : null, found.data.quarter_end ? `tests of the quarter ending ${date(found.data.quarter_end)}` : null].filter(Boolean).join(', ') || 'No scores yet' : `Choose 2 to ${COMPARE_MOST} funds`} actions={ids.length ? <div className="es-actions"><Button onClick={() => setList(true)}>Add to a list</Button><Button onClick={() => setParams({})}>Clear</Button></div> : undefined} />
      <Card><FundsPicker label={`Funds to compare (${ids.length} of ${COMPARE_MOST})`} value={ids.map((id) => ({ id, label: names[id] ?? 'Loading...' }))} onChange={set} hint={ids.length === COMPARE_MOST ? `This is the most. Remove one to add another.` : undefined} /></Card>
      {ids.length < 2 ? <Card><Empty title={ids.length === 1 ? 'Choose one more fund' : 'Choose the funds to compare'}>Type a name or ticker above. On the Funds page you can also tick funds and choose Compare.</Empty></Card> : (
        <Await of={found} what="the comparison">{(r) => {
          const good = r.funds.filter((f) => !f.error);
          return <Card>{r.funds.filter((f) => f.error).map((f) => <p key={f.class_id} className="es-weak">{names[f.class_id] ?? f.class_id}: {f.error}</p>)}{good.length ? <><p className="es-weak es-small es-legend"><span className="es-best">Green</span> is the best figure of a line: the lowest score, cost or percentile, or the highest return.</p><Table funds={good} /></> : <Empty waitsForData title="No data for these funds" />}</Card>;
        }}</Await>
      )}
      <Terms ids={['score', 'points', 'expense', 'percentile', 'alpha', 'sharpe', 'shareClass', 'fee12b1']} />
      {list ? <AddToList ids={ids} onClose={() => setList(false)} /> : null}
    </>
  );
}
