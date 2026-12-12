import { and, asc, count, eq, ilike, or, type SQL } from 'drizzle-orm';
import { notFound } from '../domain/errors.js';
import type { Executor } from '../infrastructure/db/client.js';
import { businesses, type BusinessRow } from '../infrastructure/db/schema.js';
import type { AppContext } from './context.js';

/** The public directory (docs/29 §4.2): only businesses that opted in. */

export const DIRECTORY_PAGE_SIZE = 20;

export interface BusinessView {
  tenant: string;
  name: string;
  kind: string | null;
  description: string | null;
  city: string | null;
  logo_url: string | null;
  primary_color: string | null;
}

export function toBusinessView(row: BusinessRow): BusinessView {
  return {
    tenant: row.tenant,
    name: row.name,
    kind: row.kind,
    description: row.description,
    city: row.city,
    logo_url: row.logoUrl,
    primary_color: row.primaryColor,
  };
}

/** For a tenant the platform has no profile for yet (an invitation can come first). */
export function placeholderBusinessView(tenant: string): BusinessView {
  return { tenant, name: tenant, kind: null, description: null, city: null, logo_url: null, primary_color: null };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export async function listDirectory(
  ctx: AppContext,
  query: { q?: string | undefined; kind?: string | undefined; page: number },
): Promise<{ data: BusinessView[]; meta: { page: number; per_page: number; total: number } }> {
  const conditions: SQL[] = [eq(businesses.listed, true)];
  const q = query.q?.trim();
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    const match = or(ilike(businesses.name, pattern), ilike(businesses.description, pattern), ilike(businesses.city, pattern));
    if (match) conditions.push(match);
  }
  const kind = query.kind?.trim();
  if (kind) conditions.push(eq(businesses.kind, kind));
  const where = and(...conditions);

  const [totalRow] = await ctx.db.select({ total: count() }).from(businesses).where(where);
  const rows = await ctx.db
    .select()
    .from(businesses)
    .where(where)
    .orderBy(asc(businesses.name), asc(businesses.tenant))
    .limit(DIRECTORY_PAGE_SIZE)
    .offset((query.page - 1) * DIRECTORY_PAGE_SIZE);

  return {
    data: rows.map(toBusinessView),
    meta: { page: query.page, per_page: DIRECTORY_PAGE_SIZE, total: totalRow?.total ?? 0 },
  };
}

export async function findBusiness(db: Executor, tenant: string): Promise<BusinessRow | null> {
  const [row] = await db.select().from(businesses).where(eq(businesses.tenant, tenant)).limit(1);
  return row ?? null;
}

export async function findListedBusiness(db: Executor, tenant: string): Promise<BusinessRow> {
  const row = await findBusiness(db, tenant);
  if (!row || !row.listed) throw notFound('business_not_found', 'This business is not in the directory.');
  return row;
}

export async function showDirectoryEntry(ctx: AppContext, tenant: string): Promise<BusinessView> {
  return toBusinessView(await findListedBusiness(ctx.db, tenant));
}
