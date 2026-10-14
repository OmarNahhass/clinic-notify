import fs from 'fs';
import path from 'path';
import type { Knex } from 'knex';
import { env } from '../config/env';

// ============================================
// KNEX CONFIGURATION
// ============================================

// Migrations run as .ts in development (ts-node) and as compiled .js from dist/ in production
const migrationExtension = path.extname(__filename) === '.ts' ? '.ts' : '.js';
const migrationsDir = path.join(__dirname, 'migrations');

// Records migrations without their file extension ("001_initial_schema"), so the same
// history in knex_migrations matches both the .ts files in dev and the compiled .js in prod
const migrationSource: Knex.MigrationSource<string> = {
  async getMigrations() {
    return fs
      .readdirSync(migrationsDir)
      .filter((file) => file.endsWith(migrationExtension) && !file.endsWith('.d.ts'))
      .sort();
  },
  getMigrationName(file) {
    return path.basename(file, migrationExtension);
  },
  async getMigration(file) {
    return require(path.join(migrationsDir, file));
  },
};

const config: Knex.Config = {
  client: 'pg',
  connection: env.DATABASE_URL || {
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
  },
  pool: {
    min: 2,
    max: 10,
  },
  migrations: {
    migrationSource,
    tableName: 'knex_migrations',
  },
};

export default config;
