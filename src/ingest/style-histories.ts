// Both histories read from the SEC's quarterly Form N-PORT data sets (the jobs style-history and intl-style-history), with
// one download of each data set: its two large tables are kept on disk while the first history is worked out, read from
// there for the second, and deleted. Each history is worked out, written and marked as read exactly as by its own job.
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { RemoteZip } from './remote-zip.js';
import { listDatasetZips, labelMatches, SEC_PAGES } from './sec-datasets.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam, withPartial } from '../jobs/types.js';
import { DEFAULT_QUARTERS, STYLE_DONE, styleHistoryCover, styleHistoryStep } from './style-history.js';
import { INTL_HISTORY_LIMIT_MIN, INTL_STYLE_DONE, intlHistoryCover, intlHistoryStep, intlPartialOf, intlTimeUpBefore, type IntlRun } from './intl-style-history.js';

const SOURCE = 'sec-nport';
/** The tables both histories read. */
export const TABLES_READ_TWICE = ['FUND_REPORTED_HOLDING.tsv', 'IDENTIFIERS.tsv'] as const;
/** Where the tables are kept between the two readings, under the data folder. */
export const KEPT_UNDER = ['downloads', 'style-histories'] as const;

/**
 * The job's run. The data sets are read newest first, as the job style-history reads them (the international history
 * keeps the row of the later filing whatever the order). A data set one history has on file already is read for the
 * other alone. The international history has its own time limit and names what it could not read; the run is then
 * partial, and the job intl-style-history reads the rest.
 */
export async function runStyleHistories(ctx: JobContext, params: JobParams, now: () => number = Date.now): Promise<Record<string, number>> {
  const started = now();
  const timeUp = () => now() - started >= INTL_HISTORY_LIMIT_MIN * 60_000;
  const all = await listDatasetZips(ctx.sec, SEC_PAGES.nport, /^\d{4}q[1-4]_nport$/i);
  const wanted = listParam(params, 'quarters');
  const selected = wanted.length ? all.filter((z) => labelMatches(z, wanted)) : all.slice(0, intParam(params, 'latest', DEFAULT_QUARTERS));
  const force = flag(params, 'force', false);
  const style: Record<string, number> = { quarters: 0, skipped: 0 };
  const intl: IntlRun = { totals: { quarters: 0, skipped: 0 }, problems: [], force, timeUp };
  const folder = path.join(ctx.env.dataFolder, ...KEPT_UNDER);
  // what a run that was cut off left behind
  await rm(folder, { recursive: true, force: true });
  let intlOn = true;
  try {
    for (const [i, ds] of selected.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, selected.length, 'files');
      const zip = new RemoteZip(ctx.sec, ds.url, ctx.signal ? { signal: ctx.signal } : {});
      await zip.list();
      const due = async (mark: string) => force || !(await ctx.raw.isCurrent(SOURCE, `${ds.url}#${mark}`, zip.head?.etag ?? null, zip.head?.lastModified ?? null));
      if (intlOn && timeUp()) { intlTimeUpBefore(ctx, intl, selected.slice(i).map((d) => d.label).join(', ')); intlOn = false; }
      if (intlOn && (await due(STYLE_DONE)) && (await due(INTL_STYLE_DONE))) zip.keep(folder, TABLES_READ_TWICE);
      try {
        const c = await styleHistoryStep(ctx, zip, ds, force);
        if (!c) style.skipped! += 1;
        else { for (const [k, v] of Object.entries(c)) style[k] = (style[k] ?? 0) + v; style.quarters! += 1; }
        ctx.signal?.throwIfAborted();
        if (intlOn && (await intlHistoryStep(ctx, intl, ds, async () => zip, selected.slice(i + 1).map((d) => d.label).join(', '))) === 'time') intlOn = false;
        // a stop is never recorded as a data set that could not be read
        ctx.signal?.throwIfAborted();
      } finally {
        await zip.forget();
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
  await styleHistoryCover(ctx, style);
  await intlHistoryCover(ctx, intl.totals);
  const totals: Record<string, number> = { ...style, ...Object.fromEntries(Object.entries(intl.totals).map(([k, v]) => [`intl_${k}`, v])) };
  const partial = intlPartialOf(intl);
  return partial ? withPartial(totals, partial) : totals;
}

export const styleHistoriesJob: Job = {
  name: 'style-histories',
  description: `The work of the jobs style-history and intl-style-history with one download of each quarterly Form N-PORT data set instead of two. Params: quarters=2026q3,2026q2 | latest=N (default ${DEFAULT_QUARTERS}), force=true`,
  run: (ctx: JobContext, params: JobParams) => runStyleHistories(ctx, params),
};
