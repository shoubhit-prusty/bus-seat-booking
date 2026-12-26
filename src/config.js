import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const env = process.env;
const isProduction = env.NODE_ENV === 'production';

if (isProduction && !env.JWT_SECRET) throw new Error('JWT_SECRET is required in production');

function positiveInt(name, fallback) {
  const value = Number(env[name] || fallback);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive whole number`);
  return value;
}

export const config = {
  isProduction,
  port: positiveInt('PORT', 4100),
  databaseUrl: env.DATABASE_URL || 'postgres://bus:bus@localhost:5435/bus_booking',
  poolMax: positiveInt('PG_POOL_MAX', 20),
  jwtSecret: env.JWT_SECRET || 'local-development-secret-only',

  holdMinutes: positiveInt('HOLD_MINUTES', 5),
  waitlistOfferMinutes: positiveInt('WAITLIST_OFFER_MINUTES', 15),
  maxHoldsPerTrip: 4, // stops one person from blocking a whole bus
  bookingClosesMinutes: 30, // before the bus reaches the passenger's stop
  timeZone: 'Asia/Kolkata',

  pingflowUrl: env.PINGFLOW_URL?.replace(/\/$/, ''),
  pingflowApiKey: env.PINGFLOW_API_KEY,
};
