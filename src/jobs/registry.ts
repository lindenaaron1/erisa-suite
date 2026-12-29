import type { Job } from './types.js';
import { alertsJob } from '../alerts/alert-job.js';
import { freshnessJob } from '../health/freshness.js';
import { benchmarksJob } from '../ingest/benchmarks.js';
import { companyFactsJob } from '../ingest/company-facts.js';
import { dailyIndexJob } from '../ingest/daily-index.js';
import { intlStyleHistoryJob } from '../ingest/intl-style-history.js';
import { issuersJob } from '../ingest/issuers.js';
import { managersJob } from '../ingest/managers.js';
import { ncenJob } from '../ingest/ncen.js';
import { nmfpEdgarJob } from '../ingest/nmfp-edgar.js';
import { nmfpJob } from '../ingest/nmfp.js';
import { nportJob } from '../ingest/nport.js';
import { riskReturnJob } from '../ingest/riskreturn.js';
import { styleHistoriesJob } from '../ingest/style-histories.js';
import { styleHistoryJob } from '../ingest/style-history.js';
import { tickersJob } from '../ingest/tickers.js';
import { treasuryJob } from '../ingest/treasury.js';
import { tsrJob } from '../ingest/tsr.js';
import { universeJob } from '../ingest/universe.js';
import { vendorReturnsJob } from '../ingest/vendor-returns.js';
import { vendorUniverseJob } from '../ingest/vendor-universe.js';
import { bestFundsJob } from '../lists/best-funds.js';
import { popularIndexJob } from '../lists/popular-index.js';
import { replacementsJob, screenJob } from '../plans/screen-job.js';
import { scoreJob } from '../scoring/score-job.js';

export const jobs: Record<string, Job> = Object.fromEntries(
  [tickersJob, treasuryJob, ncenJob, riskReturnJob, nportJob, companyFactsJob, issuersJob, tsrJob, managersJob, nmfpJob, nmfpEdgarJob, vendorReturnsJob, vendorUniverseJob,
    benchmarksJob, universeJob, styleHistoryJob, intlStyleHistoryJob, styleHistoriesJob, scoreJob, bestFundsJob, popularIndexJob, screenJob, replacementsJob, dailyIndexJob, alertsJob, freshnessJob]
    .map((j) => [j.name, j]),
);
