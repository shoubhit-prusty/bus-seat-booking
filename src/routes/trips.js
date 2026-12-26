import { listCities, searchTrips, seatMap } from '../services/trips.js';
import { city, tripParams } from './schemas.js';

export default async function tripRoutes(app, { live }) {
  app.get('/cities', { schema: { tags: ['Trips'], summary: 'All cities' } }, listCities);

  app.get('/trips', {
    schema: {
      tags: ['Trips'],
      summary: 'Search buses between two cities on a day',
      querystring: {
        type: 'object',
        required: ['from', 'to', 'date'],
        properties: { from: city, to: city, date: { type: 'string', format: 'date' } },
      },
    },
  }, (request) => searchTrips(request.query));

  app.get('/trips/:tripId/seats', {
    schema: {
      tags: ['Trips'],
      summary: 'Which seats are free for this part of the route',
      params: tripParams,
      querystring: { type: 'object', required: ['from', 'to'], properties: { from: city, to: city } },
    },
  }, (request) => seatMap({ tripId: request.params.tripId, ...request.query }));

  app.get('/trips/:tripId/live', {
    schema: { tags: ['Trips'], summary: 'Stream that says when seats change (Server-Sent Events)', params: tripParams },
  }, (request, reply) => {
    reply.hijack(); // we keep this response open and write to it ourselves
    live.watch(request.params.tripId, reply.raw);
  });
}
