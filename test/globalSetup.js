import pg from 'pg';

export default async function setup() {
  const url = new URL(process.env.DATABASE_URL);
  const name = url.pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error('Tests only run on a database whose name ends in _test');
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) await client.query(`CREATE DATABASE "${name}"`);
  await client.end();

  const { migrate } = await import('../src/db/migrate.js');
  const { pool } = await import('../src/db/pool.js');
  await migrate();
  await pool.end();
}
