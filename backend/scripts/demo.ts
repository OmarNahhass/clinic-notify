/* eslint-disable @typescript-eslint/no-var-requires */
// ============================================
// DEMO MODE
// ============================================
// Fills a separate database with a realistic, entirely FAKE clinic, for showing the product:
//   npm run demo         reset + seed clinic_notify_demo, then start the API on http://localhost:5000
//   npm run demo:seed    reset + seed only
//   add --french (npm run demo -- --french) for a Montreal clinic that works in French
// Then run the dashboard as usual (cd frontend && npm run dev) and log in with the printed account.
//
// Safety: refuses to run in production, or on any database whose name doesn't contain "demo",
// because it deletes everything in it first. Names are invented, phone numbers are in the 555-01xx
// range reserved for fiction, and emails use example.com. Dates are relative to today.

const DEMO_DB = process.env.DEMO_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/clinic_notify_demo';
const serve = process.argv.includes('--serve');
const french = process.argv.includes('--french');

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run the demo in production.');
  process.exit(1);
}
const dbName = new URL(DEMO_DB).pathname.slice(1);
if (!dbName.includes('demo')) {
  console.error(`Refusing to use "${dbName}" for the demo (the name must contain "demo"): this script empties it first.`);
  process.exit(1);
}

// Set before any app module loads (config/env.ts reads these once). The demo has its own keys, so it
// never needs, or touches, your backend/.env secrets.
process.env.NODE_ENV = 'development';
process.env.DATABASE_URL = DEMO_DB;
process.env.JWT_SECRET = process.env.DEMO_JWT_SECRET || 'demo-only-jwt-secret-not-for-real-use-0123456789';
process.env.ENCRYPTION_KEY = process.env.DEMO_ENCRYPTION_KEY || Buffer.alloc(32, 0x44).toString('base64');
// The demo never sends real texts or emails, even if backend/.env has provider keys: messages go to the log
for (const key of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'SENDGRID_API_KEY', 'SENDGRID_FROM_EMAIL']) process.env[key] = '';
process.env.QUIET_ENV_WARNING = '1'; // those blanks are deliberate

const knex = require('knex');

export const DEMO_LOGIN = { email: 'demo@example.com', password: 'demo-clinic-notify' };

(async () => {
  // ---- Database: create, migrate, empty ----
  const adminUrl = new URL(DEMO_DB);
  adminUrl.pathname = '/postgres';
  const admin = knex({ client: 'pg', connection: adminUrl.toString() });
  try {
    const { rows } = await admin.raw('SELECT 1 FROM pg_database WHERE datname = ?', [dbName]);
    if (rows.length === 0) await admin.raw('CREATE DATABASE ??', [dbName]);
  } catch (err) {
    console.error(`Cannot reach Postgres. Is Docker running? (docker compose up -d postgres)\n${err}`);
    process.exit(1);
  } finally {
    await admin.destroy();
  }

  const { db } = require('../src/services/database');
  const { seedDemoClinic } = require('../src/demo/seed');

  await db.migrate.latest();
  await db.raw('TRUNCATE clinics, sms_opt_outs CASCADE');
  await db.raw('DELETE FROM password_reset_tokens'); // cascades from users anyway; explicit for clarity
  // audit_trail is append-only by design and can't be emptied row by row; truncate is allowed for this demo database only
  await db.raw('TRUNCATE audit_trail');

  const seeded = await seedDemoClinic({ french, loginEmail: DEMO_LOGIN.email, password: DEMO_LOGIN.password });

  const counts = await db.raw(`SELECT
    (SELECT count(*) FROM patients) AS patients, (SELECT count(*) FROM notifications) AS notifications,
    (SELECT count(*) FROM call_logs) AS calls, (SELECT count(*) FROM audit_trail) AS audit`);
  const c = counts.rows[0];
  console.log(`
Demo clinic ready in "${dbName}": ${seeded.clinicName} (America/Toronto, messages in ${french ? 'French' : 'English'})
  ${c.patients} patients, ${c.notifications} notifications, ${c.calls} logged calls, ${c.audit} audit records

  Log in at http://localhost:3000 (cd frontend && npm run dev)
    email:    ${DEMO_LOGIN.email}       (admin: ${seeded.adminName})
    password: ${DEMO_LOGIN.password}

  EHR API key for this demo clinic: ${seeded.apiKey}
  All names, numbers and emails are fictional.`);

  if (serve) {
    console.log('\nStarting the API on http://localhost:5000 ... (Ctrl+C to stop)\n');
    require('../src/server');
  } else {
    await db.destroy();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
