import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppContext } from './application/context.js';
import { AppError } from './domain/errors.js';
import { registerErrorHandling } from './http/errors.js';
import { authRoutes } from './http/routes/auth.js';
import { businessRoutes } from './http/routes/businesses.js';
import { directoryRoutes } from './http/routes/directory.js';
import { invitationRoutes } from './http/routes/invitations.js';
import { meRoutes } from './http/routes/me.js';
import { systemRoutes } from './http/routes/system.js';
import { webhookRoutes } from './http/routes/webhooks.js';

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: ctx.logger,
    trustProxy: ctx.config.trustProxy,
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
    bodyLimit: 1024 * 1024,
  });

  app.decorateRequest('account', null);

  await app.register(cors, {
    origin: ctx.config.corsOrigins.includes('*') ? '*' : ctx.config.corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept', 'Accept-Language', 'Idempotency-Key', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'Retry-After'],
    maxAge: 600,
  });

  if (ctx.config.rateLimitEnabled) {
    await app.register(rateLimit, {
      global: false,
      errorResponseBuilder: (_request, context) =>
        new AppError(429, 'too_many_requests', `Too many attempts. Try again in ${context.after}.`),
    });
  }

  registerErrorHandling(app);

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // Each group in its own scope; the webhook scope replaces the JSON parser.
  await app.register(async (scope) => systemRoutes(scope, ctx));
  await app.register(async (scope) => authRoutes(scope, ctx));
  await app.register(async (scope) => meRoutes(scope, ctx));
  await app.register(async (scope) => directoryRoutes(scope, ctx));
  await app.register(async (scope) => businessRoutes(scope, ctx));
  await app.register(async (scope) => invitationRoutes(scope, ctx));
  await app.register(async (scope) => webhookRoutes(scope, ctx));

  return app;
}
