# Clinic Notify

**Standardized patient notification system for medical clinics.** Clinics know when results will be ready. Patients know when to expect the call.

## Problem

Medical Offices provide unambiguos call times to patients regarding wait times, and appointment dates/

## Solution

Clinic Notify integrates with medical EHRs (Epic, Cerner, eClinicalWorks) to:

1. **Predict when test results will be ready** based on test type and lab processing time
2. **Schedule staff callbacks** intelligently and batch them
3. **Notify patients proactively** with exact callback windows (e.g., "Oct 7, 10 AM - 12 PM")
4. **Reduce inbound calls** — patients know when to expect contact
5. **Improve satisfaction** — transparent, clear communication

## Features

### For Clinics

- **Dashboard:** Manage test schedules, batch notifications, view real-time status
- **EHR Integration:** Connect Epic, Cerner, or other systems via OAuth + FHIR
- **Scheduling:** Auto-batches callbacks, suggests optimal call times
- **Analytics:** Track callback success rate, missed notifications, patient feedback
- **HIPAA Compliant:** Minimal data access, encrypted storage, full audit logs

### For Patients

- **SMS Notification:** "Your [TestName] results will be ready by Oct 7. We'll call you between 10 AM - 12 PM."
- **Email:** Detailed info + link to secure portal
- **Portal Integration:** Real-time status updates in existing patient portals
- **Confirmation:** Reply to confirm receipt, reschedule if needed

## Tech Stack

### Backend

- **Runtime:** Node.js + TypeScript
- **Framework:** Express.js
- **Database:** PostgreSQL (HIPAA-compliant)
- **EHR Integration:** HL7 FHIR (Epic), HL7 v2 (Cerner)
- **Messaging:** Twilio (SMS), SendGrid (Email)
- **Deployment:** Docker + AWS ECS

### Frontend

- **Framework:** React + TypeScript
- **UI Library:** Tailwind CSS
- **State Management:** React Query
- **Charts:** Recharts

### Infrastructure

- **Database:** AWS RDS PostgreSQL (encrypted, automated backups)
- **Backend:** AWS ECS (containerized)
- **Frontend:** Vercel (static hosting)
- **Secrets:** AWS Secrets Manager

## Project Structure

```
clinic-notify/
├── backend/
│   ├── src/
│   │   ├── server.ts              # Express server entry point
│   │   ├── middleware/
│   │   │   ├── auth.ts            # JWT + API key validation
│   │   │   ├── hipaa.ts           # HIPAA compliance (encryption, logging)
│   │   │   └── errorHandler.ts
│   │   ├── routes/
│   │   │   ├── auth.ts            # Clinic signup/login, API keys
│   │   │   ├── integrations.ts    # EHR setup + webhook handlers
│   │   │   ├── notifications.ts   # Schedule, send, track notifications
│   │   │   ├── analytics.ts       # Dashboard analytics
│   │   │   └── admin.ts           # HIPAA audit logs, data management
│   │   ├── services/
│   │   │   ├── ehr/
│   │   │   │   ├── epic.ts        # Epic FHIR integration
│   │   │   │   ├── cerner.ts      # Cerner HL7 v2 integration
│   │   │   │   └── adapter.ts     # Abstract EHR interface
│   │   │   ├── notification/
│   │   │   │   ├── scheduler.ts   # Schedule callbacks
│   │   │   │   ├── twilio.ts      # SMS service
│   │   │   │   ├── sendgrid.ts    # Email service
│   │   │   │   └── tracker.ts     # Delivery status
│   │   │   ├── database.ts        # PostgreSQL connection + queries
│   │   │   └── crypto.ts          # PHI encryption/decryption
│   │   ├── models/
│   │   │   ├── Clinic.ts
│   │   │   ├── Patient.ts
│   │   │   ├── TestOrder.ts
│   │   │   └── Notification.ts
│   │   └── config/
│   │       ├── env.ts             # Environment variables
│   │       └── logger.ts          # Structured logging (audit trail)
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example
│   └── docker/
│       ├── Dockerfile
│       └── docker-compose.yml
├── frontend/
│   ├── src/
│   │   ├── index.tsx
│   │   ├── pages/
│   │   │   ├── Dashboard.tsx      # Main clinic dashboard
│   │   │   ├── Onboarding.tsx     # EHR setup flow
│   │   │   ├── Analytics.tsx      # Call success rates, timing
│   │   │   └── AuditLogs.tsx      # HIPAA audit trail
│   │   ├── components/
│   │   │   ├── ScheduleForm.tsx   # Test schedule input
│   │   │   ├── NotificationCard.tsx
│   │   │   ├── StatusTable.tsx    # Patient notification status
│   │   │   └── charts/
│   │   │       ├── CallTimings.tsx
│   │   │       └── SuccessRate.tsx
│   │   └── api/                   # API client
│   │       └── client.ts
│   ├── package.json
│   ├── tailwind.config.js
│   └── .env.example
├── docs/
│   ├── API.md                     # API documentation
│   ├── HIPAA.md                   # HIPAA compliance guide
│   ├── EHR_INTEGRATION.md         # How to integrate with Epic, Cerner
│   ├── DEPLOYMENT.md              # AWS deployment steps
│   └── BAA_TEMPLATE.md            # Business Associate Agreement
├── .gitignore
└── docker-compose.yml             # Local dev environment
```

## Getting Started

### Prerequisites

- Node.js 18+
- PostgreSQL 13+
- Docker + Docker Compose (optional, for local development)
- Twilio account (SMS)
- SendGrid account (Email)
- AWS account (deployment)

### Local Development

1. **Clone the repo**

   ```bash
   git clone https://github.com/yourusername/clinic-notify.git
   cd clinic-notify
   ```

2. **Set up backend**

   ```bash
   cd backend
   npm install
   cp .env.example .env
   # Fill in .env with your credentials
   npm run dev
   ```

3. **Set up frontend**

   ```bash
   cd ../frontend
   npm install
   cp .env.example .env
   npm start
   ```

4. **Set up database**

   ```bash
   docker-compose up -d postgres
   npm run migrate
   ```

5. **Test the integration**
   - Dashboard: http://localhost:3000
   - API: http://localhost:5000

## HIPAA & Compliance

**Data Access:**

- ✅ Patient phone, email, test type, turnaround time
- ❌ Test results, diagnoses, medications, SSN

**Security:**

- All PHI encrypted at rest (AES-256)
- TLS 1.2+ in transit
- Audit logs for every read/write
- 90-day data retention (then purged)

**Legal:**

- Business Associate Agreement required
- Liability insurance recommended
- Annual security audits

See `docs/HIPAA.md` for detailed compliance checklist.

## License

MIT

---
