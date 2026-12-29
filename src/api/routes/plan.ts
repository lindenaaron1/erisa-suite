// The Home page and the plan: its funds, how they stand, the report and the Excel file.
import { Refusal } from '../../config/refusal.js';
import { query } from '../../db/pool.js';
import { localDate } from '../../engine/business-days.js';
import { buildWorkbook } from '../../export/xlsx.js';
import type { LoadView } from '../../load/first-load.js';
import { addPlanFund, changePlanFund, deletePlanFund, getPlan, savePlan } from '../../plans/plan.js';
import { passWords, planScreen, type PlanScreen } from '../../plans/plan-screen.js';
import { priceNote } from '../../alerts/price-note.js';
import { planReportHtml, reportPdfOptions, RESULT_LABEL, STILL_LOADING } from '../../plans/report.js';
import { lastCompletedQuarterEnd, screenQuarter } from '../../plans/screen-job.js';
import { keptValue, onUniverseForget } from '../../universe/universe.js';
import { readTiingoKey } from '../../setup/secrets.js';
import { b, p, sendFile, today, XLSX_TYPE, type RouteDeps } from '../deps.js';
import { openAlerts } from './alerts.js';
import { monthWords } from '../../engine/date-words.js';

export function registerPlanRoutes({ app, db, env, load, tasks, ctxOf, printPdf }: RouteDeps): void {
  // worked out once and kept until something is saved or a job ends
  const made = keptValue<PlanScreen>(async () => planScreen(await ctxOf()));
  onUniverseForget(() => made.forget());
  // a screen of yesterday's plan is never handed out: a fund can join or leave at midnight
  const kept = { forget: made.forget, get: async (): Promise<PlanScreen> => { const s = await made.get(); return s.planDate === localDate() ? s : made.get({ fresh: true }); } };

  app.get('/api/home', async () => {
    const [plan, screen, open, view] = await Promise.all([getPlan(db), kept.get(), openAlerts(db, 5), load.view()]);
    const { steps: _steps, ...short }: LoadView = view;
    const n = (w: string) => screen.rows.filter((r) => r.result === w).length;
    return {
      plan: plan.funds.length ? { name: plan.name } : null,
      counts: { pass: n('pass'), fail: n('fail'), look: n('look'), noScore: n('none') },
      funds: screen.rows.map(({ classId, ticker, name, peerGroup, score, result, reasons }) => ({ classId, ticker, name, peerGroup, score, result, reasons })),
      openAlerts: open.count, alerts: open.first, priceNote: view.state === 'done' && readTiingoKey(env.dataFolder) !== null ? await priceNote(db) : null, dataDate: screen.asOf, load: short,
    };
  });

  app.get('/api/plan', () => getPlan(db));
  app.put('/api/plan', (req) => savePlan(db, b(req)));
  const stillLoading = async (): Promise<boolean> => { const v = await load.view(); return v.usable && v.state !== 'done'; };
  app.post('/api/plan/funds', async (req) => {
    try { return await addPlanFund(db, b(req)); } catch (e) {
      // an unknown ticker says nothing before the list of funds is there
      const v = await load.view();
      if (e instanceof Refusal && e.statusCode === 404 && v.state !== 'not-started' && v.steps.some((s) => s.id === 'tickers' && s.state !== 'done')) throw new Refusal('The list of funds is still loading. Try this fund again when the first step of the load is done.', 409);
      throw e;
    }
  });
  app.patch('/api/plan/funds/:classId', (req) => changePlanFund(db, p(req).classId!, b(req)));
  app.delete('/api/plan/funds/:classId', (req) => deletePlanFund(db, p(req).classId!));

  app.get('/api/plan/screen', () => kept.get());

  app.post('/api/plan/screen/run', async (_req, reply) => {
    if (!(await planScreen(await ctxOf())).asOf) throw new Refusal('The first Fund Scores are not there yet. They come with the first load.', 409);
    return reply.code(202).send(await tasks.start({ kind: 'screen', key: 'plan screen', label: 'Screening your funds' }, async () => {
      await screenQuarter(await ctxOf(), lastCompletedQuarterEnd(), { plan: true, listIds: 'none' }, { supersede: true });
      kept.forget();
      return kept.get();
    }));
  });

  app.post('/api/plan/report', async (req, reply) => {
    const { notes } = b<{ notes?: unknown }>(req);
    if (notes !== undefined && notes !== null && typeof notes !== 'string') throw new Refusal('The notes must be text.');
    if ((notes ?? '').length > 20_000) throw new Refusal('The notes are too long (20,000 characters at most).');
    const plan = await getPlan(db);
    const pdf = await printPdf(planReportHtml({ planName: plan.name, madeOn: today(), screen: await kept.get(), notes: (notes as string | null | undefined) ?? null, stillLoading: await stillLoading() }), reportPdfOptions(plan.name));
    return sendFile(reply, 'application/pdf', `erisa-suite-report-${today()}.pdf`, pdf);
  });

  app.get('/api/plan/results.xlsx', async (_req, reply) => {
    const [plan, screen] = await Promise.all([getPlan(db), kept.get()]);
    const joined = new Map((await query<{ class_id: string; from_date: string | null; net_expense_ratio: number | null }>('SELECT pf.class_id, pf.from_date::text, sc.net_expense_ratio FROM plan_funds pf LEFT JOIN share_classes sc ON sc.class_id = pf.class_id', [], db)).map((r) => [r.class_id, r]));
    const file = await buildWorkbook({ title: plan.name, subtitle: 'Screening results', madeOn: today(), asOf: [screen.asOf ? `Data through ${monthWords(screen.asOf)}` : null, (await stillLoading()) ? STILL_LOADING : null].filter(Boolean).join('  ·  ') || undefined }, [
      {
        name: 'Results',
        columns: [{ header: 'Ticker', key: 'ticker', width: 10 }, { header: 'Fund', key: 'name', width: 44 }, { header: 'Peer group', key: 'peerGroup', width: 34 }, { header: 'Fund Score', key: 'score', fmt: 'int' }, { header: 'Place in group', key: 'rank', fmt: 'int' }, { header: 'Share classes with the same place', key: 'sharing', fmt: 'int' }, { header: 'Share classes in group', key: 'peers', fmt: 'int' }, { header: 'Result', key: 'result', width: 13 }, { header: 'Why', key: 'why', width: 70 }, { header: 'Remarks', key: 'remarks', width: 60 }, { header: 'Net expense', key: 'expense', fmt: 'pct' }, { header: 'In the plan since', key: 'from', fmt: 'date' }],
        rows: screen.rows.map((r) => ({ ...r, result: RESULT_LABEL[r.result], why: r.result === 'pass' ? passWords(r) : r.reasons.join(' '), remarks: r.remarks.map((x) => `${x}.`).join(' '), expense: joined.get(r.classId)?.net_expense_ratio ?? null, from: joined.get(r.classId)?.from_date ?? null })),
      },
      {
        name: 'Better funds',
        columns: [{ header: 'Fund in your plan', key: 'mine', width: 44 }, { header: 'Its score', key: 'score', fmt: 'int' }, { header: 'Ticker', key: 'ticker', width: 10 }, { header: 'Fund in the same group', key: 'name', width: 44 }, { header: 'Fund Score', key: 'better', fmt: 'int' }, { header: 'Net expense', key: 'expense', fmt: 'pct' }],
        rows: screen.rows.flatMap((r) => r.better.map((f) => ({ mine: r.name, score: r.score, ticker: f.ticker, name: f.name, better: f.score, expense: f.expense }))),
      },
      {
        name: 'Points',
        columns: [{ header: 'Ticker', key: 'ticker', width: 10 }, { header: 'Fund', key: 'name', width: 44 }, { header: 'What', key: 'label', width: 34 }, { header: 'Points', key: 'points', fmt: 'num' }, { header: 'Percentile in group', key: 'percentile', fmt: 'int' }],
        rows: screen.rows.flatMap((r) => r.points.map((x) => ({ ticker: r.ticker, name: r.name, ...x }))),
      },
    ]);
    return sendFile(reply, XLSX_TYPE, `erisa-suite-results-${today()}.xlsx`, file);
  });
}
