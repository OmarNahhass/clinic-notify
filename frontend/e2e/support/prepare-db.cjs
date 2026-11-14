// Runs before the e2e API starts (playwright.config.ts): creates clinic_notify_e2e if needed and empties it,
// so every run starts clean. Migrations run right after, via the backend's own `npm run migrate`.
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

// knex lives in the backend's node_modules
const backendRequire = createRequire(path.resolve(__dirname, '../../../backend/package.json'));
const knex = backendRequire('knex');

const url = new URL(process.env.DATABASE_URL);
const dbName = url.pathname.slice(1);
// Refuse anything that doesn't look like the e2e database: this script deletes every row
if (!dbName.endsWith('_e2e')) {
  console.error(`Refusing to prepare "${dbName}" (name must end in _e2e)`);
  process.exit(1);
}

(async () => {
  fs.mkdirSync(path.resolve(__dirname, '../.output'), { recursive: true });

  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const admin = knex({ client: 'pg', connection: adminUrl.toString() });
  try {
    const { rows } = await admin.raw('SELECT 1 FROM pg_database WHERE datname = ?', [dbName]);
    if (rows.length === 0) await admin.raw('CREATE DATABASE ??', [dbName]);
  } finally {
    await admin.destroy();
  }

  const db = knex({ client: 'pg', connection: url.toString() });
  try {
    const { rows } = await db.raw("SELECT to_regclass('public.clinics') AS t, to_regclass('public.sms_opt_outs') AS o");
    // audit_trail is append-only and isn't cleared; tests only look at rows for their own records
    if (rows[0].t) await db.raw(`TRUNCATE clinics${rows[0].o ? ', sms_opt_outs' : ''} CASCADE`);
  } finally {
    await db.destroy();
  }
})().catch((err) => {
  console.error(`Could not prepare the e2e database. Is Postgres running? (docker compose up -d postgres)\n${err}`);
  process.exit(1);
});
