/** Host default: the `platform-db-test` service published on 5434. Inside the API container compose sets it. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://platform:platform@localhost:5434/platform_test';
