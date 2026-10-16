import knex, { Knex } from 'knex';
import config from '../database/knexfile';
import { logInfo, logError } from '../config/logger';

// ============================================
// SHARED DATABASE CONNECTION
// ============================================

// One connection pool for the whole app; import `db` wherever you need to query
export const db: Knex = knex(config);

// Used by /health: true if the database answers a trivial query
export const checkDatabaseConnection = async (): Promise<boolean> => {
  try {
    await db.raw('SELECT 1');
    return true;
  } catch (err) {
    logError('Database connection check failed', err);
    return false;
  }
};

// Called on shutdown so open connections are released cleanly
export const closeDatabase = async (): Promise<void> => {
  await db.destroy();
  logInfo('Database connection pool closed');
};

export default db;
