import { defineConfig, devices } from '@playwright/test';
import { E2E, WEB } from './e2e/support/env';

// Browser tests: the real dashboard against the real API, each started fresh on its own ports and database.
//   npm run e2e            (needs Postgres running: docker compose up -d postgres)
// Locally they drive your installed Chrome; CI downloads Playwright's Chromium.
const CI = !!process.env.CI;

export default defineConfig({
  testDir: './e2e',
  // One worker: the tests share one API (and its per-IP rate limits)
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: CI ? 1 : 0,
  reporter: CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: WEB,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chrome', use: { ...devices['Desktop Chrome'], ...(CI ? {} : { channel: 'chrome' }) } }],
  webServer: [
    {
      // Prepare a clean e2e database, migrate it, then run the API with its log in e2e/.output (emails show up there)
      cwd: '../backend',
      command: 'node ../frontend/e2e/support/prepare-db.cjs && npm run migrate && npx ts-node --transpile-only src/server.ts > ../frontend/e2e/.output/backend.log 2>&1',
      url: `http://localhost:${E2E.apiPort}/health`,
      timeout: 120_000,
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'development', // the mock EHR adapter, which the tests use to send orders, is off in production
        PORT: String(E2E.apiPort),
        DATABASE_URL: E2E.databaseUrl,
        JWT_SECRET: 'e2e-only-jwt-secret-that-is-at-least-32-characters',
        ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
        APP_URL: WEB,
        CORS_ORIGIN: WEB,
        LOG_LEVEL: 'info',
        TWILIO_AUTH_TOKEN: E2E.twilioToken, // lets tests sign Twilio webhooks; with no account SID, texts still go to the log
        // Never send real messages from tests, whatever is in backend/.env (empty values win over .env)
        TWILIO_ACCOUNT_SID: '',
        TWILIO_PHONE_NUMBER: '',
        SENDGRID_API_KEY: '',
        SENDGRID_FROM_EMAIL: '',
        SCHEDULER_INTERVAL_SECONDS: '2',
      },
    },
    {
      command: `npx vite --port ${E2E.webPort} --strictPort`,
      url: WEB,
      timeout: 60_000,
      reuseExistingServer: false,
      env: { VITE_API_URL: `http://localhost:${E2E.apiPort}/api/v1` },
    },
  ],
});
