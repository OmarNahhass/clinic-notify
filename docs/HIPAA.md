# HIPAA Guide

## Current status

**Clinic Notify is pre-launch and has not yet handled real patient data.** It is built and run by one person.

The software includes the technical safeguards HIPAA expects (below). The legal and operational pieces are still being put in place, and **no real patient data will be accepted until they are done**:

- **Vendor BAAs:** not signed yet, with the hosting provider, Twilio (SMS) or SendGrid (email).
- **Your BAA:** the Business Associate Agreement Clinic Notify will sign with your clinic is being prepared, and will be reviewed by a healthcare lawyer.
- **Production hosting:** not set up yet.
- **SOC 2:** not started (see the FAQ).

This document is updated as each item is completed.

## Data Handling

### What We Store (Minimal)
- **Patient contact info:** phone number, email address and name, each encrypted.
- **EHR patient id:** only as a keyed hash, used to recognize the same patient on the next order. The raw id is never stored.
- **Test order:** the EHR order id, test type (e.g. "Complete Blood Count"), ordered time, and expected-ready and resulted times.
- **Notifications:** status (pending, sent, delivered, failed, cancelled), channels, send times and the callback window.
- **Callback outcomes:** reached, voicemail, no answer, wrong number or other. Never notes.

Test types are shown to clinic staff only. Patient messages never name the test.

### What We DO NOT Store
- ❌ Test results or values
- ❌ Diagnosis codes
- ❌ Medications
- ❌ Social Security Numbers
- ❌ Medical record numbers (clinic keeps their own)
- ❌ Provider notes
- ❌ Clinical impressions
- ❌ Insurance information

## Security Controls (built into the software)

### Encryption at Rest
- **Algorithm:** AES-256-GCM, which also detects tampering. Each value gets a fresh random IV.
- **Where:** in the application, before data reaches the database. The database only ever holds ciphertext for the patient's name, phone and email, so a database dump or backup alone doesn't reveal them.
- **Identifiers:** EHR patient ids are stored as an HMAC-SHA256 hash with a secret key, not encrypted, so they can be matched but not read back.
- **Key Management:** `ENCRYPTION_KEY`, kept in the hosting provider's secrets manager in production. Losing the key means losing access to the encrypted data, so it must be backed up securely.

### Encryption in Transit
- **HTTPS only:** in production, the server refuses to start unless its public addresses are `https://`. TLS itself is provided by the hosting provider's load balancer, which will be configured for TLS 1.2 or newer.
- **HSTS:** both the API and the dashboard send HTTP Strict-Transport-Security, so browsers only ever connect over HTTPS.

### Access Control
- **Authentication:**
  - **Dashboard logins:** JWT, 7-day expiry, HS256 only.
  - **EHR systems:** API keys. Only a hash of each key is stored.
  - **Passwords:** hashed with bcrypt.
  - **Idle logout:** the dashboard logs staff out after 15 minutes without activity.
- **Accounts:** every staff member has their own login, so the audit trail names who did what.
  - **Admins** invite and deactivate staff, replace the API key, view the audit log, export data and delete patient data.
  - **Staff** work callbacks and view analytics.
  - **Deactivation** ends a person's access immediately, and a clinic can never lose its last admin.
- **Clinic Isolation:** each clinic only sees its own data. Another clinic's records return the same "not found" as records that don't exist.
- **Masking:** the dashboard API masks phone numbers and emails (`***-***-0142`) and never returns patient names.
- **Rate Limiting:**
  - **Login:** 10 failed attempts per 15 minutes per IP.
  - **Registration:** 5 per hour per IP.
  - **Password reset:** 10 requests per hour per IP.
- **Provider webhooks:** Twilio callbacks must carry a valid signature.

### Audit Logging
Every read and change of PHI is logged. That covers:
- staff viewing notifications or the audit log
- EHR messages creating or updating patients
- the scheduler reading contact info to send a message
- deletions, data exports and the 90-day purge

Each change is recorded together with the change itself, so a change can't exist without its audit record.

```json
{
  "occurredAt": "2026-10-05T12:00:00.000Z",
  "actorType": "system",
  "actorId": "notification-scheduler",
  "action": "read",
  "resource": "patient",
  "resourceId": "91d2...",
  "newValue": { "purpose": "send_notification", "notification_id": "a83b..." },
  "ipAddress": null
}
```

