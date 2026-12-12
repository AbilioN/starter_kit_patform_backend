import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppContext } from '../../application/context.js';
import { listDirectory, showDirectoryEntry } from '../../application/directory.js';
import { sendInquiry } from '../../application/inquiries.js';
import { notFound, validationFailed } from '../../domain/errors.js';
import { authenticate, currentAccount } from '../auth.js';
import { directoryQuery, IDEMPOTENCY_KEY_PATTERN, inquiryBody, TENANT_PATTERN } from '../schemas.js';
import { parse } from '../validation.js';

type TenantParams = { Params: { tenant: string } };

export function tenantParam(request: FastifyRequest<TenantParams>): string {
  const tenant = request.params.tenant;
  if (!TENANT_PATTERN.test(tenant)) throw notFound('business_not_found', 'This business is not in the directory.');
  return tenant;
}

export async function directoryRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get('/v1/directory', async (request) => listDirectory(ctx, parse(directoryQuery, request.query)));

  app.get<TenantParams>('/v1/directory/:tenant', async (request) => showDirectoryEntry(ctx, tenantParam(request)));

  app.post<TenantParams>(
    '/v1/directory/:tenant/inquiries',
    { preHandler: authenticate(ctx) },
    async (request, reply) => {
      const tenant = tenantParam(request);
      const header = request.headers['idempotency-key'];
      const key = Array.isArray(header) ? header[0] : header;
      if (key !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(key)) {
        throw validationFailed({ 'Idempotency-Key': ['Use 1 to 128 letters, digits, dots, colons, dashes or underscores.'] });
      }
      const link = await sendInquiry(ctx, currentAccount(request), tenant, parse(inquiryBody, request.body), key);
      return reply.status(201).send({ link });
    },
  );
}
