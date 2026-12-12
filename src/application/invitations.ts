import { randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { Account } from '../domain/account.js';
import { AppError, notFound } from '../domain/errors.js';
import type { Locale } from '../domain/locale.js';
import type { Executor } from '../infrastructure/db/client.js';
import { invitations, type InvitationRow } from '../infrastructure/db/schema.js';
import { invitationMail } from '../infrastructure/mail/messages.js';
import { sha256Hex } from '../infrastructure/tokens.js';
import type { AppContext } from './context.js';
import { findBusiness } from './directory.js';
import { findLink, linkViewFor, upsertLinkAfterContact, upsertLinkAsClient, type LinkView } from './links.js';

/** Invitations (docs/29 §4.2 and §5.4): the CRM asks, the platform e-mails and completes. */

export const INVITATION_TTL_MS = 14 * 24 * 60 * 60_000;

async function findByToken(db: Executor, token: string): Promise<InvitationRow> {
  const [row] = await db.select().from(invitations).where(eq(invitations.tokenHash, sha256Hex(token))).limit(1);
  if (!row) throw notFound('invitation_not_found', 'This invitation does not exist.');
  return row;
}

/**
 * Creates the invitation for an `invitation.requested` event and e-mails it.
 * Runs inside the webhook's transaction: if the e-mail cannot be sent, the
 * whole event is rolled back and the CRM retries it.
 */
export async function createInvitation(
  ctx: AppContext,
  tx: Executor,
  input: {
    tenant: string;
    invitationId: string;
    contactRef: string;
    email: string;
    name: string;
    locale: Locale;
    proposalTitle?: string | null;
  },
): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const [row] = await tx
    .insert(invitations)
    .values({
      id: input.invitationId,
      tokenHash: sha256Hex(token),
      tenant: input.tenant,
      contactRef: input.contactRef,
      email: input.email.trim().toLowerCase(),
      name: input.name,
      locale: input.locale,
      expiresAt,
    })
    .onConflictDoNothing({ target: invitations.id })
    .returning({ id: invitations.id });
  if (!row) return; // The same invitation delivered under another event id.

  const business = await findBusiness(tx, input.tenant);
  await ctx.mailer.send(
    invitationMail({
      to: input.email,
      name: input.name,
      business: business?.name ?? input.tenant,
      url: `${ctx.config.portalWebUrl}/invite/${token}`,
      token,
      expiresAt,
      locale: input.locale,
      proposalTitle: input.proposalTitle ?? null,
    }),
  );
}

export async function showInvitation(
  ctx: AppContext,
  token: string,
): Promise<{
  business: { name: string; logo_url: string | null; primary_color: string | null };
  email: string;
  name: string;
  expired: boolean;
  accepted: boolean;
}> {
  const invitation = await findByToken(ctx.db, token);
  const business = await findBusiness(ctx.db, invitation.tenant);
  return {
    business: {
      name: business?.name ?? invitation.tenant,
      logo_url: business?.logoUrl ?? null,
      primary_color: business?.primaryColor ?? null,
    },
    email: invitation.email,
    name: invitation.name,
    expired: invitation.expiresAt <= new Date(),
    accepted: invitation.acceptedAt !== null,
  };
}

const invitationUsed = () => new AppError(409, 'invitation_used', 'This invitation has already been accepted.');

export async function acceptInvitation(ctx: AppContext, account: Account, token: string): Promise<LinkView> {
  const invitation = await findByToken(ctx.db, token);

  if (invitation.acceptedAt) {
    if (invitation.acceptedAccountId !== account.id) throw invitationUsed();
    // Accepting twice (a double click, a retried request) answers the same.
    const existing = await findLink(ctx.db, account.id, invitation.tenant);
    if (existing) return linkViewFor(ctx, existing);
  } else if (invitation.expiresAt <= new Date()) {
    throw new AppError(410, 'invitation_expired', 'This invitation has expired. Ask the business for a new one.');
  }

  const result = await ctx.crm.linkContact(
    invitation.tenant,
    invitation.contactRef,
    { platform_account_id: account.id, invitation_id: invitation.id },
    `link.${invitation.id}.${account.id}`,
  );

  const link = await ctx.db.transaction(async (tx) => {
    if (!invitation.acceptedAt) {
      const [claimed] = await tx
        .update(invitations)
        .set({ acceptedAt: new Date(), acceptedAccountId: account.id })
        .where(and(eq(invitations.id, invitation.id), isNull(invitations.acceptedAt)))
        .returning({ id: invitations.id });
      if (!claimed) {
        const [current] = await tx.select().from(invitations).where(eq(invitations.id, invitation.id)).limit(1);
        if (current?.acceptedAccountId !== account.id) throw invitationUsed();
      }
    }
    return result.is_client
      ? upsertLinkAsClient(tx, account.id, invitation.tenant, result.contact_ref)
      : upsertLinkAfterContact(tx, account.id, invitation.tenant, result.contact_ref);
  });

  return linkViewFor(ctx, link);
}
