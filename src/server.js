import { buildApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { startJobs } from './jobs.js';

await migrate();
const app = await buildApp({ logger: { level: config.isProduction ? 'info' : 'warn' } });
const stopJobs = startJobs();
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`Open http://localhost:${config.port} (API docs: /docs)`);

let isStopping = false;
async function stop() {
  if (isStopping) return;
  isStopping = true;
  await app.close(); // finishes the requests already running
  await stopJobs();
  await pool.end();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
