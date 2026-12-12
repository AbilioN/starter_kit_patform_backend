import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../application/context.js';
import { showMe, updateMe } from '../../application/me.js';
import { authenticate, currentAccount } from '../auth.js';
import { updateMeBody } from '../schemas.js';
import { parse } from '../validation.js';

export async function meRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const preHandler = authenticate(ctx);

  app.get('/v1/me', { preHandler }, async (request) => showMe(currentAccount(request)));

  app.patch('/v1/me', { preHandler }, async (request) => {
    return updateMe(ctx, currentAccount(request), parse(updateMeBody, request.body));
  });
}
