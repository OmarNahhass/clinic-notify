// Ports and database for the browser tests: separate from development (3000 / 5000 / clinic_notify),
// so running the tests never touches your dev servers or dev data.
export const E2E = {
  apiPort: 5100,
  webPort: 3100,
  databaseUrl: process.env.E2E_DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/clinic_notify_e2e',
  twilioToken: 'e2e-only-twilio-token',
};

export const API = `http://localhost:${E2E.apiPort}/api/v1`;
export const WEB = `http://localhost:${E2E.webPort}`;
