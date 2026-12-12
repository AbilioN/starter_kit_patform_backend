import type { FastifyReply, FastifyRequest } from 'fastify';
import { findAccountById } from '../application/accounts.js';
import type { AppContext } from '../application/context.js';
import type { Account } from '../domain/account.js';
import { AppError, unauthenticated } from '../domain/errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    account: Account | null;
  }
}

export function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

/** preHandler: a valid session access token for an account that still exists. */
export function authenticate(ctx: AppContext) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const token = bearerToken(request);
    if (!token) throw unauthenticated();
    const accountId = await ctx.tokens.verifyAccessToken(token);
    const account = await findAccountById(ctx.db, accountId);
    if (!account) throw new AppError(401, 'invalid_token', 'The access token is not valid.');
    request.account = account;
  };
}

/** The authenticated account; only call behind `authenticate`. */
export function currentAccount(request: FastifyRequest): Account {
  if (!request.account) throw unauthenticated();
  return request.account;
}
