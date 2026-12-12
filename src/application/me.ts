import { eq } from 'drizzle-orm';
import { toAccountView, type Account, type AccountView } from '../domain/account.js';
import type { Locale } from '../domain/locale.js';
import { accounts } from '../infrastructure/db/schema.js';
import { toAccount } from './accounts.js';
import type { AppContext } from './context.js';

export function showMe(account: Account): AccountView {
  return toAccountView(account);
}

export async function updateMe(
  ctx: AppContext,
  account: Account,
  input: { name?: string | undefined; locale?: Locale | undefined },
): Promise<AccountView> {
  const changes: Partial<typeof accounts.$inferInsert> = {};
  if (input.name !== undefined) changes.name = input.name;
  if (input.locale !== undefined) changes.locale = input.locale;
  if (Object.keys(changes).length === 0) return toAccountView(account);
  const [row] = await ctx.db
    .update(accounts)
    .set({ ...changes, updatedAt: new Date() })
    .where(eq(accounts.id, account.id))
    .returning();
  return toAccountView(row ? toAccount(row) : account);
}
