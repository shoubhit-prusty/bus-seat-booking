import { fileURLToPath } from 'node:url';
import fastifyJwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify from 'fastify';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { AppError } from './errors.js';
import { createLive } from './live.js';
import adminRoutes from './routes/admin.js';
import authRoutes from './routes/auth.js';
import bookingRoutes from './routes/bookings.js';
import tripRoutes from './routes/trips.js';

export async function buildApp({ logger = false, loginsPerMinute = 10 } = {}) {
  const app = Fastify({ logger });

  // Every error has the same shape: { code, message }. Unexpected ones are
  // logged in full, but the caller only sees a general message.
  app.setErrorHandler((error, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error(error);
      return reply.code(500).send({ code: 'SERVER_ERROR', message: 'Something went wrong. Please try again' });
    }
    const code = error.validation ? 'INVALID_REQUEST' : error.code;
    return reply.code(status).send({ code, message: error.message });
  });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'No such page' }));

  await app.register(fastifyJwt, { secret: config.jwtSecret, sign: { expiresIn: '12h' } });
  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: {
      info: { title: 'Bus Seat Booking API', version: '1.0.0' },
      components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  await app.register(fastifyStatic, { root: fileURLToPath(new URL('../public', import.meta.url)) });

  app.decorate('requireLogin', async (request) => {
    try {
      await request.jwtVerify();
    } catch {
      throw new AppError(401, 'LOGIN_REQUIRED', 'Please log in');
    }
  });

  // Open live connections would keep the server from closing, so end them first.
  const live = createLive();
  app.addHook('onReady', () => live.start());
  app.addHook('preClose', () => live.stop());

  app.get('/health', { schema: { hide: true } }, async () => {
    await pool.query('SELECT 1');
    return { status: 'ok' };
  });

  await app.register(async (api) => {
    await api.register(authRoutes, { loginsPerMinute });
    await api.register(tripRoutes, { live });
    await api.register(bookingRoutes);
    await api.register(adminRoutes);
  }, { prefix: '/api' });

  return app;
}
