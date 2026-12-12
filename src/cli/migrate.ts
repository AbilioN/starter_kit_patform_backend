import { loadConfig, loadDotEnv } from '../config.js';
import { createDatabase } from '../infrastructure/db/client.js';
import { runMigrations } from '../infrastructure/db/migrate.js';

/** `npm run db:migrate`: applies the SQL in `drizzle/`. Safe to run on every start. */
loadDotEnv();
const { databaseUrl } = loadConfig();
const database = createDatabase(databaseUrl);
try {
  await runMigrations(database.db);
  console.log('Migrations applied.');
} finally {
  await database.close();
}
