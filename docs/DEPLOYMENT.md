# Deployment

How to build, configure and release Clinic Notify. What exists today is two Docker images and a way to run them locally; the hosting setup itself (AWS or other) is not built yet. This document lists what that setup must provide.

## What gets deployed

| Piece | Image | Notes |
|-------|-------|-------|
| API | `backend/Dockerfile` | Node.js on port 5000, runs as a non-root user. Also runs the background jobs: the message scheduler (every minute) and the 90-day purge (every 6 hours). |
| Migrations | the API image, command `npm run migrate:prod` | Run once per release, before the new API starts. |
| Dashboard | `frontend/Dockerfile` | Static files served by nginx on port 8080, non-root, with security headers. |
| Database | Managed PostgreSQL 16 (e.g. AWS RDS) | Not in an image. |

Running more than one API container is safe: the scheduler and the purge lock rows (`FOR UPDATE SKIP LOCKED`), so nothing is sent or purged twice.

## Before the first real patient

These are legal and account steps the code can't do for you:

- [ ] **Agreements signed** with every vendor that touches patient data: the hosting provider, the SMS provider and the email provider. See [PRIVACY.md](PRIVACY.md#vendors).
- [ ] **A Canadian sending number** (or, for US numbers, Twilio A2P 10DLC registration: US carriers block unregistered business texting).
- [ ] **A written agreement with each clinic**, reviewed by a Canadian health privacy lawyer.
- [ ] **A security review** of the deployed system.

## Configuration

The API reads its settings only from environment variables. In production, store them in a secrets manager (e.g. AWS Secrets Manager) and inject them into the container; never bake them into an image or commit them.

The API **refuses to start in production** if any of these are missing, or if a secret is weak or a URL isn't `https://`:

| Variable | What it is |
|----------|-----------|
| `DATABASE_URL` | Postgres connection string. Add `?sslmode=require` for a managed database. |
| `JWT_SECRET` | 32+ random characters. Changing it logs everyone out. |
| `ENCRYPTION_KEY` | 32 random bytes, base64. **Losing it means losing every patient's contact info**, so back it up separately from the database. Changing it makes existing data unreadable (there is no key rotation yet). |
| `PUBLIC_BASE_URL` | The API's public `https://` address. Twilio calls back here. |
| `APP_URL` | The dashboard's `https://` address. Password reset links point here. |
| `CORS_ORIGIN` | The dashboard's origin, exactly (e.g. `https://app.clinicnotify.com`). |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | SMS sending, and verifying Twilio's webhooks. |
| `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL` | Email sending (patient messages and password reset). |

Optional, with defaults: `PORT` (5000), `LOG_LEVEL` (info), `JWT_EXPIRY` (7d), `DEFAULT_TURNAROUND_HOURS` (48), `NOTIFICATION_RETRY_ATTEMPTS` (3), `NOTIFICATION_RETRY_DELAY_MINUTES` (30), `SCHEDULER_INTERVAL_SECONDS` (60). `NODE_ENV=production` is set by the image.

The dashboard is configured at build time and start time:
- **`VITE_API_URL` (build argument):** the API URL including `/api/v1`. It's compiled in, so build once per environment.
- **`VITE_IDLE_TIMEOUT_MINUTES` (build argument, optional):** the staff idle logout, default 15.
- **`API_ORIGIN` (container environment):** the API's origin, for the Content-Security-Policy header.

## What the hosting setup must provide

- **HTTPS:**
  - **At the load balancer, for both the API and the dashboard.** The API trusts one proxy hop (`trust proxy`) so it sees the real client IP and protocol. That matters for rate limits and for verifying Twilio signatures.
  - **The database is not public:** only the API can reach it.
- **Health checks:** `GET /health` on the API returns 503 when the database is unreachable. Both images also define a Docker `HEALTHCHECK`.
- **Logs:**
  - **Stdout:** the API writes to stdout, so ship it to your log service.
  - **Log files are lost on restart:** in production it also writes files under `/app/logs`, including the audit log `audit.log`. A container's disk is lost when it's replaced, so either mount durable storage there or rely on the database copy of the audit trail (the `audit_trail` table) plus shipped stdout.
- **Backups:**
  - **Database:** automated, encrypted backups with point-in-time recovery, tested by restoring.
  - **Audit records:** must be kept 6 years, including in backups.
- **Twilio console:** set the sending number's webhooks:
  - **"A message comes in":** `PUBLIC_BASE_URL/api/v1/webhooks/twilio/inbound` (handles STOP)
  - **Delivery status:** handled automatically. Each message asks for receipts at `PUBLIC_BASE_URL/api/v1/webhooks/twilio/status`.

## Releasing

1. **Check CI is green** for the commit you're releasing. GitHub Actions runs:
   - the backend tests
   - the browser tests
   - the dashboard build
   - both image builds

   Locally: `cd backend && npm test`, then `cd frontend && npm run e2e && npm run build`.
2. **Build both images** and tag them with the release.
3. **Run migrations** with the new API image: `npm run migrate:prod`. Migrations only add things, so the previous release keeps working against the new schema while the rollout happens.
4. **Roll out the API, then the dashboard.**
5. **Check** `GET /health`, then log in to the dashboard.

## Checking a release on your own machine

`docker-compose.prod-local.yml` runs the production images with a local database and **fake** credentials:

```bash
docker compose -f docker-compose.prod-local.yml up --build
# Dashboard: http://localhost:8080    API: http://localhost:5001/health
docker compose -f docker-compose.prod-local.yml down -v     # stop and wipe
```

It's for checking that the images build, migrate, start and talk to each other.
- **No EHR mock:** the mock adapter is disabled in production mode, so orders can't be sent in this setup.
- **No real messages:** Twilio and SendGrid are configured with fake keys, and nothing is actually sent.
