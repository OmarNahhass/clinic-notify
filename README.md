# Clinic Notify

**Tells patients when to expect the call about their lab results.** When a lab test is ordered, Clinic Notify texts or emails the patient the day results should be ready and the window when the clinic will call. Fewer "are my results in yet?" calls, and staff get a callback list with outcomes tracked.

## How it works

1. **Order comes in.** The clinic's EHR sends the lab order to Clinic Notify (Epic FHIR adapter today; a mock adapter for development).
2. **Callback window.** We estimate when results will be ready and pick a callback window in the clinic's timezone.
3. **Patient is told.** One SMS and/or email with the clinic name, the day results are expected and the callback window. It **never names the test**, and never contains results.
4. **Staff call.** The dashboard lists each day's callbacks with masked phone numbers; staff log the outcome (reached, voicemail, ...).

## Features

- **Patient messages:** SMS (Twilio) and email (SendGrid), held during quiet hours (9 PM to 8 AM clinic time), retried on temporary failures, delivery receipts from Twilio. Patients who reply STOP are never texted again.
- **Dashboard:**
  - **Callbacks:** each day's callbacks, with call logging
  - **Analytics:** delivery and callback rates
  - **Audit log:** who read or changed what, and when
  - **Settings:** change the password, replace the API key
  - **Patient deletion**
- **EHR integration:** a webhook per EHR system, authenticated with the clinic's API key. See [docs/EHR_INTEGRATION.md](docs/EHR_INTEGRATION.md).
- **Privacy safeguards** (Canadian law: see [docs/PRIVACY.md](docs/PRIVACY.md)):
  - **Encryption:** contact info is encrypted in the application (AES-256-GCM).
  - **Audit trail:** every read and change of patient data is recorded, and records can't be changed or deleted.
  - **Retention:** contact info is purged after 90 days without activity.
  - **Minimum necessary:** we never receive or store test results.

## Tech stack

| Part | Built with |
|------|------------|
| API | Node.js, TypeScript, Express, Knex, PostgreSQL 16 |
| Dashboard | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, Recharts |
| Messaging | Twilio (SMS), SendGrid (email) |
| Tests | Jest against a real Postgres (backend), Playwright in Chrome (end to end), GitHub Actions CI |
| Deployment | Docker images for the API and the dashboard; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |

## Project layout

```
backend/
  src/
    server.ts            Express app, background jobs
    config/              Environment settings, logging
    database/            Knex config and migrations
    middleware/          Authentication, error handling
    models/              Row shapes and conversions (Clinic, Patient, TestOrder, Notification)
    routes/              auth, integrations, notifications, callLogs, analytics, admin, webhooks
    services/
      ehr/               Adapter interface, Epic FHIR adapter, mock adapter, ingest pipeline
      notification/      Scheduler, message text, Twilio/SendGrid senders, callback windows
      audit.ts           audit trail (append-only)
      crypto.ts          Encryption and keyed hashing
      retention.ts       90-day purge
      smsOptOut.ts       STOP / START handling
  tests/                 Jest tests (need Postgres running)
  Dockerfile
frontend/
  src/
    pages/               Callbacks, Analytics, Audit log, Settings, Login, Register, password reset
    components/          Layout, form controls, dialogs
    api/                 API client and typed calls
    auth/                Session, idle logout
  Dockerfile, nginx.conf.template
docs/                    API.md, EHR_INTEGRATION.md, PRIVACY.md, DEPLOYMENT.md
docker-compose.yml               Postgres for local development
docker-compose.prod-local.yml    Production images, run locally before a release
```

## Running it locally

Needs Node.js 18+ (22 recommended) and Docker Desktop. No Twilio or SendGrid account is needed: without credentials, messages are printed to the API log instead of sent.

1. **Start Postgres**
   ```bash
   docker compose up -d postgres
   ```
