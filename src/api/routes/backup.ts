import { Refusal } from '../../config/refusal.js';
import { makeBackup, openBackup, restoreBackup } from '../../backup/backup.js';
import { otherWork, sendFile, today, type RouteDeps } from '../deps.js';

const MAX_UPLOAD = 100 * 1024 * 1024;

export function registerBackupRoutes({ app, db, load, tasks, scheduledWork }: RouteDeps): void {
  app.get('/api/backup', async (_req, reply) => sendFile(reply, 'application/zip', `erisa-suite-backup-${today()}.zip`, await makeBackup(db)));

  app.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: MAX_UPLOAD }, (_req, body, done) => done(null, body));
  app.post('/api/restore', { bodyLimit: MAX_UPLOAD }, async (req) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new Refusal('Choose the backup file first.');
    // a backup replaces the plan's funds and the settings, so it never goes in under work that reads them
    if (load.active()) throw new Refusal('The first load is running. Pause it, or put the backup back when it is done.', 409);
    if (load.waiting()) throw new Refusal('The first load goes on by itself soon. Pause it first, or put the backup back when it is done.', 409);
    const busy = otherWork({ tasks, scheduledWork });
    if (busy) throw new Refusal(`The program is busy with other work (${busy}). Put the backup back when it is done.`, 409);
    await restoreBackup(await openBackup(req.body));
    return { ok: true };
  });
}
