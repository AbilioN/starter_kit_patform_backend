import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../application/context.js';
import { listLinks, mintPortalToken } from '../../application/links.js';
import { authenticate, currentAccount } from '../auth.js';
import { TENANT_PATTERN } from '../schemas.js';
import { AppError } from '../../domain/errors.js';

export async function businessRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const preHandler = authenticate(ctx);

  app.get('/v1/businesses', { preHandler }, async (request) => listLinks(ctx, currentAccount(request).id));

  app.post<{ Params: { tenant: string } }>(
    '/v1/businesses/:tenant/portal-token',
    { preHandler },
    async (request) => {
      const tenant = request.params.tenant;
      if (!TENANT_PATTERN.test(tenant)) {
        throw new AppError(403, 'not_a_client', 'You are not a client of this business.');
      }
      return mintPortalToken(ctx, currentAccount(request).id, tenant);
    },
  );
}
