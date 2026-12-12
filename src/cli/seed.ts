import { sql } from 'drizzle-orm';
import { loadConfig, loadDotEnv } from '../config.js';
import { PasswordHasher } from '../application/passwords.js';
import { createDatabase } from '../infrastructure/db/client.js';
import { accounts, links } from '../infrastructure/db/schema.js';

/**
 * `npm run db:seed`: demo customers, so nobody has to sign up, fish a code
 * out of Mailpit and get invited by hand every time they want to try the
 * portal.
 *
 * The CRM half is `php artisan portal:seed-demo` in starter_kit_backend. The
 * two share FIXED ids: the account ids below are the `platform_account_id`
 * of the CRM's demo contacts, and the contact refs are those contacts' ids.
 * Change one side, change the other.
 *
 * Idempotent: accounts and links are upserted, never duplicated. Businesses
 * are NOT written here: `businesses` comes from the CRM's `profile.published`
 * alone, and `portal:seed-demo` publishes tenant-a and tenant-b. Run either
 * first; a link shows its business once the profile has arrived.
 *
 * Development only: refuses when NODE_ENV is production.
 */

export const DEMO_PASSWORD = 'password123';

export const DEMO_ACCOUNTS = [
  { id: 'd0000000-0000-4000-8000-000000000001', email: 'cliente@demo.test', name: 'Ana Cliente', locale: 'pt' },
  { id: 'd0000000-0000-4000-8000-000000000002', email: 'interessado@demo.test', name: 'Bruno Interessado', locale: 'pt' },
  { id: 'd0000000-0000-4000-8000-000000000003', email: 'novo@demo.test', name: 'Carla Nova', locale: 'pt' },
] as const;

export const DEMO_LINKS = [
  { accountId: DEMO_ACCOUNTS[0].id, tenant: 'tenant-a', contactRef: 'c0000000-0000-4000-8000-0000000000a1', level: 'client' },
  { accountId: DEMO_ACCOUNTS[1].id, tenant: 'tenant-b', contactRef: 'c0000000-0000-4000-8000-0000000000b2', level: 'interested' },
] as const;

loadDotEnv();
const config = loadConfig();

if (config.env === 'production') {
  console.error('db:seed creates demo accounts with a known password and only runs outside production.');
  process.exit(1);
}

const database = createDatabase(config.databaseUrl);

try {
  const passwordHash = await new PasswordHasher().hash(DEMO_PASSWORD);
  const now = new Date();

  await database.db.transaction(async (tx) => {
    for (const account of DEMO_ACCOUNTS) {
      await tx
        .insert(accounts)
        .values({ ...account, passwordHash, emailVerifiedAt: now })
        .onConflictDoUpdate({
          target: accounts.id,
          set: { email: account.email, name: account.name, locale: account.locale, passwordHash, emailVerifiedAt: now },
        });
    }

    for (const link of DEMO_LINKS) {
      await tx
        .insert(links)
        .values(link)
        .onConflictDoUpdate({
          target: [links.accountId, links.tenant],
          set: { contactRef: link.contactRef, level: link.level, updatedAt: sql`now()` },
        });
    }
  });

  console.log(`Demo accounts ready (password: ${DEMO_PASSWORD}):`);
  for (const account of DEMO_ACCOUNTS) {
    const link = DEMO_LINKS.find((l) => l.accountId === account.id);
    console.log(`  ${account.email.padEnd(24)} ${link ? `${link.level} of ${link.tenant}` : 'no business yet'}`);
  }
  console.log('The CRM side: php artisan portal:seed-demo (in starter_kit_backend).');
} finally {
  await database.close();
}
