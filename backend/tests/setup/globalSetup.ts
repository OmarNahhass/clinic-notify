import knex from 'knex';
import { TEST_DATABASE_URL } from './env';

// Runs once before the whole suite: creates clinic_notify_test if needed and migrates it to the latest schema.
export default async function globalSetup() {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  // Refuse anything that doesn't look like a test database: tests truncate every table
  if (!dbName.endsWith('_test')) throw new Error(`Refusing to run tests against "${dbName}" (name must end in _test)`);

  const adminUrl = new URL(TEST_DATABASE_URL);
  adminUrl.pathname = '/postgres';
  const admin = knex({ client: 'pg', connection: adminUrl.toString() });
  try {
    const { rows } = await admin.raw('SELECT 1 FROM pg_database WHERE datname = ?', [dbName]);
    if (rows.length === 0) await admin.raw('CREATE DATABASE ??', [dbName]);
  } catch (err) {
    throw new Error(`Cannot reach Postgres at ${adminUrl.host}. Is Docker running? (docker compose up -d)\n${err}`);
  } finally {
    await admin.destroy();
  }

  // Imported only now: knexfile reads config/env.ts, which needs the variables from ./env
  const { default: config } = await import('../../src/database/knexfile');
  const db = knex(config);
  try {
    await db.migrate.latest();
  } finally {
    await db.destroy();
  }
}
