import { Refusal } from '../../config/refusal.js';
import { query } from '../../db/pool.js';
import { screenFund, yearsAreAtLeast, type FundType } from '../../engine/screen.js';
import { inferFundType } from '../../engine/tickers.js';
import { classVehicle } from '../../engine/vehicle.js';
import { fundSheetData } from '../../funds/fund-sheet.js';
import { holdersOf } from '../../plans/fund-refs.js';
import { indexProxyClassFor, lastCompletedQuarterEnd, scoresFor, screenInputFor } from '../../plans/screen-job.js';
import { scoringMonth } from '../../universe/universe.js';
import { q, type RouteDeps } from '../deps.js';

export function registerCompareRoutes({ app, db, ctxOf }: RouteDeps): void {
  app.get('/api/compare', async (req) => {
    const ids = [...new Set((q(req).classes ?? '').split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
    if (ids.length < 2 || ids.length > 5) throw new Refusal('Choose 2 to 5 funds.');
    const ctx = await ctxOf();
    const quarterEnd = lastCompletedQuarterEnd();
    const quarterMonth = `${quarterEnd.slice(0, 7)}-01`;
    const covered = await scoringMonth(db, ctx.settings.scoring.minCoverage);
    const asOfMonth = covered && covered < quarterMonth ? covered : quarterMonth;
    const scores = await scoresFor(ctx, ids, asOfMonth);
    const funds = await Promise.all(ids.map(async (id) => {
      let sheet;
      try { sheet = await fundSheetData(db, id, asOfMonth); } catch (e) { if (e instanceof Refusal) return { class_id: id, error: e.message }; throw e; }
      const f = (await query<{ is_target_date: boolean | null; is_money_market: boolean | null; is_index: boolean | null; name: string | null; vehicle: string | null; is_manual: boolean; index_tracked: string | null; index_proxy_ticker: string | null; manual_fund_type: string | null }>(
        `SELECT f.is_target_date, f.is_money_market, f.is_index, f.name, f.vehicle, f.is_manual, f.index_tracked, f.index_proxy_ticker, mf.fund_type AS manual_fund_type FROM funds f LEFT JOIN manual_funds mf ON mf.series_id = f.series_id WHERE f.series_id = $1`, [sheet.series_id], db))[0]!;
      const type: FundType = inferFundType(f);
      const proxy = type === 'index' ? await indexProxyClassFor(ctx, { fund_proxy: f.index_proxy_ticker, index_tracked: f.index_tracked }, sheet.series_id) : null;
      const { input, manualNote, inceptionUsed } = await screenInputFor(ctx, id, type, quarterEnd, asOfMonth, scores.get(id), proxy?.classId ?? null, proxy?.label ?? null);
      const r = screenFund(input, ctx.settings.screening);
      if (proxy?.label) r.flags.push(`Index tests measured against ${proxy.label}`);
      if (manualNote) r.flags.push(manualNote);
      const { returns: _returns, ...rest } = sheet;
      return {
        ...rest, fund_type: type, is_manual: f.is_manual, vehicle: classVehicle(f.vehicle, sheet.is_etf), holders: await holdersOf(db, [sheet.series_id], [id]),
        screening: { quarter_end: quarterEnd, as_of_month: asOfMonth, input, passed: r.passed, tests: r.tests, flags: r.flags, inception_used: inceptionUsed, inception_at_least: yearsAreAtLeast(input) },
      };
    }));
    return { quarter_end: quarterEnd, as_of_month: asOfMonth, funds };
  });
}
