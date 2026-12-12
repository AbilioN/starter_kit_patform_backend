import { eq } from 'drizzle-orm';
import { newAccountId, normalizeEmail, toAccountView, type AccountView } from '../domain/account.js';
import { AppError } from '../domain/errors.js';
import type { Locale } from '../domain/locale.js';
import { accounts } from '../infrastructure/db/schema.js';
import { resetCodeMail, verificationCodeMail } from '../infrastructure/mail/messages.js';
import { findAccountByEmail, toAccount } from './accounts.js';
import { sendInBackground, type AppContext } from './context.js';
import { consumeCode, issueCode, lastCodeIssuedAt } from './email-codes.js';
import { issueSession, revokeAllRefreshTokens, revokeRefreshToken, rotateSession, type Session } from './sessions.js';

/** docs/29 §4.2, `/v1/auth/*`. */

const RESEND_COOLDOWN_MS = 60_000;

const invalidCode = () => new AppError(422, 'invalid_code', 'The code is not valid or has expired.');

export async function register(
  ctx: AppContext,
  input: { name: string; email: string; password: string; locale: Locale },
): Promise<{ account: AccountView }> {
  const email = normalizeEmail(input.email);
  if (await findAccountByEmail(ctx.db, email)) {
    throw new AppError(422, 'email_taken', 'An account with this e-mail already exists.', {
      errors: { email: ['An account with this e-mail already exists.'] },
    });
  }
  const passwordHash = await ctx.passwords.hash(input.password);

  const created = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(accounts)
      .values({ id: newAccountId(), email, name: input.name, passwordHash, locale: input.locale })
      .onConflictDoNothing({ target: accounts.email })
      .returning();
    if (!row) return null;
    const code = await issueCode(tx, row.id, 'verify');
    return { account: toAccount(row), code };
  });
  if (!created) {
    // Lost a race with a concurrent registration of the same address.
    throw new AppError(422, 'email_taken', 'An account with this e-mail already exists.', {
      errors: { email: ['An account with this e-mail already exists.'] },
    });
  }

  const { account, code } = created;
  sendInBackground(
    ctx,
    verificationCodeMail({ to: account.email, name: account.name, code, locale: account.locale }),
    'verification code',
  );
  return { account: toAccountView(account) };
}

export async function verifyEmail(ctx: AppContext, input: { email: string; code: string }): Promise<Session> {
  const account = await findAccountByEmail(ctx.db, input.email);
  if (!account) throw invalidCode();
  const result = await consumeCode(ctx.db, account.id, 'verify', input.code, async (tx) => {
    const [row] = await tx
      .update(accounts)
      .set({ emailVerifiedAt: account.emailVerifiedAt ?? new Date(), updatedAt: new Date() })
      .where(eq(accounts.id, account.id))
      .returning();
    return row ? toAccount(row) : account;
  });
  if (!result.matched) throw invalidCode();
  return issueSession(ctx, result.value);
}

/** Always succeeds, whether or not the address has an account. */
export async function resendVerification(ctx: AppContext, email: string): Promise<void> {
  const account = await findAccountByEmail(ctx.db, email);
  if (!account || account.emailVerifiedAt) return;
  const last = await lastCodeIssuedAt(ctx.db, account.id, 'verify');
  if (last && Date.now() - last.getTime() < RESEND_COOLDOWN_MS) return;
  const code = await issueCode(ctx.db, account.id, 'verify');
  sendInBackground(
    ctx,
    verificationCodeMail({ to: account.email, name: account.name, code, locale: account.locale }),
    'verification code',
  );
}

export async function login(ctx: AppContext, input: { email: string; password: string }): Promise<Session> {
  const account = await findAccountByEmail(ctx.db, input.email);
  if (!account) {
    await ctx.passwords.burn(input.password);
    throw new AppError(401, 'invalid_credentials', 'These credentials do not match our records.');
  }
  if (!(await ctx.passwords.verify(account.passwordHash, input.password))) {
    throw new AppError(401, 'invalid_credentials', 'These credentials do not match our records.');
  }
  return issueSession(ctx, account);
}

export function refresh(ctx: AppContext, refreshToken: string): Promise<Session> {
  return rotateSession(ctx, refreshToken);
}

export function logout(ctx: AppContext, accountId: string, refreshToken: string): Promise<void> {
  return revokeRefreshToken(ctx, accountId, refreshToken);
}

/** Always succeeds, whether or not the address has an account. */
export async function forgotPassword(ctx: AppContext, email: string): Promise<void> {
  const account = await findAccountByEmail(ctx.db, email);
  if (!account) return;
  const last = await lastCodeIssuedAt(ctx.db, account.id, 'reset');
  if (last && Date.now() - last.getTime() < RESEND_COOLDOWN_MS) return;
  const code = await issueCode(ctx.db, account.id, 'reset');
  sendInBackground(ctx, resetCodeMail({ to: account.email, name: account.name, code, locale: account.locale }), 'reset code');
}

/**
 * Sets a new password and ends every session. The code reached the
 * mailbox, so an unverified address counts as verified from here on.
 */
export async function resetPassword(
  ctx: AppContext,
  input: { email: string; code: string; password: string },
): Promise<void> {
  const account = await findAccountByEmail(ctx.db, input.email);
  if (!account) throw invalidCode();
  const passwordHash = await ctx.passwords.hash(input.password);
  const result = await consumeCode(ctx.db, account.id, 'reset', input.code, async (tx) => {
    await tx
      .update(accounts)
      .set({ passwordHash, emailVerifiedAt: account.emailVerifiedAt ?? new Date(), updatedAt: new Date() })
      .where(eq(accounts.id, account.id));
    await revokeAllRefreshTokens(tx, account.id);
  });
  if (!result.matched) throw invalidCode();
}
