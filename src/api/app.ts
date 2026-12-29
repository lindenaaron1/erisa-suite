// The server: the pages, the API, and the rules every request passes first.
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { PROGRAM_ID, PROGRAM_NAME, PROGRAM_VERSION } from '../config/names.js';
import { setupDone } from '../setup/store.js';
import { forgetUniverseCache } from '../universe/universe.js';
import type { RouteDeps } from './deps.js';
import { registerErrorAnswer } from './errors.js';
import { hostRefusal, securityHeadersFor } from './guard.js';
import { registerAlertRoutes } from './routes/alerts.js';
import { registerBackupRoutes } from './routes/backup.js';
import { registerCompareRoutes } from './routes/compare.js';
import { registerFundRoutes } from './routes/funds.js';
import { registerPlatformRoutes } from './routes/platforms.js';
import { registerListRoutes } from './routes/lists.js';
import { registerLoadRoutes } from './routes/load.js';
import { registerManualFundRoutes } from './routes/manual-funds.js';
import { registerMonitoringRoutes } from './routes/monitoring.js';
import { registerPeerGroupRoutes } from './routes/peer-groups.js';
import { registerPlanRoutes } from './routes/plan.js';
import { registerSettingRoutes } from './routes/settings.js';
import { registerSetupRoutes } from './routes/setup.js';
import { registerUniverseRoutes } from './routes/universe.js';
import { registerWatchlistRoutes } from './routes/watchlist.js';
import { registerWorkRoutes } from './routes/work.js';

export type LogEvent = (event: string, facts?: Record<string, unknown>) => void;
export interface AppDeps extends Omit<RouteDeps, 'app'> {
  log: LogEvent;
  /** the licences of the packages inside the server file */
  licencesFile: string;
  /** the folder with the built pages */
  webFolder: string;
  /** whether the pages can be used: the database answers and its tables are there */
  ready: () => Promise<boolean>;
  /** what the program is doing, in words; null when it is doing nothing long */
  busyText: () => Promise<string | null>;
  /** ends the program cleanly; called after the answer has gone out */
  stop: () => void;
}

const BODY_LIMIT = 2 * 1024 * 1024;
/** Answered before the first start is finished. */
const BEFORE_SETUP = /^\/api\/(?:setup|health|shutdown)(?:\/|$)/;

/** The route that was found decides, not the address as it was written: /%61pi/ is the same as /api/. */
const isApi = (req: FastifyRequest) => /^\/api(?:\/|\?|$)/.test(req.routeOptions.url ?? req.url) || /^\/api(?:\/|\?|$)/.test(req.url);
const sameText = (a: string, b: string) => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y); };

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { db, env, log } = deps;
  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT, forceCloseConnections: 'idle' });
  registerErrorAnswer(app, (e, where) => log('error', { where, message: (e as Error)?.stack ?? String(e) }));

  app.addHook('onRequest', async (req, reply) => {
    const refused = hostRefusal(req.headers as { host?: string }, env.port, isApi(req));
    if (refused) return reply.code(403).send({ error: refused });
    const at = req.url.split('?')[0]!;
    if (isApi(req) && !BEFORE_SETUP.test(at) && !(await setupDone(db))) return reply.code(409).send({ error: 'Finish the first start before you use the program.', setup: true });
  });
  app.addHook('onSend', async (req, reply, payload) => {
    const type = String(reply.getHeader('content-type') ?? '');
    if (isApi(req) || type.startsWith('text/html')) reply.header('Cache-Control', 'no-store');
    reply.headers(securityHeadersFor(type));
    // what was worked out before a save is out of date from here on
    if (req.method !== 'GET' && req.method !== 'HEAD' && isApi(req) && reply.statusCode < 400) forgetUniverseCache();
    return payload;
  });

  // a page may send a POST without a body
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (body === '') return done(null, undefined);
    try { done(null, JSON.parse(body as string)); } catch { done(Object.assign(new Error('The request is not valid JSON.'), { code: 'FST_ERR_CTP_INVALID_JSON_BODY', statusCode: 400 })); }
  });

  app.get('/api/health', async (_req, reply) => {
    if (!(await deps.ready())) return reply.code(503).send({ ok: false, app: PROGRAM_ID, version: PROGRAM_VERSION, busy: true, busyText: 'Starting', waiting: false });
    const busyText = await deps.busyText();
    // The window program ends when nothing is loading any more, and then tells the person how the load ended.
    const problem = busyText === null && (await deps.load.view()).state === 'failed' ? `The load stopped before its end. Open ${PROGRAM_NAME} to go on with it.` : null;
    // Only the time until the next try of a load that stopped: the computer may sleep meanwhile.
    const waiting = busyText !== null && !deps.load.active() && deps.load.waiting() && deps.scheduledWork() === null && deps.tasks.busy() === null;
    return { ok: true, app: PROGRAM_ID, version: PROGRAM_VERSION, busy: busyText !== null, busyText, waiting, problem };
  });
  app.post('/api/shutdown', async (req, reply) => {
    const given = req.headers['x-desktop-token'];
    if (!env.desktopToken || typeof given !== 'string' || !sameText(given, env.desktopToken)) return reply.code(403).send({ error: 'Only the window of the program can end it this way.' });
    reply.raw.once('finish', deps.stop);
    return reply.code(202).send({ ok: true });
  });

  const routes: RouteDeps = { ...deps, app };
  for (const register of [registerSetupRoutes, registerLoadRoutes, registerPlanRoutes, registerAlertRoutes, registerFundRoutes, registerPlatformRoutes, registerMonitoringRoutes, registerCompareRoutes, registerListRoutes, registerUniverseRoutes,
    registerManualFundRoutes, registerPeerGroupRoutes, registerWatchlistRoutes, registerSettingRoutes, registerWorkRoutes, registerBackupRoutes]) register(routes);

  await registerPages(app, deps.webFolder, deps.licencesFile);
  return app;
}

async function registerPages(app: FastifyInstance, webFolder: string, licencesFile: string): Promise<void> {
  const root = path.resolve(webFolder);
  // the pages bring the licences of what they contain, the server those of its own packages
  app.get('/assets/licences.txt', async (_req, reply) => {
    const texts = await Promise.all([path.join(root, 'assets', 'licences.txt'), licencesFile].map((f) => readFile(f, 'utf8').catch(() => '')));
    const text = texts.filter(Boolean).join(`\n\n${'='.repeat(80)}\n\n`);
    return text ? reply.type('text/plain; charset=utf-8').header('Cache-Control', 'no-cache').send(text) : reply.code(404).send({ error: 'The licence list comes with the built program.' });
  });
  const built = existsSync(path.join(root, 'index.html'));
  const noAddress = (reply: FastifyReply) => reply.code(404).send({ error: 'There is nothing at this address.' });
  if (!built) {
    app.setNotFoundHandler((req, reply) => (isApi(req) ? noAddress(reply) : reply.code(503).type('text/plain; charset=utf-8').send('The pages are not built. Run "npm run build" first.')));
    return;
  }
  await app.register(fastifyStatic, {
    root, wildcard: true, cacheControl: false,
    // files under assets/ carry their content in their name, apart from the licence list
    setHeaders: (reply, file) => { void reply.header('Cache-Control', /[\\/]assets[\\/].*-[\w-]{8,}\.\w+$/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'); },
  });
  app.setNotFoundHandler((req, reply) => (isApi(req) || /^\/assets\//.test(req.url) || (req.method !== 'GET' && req.method !== 'HEAD') ? noAddress(reply) : reply.sendFile('index.html')));
}
