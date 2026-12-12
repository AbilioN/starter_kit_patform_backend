import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../../application/context.js';
import { acceptInvitation, showInvitation } from '../../application/invitations.js';
import { notFound } from '../../domain/errors.js';
import { authenticate, currentAccount } from '../auth.js';

type TokenParams = { Params: { token: string } };

function invitationToken(token: string): string {
  // Tokens are 43 base64url characters; tolerate whitespace from a paste.
  const trimmed = token.trim();
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(trimmed)) {
    throw notFound('invitation_not_found', 'This invitation does not exist.');
  }
  return trimmed;
}

export async function invitationRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  app.get<TokenParams>('/v1/invitations/:token', async (request) => {
    return showInvitation(ctx, invitationToken(request.params.token));
  });

  app.post<TokenParams>('/v1/invitations/:token/accept', { preHandler: authenticate(ctx) }, async (request) => {
    const link = await acceptInvitation(ctx, currentAccount(request), invitationToken(request.params.token));
    return { link };
  });
}
