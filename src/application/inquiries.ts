import { randomUUID } from 'node:crypto';
import type { Account } from '../domain/account.js';
import { AppError } from '../domain/errors.js';
import type { AppContext } from './context.js';
import { findListedBusiness } from './directory.js';
import { toLinkView, upsertLinkAfterContact, type LinkView } from './links.js';

/**
 * `POST /v1/directory/{tenant}/inquiries` (docs/29 §4.2): the person writes
 * to a business. The CRM turns it into a contact and a deal; the platform
 * keeps only the link.
 */
export async function sendInquiry(
  ctx: AppContext,
  account: Account,
  tenant: string,
  input: { message: string; phone?: string | undefined },
  clientIdempotencyKey: string | undefined,
): Promise<LinkView> {
  if (!account.emailVerifiedAt) {
    throw new AppError(403, 'email_not_verified', 'Verify your e-mail address before writing to a business.');
  }
  const business = await findListedBusiness(ctx.db, tenant);

  // The CRM keeps idempotency answers per key and tenant; namespacing the
  // client's key by account means two people can never share an answer.
  const idempotencyKey = `${account.id}.${clientIdempotencyKey ?? randomUUID()}`;
  const result = await ctx.crm.createInquiry(
    tenant,
    account.id,
    { name: account.name, email: account.email, phone: input.phone, message: input.message, locale: account.locale },
    idempotencyKey,
  );

  const link = await upsertLinkAfterContact(ctx.db, account.id, tenant, result.contact_ref);
  return toLinkView(ctx, link, business);
}
