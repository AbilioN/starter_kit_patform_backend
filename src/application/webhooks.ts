import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AppError, validationFailed } from '../domain/errors.js';
import { DEFAULT_LOCALE, normalizeLocale } from '../domain/locale.js';
import type { Executor } from '../infrastructure/db/client.js';
import { businesses, links, webhookEvents } from '../infrastructure/db/schema.js';
import { findAccountById } from './accounts.js';
import type { AppContext } from './context.js';
import { createInvitation } from './invitations.js';
import { upsertLinkAsClient } from './links.js';

/**
 * `POST /v1/crm/webhooks` (docs/29 §4.3). The route has already verified
 * the CRM's server token and `body_sha256`; this checks the envelope,
 * deduplicates by event id and applies the event — the dedupe row and the
 * effect in one transaction, so a failed effect is retried, not forgotten.
 *
 * 200 = handled (or already handled); 4xx = refused, and the CRM stops
 * retrying; 5xx = try again later.
 */

const nullableText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((value) => (value === undefined || value === null || value.trim() === '' ? null : value.trim()));

const envelopeSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.string().min(1).max(100),
  tenant: z.string().min(1).max(100),
  occurred_at: z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Must be an ISO 8601 date-time.'),
  data: z.record(z.string(), z.unknown()),
});

const profileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: nullableText(100),
  description: nullableText(5000),
  city: nullableText(200),
  logo_url: nullableText(2048),
  primary_color: nullableText(32),
  listed: z.boolean(),
  crm_base_url: nullableText(2048),
});

const invitationSchema = z.object({
  contact_ref: z.string().min(1).max(100),
  email: z.email().max(254),
  name: z.string().trim().min(1).max(200),
  locale: z.string().max(20).nullish(),
  invitation_id: z.guid(),
  // docs/32 §4.1: an invitation sent because a proposal is waiting.
  reason: z.enum(['proposal']).nullish(),
  proposal_title: z.string().trim().min(1).max(160).nullish(),
});

const relationshipSchema = z.object({
  platform_account_id: z.string().min(1).max(100),
  contact_ref: z.string().min(1).max(100),
});

export type WebhookOutcome = { ok: true; duplicate: boolean };

function parse<T extends z.ZodType>(schema: T, value: unknown, prefix = ''): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of result.error.issues) {
      const key = prefix + (issue.path.length ? issue.path.join('.') : '_');
      (errors[key] ??= []).push(issue.message);
    }
    throw validationFailed(errors, 'The event is not valid.');
  }
  return result.data;
}

export async function handleWebhook(ctx: AppContext, tokenTenant: string, body: unknown): Promise<WebhookOutcome> {
  const event = parse(envelopeSchema, body);
  if (event.tenant !== tokenTenant) {
    throw new AppError(401, 'wrong_tenant', 'The event is for another tenant than the token.');
  }
  const apply = prepare(ctx, event.type, event.tenant, new Date(event.occurred_at), event.data);

  return ctx.db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(webhookEvents)
      .values({ id: event.id, type: event.type, tenant: event.tenant })
      .onConflictDoNothing({ target: webhookEvents.id })
      .returning({ id: webhookEvents.id });
    if (!inserted) {
      ctx.logger.info({ eventId: event.id, type: event.type }, 'Duplicate CRM event ignored');
      return { ok: true as const, duplicate: true };
    }
    await apply(tx);
    ctx.logger.info({ eventId: event.id, type: event.type, tenant: event.tenant }, 'CRM event handled');
    return { ok: true as const, duplicate: false };
  });
}

/** Validates the event's data up front (a 422 before anything is written) and returns its effect. */
function prepare(
  ctx: AppContext,
  type: string,
  tenant: string,
  occurredAt: Date,
  data: unknown,
): (tx: Executor) => Promise<void> {
  switch (type) {
    case 'profile.published': {
      const profile = parse(profileSchema, data, 'data.');
      return async (tx) => {
        const values = {
          tenant,
          name: profile.name,
          kind: profile.kind,
          description: profile.description,
          city: profile.city,
          logoUrl: profile.logo_url,
          primaryColor: profile.primary_color,
          listed: profile.listed,
          crmBaseUrl: profile.crm_base_url,
          updatedAt: occurredAt,
        };
        // A late retry of an older profile must not overwrite a newer one.
        await tx
          .insert(businesses)
          .values(values)
          .onConflictDoUpdate({
            target: businesses.tenant,
            set: {
              name: values.name,
              kind: values.kind,
              description: values.description,
              city: values.city,
              logoUrl: values.logoUrl,
              primaryColor: values.primaryColor,
              listed: values.listed,
              crmBaseUrl: values.crmBaseUrl,
              updatedAt: values.updatedAt,
            },
            setWhere: sql`${businesses.updatedAt} <= excluded.updated_at`,
          });
      };
    }

    case 'invitation.requested': {
      const invitation = parse(invitationSchema, data, 'data.');
      return (tx) =>
        createInvitation(ctx, tx, {
          tenant,
          invitationId: invitation.invitation_id,
          contactRef: invitation.contact_ref,
          email: invitation.email,
          name: invitation.name,
          locale: normalizeLocale(invitation.locale) ?? DEFAULT_LOCALE,
          proposalTitle: invitation.reason === 'proposal' ? (invitation.proposal_title ?? null) : null,
        });
    }

    case 'relationship.became_client': {
      const relationship = parse(relationshipSchema, data, 'data.');
      return async (tx) => {
        if (!(await findAccountById(tx, relationship.platform_account_id))) {
          throw new AppError(422, 'unknown_account', 'No platform account has this id.');
        }
        await upsertLinkAsClient(tx, relationship.platform_account_id, tenant, relationship.contact_ref);
      };
    }

    case 'relationship.ended': {
      const relationship = parse(relationshipSchema, data, 'data.');
      return async (tx) => {
        await tx
          .update(links)
          .set({ level: 'ended', updatedAt: new Date() })
          .where(and(eq(links.accountId, relationship.platform_account_id), eq(links.tenant, tenant)));
      };
    }

    default:
      throw new AppError(422, 'unknown_event_type', `The platform does not handle "${type}" events.`);
  }
}
