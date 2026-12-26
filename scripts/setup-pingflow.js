// Creates the email template in PingFlow. Run once: npm run setup:pingflow
import { config } from '../src/config.js';
import { pool } from '../src/db/pool.js';
import { SEAT_READY } from '../src/services/emails.js';

if (!config.pingflowUrl || !config.pingflowApiKey) throw new Error('Set PINGFLOW_URL and PINGFLOW_API_KEY in .env first');

const response = await fetch(`${config.pingflowUrl}/v1/templates`, {
  method: 'POST',
  headers: { 'x-api-key': config.pingflowApiKey, 'content-type': 'application/json' },
  body: JSON.stringify({
    name: SEAT_READY,
    channel: 'email',
    subject: 'Your seat is ready',
    body: '<p>Hi {{name}}, seat {{seatNo}} on {{busName}} is held for you. Please pay within {{minutes}} minutes to keep it.</p>',
  }),
});
if (response.ok) console.log('Template created');
else if (response.status === 409) console.log('Template already exists');
else throw new Error(`PingFlow answered ${response.status}: ${await response.text()}`);
await pool.end();
