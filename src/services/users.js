import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { pool } from '../db/pool.js';
import { AppError } from '../errors.js';

const scryptAsync = promisify(scrypt);
const KEY_BYTES = 32;
const UNIQUE_VIOLATION = '23505';

// Passwords are never stored, only a slow one-way hash with a random salt.
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_BYTES);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

async function isPasswordRight(password, stored) {
  const [salt, hash] = stored.split(':').map((part) => Buffer.from(part, 'hex'));
  return timingSafeEqual(await scryptAsync(password, salt, KEY_BYTES), hash);
}

// Checked when the email is unknown, so that answer takes just as long and
// doesn't reveal which emails have accounts.
const dummyHash = await hashPassword(randomBytes(16).toString('hex'));

export async function register({ name, email, password }) {
  try {
    const { rows } = await pool.query(
      'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email, role',
      [name.trim(), email.toLowerCase(), await hashPassword(password)],
    );
    return rows[0];
  } catch (error) {
    if (error.code === UNIQUE_VIOLATION) throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    throw error;
  }
}

export async function login({ email, password }) {
  const { rows: [user] } = await pool.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
  const isRight = await isPasswordRight(password, user?.password_hash ?? dummyHash);
  if (!user || !isRight) throw new AppError(401, 'WRONG_LOGIN', 'Wrong email or password');
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}
