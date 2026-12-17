# Clinic Notify

[![CI](https://github.com/OmarNahhass/clinic-notify/actions/workflows/ci.yml/badge.svg)](https://github.com/OmarNahhass/clinic-notify/actions/workflows/ci.yml)

**Keeps patients informed while they wait for care.** Two parts:

- **A transparent waiting list for specialist clinics.** Each referred patient gets a private link showing their place in line, an honest estimate of the wait (a range, from how fast the clinic really sees patients), and a plain explanation whenever it changes, such as a more urgent patient being referred ahead of them. Staff work the list in priority order, and see who has waited past the provincial target for their priority.
- **Lab result callbacks.** When a test is ordered, the patient is told the day results should be ready and the window when the clinic will call. Staff get a callback list with outcomes tracked.

**[Try the live demo](https://clinic-notify-demo.omarnahhas.workers.dev)**: your own copy of a fictional medical centre, in English or French, with six months of waiting-list history, deleted after 24 hours. The free server sleeps when idle, so the first visit can take about a minute.

> **Status:** a working prototype that runs on fictional data. It has not handled real patients. Email has been tested end to end through SendGrid; the Twilio SMS code is covered by tests but hasn't sent a real text yet. See [docs/PRIVACY.md](docs/PRIVACY.md) for what's left before real use.

![The waiting list: patients in priority order, each with their place and estimated wait](docs/images/waitlist.png)

| The patient's private page | Waits against the targets |
|---|---|
| ![A patient's status page on a phone: their place, estimated wait and timeline](docs/images/status-page.png) | ![Waiting list analytics: past target by priority, seen within target, weekly referrals and patients seen](docs/images/waitlist-insight.png) |

| Lab callbacks | Callback analytics |
|---|---|
| ![The callbacks list: one row per patient to call, with masked phone numbers](docs/images/callbacks.png) | ![Delivery and callback charts](docs/images/analytics.png) |

## Try it in five minutes

Needs Node.js 18+ and Docker. No accounts or API keys: the demo fills its own database with a fictional clinic, and messages go to the log.

```bash
docker compose up -d postgres
cd backend && npm install && npm run demo      # terminal 1
cd frontend && npm install && npm run dev      # terminal 2
```

Open http://localhost:3000 and log in as `demo@example.com` / `demo-clinic-notify`. [More about the demo](#demo)

## How it works

### The big picture

```mermaid
flowchart TB
    staff(["Clinic staff"])
    patient(["Patient"])
    ehr(["Clinic's EHR"])
    web["<b>Web app</b> (React)<br/>staff dashboard,<br/>patient's private page"]
    api["<b>API</b> (Node.js, Express)<br/>waiting list, wait estimates,<br/>lab orders, analytics"]
    db[("<b>PostgreSQL</b><br/>patients, estimates,<br/>queued messages,<br/>audit log")]
    scheduler["<b>Scheduler</b><br/>sends due messages,<br/>refreshes estimates hourly"]
    senders["<b>Twilio</b> (SMS)<br/><b>SendGrid</b> (email)"]

    staff --> web
    patient -->|"private link"| web
    web <-->|"REST"| api
    ehr -->|"webhook"| api
    api <--> db
    db <-->|"SKIP LOCKED"| scheduler
    scheduler --> senders
    senders -.->|"text or email"| patient
```

The scheduler runs inside the API server. Messages wait in the database until it sends them, so a slow or failed text never holds up staff, and is retried. Estimates are recalculated when a service's list changes, and every hour.

### The waiting list

1. **Referral comes in.** Staff add it with the priority the referring doctor chose, A (within 3 days) to E (within a year), as in Quebec's referral system.
2. **Order is fair and visible.** Patients are seen by priority, then by referral date. Each patient's position, and how many more urgent patients wait, is the same on the staff screen and on their page.
3. **Estimates are honest.** A range of weeks, from how many patients the clinic actually saw each week (or its stated capacity until there are 4 weeks of history), allowing for more urgent referrals that will arrive and patients who leave the list. A backtest checks how often real waits land inside the range ([docs/ESTIMATES.md](docs/ESTIMATES.md)).
4. **Patients hear about real changes.** A text or email when they join, when their estimate moves enough to matter (at most weekly), when they're nearly at the top, when they're booked, and every 8 weeks to ask if they still need the appointment. Messages never name the specialty; the private link shows the rest. Patients can confirm or leave the list from their page, which moves everyone behind them up.
5. **The clinic sees how it's doing.** Waits against each priority's target, the share seen in time, patients seen per week, and whether the list is growing.

### Lab callbacks

1. **Order comes in.** Front-desk staff type it into the dashboard, or an EHR sends it to a webhook (an Epic FHIR adapter, not yet tested against Epic's sandbox, and a mock for development).
2. **Callback window.** We estimate when results will be ready and pick a two-hour window inside the clinic's callback hours, skipping weekends, statutory holidays and the clinic's closed days.
3. **Patient is told.** One SMS and/or email, in English or French, with the clinic name, the day results are expected and the callback window. It **never names the test**, and never contains results.
4. **Staff call.** The dashboard lists each day's callbacks with masked phone numbers; staff log the outcome (reached, voicemail, ...).

## Features

- **Waiting list:** services with weekly capacity, priorities A to E with provincial targets, booking and rebooking, reasons for every change (shown to the patient as plain words, never free text), a private status page per patient in English or French with no login, and a timeline of everything that happened. See [docs/WAITLIST.md](docs/WAITLIST.md).
- **Patient messages:** SMS (Twilio) and email (SendGrid), held during quiet hours (9 PM to 8 AM clinic time), retried on temporary failures, with delivery receipts from Twilio. Patients who reply STOP (or ARRET) aren't texted again unless they opt back in.
- **Scheduling:** per-clinic callback hours, closed days, and statutory holidays computed from their rules (Ontario and Quebec in full, national holidays elsewhere).
- **Dashboard:** waiting lists, callbacks, orders added by hand, analytics, staff accounts with admin and staff roles, audit log, clinic settings, data export. Every screen is in English or French (Quebec French: courriel, texto, 14 h 30), switched from the header and remembered per browser; a browser set to French opens in French.
- **EHR integration:** a webhook per EHR system, authenticated with the clinic's API key. See [docs/EHR_INTEGRATION.md](docs/EHR_INTEGRATION.md).
- **Privacy safeguards** (see [docs/PRIVACY.md](docs/PRIVACY.md)):
  - **Encryption:** contact info is encrypted in the application (AES-256-GCM).
  - **Audit trail:** reads and changes of patient data are recorded; a database trigger blocks updating or deleting records.
  - **Retention:** contact info is purged after 90 days without activity.
  - **Minimum necessary:** we never receive or store test results.

## Engineering highlights

- **Safe concurrent sending:** the scheduler claims due messages with `FOR UPDATE SKIP LOCKED`, so several servers can run without sending a message twice.
- **Idempotent ingestion:** replayed EHR messages change nothing; each event commits in one transaction with its audit records.
- **Searchable without being readable:** identifiers are matched by keyed HMAC, while contact details are encrypted with a fresh IV each time.
- **Cost-aware SMS:** French accents outside GSM-7 are folded, so texts with normal-length clinic names stay in one 160-character segment.
- **Estimates checked against outcomes:** a backtest replays simulated waiting lists and scores 349,000 estimates against when each patient was really seen. The first formula's range held only 42% of the time and was too optimistic 31.5% of the time. An 80% interval that widens with the wait (and admits "more than 2 years" when urgent referrals use all the capacity) raised that to 70%, with 91% of estimates given at joining coming true and too-optimistic misses cut to 11% ([docs/ESTIMATES.md](docs/ESTIMATES.md), `npm run backtest`). A change is only reported to the patient when it's big enough to matter, with the reason.
- **Bilingual without a library:** each part of the dashboard keeps its words in an English/French dictionary, and the French half is typed as the English one, so a missing translation fails the build. Dates, numbers and percentages follow the chosen language ("5 mars, 14 h 30", "12,5 %").
- **A believable demo:** the demo's waiting lists come from a week-by-week simulation of referrals, urgent slots, and patients seen in queue order, so the charts and estimates have six months of history behind them.
- **Tested against real services:** about 340 backend tests run on a real Postgres, and 26 Playwright tests drive the real dashboard and API (in English and French), all on every push.

### Benchmark

`cd backend && npm run bench` measures order intake and sending on its own scratch database (nothing is really sent). On a Windows laptop with Postgres in Docker, sending 1,000 messages per run:

| Scheduler workers | Messages per second | Sent twice |
|---|---|---|
| 1 | about 100 | 0 |
| 4 in parallel | about 230 to 270 | 0 |

Four workers send roughly 2.3 to 2.4 times as fast as one, and across 4,000 messages none was sent twice. Rates depend on the machine; the ratio and the zero are the point. Options: `--orders 500 --workers 8 --rounds 1`.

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
    demo/                The fictional medical centre (lab orders, and waiting lists simulated week by week)
    models/              Row shapes and conversions (Clinic, Patient, TestOrder, Notification)
    routes/              auth, users, orders, waitlist, patientStatus, closures, integrations, notifications, callLogs, analytics, admin, webhooks, demo
    services/
      ehr/               Adapter interface, Epic FHIR adapter, mock adapter, ingest pipeline
      notification/      Scheduler, message text, Twilio/SendGrid senders, callback windows, holidays
      waitlist/          Queue order, wait estimates, waiting list messages
      audit.ts           audit trail (append-only)
      crypto.ts          Encryption and keyed hashing
      retention.ts       90-day purge
      smsOptOut.ts       STOP / START handling
  tests/                 Jest tests (need Postgres running)
  Dockerfile
frontend/
  src/
    pages/               Waiting list, patient status page, Callbacks, Analytics, Audit log, Settings, Login, Register, password reset
    components/          Layout, form controls, dialogs
    api/                 API client and typed calls
    auth/                Session, idle logout
    i18n/                English and French words for every screen, and the language switch
  Dockerfile, nginx.conf.template
landing/                 Static landing page (English and French)
docs/                    API.md, WAITLIST.md, ESTIMATES.md, EHR_INTEGRATION.md, PRIVACY.md, DEPLOYMENT.md, DEMO.md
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
5. **Add an order** with the "Add order" button, or send one as if from an EHR:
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

To show Clinic Notify to a clinic, run a fully fake medical centre with history:

```bash
docker compose up -d postgres
cd backend && npm run demo        # seeds clinic_notify_demo and starts the API
cd frontend && npm run dev       # in a second terminal
```

Log in at http://localhost:3000 as `demo@example.com` / `demo-clinic-notify` (Dana Rivera, admin).

For a Quebec clinic, run `npm run demo:fr` instead. It sets up Centre médical du Plateau in Montreal, which sends messages in French and uses French test names. The admin is Julie Tremblay, with the same login.

**What's in it:** Riverside Medical Centre, in Toronto, with no EHR connection, has:
- three specialist waiting lists (rheumatology, dermatology, orthopedics) with six months of simulated history: about 250 patients waiting, some past their target, everyone with a position, an estimate, a timeline and the messages they were sent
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
- [docs/WAITLIST.md](docs/WAITLIST.md): the waiting list's principles, how estimates work, and what's out of scope
- [docs/ESTIMATES.md](docs/ESTIMATES.md): the wait estimate backtest, its method and results
- [docs/EHR_INTEGRATION.md](docs/EHR_INTEGRATION.md): EHR message formats, and what data we refuse to read
- [docs/PRIVACY.md](docs/PRIVACY.md): Canadian privacy law (PHIPA, Quebec Law 25, PIPEDA), what we store, encryption, audit trail, retention and deletion
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): building, configuring and releasing to production
- [docs/DEMO.md](docs/DEMO.md): the public demo, where each visitor gets their own fictional clinic, and how to put it online

## License

No license is granted. You are welcome to read the code; all rights are reserved.
