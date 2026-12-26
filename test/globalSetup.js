import { ensureDatabase } from '../scripts/ensure-database.js';

export default async function setup() {
  const address = process.env.DATABASE_URL;
  if (!new URL(address).pathname.endsWith('_test')) throw new Error('Tests only run on a database whose name ends in _test');
  await ensureDatabase(address);

  const { migrate } = await import('../src/db/migrate.js');
  const { pool } = await import('../src/db/pool.js');
  await migrate();
  await pool.end();
}
