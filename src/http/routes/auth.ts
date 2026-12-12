import type { FastifyInstance } from 'fastify';
import * as auth from '../../application/auth.js';
import type { AppContext } from '../../application/context.js';
import { DEFAULT_LOCALE, localeFromAcceptLanguage } from '../../domain/locale.js';
import { authenticate, currentAccount } from '../auth.js';
import { emailBody, loginBody, refreshBody, registerBody, resetBody, verifyBody } from '../schemas.js';
import { parse } from '../validation.js';

export async function authRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // Light per-address limits on the public auth endpoints (ignored when the
  // rate-limit plugin is not registered, as in the tests).
  const perMinute = ctx.config.rateLimitAuthPerMinute;
  const strict = { rateLimit: { max: perMinute, timeWindow: '1 minute' } };
  const relaxed = { rateLimit: { max: perMinute * 3, timeWindow: '1 minute' } };

  app.post('/v1/auth/register', { config: strict }, async (request, reply) => {
    const body = parse(registerBody, request.body);
    const locale = body.locale ?? localeFromAcceptLanguage(request.headers['accept-language']) ?? DEFAULT_LOCALE;
    return reply.status(201).send(await auth.register(ctx, { ...body, locale }));
  });

  app.post('/v1/auth/verify', { config: relaxed }, async (request) => {
    return auth.verifyEmail(ctx, parse(verifyBody, request.body));
  });

  app.post('/v1/auth/resend', { config: strict }, async (request, reply) => {
    await auth.resendVerification(ctx, parse(emailBody, request.body).email);
    return reply.status(204).send();
  });

  app.post('/v1/auth/login', { config: strict }, async (request) => {
    return auth.login(ctx, parse(loginBody, request.body));
  });

  app.post('/v1/auth/refresh', { config: relaxed }, async (request) => {
    return auth.refresh(ctx, parse(refreshBody, request.body).refresh_token);
  });

  app.post('/v1/auth/logout', { preHandler: authenticate(ctx) }, async (request, reply) => {
    await auth.logout(ctx, currentAccount(request).id, parse(refreshBody, request.body).refresh_token);
    return reply.status(204).send();
  });

  app.post('/v1/auth/forgot', { config: strict }, async (request, reply) => {
    await auth.forgotPassword(ctx, parse(emailBody, request.body).email);
    return reply.status(204).send();
  });

  app.post('/v1/auth/reset', { config: strict }, async (request, reply) => {
    await auth.resetPassword(ctx, parse(resetBody, request.body));
    return reply.status(204).send();
  });
}
