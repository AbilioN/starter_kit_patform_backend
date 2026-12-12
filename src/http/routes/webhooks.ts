import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../application/context.js';
import { handleWebhook } from '../../application/webhooks.js';
import { AppError } from '../../domain/errors.js';
import { bearerToken } from '../auth.js';

/**
 * `POST /v1/crm/webhooks` (docs/29 §4.3). JSON is parsed here, after the
 * signature check, from the exact bytes received: `body_sha256` is computed
 * over those bytes, never over a re-serialisation.
 */
export async function webhookRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  app.post('/v1/crm/webhooks', async (request) => {
    const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const token = bearerToken(request);
    if (!token) throw new AppError(401, 'unauthenticated', 'A server token is required.');
    const verified = await ctx.tokens.verifyCrmServerToken(token, raw);

    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new AppError(400, 'invalid_json', 'The body is not valid JSON.');
    }
    return handleWebhook(ctx, verified.tenant, body);
  });
}