- **Redacted when written:** PHI fields appear only as `"[encrypted]"` and secrets as `"[redacted]"`. The log shows that a field changed, never its value.
- **Append-only:** a database trigger blocks any update or delete of audit rows.
- **Two copies:** each record goes to the `audit_trail` table and, in production, to `logs/audit.log`. That log starts a new file every 50 MB, and old files are never deleted.
- **Clinic access:** admins can view their clinic's trail in the dashboard (Audit log), and download it (Settings → Export your data).

**Retention:** 6 years minimum (per HIPAA). Audit records are never purged.

### Security Event Logging
The application logs security events: failed logins, rate-limit hits, invalid webhook signatures and invalid reset links.

Automated alerting on these events is **planned**, and will be set up together with production hosting. Until then, they are reviewed manually.

### Automated Testing
Every code change runs over 200 automated backend tests and a set of browser tests before it can be released. These include checks that:
- patient details never appear in logs, exports or API responses
- clinics can't see each other's data
- staff can't reach admin-only actions

## Business Associate Agreement (BAA)

A BAA is the contract HIPAA requires before a clinic shares patient data with an outside service like Clinic Notify.

- **Before any patient data:** Clinic Notify will sign a BAA with each clinic before it handles any of that clinic's patient data. The agreement is being prepared with a healthcare lawyer. Contact us (below) to review it.
- **Vendors:** Clinic Notify will also sign a BAA with each vendor that handles patient data on its behalf (see Third-Party Vendors). Clinics don't need their own agreements with those vendors.

### What We Commit To
✅ Implement and maintain the safeguards described in this document
✅ Limit access to patient data to what the service needs
✅ Encrypt patient data at rest and in transit
✅ Keep audit logs for 6 years
✅ Report breaches as HIPAA requires (see below)
✅ Cooperate with HIPAA investigations
✅ Return or delete your data when the agreement ends

### What Your Clinic Commits To
✅ Only access data for legitimate purposes
✅ Notify patients of breaches when required
✅ Implement administrative safeguards
✅ Train staff on HIPAA compliance
✅ Have a breach response plan
✅ Don't resell PHI

## Data Breach Response

If we discover a breach of your patients' data, we will:

1. **Act immediately:**
   - contain it (revoke access, rotate keys, take affected systems offline if needed)
   - preserve the audit logs
   - work out which records and fields were affected
2. **Notify your clinic** by email and phone **without unreasonable delay**. HIPAA sets the outer limit for this at 60 days after discovery. Our aim is to tell you within days, not weeks.
3. **Tell you what we know:** what happened, which patients and data were involved, and what we've done. We'll then support you with the patient and regulator notifications HIPAA requires of your clinic.

**Your Clinic's Role** (HIPAA's requirements for covered entities):
- Notify affected patients without unreasonable delay, and no later than 60 days after discovery.
- Report to HHS (Health & Human Services): within 60 days if 500 or more people are affected, otherwise in an annual report.
- Document everything.

## Security Features

### In the Software Today
- [x] **Encryption:** AES-256-GCM for patient name, phone and email
- [x] **Access Control:** Per-person logins with admin/staff roles; each clinic isolated to its own data
- [x] **Audit Logs:** All reads/writes logged, append-only, 6-year retention
- [x] **Authentication:** JWT + hashed API keys; bcrypt passwords; idle logout
- [x] **Password Policy:** 12–72 characters, login rate-limited
- [x] **Data Retention:** Contact info purged after 90 days without activity
- [x] **Data Export:** Admins can download all clinic data at any time
- [x] **Automated Tests:** Run on every change

### Before the First Real Patient (not done yet)
- [ ] **Vendor BAAs:** Signed with the hosting provider, Twilio and SendGrid
- [ ] **Clinic BAA:** Reviewed by a healthcare lawyer
- [ ] **Production Hosting:** HTTPS, encrypted database with automated backups, secrets manager
- [ ] **Monitoring:** Alerts on security events and downtime
- [ ] **Incident Plan:** Written breach response steps
- [ ] **Security Review:** An independent review of the code and the hosting setup

### Ongoing (once live)
- [ ] **Updates:** Dependency and security updates reviewed every month, urgent fixes as soon as possible
- [ ] **Backup Testing:** Restore from backup tested regularly
- [ ] **Penetration Testing:** By an outside firm, as the service grows

