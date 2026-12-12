import { sql } from 'drizzle-orm';
import { createDatabase } from '../src/infrastructure/db/client.js';
import { runMigrations } from '../src/infrastructure/db/migrate.js';
import { TEST_DATABASE_URL } from './test-database.js';

/** Rebuilds the test schema from the migrations once per run, so they are tested too. */
export default async function setup(): Promise<void> {
  // This drops the whole schema: never let it point at a database that matters.
  const name = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run the tests against "${name}": the test database name must end in _test.`);
  }
  const database = createDatabase(TEST_DATABASE_URL);
  try {
    await database.db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await database.db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
    await database.db.execute(sql`CREATE SCHEMA public`);
    await runMigrations(database.db);
  } catch (error) {
    throw new Error(
      `Could not prepare the test database at ${TEST_DATABASE_URL}. Is it running? ` +
        '`docker compose up -d platform-db-test`.',
      { cause: error },
    );
  } finally {
    await database.close();
  }
}
