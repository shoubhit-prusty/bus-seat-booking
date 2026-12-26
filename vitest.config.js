import { defineConfig } from 'vitest/config';

// Tests use their own database, never the one with your data.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://bus:bus@localhost:5435/bus_booking_test';
process.env.PG_POOL_MAX = '12';
process.env.PINGFLOW_URL = '';

export default defineConfig({
  test: { globalSetup: './test/globalSetup.js', testTimeout: 20_000 },
});
