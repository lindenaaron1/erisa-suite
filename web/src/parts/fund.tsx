import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Lookup, Tooltip, type LookupItem } from '../ui';
import { useGet, useLater } from '../lib/hooks';
import { TEST_WORDS, criterionResult, scoreExempt, scoreStep, scoreWords, screenWord, testWord, trackingLimit } from '../lib/score';
import { classBeyond, fundNameOf, fundTitle, money, num, pct, plainDates, points, whole } from '../lib/show';
import type { Criterion, FundHit, ResultWord, Test } from '../lib/types';
import { RESULT, VEHICLE, explain, readable } from '../lib/words';
import { Table, type Col } from './table';

/** The Fund Score in its coloured box. */
export function Score({ value, large }: { readonly value: number | null | undefined; readonly large?: boolean }) {
  const step = scoreStep(value);
  const say = scoreWords(value);
  return (
    <Tooltip content={say}>
      <span className={`es-score${large ? ' es-score_large' : ''}${step ? '' : ' es-score_none'}`} style={step ? { background: step.fill, color: step.ink } : undefined} aria-label={say} role="img">{step ? Math.round(value!) : '—'}</span>
    </Tooltip>
  );
}
export const Result = ({ value }: { readonly value: ResultWord }) => <Badge tone={RESULT[value].tone}>{RESULT[value].label}</Badge>;
export function ScreenResult({ passed, tests }: { readonly passed: boolean | null | undefined; readonly tests: readonly Test[] | null | undefined }) {
  const w = screenWord(passed, tests);
  return <Badge tone={w.tone}>{w.label}</Badge>;
}

interface FundNameProps { readonly id: string; readonly ticker?: string | null; readonly name: string | null | undefined; readonly className?: string | null; readonly manual?: boolean | null; readonly vehicle?: string | null; readonly cheapest?: boolean | null }
export function FundName({ id, ticker, name, className, manual, vehicle, cheapest }: FundNameProps) {
  const more = [classBeyond(name, className), cheapest ? 'lowest cost' : ''].filter(Boolean).join(' · ');
  const shown = fundNameOf(name, ticker ?? id);
  return (
    <span className="es-fund">
      <Link to={`/funds/${encodeURIComponent(id)}`} title={[ticker, shown, more].filter(Boolean).join(' · ')}>{shown}</Link>
      {more ? <span className="es-weak">{more}</span> : null}
      {manual ? <span><Badge tone="lightest">{vehicle && vehicle !== 'cit' ? `Typed in: ${VEHICLE[vehicle] ?? readable(vehicle)}` : 'Typed in'}</Badge></span> : null}
    </span>
  );
}

const TEST_COLUMNS: ReadonlyArray<Col<Test>> = [
  { id: 'label', label: 'Test', render: (t) => t.label, text: (t) => t.label, wrap: true, noMenu: true, minWidth: 150 },
  { id: 'result', label: 'Result', render: (t) => { const w = TEST_WORDS[testWord(t)]; return <Badge tone={w.tone}>{w.label}</Badge>; }, text: (t) => TEST_WORDS[testWord(t)].label, noMenu: true, width: 130 },
  { id: 'note', label: 'What was found', render: (t) => plainDates(t.note), text: (t) => plainDates(t.note), wrap: true, noMenu: true, minWidth: 190 },
];
/** Each test of a screen with its result and what was found. */
export function Tests({ tests, flags, label = 'Tests' }: { readonly tests: readonly Test[] | null | undefined; readonly flags?: readonly string[] | null; readonly label?: string }) {
  if (!tests?.length) return <p className="es-weak">No tests have been run yet.</p>;
  const limit = trackingLimit(tests);
  return (
    <div>
      <Table label={label} columns={TEST_COLUMNS} rows={tests} rowId={(t) => t.key} />
      {limit ? <p className="es-weak es-gap-top">Limit for trailing the index: {limit}.</p> : null}
      {scoreExempt(tests) ? <p className="es-weak es-gap-top">The score limit does not apply here, because the fund copies a popular index.</p> : null}
      {flags?.length ? <ul className="es-list es-gap-top">{flags.map((f) => <li key={f}>{plainDates(f)}</li>)}</ul> : null}
    </div>
  );
}

