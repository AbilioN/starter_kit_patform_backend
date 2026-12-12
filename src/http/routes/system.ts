import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../application/context.js';
import { buildJwks } from '../../infrastructure/keys/key-store.js';

export async function systemRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  // Liveness only: it touches nothing, so it never fails because a dependency did.
  app.get('/health', async () => ({ ok: true }));

  const jwks = await buildJwks(ctx.keys);
  app.get('/.well-known/jwks.json', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return jwks;
  });
}
