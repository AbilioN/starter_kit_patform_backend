import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../domain/errors.js';
import type { LinkLevel } from '../domain/link.js';
import { crmPublicBase } from '../infrastructure/crm/crm-client.js';
import type { Executor } from '../infrastructure/db/client.js';
import { businesses, links, type BusinessRow, type LinkRow } from '../infrastructure/db/schema.js';
import { PORTAL_TOKEN_TTL_SECONDS } from '../infrastructure/tokens.js';
import type { AppContext } from './context.js';
import { findBusiness, placeholderBusinessView, toBusinessView, type BusinessView } from './directory.js';

/** A person's businesses (docs/29 §4.2, `GET /v1/businesses`). */

export interface LinkView {
  tenant: string;
  level: LinkLevel;
  business: BusinessView;
  portal: { api_base_url: string; tenant: string } | null;
}

/** The CRM's portal API root as clients must call it (its public address). */
export function portalApiBaseUrl(ctx: AppContext, tenant: string, business: BusinessRow | null): string {
  return `${crmPublicBase(business?.crmBaseUrl ?? ctx.config.crm.publicBaseUrl, tenant)}/api/portal/v1`;
}

/**
 * Who may open a business's portal: a client, and since docs/32 §5.1 an
 * interested person too (a prospect, who sees only its proposals; the CRM
 * decides what a prospect reaches). An ended relationship may not.
 */
export function opensPortal(level: LinkLevel): boolean {
  return level === 'client' || level === 'interested';
}

export function toLinkView(ctx: AppContext, link: LinkRow, business: BusinessRow | null): LinkView {
  return {
    tenant: link.tenant,
    level: link.level,
    business: business ? toBusinessView(business) : placeholderBusinessView(link.tenant),
    portal:
      opensPortal(link.level) ? { api_base_url: portalApiBaseUrl(ctx, link.tenant, business), tenant: link.tenant } : null,
  };
}

export async function linkViewFor(ctx: AppContext, link: LinkRow, db: Executor = ctx.db): Promise<LinkView> {
  return toLinkView(ctx, link, await findBusiness(db, link.tenant));
}

export async function listLinks(ctx: AppContext, accountId: string): Promise<LinkView[]> {
  const rows = await ctx.db.select().from(links).where(eq(links.accountId, accountId)).orderBy(desc(links.updatedAt));
  if (rows.length === 0) return [];
  const profiles = await ctx.db
    .select()
    .from(businesses)
    .where(inArray(businesses.tenant, rows.map((row) => row.tenant)));
  const byTenant = new Map(profiles.map((profile) => [profile.tenant, profile]));
  return rows.map((row) => toLinkView(ctx, row, byTenant.get(row.tenant) ?? null));
}

export async function findLink(db: Executor, accountId: string, tenant: string): Promise<LinkRow | null> {
  const [row] = await db
    .select()
    .from(links)
    .where(and(eq(links.accountId, accountId), eq(links.tenant, tenant)))
    .limit(1);
  return row ?? null;
}

/**
 * The person reached out (inquiry, or an invitation the CRM did not answer
 * with `is_client`): `interested`, never lowering a `client`. One statement,
 * so a `became_client` webhook landing at the same moment cannot be undone.
 */
export async function upsertLinkAfterContact(
  db: Executor,
  accountId: string,
  tenant: string,
  contactRef: string,
): Promise<LinkRow> {
  const [row] = await db
    .insert(links)
    .values({ accountId, tenant, contactRef, level: 'interested' })
    .onConflictDoUpdate({
      target: [links.accountId, links.tenant],
      set: {
        contactRef,
        level: sql`case when ${links.level} = 'client' then 'client' else 'interested' end`,
        updatedAt: new Date(),
      },
    })
    .returning();
  if (!row) throw new Error('Link upsert returned nothing.');
  return row;
}

/** The match happened (webhook, or an invitation accepted on a client deal). */
export async function upsertLinkAsClient(db: Executor, accountId: string, tenant: string, contactRef: string): Promise<LinkRow> {
  const [row] = await db
    .insert(links)
    .values({ accountId, tenant, contactRef, level: 'client' })
    .onConflictDoUpdate({
      target: [links.accountId, links.tenant],
      set: { contactRef, level: 'client', updatedAt: new Date() },
    })
    .returning();
  if (!row) throw new Error('Link upsert returned nothing.');
  return row;
}

/**
 * `POST /v1/businesses/{tenant}/portal-token`: a `client` or an `interested`
 * person gets one (docs/29 §3.1, widened by docs/32 §5.1); nobody else.
 */
export async function mintPortalToken(
  ctx: AppContext,
  accountId: string,
  tenant: string,
): Promise<{ token: string; expires_in: number; api_base_url: string; tenant: string }> {
  const link = await findLink(ctx.db, accountId, tenant);
  if (!link || !opensPortal(link.level)) {
    throw new AppError(403, 'not_a_client', 'You are not a client of this business.');
  }
  const business = await findBusiness(ctx.db, tenant);
  return {
    token: await ctx.tokens.signPortalToken(accountId, tenant),
    expires_in: PORTAL_TOKEN_TTL_SECONDS,
    api_base_url: portalApiBaseUrl(ctx, tenant, business),
    tenant,
  };
}
