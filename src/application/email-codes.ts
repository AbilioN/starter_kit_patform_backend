import { randomInt, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { Database, Executor } from '../infrastructure/db/client.js';
import { emailCodes } from '../infrastructure/db/schema.js';
import { sha256Hex } from '../infrastructure/tokens.js';

/** Six-digit codes sent by e-mail (docs/29 §4.1): 15 minutes, 5 attempts. */

export type CodePurpose = 'verify' | 'reset';
export const CODE_TTL_MS = 15 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;

function hashCode(accountId: string, purpose: CodePurpose, code: string): string {
  return sha256Hex(`${accountId}:${purpose}:${code}`);
}

/** Issues a new code, replacing any unused one for the same purpose. */
export async function issueCode(db: Executor, accountId: string, purpose: CodePurpose): Promise<string> {
  const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
  await db
    .delete(emailCodes)
    .where(and(eq(emailCodes.accountId, accountId), eq(emailCodes.purpose, purpose), isNull(emailCodes.usedAt)));
  await db.insert(emailCodes).values({
    accountId,
    purpose,
    codeHash: hashCode(accountId, purpose, code),
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

/** When the latest unused code for this purpose was issued, if any. */
export async function lastCodeIssuedAt(db: Executor, accountId: string, purpose: CodePurpose): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: emailCodes.createdAt })
    .from(emailCodes)
    .where(and(eq(emailCodes.accountId, accountId), eq(emailCodes.purpose, purpose), isNull(emailCodes.usedAt)))
    .orderBy(desc(emailCodes.createdAt))
    .limit(1);
  return row?.createdAt ?? null;
}

/**
 * Checks a code in its own transaction. On a match the code is spent and
 * `onMatch` runs in the same transaction; on a mismatch the attempt is
 * counted and committed (so throwing afterwards does not undo it), and the
 * fifth failure burns the code.
 */
export async function consumeCode<T>(
  db: Database,
  accountId: string,
  purpose: CodePurpose,
  code: string,
  onMatch: (tx: Executor) => Promise<T>,
): Promise<{ matched: true; value: T } | { matched: false }> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .select()
      .from(emailCodes)
      .where(
        and(
          eq(emailCodes.accountId, accountId),
          eq(emailCodes.purpose, purpose),
          isNull(emailCodes.usedAt),
          gt(emailCodes.expiresAt, now),
        ),
      )
      .orderBy(desc(emailCodes.createdAt))
      .limit(1)
      .for('update');
    if (!row) return { matched: false as const };

    const expected = Buffer.from(row.codeHash, 'hex');
    const given = Buffer.from(hashCode(accountId, purpose, code), 'hex');
    if (expected.length === given.length && timingSafeEqual(expected, given)) {
      await tx.update(emailCodes).set({ usedAt: now }).where(eq(emailCodes.id, row.id));
      return { matched: true as const, value: await onMatch(tx) };
    }

    const attempts = row.attempts + 1;
    await tx
      .update(emailCodes)
      .set({ attempts, usedAt: attempts >= MAX_CODE_ATTEMPTS ? now : null })
      .where(eq(emailCodes.id, row.id));
    return { matched: false as const };
  });
}
