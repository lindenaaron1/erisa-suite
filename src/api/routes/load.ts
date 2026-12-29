import { Refusal } from '../../config/refusal.js';
import { otherWork, type RouteDeps } from '../deps.js';

export function registerLoadRoutes({ app, load, tasks, scheduledWork }: RouteDeps): void {
  app.get('/api/load', () => load.view());
  // start and retry do the same: go on where the load stopped; after a finished load, run what was left out, or load
  // everything again
  for (const what of ['start', 'retry']) {
    app.post(`/api/load/${what}`, async () => {
      // beside other work the load does not start: two jobs at once would write the same tables
      const busy = load.active() ? null : otherWork({ tasks, scheduledWork });
      if (busy) throw new Refusal(`The program is busy with other work (${busy}). Start the load when it is done.`, 409);
      await load.start();
      return load.view();
    });
  }
  app.post('/api/load/pause', async () => { await load.pause(); return load.view(); });
}
