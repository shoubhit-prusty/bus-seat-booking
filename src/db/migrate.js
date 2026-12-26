// Runs each .sql file in migrations/ once, in filename order.
import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pool } from './pool.js';

const FOLDER = new URL('./migrations/', import.meta.url);
const LOCK_ID = 410035; // any fixed number: two servers starting together take turns

export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query('CREATE TABLE IF NOT EXISTS migrations (file TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const { rows } = await client.query('SELECT file FROM migrations');
    const done = new Set(rows.map((row) => row.file));
    const files = (await readdir(FOLDER)).filter((file) => file.endsWith('.sql') && !done.has(file)).sort();

    for (const file of files) {
      const sql = await readFile(new URL(file, FOLDER), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO migrations (file) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`${file} failed: ${error.message}`, { cause: error });
      }
    }
    return files;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    client.release();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = await migrate();
  console.log(files.length ? `Applied: ${files.join(', ')}` : 'Database is up to date');
  await pool.end();
}
