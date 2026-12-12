import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

/**
 * docs/29 §4.1. Text columns with CHECK constraints rather than Postgres
 * enums, so adding a value is a one-line migration.
 */

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    locale: text('locale', { enum: ['en', 'pt', 'es', 'fr'] }).notNull().default('en'),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('accounts_email_unique').on(table.email),
    check('accounts_locale_check', sql`${table.locale} in ('en', 'pt', 'es', 'fr')`),
    check('accounts_email_lowercase_check', sql`${table.email} = lower(${table.email})`),
  ],
);

export const emailCodes = pgTable(
  'email_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    purpose: text('purpose', { enum: ['verify', 'reset'] }).notNull(),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index('email_codes_account_purpose_idx').on(table.accountId, table.purpose),
    check('email_codes_purpose_check', sql`${table.purpose} in ('verify', 'reset')`),
  ],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedBy: uuid('replaced_by').references((): AnyPgColumn => refreshTokens.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('refresh_tokens_token_hash_unique').on(table.tokenHash),
    index('refresh_tokens_account_idx').on(table.accountId),
  ],
);

export const businesses = pgTable(
  'businesses',
  {
    tenant: text('tenant').primaryKey(),
    name: text('name').notNull(),
    kind: text('kind'),
    description: text('description'),
    city: text('city'),
    logoUrl: text('logo_url'),
    primaryColor: text('primary_color'),
    listed: boolean('listed').notNull().default(false),
    crmBaseUrl: text('crm_base_url'),
    /** The `occurred_at` of the profile event this row reflects. */
    updatedAt: updatedAt(),
  },
  (table) => [index('businesses_listed_kind_idx').on(table.listed, table.kind)],
);

export const links = pgTable(
  'links',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tenant: text('tenant').notNull(),
    contactRef: text('contact_ref').notNull(),
    level: text('level', { enum: ['interested', 'client', 'ended'] }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ name: 'links_account_tenant_pk', columns: [table.accountId, table.tenant] }),
    check('links_level_check', sql`${table.level} in ('interested', 'client', 'ended')`),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    /** The CRM's `invitation_id`, sent back to it on `POST /contacts/{ref}/link`. */
    id: uuid('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    tenant: text('tenant').notNull(),
    contactRef: text('contact_ref').notNull(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    locale: text('locale', { enum: ['en', 'pt', 'es', 'fr'] }).notNull().default('en'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedAccountId: text('accepted_account_id').references(() => accounts.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex('invitations_token_hash_unique').on(table.tokenHash)],
);

export const webhookEvents = pgTable('webhook_events', {
  /** The CRM's event id (its outbox row id). */
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  tenant: text('tenant').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});

export type AccountRow = typeof accounts.$inferSelect;
export type BusinessRow = typeof businesses.$inferSelect;
export type LinkRow = typeof links.$inferSelect;
export type InvitationRow = typeof invitations.$inferSelect;
