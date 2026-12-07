# Public demo

A live copy of Clinic Notify anyone can try, with fictional data only.

- **Your own copy:** each visitor clicks "Try the demo" (or the French button) and gets their own fictional medical centre (two weeks of lab callbacks, and three specialist waiting lists with six months of history), logged in as its admin. Nobody sees another visitor's copy, so nothing one person types is shown to the next.
- **Deleted after 24 hours:** copies are removed by a background job. Real clinics are never touched by it.
- **Never sends anything:** with `DEMO_MODE=true` the API refuses to start if any Twilio or SendGrid setting is present, and messages only go to the log.
- **Turned off:** sign-up and the emailed password reset (`POST /auth/register`, `/auth/forgot-password`, `/auth/reset-password` return 403).
- **Limits:** 10 new copies per hour per IP address, and at most 300 copies at once.

How it works: `backend/src/routes/demo.ts` and `backend/src/demo/seed.ts`; tests in `backend/tests/demo.test.ts`.

## Run it locally

```bash
docker compose up -d postgres
cd backend
# Blank provider settings win over backend/.env, which DEMO_MODE would otherwise refuse
DEMO_MODE=true DATABASE_URL=postgresql://postgres:postgres@localhost:5432/clinic_notify_demo \
  TWILIO_ACCOUNT_SID= TWILIO_AUTH_TOKEN= TWILIO_PHONE_NUMBER= SENDGRID_API_KEY= SENDGRID_FROM_EMAIL= \
  sh -c "npm run migrate && npm run dev"
# second terminal
cd frontend && VITE_DEMO_MODE=true npm run dev
```

Open http://localhost:3000 and click "Try the demo".

## Put it online

Three free pieces: a Postgres database, the API, and the dashboard. The steps below use **Neon** (database), **Render** (API) and **Cloudflare Workers** (dashboard). Free plans change often, so check each one's current limits. On Render's free plan the API goes to sleep when nobody uses it, so the first visit after a quiet spell can take about a minute.

### 1. Database (Neon)
1. Create a project at neon.tech, in a Canadian or US-East region.
2. Copy its connection string. It looks like `postgresql://user:password@host/dbname?sslmode=require`. Keep `?sslmode=require`.

### 2. API (Render)
1. New → **Web Service** → connect the GitHub repo.
2. **Root directory:** `backend`. **Runtime:** Docker (it uses `backend/Dockerfile`).
3. **Docker command:** `npm run start:migrate`, which brings the database up to date, then starts the server. (Use this exact single command: Render keeps quote marks, so a `sh -c "..."` command fails.)
4. **Environment variables:**

   | Name | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DEMO_MODE` | `true` |
   | `DATABASE_URL` | the Neon connection string |
   | `JWT_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"` |
   | `ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
   | `APP_URL` | the dashboard's address from step 3, e.g. `https://clinic-notify-demo.<you>.workers.dev` |
   | `CORS_ORIGIN` | the same address |

   Leave every `TWILIO_*` and `SENDGRID_*` setting out.
5. Deploy, then open `https://<your-api>.onrender.com/health`. It should say `"status":"ok"`.

### 3. Dashboard (Cloudflare Workers)
Cloudflare now sets up new projects as Workers. `frontend/wrangler.jsonc` makes the Worker serve the built dashboard.

1. Workers & Pages → Create application → From Git repository → GitHub → pick **clinic-notify** (not an archive or other repo).
2. **Project name:** `clinic-notify-demo`. **Root directory** (under advanced settings): `frontend`.
3. **Build command:** `npm run build`. **Deploy command:** `npx wrangler deploy`.
4. **Build variables** (these are compiled into the dashboard, so they must be *build* variables):

   | Name | Value |
   |---|---|
   | `VITE_API_URL` | `https://<your-api>.onrender.com/api/v1` |
   | `VITE_DEMO_MODE` | `true` |
   | `VITE_IDLE_TIMEOUT_MINUTES` | `60` (visitors shouldn't be logged out while exploring) |
   | `NODE_VERSION` | `22` |

5. Deploy. The address ends in `.workers.dev`. Set `APP_URL` and `CORS_ORIGIN` on Render to exactly that address (no trailing slash), and let Render redeploy.

Then open the dashboard address and click "Try the demo". That address is the **Live** link for your resume and README.
