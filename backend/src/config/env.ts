import dotenv from 'dotenv';
import path from 'path';

// Load .env file
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// ============================================
// ENVIRONMENT VARIABLES VALIDATION
// ============================================

interface EnvConfig {
  // Server
  NODE_ENV: 'development' | 'production' | 'test';
  PORT: number;
  LOG_LEVEL: string;
  PUBLIC_BASE_URL: string; // where providers (Twilio) can reach us, e.g. https://api.clinicnotify.ca
  // The public demo: every visitor gets their own fake clinic (routes/demo.ts), and nothing is ever really sent
  DEMO_MODE: boolean;

  // Database
  DATABASE_URL: string;
  DB_HOST: string;
  DB_PORT: number;
  DB_NAME: string;
  DB_USER: string;
  DB_PASSWORD: string;

  // JWT
  JWT_SECRET: string;
  JWT_EXPIRY: string;

  // Encryption (HIPAA)
  ENCRYPTION_KEY: string;
  ENCRYPTION_ALGORITHM: string;

  // Twilio (SMS)
  TWILIO_ACCOUNT_SID: string;
  TWILIO_AUTH_TOKEN: string;
  TWILIO_PHONE_NUMBER: string;

  // SendGrid (Email)
  SENDGRID_API_KEY: string;
  SENDGRID_FROM_EMAIL: string;

  // Epic FHIR
  EPIC_CLIENT_ID: string;
  EPIC_CLIENT_SECRET: string;
  EPIC_FHIR_URL: string;

  // Cerner
  CERNER_CLIENT_ID: string;
  CERNER_CLIENT_SECRET: string;
  CERNER_HL7_URL: string;

  // AWS
  AWS_REGION: string;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;

  // Clinic Settings
  DEFAULT_TURNAROUND_HOURS: number;
  NOTIFICATION_RETRY_ATTEMPTS: number;
  NOTIFICATION_RETRY_DELAY_MINUTES: number;
  SCHEDULER_INTERVAL_SECONDS: number; // how often due messages are picked up; browser tests shorten it

  // Security
  APP_URL: string; // the dashboard, for links in account emails (password reset)
  CORS_ORIGIN: string;
  API_RATE_LIMIT_REQUESTS: number;
  API_RATE_LIMIT_WINDOW_MINUTES: number;
}

// Validate required environment variables
const getEnv = (): EnvConfig => {
  const requiredVars = [
    'NODE_ENV',
    'PORT',
    'LOG_LEVEL',
    'DATABASE_URL',
    'DB_HOST',
    'DB_PORT',
    'DB_NAME',
    'DB_USER',
    'DB_PASSWORD',
    'JWT_SECRET',
    'JWT_EXPIRY',
    'ENCRYPTION_KEY',
    'ENCRYPTION_ALGORITHM',
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_PHONE_NUMBER',
    'SENDGRID_API_KEY',
    'SENDGRID_FROM_EMAIL',
    'EPIC_CLIENT_ID',
    'EPIC_CLIENT_SECRET',
    'EPIC_FHIR_URL',
    'CERNER_CLIENT_ID',
    'CERNER_CLIENT_SECRET',
    'CERNER_HL7_URL',
    'AWS_REGION',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'DEFAULT_TURNAROUND_HOURS',
    'NOTIFICATION_RETRY_ATTEMPTS',
    'NOTIFICATION_RETRY_DELAY_MINUTES',
    'CORS_ORIGIN',
    'API_RATE_LIMIT_REQUESTS',
    'API_RATE_LIMIT_WINDOW_MINUTES',
  ];

  const missing = requiredVars.filter((varName) => !process.env[varName]);

  // Tests set only what they need (tests/setup/env.ts) and rely on the defaults below; the demo blanks the
  // provider keys on purpose (QUIET_ENV_WARNING), so the warning would only confuse whoever runs it
  if (missing.length > 0 && process.env.NODE_ENV !== 'test' && !process.env.QUIET_ENV_WARNING) {
    console.warn(`⚠️  Missing environment variables: ${missing.join(', ')}`);
    console.warn('ℹ️  Copy .env.example to .env and fill in the values');
  }

  return {
    NODE_ENV: (process.env.NODE_ENV as 'development' | 'production' | 'test') || 'development',
    PORT: parseInt(process.env.PORT || '5000', 10),
    DEMO_MODE: process.env.DEMO_MODE === 'true',
    LOG_LEVEL: process.env.LOG_LEVEL || 'info',
    // Empty in local development: Twilio can't reach localhost, so delivery receipts are skipped
    PUBLIC_BASE_URL: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),

    DATABASE_URL: process.env.DATABASE_URL || '',
    DB_HOST: process.env.DB_HOST || 'localhost',
    DB_PORT: parseInt(process.env.DB_PORT || '5432', 10),
    DB_NAME: process.env.DB_NAME || 'clinic_notify',
    DB_USER: process.env.DB_USER || 'postgres',
    DB_PASSWORD: process.env.DB_PASSWORD || 'postgres',

    // Dev-only fallback; production refuses to start without a real secret (see below)
    JWT_SECRET: process.env.JWT_SECRET || 'dev-only-insecure-jwt-secret',
    JWT_EXPIRY: process.env.JWT_EXPIRY || '7d',

    // No fallback: services/crypto.ts throws a clear error if this is missing
    ENCRYPTION_KEY: process.env.ENCRYPTION_KEY || '',
    ENCRYPTION_ALGORITHM: process.env.ENCRYPTION_ALGORITHM || 'aes-256-gcm',

    TWILIO_ACCOUNT_SID: process.env.TWILIO_ACCOUNT_SID || '',
    TWILIO_AUTH_TOKEN: process.env.TWILIO_AUTH_TOKEN || '',
    TWILIO_PHONE_NUMBER: process.env.TWILIO_PHONE_NUMBER || '',

    SENDGRID_API_KEY: process.env.SENDGRID_API_KEY || '',
    SENDGRID_FROM_EMAIL: process.env.SENDGRID_FROM_EMAIL || '',

    EPIC_CLIENT_ID: process.env.EPIC_CLIENT_ID || '',
    EPIC_CLIENT_SECRET: process.env.EPIC_CLIENT_SECRET || '',
    EPIC_FHIR_URL: process.env.EPIC_FHIR_URL || '',

    CERNER_CLIENT_ID: process.env.CERNER_CLIENT_ID || '',
    CERNER_CLIENT_SECRET: process.env.CERNER_CLIENT_SECRET || '',
    CERNER_HL7_URL: process.env.CERNER_HL7_URL || '',

    AWS_REGION: process.env.AWS_REGION || 'us-east-1',
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || '',
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || '',

    DEFAULT_TURNAROUND_HOURS: parseInt(process.env.DEFAULT_TURNAROUND_HOURS || '48', 10),
    NOTIFICATION_RETRY_ATTEMPTS: parseInt(process.env.NOTIFICATION_RETRY_ATTEMPTS || '3', 10),
    NOTIFICATION_RETRY_DELAY_MINUTES: parseInt(process.env.NOTIFICATION_RETRY_DELAY_MINUTES || '30', 10),
    SCHEDULER_INTERVAL_SECONDS: Math.max(1, parseInt(process.env.SCHEDULER_INTERVAL_SECONDS || '60', 10) || 60),

    APP_URL: (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, ''),
    CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',
    API_RATE_LIMIT_REQUESTS: parseInt(process.env.API_RATE_LIMIT_REQUESTS || '100', 10),
    API_RATE_LIMIT_WINDOW_MINUTES: parseInt(process.env.API_RATE_LIMIT_WINDOW_MINUTES || '15', 10),
  };
};

