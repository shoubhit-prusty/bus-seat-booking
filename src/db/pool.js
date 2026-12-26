import pg from 'pg';
import { config } from '../config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.poolMax });
// An idle connection can drop (database restart). The pool opens a new one.
pool.on('error', (error) => console.error('Idle database connection failed:', error.message));

const DEADLOCK = '40P01';
const MAX_TRIES = 3;

// Runs `work` in a transaction: everything inside is saved, or nothing is.
// PostgreSQL cancels one side of a deadlock; that side is safe to run again.
export async function transaction(work) {
  for (let attempt = 1; ; attempt += 1) {
    const client = await pool.connect();
    let broken;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch((rollbackError) => { broken = rollbackError; });
      if (error.code !== DEADLOCK || attempt === MAX_TRIES) throw error;
    } finally {
      client.release(broken); // a connection that can't roll back is thrown away
    }
  }
}