const measure = (c: Criterion): string => {
  if (c.value === null) return '—';
  if (['expense', 'ret1y', 'ret3y', 'ret5y', 'alpha'].includes(c.key)) return pct(c.value);
  if (c.key === 'assets') return money(c.value);
  if (c.key === 'tenure') return `${num(c.value, 1)} years`;
  if (c.key === 'history') return `${num(c.value)} months`;
  return c.key === 'composition' ? `${num(c.value)}%` : num(c.value, 2);
};
const CRITERIA: ReadonlyArray<Col<Criterion>> = [
  { id: 'label', label: 'What is checked', render: (c) => c.label, text: (c) => c.label, noMenu: true, minWidth: 180, wrap: true },
  { id: 'points', label: 'Points', render: (c) => <strong>{points(c.points)}</strong>, text: (c) => String(c.points), align: 'right', noMenu: true, width: 90 },
  { id: 'result', label: 'Result', render: (c) => { const r = criterionResult(c); return <Badge tone={r.tone}>{r.label}</Badge>; }, text: (c) => criterionResult(c).label, noMenu: true, width: 130 },
  { id: 'value', label: 'Value', render: measure, text: measure, align: 'right', noMenu: true, width: 100, drop: 1 },
  { id: 'rank', label: 'Percentile', helpText: explain('percentile'), render: (c) => whole(c.rank), align: 'right', noMenu: true, width: 120 },
  { id: 'note', label: 'Why', render: (c) => plainDates(c.note), text: (c) => plainDates(c.note), wrap: true, noMenu: true, minWidth: 200 },
];
/** The points behind a Fund Score, line by line. */
export const Points = ({ criteria }: { readonly criteria: readonly Criterion[] }) => <Table label="Points behind the Fund Score" columns={CRITERIA} rows={criteria} rowId={(c) => c.key} />;

export const hitItem = (f: FundHit): LookupItem => ({
  id: f.class_id, label: fundTitle(f.ticker, f.name), icon: 'standard:investment_account',
  description: [classBeyond(f.name, f.class_name), f.group_name, f.net_expense_ratio === null ? null : `costs ${pct(f.net_expense_ratio)} a year`].filter(Boolean).join(' · '),
});
/** Search results for the text typed so far. */
export function useFundSearch(text: string, wait = 0): { readonly items: LookupItem[]; readonly loading: boolean } {
  const q = useLater(text.trim(), wait);
  const found = useGet<FundHit[]>(q ? `/api/funds?q=${encodeURIComponent(q)}&limit=12` : null);
  const items = useMemo(() => (found.data ?? []).map(hitItem), [found.data]);
  return { items, loading: found.loading || q !== text.trim() };
}

interface PickerShared { readonly label: string; readonly hideLabel?: boolean; readonly hint?: string; readonly required?: boolean; readonly error?: string | null; readonly autoFocus?: boolean }
/** Finds one fund by name or ticker. */
export function FundPicker({ value, onChange, ...p }: PickerShared & { readonly value: LookupItem | null; readonly onChange: (v: LookupItem | null) => void }) {
  const [text, setText] = useState('');
  const { items, loading } = useFundSearch(text);
  return <Lookup {...p} objectPlural="Funds" placeholder="Type a name or ticker" value={value} onChange={onChange} results={items} loading={loading} onSearch={setText} />;
}
/** Finds several funds, one after the other. */
export function FundsPicker({ value, onChange, ...p }: PickerShared & { readonly value: readonly LookupItem[]; readonly onChange: (v: LookupItem[]) => void }) {
  const [text, setText] = useState('');
  const { items, loading } = useFundSearch(text);
  return <Lookup {...p} multiple objectPlural="Funds" placeholder="Type a name or ticker" value={value} onChange={onChange} results={items} loading={loading} onSearch={setText} />;
}
