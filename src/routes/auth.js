import { login, register } from '../services/users.js';

const email = { type: 'string', format: 'email', maxLength: 200 };
const password = { type: 'string', minLength: 8, maxLength: 100 };

export default async function authRoutes(app, { loginsPerMinute }) {
  // Slows down password guessing.
  const config = { rateLimit: { max: loginsPerMinute, timeWindow: '1 minute' } };
  const withToken = (user) => ({ user, token: app.jwt.sign({ id: user.id, role: user.role }) });

  app.post('/auth/register', {
    config,
    schema: {
      tags: ['Login'],
      summary: 'Create an account',
      body: {
        type: 'object',
        required: ['name', 'email', 'password'],
        additionalProperties: false,
        properties: { name: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' }, email, password },
      },
    },
  }, async (request, reply) => reply.code(201).send(withToken(await register(request.body))));

  app.post('/auth/login', {
    config,
    schema: {
      tags: ['Login'],
      summary: 'Log in and get a token',
      body: { type: 'object', required: ['email', 'password'], additionalProperties: false, properties: { email, password: { type: 'string', maxLength: 100 } } },
    },
  }, async (request) => withToken(await login(request.body)));
}
