// Runs before every test file, before any app code is imported, so config/env.ts picks these up.
// dotenv never overrides variables that are already set, so a developer's backend/.env can't leak in.

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/clinic_notify_test';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.LOG_LEVEL = 'error';
process.env.JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-characters-long';
// Fixed 32-byte test key (base64), never used outside tests
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
// Empty provider credentials: senders fall back to the console, nothing is ever really sent
process.env.TWILIO_ACCOUNT_SID = '';
process.env.TWILIO_AUTH_TOKEN = '';
process.env.SENDGRID_API_KEY = '';