// Export config singleton
export const env = getEnv();

// Validation on module load
// The demo must never send a real text or email, whatever else is configured
const PROVIDER_VARS = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'SENDGRID_API_KEY', 'SENDGRID_FROM_EMAIL'];
if (env.DEMO_MODE) {
  const configured = PROVIDER_VARS.filter((name) => process.env[name]);
  if (configured.length > 0) {
    throw new Error(`❌ DEMO_MODE refuses to start with SMS/email providers configured: ${configured.join(', ')}`);
  }
}

if (process.env.NODE_ENV === 'production') {
  const criticalVars = [
    'JWT_SECRET',
    'ENCRYPTION_KEY',
    'DATABASE_URL',
    // Every provider setting: with any one missing the server would start, then fail every notification.
    // The demo has none on purpose (above), and no Twilio callbacks to receive.
    ...(env.DEMO_MODE ? [] : [...PROVIDER_VARS, 'PUBLIC_BASE_URL']),
    'APP_URL',
    'CORS_ORIGIN',
  ];

  const missingCritical = criticalVars.filter((varName) => !process.env[varName]);

  if (missingCritical.length > 0) {
    throw new Error(`❌ Missing critical environment variables in production: ${missingCritical.join(', ')}`);
  }

  // Present isn't enough: secrets must also be strong
  const weak: string[] = [];

  if (env.JWT_SECRET.length < 32 || env.JWT_SECRET.includes('change-in-production')) {
    weak.push('JWT_SECRET (needs at least 32 random characters)');
  }
  if (Buffer.from(env.ENCRYPTION_KEY, 'base64').length !== 32) {
    weak.push('ENCRYPTION_KEY (needs 32 bytes, base64-encoded)');
  }
  if (env.ENCRYPTION_ALGORITHM !== 'aes-256-gcm') {
    weak.push('ENCRYPTION_ALGORITHM (only aes-256-gcm is supported)');
  }
  if (!env.DEMO_MODE && !env.PUBLIC_BASE_URL.startsWith('https://')) {
    weak.push('PUBLIC_BASE_URL (must start with https://)');
  }
  // Password reset links carry a secret token; it must never travel over plain http
  if (!env.APP_URL.startsWith('https://')) {
    weak.push('APP_URL (must start with https://)');
  }

  if (weak.length > 0) {
    throw new Error(`❌ Insecure environment variables in production: ${weak.join('; ')}`);
  }
}

export default env;