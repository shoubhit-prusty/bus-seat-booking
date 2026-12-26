import { createRoute, createTrip, listRoutes } from '../services/admin.js';
import { cancelTrip, tripReport } from '../services/cancellations.js';
import { AppError } from '../errors.js';
import { city, id, needsLogin, tripParams } from './schemas.js';

export default async function adminRoutes(app) {
  app.addHook('onRequest', app.requireLogin);
  app.addHook('onRequest', async (request) => {
    if (request.user.role !== 'admin') throw new AppError(403, 'ADMIN_ONLY', 'Only an admin can do this');
  });
  const schema = (summary, rest) => ({ schema: { tags: ['Admin'], summary, security: needsLogin, ...rest } });
  const distance = { type: 'integer', minimum: 0, maximum: 10_000 };

  app.get('/admin/routes', schema('All routes'), listRoutes);

  app.post('/admin/routes', schema('Add a route', {
    body: {
      type: 'object',
      required: ['name', 'stops'],
      additionalProperties: false,
      properties: {
        name: city,
        stops: {
          type: 'array',
          minItems: 2,
          maxItems: 30,
          items: {
            type: 'object',
            required: ['city', 'kmFromStart', 'minutesFromStart'],
            additionalProperties: false,
            properties: { city, kmFromStart: distance, minutesFromStart: distance },
          },
        },
      },
    },
  }), async (request, reply) => reply.code(201).send(await createRoute(request.body)));

  app.post('/admin/trips', schema('Add a trip', {
    body: {
      type: 'object',
      required: ['routeId', 'busName', 'departsAt', 'seatCount', 'paisePerKm'],
      additionalProperties: false,
      properties: {
        routeId: id,
        busName: city,
        departsAt: { type: 'string', format: 'date-time' },
        seatCount: { type: 'integer', minimum: 1, maximum: 80 },
        paisePerKm: { type: 'integer', minimum: 1, maximum: 10_000 },
      },
    },
  }), async (request, reply) => reply.code(201).send(await createTrip(request.body)));

  app.get('/admin/trips/:tripId', schema('Seats sold on each part of the route, and revenue', { params: tripParams }),
    (request) => tripReport(request.params.tripId));

  app.post('/admin/trips/:tripId/cancel', schema('Cancel a trip and refund everybody', { params: tripParams }),
    (request) => cancelTrip(request.params.tripId));
}
