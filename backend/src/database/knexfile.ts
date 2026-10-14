import path from 'path';
import type { Knex } from 'knex';
import { env } from '../config/env';

// ============================================
// KNEX CONFIGURATION
// ============================================

// Migrations run as .ts in development (ts-node) and as compiled .js from dist/ in production
const migrationExtension = path.extname(__filename) === '.ts' ? 'ts' : 'js';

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
    directory: path.join(__dirname, 'migrations'),
    tableName: 'knex_migrations',
    extension: migrationExtension,
    loadExtensions: [`.${migrationExtension}`],
  },
};

export default config;
