import { getBooking, holdSeat, listBookings } from '../services/bookings.js';
import { cancelBooking } from '../services/cancellations.js';
import { payForBooking } from '../services/payments.js';
import { joinWaitlist, leaveWaitlist, listWaitlist } from '../services/waitlist.js';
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

  app.post('/bookings/:bookingId/pay', schema('Pay for a held seat (safe to retry)', {
    params: bookingParams,
    body: {
      type: 'object',
      required: ['paymentToken'],
      additionalProperties: false,
      properties: { paymentToken: { type: 'string', enum: ['test_success', 'test_decline'] } },
    },
  }), (request) => payForBooking({ ...request.params, userId: request.user.id, ...request.body }));

  app.post('/bookings/:bookingId/cancel', schema('Cancel and get the refund (safe to retry)', { params: bookingParams }),
    (request) => cancelBooking({ ...request.params, userId: request.user.id }));

  app.post('/waitlist', schema('Wait for a seat on a full bus', {
    body: {
      type: 'object',
      required: ['tripId', 'from', 'to'],
      additionalProperties: false,
      properties: { tripId: id, from: city, to: city },
    },
  }), async (request, reply) => reply.code(201).send(await joinWaitlist({ userId: request.user.id, ...request.body })));

  app.get('/waitlist', schema('My waitlist places'), (request) => listWaitlist(request.user.id));

  app.delete('/waitlist/:entryId', schema('Leave the waitlist', {
    params: { type: 'object', required: ['entryId'], properties: { entryId: id } },
  }), async (request, reply) => {
    await leaveWaitlist({ userId: request.user.id, ...request.params });
    return reply.code(204).send();
  });
}
