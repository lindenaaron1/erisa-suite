// The profile row of a fund entered by hand: its holdings mix as typed from the fact sheet. Written when the fund is
// saved (manual-funds.ts) and again by every profile build (universe.ts), which empties fund_profile and refills it from
// N-PORT holdings only, where a hand-entered fund has none.
import { query, type Queryable } from '../db/pool.js';

/** The mix as stored in manual_funds.holdings_mix (percent figures). */
export interface ManualMix {
  equity_pct?: number | null;
  bond_pct?: number | null;
  cash_pct?: number | null;
  other_pct?: number | null;
  us_pct?: number | null;
  foreign_pct?: number | null;
  emerging_pct?: number | null;
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * The profile row's figures for a mix, or null when the mix holds none of equity, bond or cash (then no row is written).
 */
export function manualProfileFigures(mix: ManualMix | null | undefined): { equity: number; bond: number; cash: number; other: number; us: number | null; foreign: number | null; emerging: number } | null {
  if (!mix || (num(mix.equity_pct) === null && num(mix.bond_pct) === null && num(mix.cash_pct) === null)) return null;
  const equity = num(mix.equity_pct) ?? 0;
  const bond = num(mix.bond_pct) ?? 0;
  const cash = num(mix.cash_pct) ?? 0;
  const other = num(mix.other_pct) ?? Math.max(0, 100 - equity - bond - cash);
  const usTyped = num(mix.us_pct);
  const foreign = num(mix.foreign_pct) ?? (usTyped === null ? null : 100 - usTyped);
  const us = usTyped ?? (foreign === null ? null : 100 - foreign);
  return { equity, bond, cash, other, us, foreign, emerging: num(mix.emerging_pct) ?? 0 };
}

/** Replaces one hand-entered fund's profile row with its mix (none when the mix holds no figures). */
export async function writeManualProfile(db: Queryable, seriesId: string, factSheetDate: string | null, mix: ManualMix | null | undefined): Promise<boolean> {
  await query('DELETE FROM fund_profile WHERE series_id = $1', [seriesId], db);
  const f = manualProfileFigures(mix);
  if (!f) return false;
  await query(
    `INSERT INTO fund_profile (series_id, as_of, holdings_count, equity_pct, bond_pct, cash_pct, other_pct, fund_of_funds_pct, us_pct, foreign_pct, emerging_pct, updated_at)
     VALUES ($1, $2, NULL, $3, $4, $5, $6, 0, $7, $8, $9, now())`,
    [seriesId, factSheetDate || null, f.equity, f.bond, f.cash, f.other, f.us, f.foreign, f.emerging], db);
  return true;
}

/**
 * Writes the profile row of every hand-entered fund not archived, from its stored mix. Returns how many rows were
 * written.
 */
export async function restoreManualProfiles(db: Queryable): Promise<number> {
  const rows = await query<{ series_id: string; fact_sheet_date: string | null; holdings_mix: ManualMix | null }>(
    'SELECT series_id, fact_sheet_date::text AS fact_sheet_date, holdings_mix FROM manual_funds WHERE archived_at IS NULL ORDER BY series_id', [], db);
  let written = 0;
  for (const r of rows) if (await writeManualProfile(db, r.series_id, r.fact_sheet_date, r.holdings_mix)) written++;
  return written;
}
