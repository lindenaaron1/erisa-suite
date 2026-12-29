// The first start: who the program is for the SEC, the Tiingo key, and the tick box. The key goes in and never comes
// back out: answers carry its last characters only.
import { Refusal } from '../../config/refusal.js';
import { readTiingoKey, writeTiingoKey } from '../../setup/secrets.js';
import { contactProblem, saveContact, saveTiingoPlan, setupDone, setupView } from '../../setup/store.js';
import { keyProblem, testTiingoKey } from '../../vendors/tiingo.js';
import { b, otherWork, type RouteDeps } from '../deps.js';

export function registerSetupRoutes({ app, db, env, load, tasks, scheduledWork, fetch: get }: RouteDeps): void {
  const view = () => setupView(db, env.dataFolder);
  const checkedKey = (key: unknown): string => {
    const wrong = keyProblem(key);
    if (wrong) throw new Refusal(wrong);
    return (key as string).trim();
  };
  const checkedContact = (o: { contactName?: unknown; contactEmail?: unknown }) => {
    const wrong = contactProblem(o.contactName, o.contactEmail);
    if (wrong) throw new Refusal(wrong);
    return { name: (o.contactName as string).trim(), email: (o.contactEmail as string).trim() };
  };

  app.get('/api/setup', view);

  app.post('/api/setup/test-tiingo', async (req) => {
    const { key } = b<{ key?: unknown }>(req);
    const own = key === undefined || key === null || key === '' ? readTiingoKey(env.dataFolder) : checkedKey(key);
    if (!own) throw new Refusal('Enter a key first.');
    return testTiingoKey(own, get);
  });

  app.post('/api/setup', async (req) => {
    const o = b<{ tiingoKey?: unknown; contactName?: unknown; contactEmail?: unknown; agreed?: unknown }>(req);
    const contact = checkedContact(o);
    if (o.agreed !== true) throw new Refusal('Tick the box to go on.');
    const key = o.tiingoKey === undefined || o.tiingoKey === null || o.tiingoKey === '' ? null : checkedKey(o.tiingoKey);
    // The first load starts here once. Sent again after the load is done, this changes the contact and the key and loads
    // nothing. Beside other work the load does not start, and then nothing is saved either.
    const startsLoad = !(await load.done());
    const busy = startsLoad && !load.active() ? otherWork({ tasks, scheduledWork }) : null;
    if (busy) throw new Refusal(`The program is busy with other work (${busy}). Try again when it is done.`, 409);
    if (key) writeTiingoKey(env.dataFolder, key);
    await saveContact(db, contact, true);
    if (startsLoad) await load.start();
    return view();
  });

  app.put('/api/setup/tiingo', async (req) => {
    const { key } = b<{ key?: unknown }>(req);
    writeTiingoKey(env.dataFolder, key === null ? null : checkedKey(key));
    return view();
  });

  app.put('/api/setup/tiingo-plan', async (req) => {
    const { plan } = b<{ plan?: unknown }>(req);
    if (plan !== 'free' && plan !== 'business') throw new Refusal('Choose the free or the business plan.');
    await saveTiingoPlan(db, plan);
    return view();
  });

  app.put('/api/setup/contact', async (req) => {
    if (!(await setupDone(db))) throw new Refusal('Finish the first start before you change this.', 409);
    await saveContact(db, checkedContact(b(req)));
    return view();
  });
}
