// A fund typed in from its fact sheet: the form holds what a person types, the server gets fractions and dollars.
import type { HoldingsMix, ManualDetail, ManualFund } from './types';

export interface ManualForm {
  vehicle: string; name: string; identifier: string; cusip: string; trustee: string; manager_firm: string; peer_group_code: string; fund_type: string; inception_date: string | null;
  net_expense_ratio: number | null; gross_expense_ratio: number | null; management_fee: number | null; net_assets_m: number | null; net_assets_date: string | null; fact_sheet_date: string | null; fact_sheet_source: string;
  ret1y: number | null; ret3y: number | null; ret5y: number | null; ret10y: number | null; since_inception: number | null; calendar_text: string; monthly_text: string;
  equity_pct: number | null; bond_pct: number | null; cash_pct: number | null; other_pct: number | null; us_pct: number | null; foreign_pct: number | null; emerging_pct: number | null;
  managers_text: string; index_name: string; index_proxy_ticker: string; notes: string;
}
export const EMPTY_MANUAL: ManualForm = {
  vehicle: 'cit', name: '', identifier: '', cusip: '', trustee: '', manager_firm: '', peer_group_code: '', fund_type: 'active', inception_date: null,
  net_expense_ratio: null, gross_expense_ratio: null, management_fee: null, net_assets_m: null, net_assets_date: null, fact_sheet_date: null, fact_sheet_source: '',
  ret1y: null, ret3y: null, ret5y: null, ret10y: null, since_inception: null, calendar_text: '', monthly_text: '',
  equity_pct: null, bond_pct: null, cash_pct: null, other_pct: null, us_pct: null, foreign_pct: null, emerging_pct: null,
  managers_text: '', index_name: '', index_proxy_ticker: '', notes: '',
};
const tidy = (n: number): number => Number(n.toPrecision(10));
const up = (v: number | null | undefined): number | null => (v === null || v === undefined ? null : tidy(v * 100));
const down = (v: number | null): number | null => (v === null ? null : tidy(v / 100));

export interface Parsed<T> { readonly value: T; /** Lines that could not be read, as typed. */ readonly bad: readonly string[] }
function lines<T>(text: string, read: (line: string) => T | null): Parsed<T[]> {
  const value: T[] = [];
  const bad: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const got = read(line);
    if (got === null) bad.push(line.trim()); else value.push(got);
  }
  return { value, bad };
}
/** "2025-01 1.23" for each month. */
export const parseMonthly = (text: string): Parsed<Array<{ month: string; ret: number }>> => lines(text, (line) => {
  const m = /^\s*(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?[\s,;:]+([-+]?\d+(?:\.\d+)?)\s*%?\s*$/.exec(line);
  return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? { month: `${m[1]}-${m[2]!.padStart(2, '0')}-01`, ret: tidy(Number(m[3]) / 100) } : null;
});
/** "2025 12.3" for each year. */
export function parseYears(text: string): Parsed<Record<string, number>> {
  const all = lines(text, (line) => {
    const m = /^\s*((?:19|20)\d\d)[\s,;:]+([-+]?\d+(?:\.\d+)?)\s*%?\s*$/.exec(line);
    return m ? ([m[1]!, tidy(Number(m[2]) / 100)] as const) : null;
  });
  return { value: Object.fromEntries(all.value), bad: all.bad };
}
/** "Jane Example, 2015" for each manager. */
export const parseManagers = (text: string): Array<{ name: string; since_year: number | null }> => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
  const m = /^(.*?)(?:[,;]\s*(\d{4}))?\s*$/.exec(l)!;
  return { name: m[1]!.trim(), since_year: m[2] ? Number(m[2]) : null };
});

