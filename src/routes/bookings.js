import { getBooking, holdSeat, listBookings } from '../services/bookings.js';
import { bookingParams, city, id, needsLogin } from './schemas.js';

export default async function bookingRoutes(app) {
  app.addHook('onRequest', app.requireLogin);
  const schema = (summary, rest) => ({ schema: { tags: ['Bookings'], summary, security: needsLogin, ...rest } });

  app.post('/bookings', schema('Hold a seat for a few minutes', {
    body: {
      type: 'object',
      required: ['tripId', 'from', 'to', 'seatNo'],
      additionalProperties: false,
      properties: { tripId: id, from: city, to: city, seatNo: id },
    },
  }), async (request, reply) => reply.code(201).send(await holdSeat({ userId: request.user.id, ...request.body })));

  app.get('/bookings', schema('My bookings'), (request) => listBookings(request.user.id));

  app.get('/bookings/:bookingId', schema('One of my bookings', { params: bookingParams }),
    (request) => getBooking(request.params.bookingId, request.user.id));
}
