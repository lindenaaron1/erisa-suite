// `node server.mjs` runs the program. `node server.mjs job <name> key=value …` runs one job and ends; `job list` shows
// them all.
import { fileURLToPath } from 'node:url';
import { jobMain } from './jobs/child.js';
import { logLine, startServer } from './server.js';

const [command, ...rest] = process.argv.slice(2);

try {
  if (command === 'job') await jobMain(rest);
  else if (command) { console.error('Start the program without a word after it, or with "job <name>".'); process.exitCode = 2; } else {
    const server = await startServer(fileURLToPath(import.meta.url));
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void server.stop());
    await server.stopped;
    process.exit(0);
  }
} catch (e) {
  logLine('error', { where: 'start', message: (e as Error)?.message ?? String(e) });
  process.exit(1);
}