## Data Deletion & Retention

### What deletion removes
Both automatic and manual deletion wipe the same fields:
- the patient's name, phone and email
- the hashed EHR patient id

The patient is then marked deleted, and any pending notification for them is cancelled.

**What's kept:** test orders, notification history and callback outcomes. They're kept for the clinic's analytics, and without contact info or the EHR id they no longer identify anyone. Audit logs are NOT deleted (required by HIPAA); every deletion is itself audited.

Deletion is not an opt-out. If the EHR sends a new order for the same person later, they're enrolled again as a new patient.

**Text opt-outs are kept.** When a patient replies STOP, we keep a keyed hash of their phone number (never the number itself) so we never text it again. That record survives patient deletion and the 90-day purge on purpose: forgetting it would mean texting someone who asked us to stop. A reply of START removes it.

### Automatic Deletion (90 days)
A background job (every 6 hours) purges a patient once nothing has happened for them in 90 days. That means no pending notification, and no test order, notification change, callback or contact update in that time. A patient with a new order keeps their contact info until 90 days after that order is finished.

### Manual Deletion
Admins can delete a patient's data at any time from the Callbacks screen ("Delete patient data"), or through the API:

```bash
DELETE /api/v1/admin/patients/{patient_id}
Authorization: Bearer <dashboard login token>

# Response: 204 No Content (also if the patient was already deleted)
```

## Compliance Checklist for Clinics

Before launching, ensure:

- [ ] **Legal:** BAA signed with Clinic Notify
- [ ] **Training:** Staff trained on HIPAA (annual)
- [ ] **Policies:** Written information security policy
- [ ] **Incident Plan:** Breach response documented
- [ ] **Access Controls:** Only authorized staff have logins; deactivate people who leave
- [ ] **Monitoring:** Audit log reviewed regularly (monthly+)
- [ ] **Encryption:** Confirmed the dashboard address starts with https://
- [ ] **Retention:** Understand the 90-day deletion policy

## Third-Party Vendors

Clinic Notify will use these vendors. Each handles patient data only on Clinic Notify's behalf, and each must sign a BAA first.

| Vendor | Purpose | BAA status |
|--------|---------|-----------|
| Hosting provider (AWS or similar, to be decided) | Servers, database, secrets | Not signed yet: required before launch |
| Twilio | SMS | Not signed yet: required before launch |
| SendGrid (or another email provider) | Email | Not signed yet: required before launch |

## Frequently Asked Questions

**Q: Do you encrypt patient names?**
Yes. Name, phone and email are encrypted with AES-256-GCM before they reach the database.

**Q: How long do you keep data?**
Patient contact info is deleted after 90 days without activity, or any time you delete the patient. Audit logs are kept 6 years.

**Q: What if there's a data breach?**
We contain it, then notify you without unreasonable delay (and within HIPAA's 60-day limit), and support your notifications. See Data Breach Response.

**Q: Can patients request their data?**
Clinics handle patient data requests. Admins can download all of the clinic's Clinic Notify data at any time (Settings → Export your data): orders, messages, logged calls, staff and the audit log, as CSV files. The export leaves out patient names and contact details, which the clinic already holds in its EHR.

**Q: Do you sell or share patient data?**
No. We only use PHI to provide the notification service. No marketing, no analytics, no third-party access beyond the vendors listed above.

**Q: What if I want to stop using Clinic Notify?**
- **Your data:** download everything from Settings → Export your data at any time.
- **Deletion:** when the agreement ends, we delete your clinic's data on request and confirm in writing. Audit records are the exception: HIPAA requires us to keep them for 6 years.

**Q: Are you SOC 2 certified?**
No. SOC 2 is an independent security audit. It isn't required by HIPAA, and we haven't started one yet; we may pursue it as the service grows. The safeguards in this document are what's in place today.

**Q: How fast do you respond to problems?**
Clinic Notify is run by one person.
- **Security issues and suspected breaches:** handled first.
- **Everything else:** answered within one business day.

## Reporting a Security Issue

If you discover a vulnerability, email **[CONTACT EMAIL TO BE ADDED]** rather than reporting it publicly.

Include:
- Description of vulnerability
- Steps to reproduce
- Impact assessment
- Your contact info

We'll acknowledge it within one business day and tell you how we plan to fix it.

---

**For questions, contact:** [CONTACT EMAIL TO BE ADDED]
