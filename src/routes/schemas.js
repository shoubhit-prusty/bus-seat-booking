export const MAX_ID = 2_147_483_647; // biggest PostgreSQL INTEGER
export const id = { type: 'integer', minimum: 1, maximum: MAX_ID };
export const city = { type: 'string', minLength: 1, maxLength: 60 };
export const tripParams = { type: 'object', required: ['tripId'], properties: { tripId: id } };
export const bookingParams = { type: 'object', required: ['bookingId'], properties: { bookingId: { type: 'string', format: 'uuid' } } };
export const needsLogin = [{ token: [] }];