export function formFrom(d: Pick<ManualDetail, 'fund' | 'monthly_returns'>): ManualForm {
  const m: ManualFund = d.fund;
  const t = m.trailing_returns ?? {};
  const h: HoldingsMix = m.holdings_mix ?? {};
  return {
    vehicle: m.vehicle, name: m.name, identifier: m.identifier ?? '', cusip: m.cusip ?? '', trustee: m.trustee ?? '', manager_firm: m.manager_firm ?? '', peer_group_code: m.peer_group_code, fund_type: m.fund_type, inception_date: m.inception_date,
    net_expense_ratio: up(m.net_expense_ratio), gross_expense_ratio: up(m.gross_expense_ratio), management_fee: up(m.management_fee), net_assets_m: m.net_assets === null ? null : tidy(m.net_assets / 1e6), net_assets_date: m.net_assets_date,
    fact_sheet_date: m.fact_sheet_date, fact_sheet_source: m.fact_sheet_source ?? '', ret1y: up(t.ret1y), ret3y: up(t.ret3y), ret5y: up(t.ret5y), ret10y: up(t.ret10y), since_inception: up(t.since_inception),
    calendar_text: Object.entries(m.calendar_returns ?? {}).map(([y, v]) => `${y} ${up(v)}`).join('\n'), monthly_text: d.monthly_returns.map((r) => `${r.month.slice(0, 7)} ${up(r.ret)}`).join('\n'),
    equity_pct: h.equity_pct ?? null, bond_pct: h.bond_pct ?? null, cash_pct: h.cash_pct ?? null, other_pct: h.other_pct ?? null, us_pct: h.us_pct ?? null, foreign_pct: h.foreign_pct ?? null, emerging_pct: h.emerging_pct ?? null,
    managers_text: (m.managers ?? []).map((x) => `${x.name}${x.since_year ? `, ${x.since_year}` : ''}`).join('\n'), index_name: m.index_name ?? '', index_proxy_ticker: m.index_proxy_ticker ?? '', notes: m.notes ?? '',
  };
}
export const mixOf = (f: ManualForm): HoldingsMix => ({ equity_pct: f.equity_pct, bond_pct: f.bond_pct, cash_pct: f.cash_pct, other_pct: f.other_pct, us_pct: f.us_pct, foreign_pct: f.foreign_pct, emerging_pct: f.emerging_pct });
export function bodyFrom(f: ManualForm) {
  const text = (s: string): string | null => s.trim() || null;
  return {
    vehicle: f.vehicle, name: f.name.trim(), identifier: text(f.identifier), cusip: text(f.cusip), trustee: text(f.trustee), manager_firm: text(f.manager_firm), peer_group_code: f.peer_group_code, fund_type: f.fund_type, inception_date: f.inception_date,
    net_expense_ratio: down(f.net_expense_ratio), gross_expense_ratio: down(f.gross_expense_ratio), management_fee: down(f.management_fee), net_assets: f.net_assets_m === null ? null : tidy(f.net_assets_m * 1e6), net_assets_date: f.net_assets_date,
    fact_sheet_date: f.fact_sheet_date, fact_sheet_source: text(f.fact_sheet_source),
    trailing_returns: { ret1y: down(f.ret1y), ret3y: down(f.ret3y), ret5y: down(f.ret5y), ret10y: down(f.ret10y), since_inception: down(f.since_inception) },
    calendar_returns: parseYears(f.calendar_text).value, holdings_mix: mixOf(f), managers: parseManagers(f.managers_text),
    index_name: text(f.index_name), index_proxy_ticker: text(f.index_proxy_ticker), monthly_returns: parseMonthly(f.monthly_text).value, notes: text(f.notes),
  };
}
/** What stops the form from being saved, by field. */
export function manualProblems(f: ManualForm): Partial<Record<keyof ManualForm, string>> {
  const out: Partial<Record<keyof ManualForm, string>> = {};
  if (!f.name.trim()) out.name = 'Enter the name of the fund.';
  if (!f.peer_group_code) out.peer_group_code = 'Choose a peer group.';
  const months = parseMonthly(f.monthly_text).bad;
  if (months.length) out.monthly_text = `This line cannot be read: "${months[0]}". Write it like 2026-01 1.23.`;
  const years = parseYears(f.calendar_text).bad;
  if (years.length) out.calendar_text = `This line cannot be read: "${years[0]}". Write it like 2025 12.3.`;
  const mix = [f.equity_pct, f.bond_pct, f.cash_pct, f.other_pct].reduce<number>((a, b) => a + (b ?? 0), 0);
  if (mix > 101) out.equity_pct = `Stocks, bonds, cash and other add up to ${Number(mix.toFixed(1))}%. They cannot be more than 100%.`;
  return out;
}
