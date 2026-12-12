import { randomBytes } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { toAccountView, type Account, type AccountView } from '../domain/account.js';
import { AppError } from '../domain/errors.js';
import type { Executor } from '../infrastructure/db/client.js';
import { refreshTokens } from '../infrastructure/db/schema.js';
import { ACCESS_TOKEN_TTL_SECONDS, sha256Hex } from '../infrastructure/tokens.js';
import { findAccountById } from './accounts.js';
import type { AppContext } from './context.js';

/**
 * Session = a 15-minute access token plus an opaque refresh token
 * (48 random bytes, stored as its SHA-256), valid 30 days and rotated on
 * every use. Presenting a rotated token again revokes the chain that grew
 * from it: either the person or a thief holds a newer one, and the platform
 * cannot tell which (docs/29 §4.1).
 */

export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;

export interface Session {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  account: AccountView;
}

async function createRefreshToken(db: Executor, accountId: string): Promise<{ id: string; token: string }> {
  const token = randomBytes(48).toString('base64url');
  const [row] = await db
    .insert(refreshTokens)
    .values({ accountId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS) })
    .returning({ id: refreshTokens.id });
  if (!row) throw new Error('Refresh token insert returned nothing.');
  return { id: row.id, token };
}

async function createSession(
  ctx: AppContext,
  account: Account,
  db: Executor,
): Promise<{ session: Session; refreshTokenId: string }> {
  const refresh = await createRefreshToken(db, account.id);
  const session = {
    access_token: await ctx.tokens.signAccessToken(account.id),
    refresh_token: refresh.token,
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    account: toAccountView(account),
  };
  return { session, refreshTokenId: refresh.id };
}

export async function issueSession(ctx: AppContext, account: Account, db: Executor = ctx.db): Promise<Session> {
  return (await createSession(ctx, account, db)).session;
}

/** Revokes every token that descends from `tokenId` (the ones that replaced it). */
async function revokeDescendants(db: Executor, tokenId: string): Promise<void> {
  await db.execute(sql`
    WITH RECURSIVE chain(id) AS (
      SELECT replaced_by FROM refresh_tokens WHERE id = ${tokenId} AND replaced_by IS NOT NULL
      UNION
      SELECT r.replaced_by FROM refresh_tokens r JOIN chain c ON r.id = c.id WHERE r.replaced_by IS NOT NULL
    )
    UPDATE refresh_tokens SET revoked_at = now()
    WHERE id IN (SELECT id FROM chain) AND revoked_at IS NULL
  `);
}

const invalidRefresh = () => new AppError(401, 'invalid_refresh_token', 'The refresh token is not valid.');

export async function rotateSession(ctx: AppContext, presented: string): Promise<Session> {
  const outcome = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, sha256Hex(presented)))
      .limit(1)
      .for('update');
    if (!row) return { kind: 'invalid' as const };
    if (row.replacedBy !== null) {
      await revokeDescendants(tx, row.id);
      return { kind: 'reused' as const, accountId: row.accountId };
    }
    if (row.revokedAt !== null || row.expiresAt <= new Date()) return { kind: 'invalid' as const };

    const account = await findAccountById(tx, row.accountId);
    if (!account) return { kind: 'invalid' as const };
    const { session, refreshTokenId } = await createSession(ctx, account, tx);
    await tx
      .update(refreshTokens)
      .set({ revokedAt: new Date(), replacedBy: refreshTokenId })
      .where(eq(refreshTokens.id, row.id));
    return { kind: 'ok' as const, session };
  });

  if (outcome.kind === 'reused') {
    ctx.logger.warn({ accountId: outcome.accountId }, 'Rotated refresh token reused; chain revoked');
    throw new AppError(401, 'refresh_token_reused', 'This session was ended for safety. Sign in again.');
  }
  if (outcome.kind === 'invalid') throw invalidRefresh();
  return outcome.session;
}

export async function revokeRefreshToken(ctx: AppContext, accountId: string, presented: string): Promise<void> {
  await ctx.db
    .update(refreshTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(refreshTokens.tokenHash, sha256Hex(presented)),
        eq(refreshTokens.accountId, accountId),
        isNull(refreshTokens.revokedAt),
      ),
    );
}

export async function revokeAllRefreshTokens(db: Executor, accountId: string): Promise<void> {
  await db
    .update(refreshTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(refreshTokens.accountId, accountId), isNull(refreshTokens.revokedAt)));
}
