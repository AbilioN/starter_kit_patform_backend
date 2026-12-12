import { eq } from 'drizzle-orm';
import type { Account } from '../domain/account.js';
import { normalizeEmail } from '../domain/account.js';
import type { Executor } from '../infrastructure/db/client.js';
import { accounts, type AccountRow } from '../infrastructure/db/schema.js';

export function toAccount(row: AccountRow): Account {
  return { ...row, locale: row.locale };
}

export async function findAccountById(db: Executor, id: string): Promise<Account | null> {
  const [row] = await db.select().from(accounts).where(eq(accounts.id, id)).limit(1);
  return row ? toAccount(row) : null;
}

export async function findAccountByEmail(db: Executor, email: string): Promise<Account | null> {
  const [row] = await db.select().from(accounts).where(eq(accounts.email, normalizeEmail(email))).limit(1);
  return row ? toAccount(row) : null;
}