2. **API** (http://localhost:5000)
   ```bash
   cd backend
   npm install
   cp .env.example .env     # then set JWT_SECRET and ENCRYPTION_KEY; the file says how to generate them
   npm run migrate
   npm run dev
   ```
3. **Dashboard** (http://localhost:3000)
   ```bash
   cd frontend
   npm install
   cp .env.example .env.local
   npm run dev
   ```
4. **Create an account** at http://localhost:3000/register and keep the API key it shows.
5. **Send a test order** as if from an EHR. Orders only arrive this way; there is no manual entry.
   ```bash
   curl -X POST http://localhost:5000/api/v1/integrations/mock/webhook \
     -H 'Content-Type: application/json' -H 'X-API-Key: cn_live_...' \
     -d '{"type":"order_placed","orderId":"ORD-1","testType":"CBC","orderedAt":"2026-10-20T14:00:00Z","patient":{"id":"E1","phone":"+12025550142"}}'
   ```
   Within a minute the scheduler "sends" the text (look in the API log), and the callback shows up on the day of its window.

**Tests** (Docker must be running; each uses its own database, never your dev data):
- **Backend:** `cd backend && npm test` (Jest, `clinic_notify_test`)
- **Browser:** `cd frontend && npm run e2e` (Playwright, `clinic_notify_e2e`). It starts its own API and dashboard on ports 5100 and 3100, and drives your installed Chrome.

GitHub Actions runs all of these on every push (`.github/workflows/ci.yml`), plus the dashboard build and both Docker images.

**Never put real patient data in a local database.**

## Sending a real message to yourself

With SendGrid (or Twilio) settings in `backend/.env`, send one fake lab order to your own inbox or phone through the real system:

```bash
cd backend
npm run try:message -- --email you@example.com
npm run try:message -- --phone +15551234567     # Twilio; trial accounts can only text verified numbers
```

It prints whether the message went out, with hints if the provider refused it, and a dashboard login for the "Try-it Clinic" where the order appears. If it's night where you are, it uses a timezone where it's daytime, since messages are only sent 8 AM to 9 PM clinic time.

## Demo

To show Clinic Notify to a clinic, run a fully fake clinic with two weeks of history:

```bash
docker compose up -d postgres
cd backend && npm run demo        # seeds clinic_notify_demo and starts the API
cd frontend && npm run dev       # in a second terminal
```

Log in at http://localhost:3000 as `demo@example.com` / `demo-clinic-notify` (Dana Rivera, admin).

For a Quebec clinic, run `npm run demo:fr` instead. It sets up Clinique médicale du Plateau in Montreal, which sends messages in French and uses French test names. The admin is Julie Tremblay, with the same login.

**What's in it:** Riverside Family Medicine, a Toronto clinic with no EHR connection, has:
- about 50 lab orders typed in by the front desk (order numbers like M-4FXK8N), with callbacks every weekday from two weeks ago to two days ahead
- some patients who chose French (or English, in the French demo)
- texts that were delivered, failed, opted out or cancelled
- call outcomes, with some patients still to call today
- four staff members, one of them with an invitation still pending
- a matching audit trail

**Details:**
- **Dates:** everything is relative to today.
- **Fictional data:** names are invented, phone numbers use the 555-01xx range reserved for fiction, and emails use example.com.
- **Fresh every time:** each run resets the demo database, so the demo starts clean.
- **Separate:** it runs in its own `clinic_notify_demo` database with its own keys, never your dev data. It refuses to run in production, or against any database whose name doesn't contain "demo".
- **Seed only:** `npm run demo:seed` resets and seeds without starting the API.

## Documentation

- [docs/API.md](docs/API.md): every endpoint, request and response
- [docs/EHR_INTEGRATION.md](docs/EHR_INTEGRATION.md): EHR message formats, and what data we refuse to read
- [docs/PRIVACY.md](docs/PRIVACY.md): Canadian privacy law (PHIPA, Quebec Law 25, PIPEDA), what we store, encryption, audit trail, retention and deletion
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): building, configuring and releasing to production

## License

MIT
