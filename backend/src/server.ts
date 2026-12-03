import { app } from './app.ts';
import { config } from './config/config.ts';
import { client } from './database/db.ts';
import { startJobs, stopJobs } from './jobs/jobs.ts';
import { startListener, stopLive } from './services/events.ts';
import { loadSettings } from './services/settings.ts';

await loadSettings();
await startListener();
if (config.RUN_JOBS === 'true') startJobs();
const server = app.listen(config.PORT, () => console.log(JSON.stringify({ level: 'info', msg: 'API ready', port: config.PORT })));

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 15_000).unref();
  const closed = new Promise((r) => server.close(r));
  await stopLive();
  await stopJobs();
  await closed;
  await client.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
