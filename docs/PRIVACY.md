# Privacy and Security Guide

For clinics in Canada considering Clinic Notify, and for anyone reviewing how it handles patient information.

> **Not legal advice.** This guide explains how Clinic Notify is built and how we understand the laws that apply to it.
> It hasn't been reviewed by a lawyer yet (see [Current status](#current-status)). Points we still need a lawyer to confirm
> are marked **To confirm**.

## Current status

**Clinic Notify is pre-launch and has not yet handled real patient data.** It is built and run by one person.

The software has the technical safeguards described below. The legal and operational pieces are still being put in place,
and **no real patient data will be accepted until they are done**:

- **Agreement with your clinic:** being prepared, and will be reviewed by a Canadian health privacy lawyer.
- **Vendor agreements:** not in place yet with the hosting provider, the SMS provider or the email provider.
- **Production hosting:** not set up yet. The plan is to host in Canada (see [Where data is stored](#where-data-is-stored)).
- **Privacy impact assessment:** not done yet. Required before Quebec patients' data leaves Quebec.
- **Independent security review:** not done yet.

This document is updated as each item is completed.

## Which laws apply

Which law applies depends mostly on **where your clinic is**, because the clinic is responsible for its patients'
information and Clinic Notify works on the clinic's behalf.

### Ontario: PHIPA

The *Personal Health Information Protection Act* (PHIPA) covers health information held by "health information custodians",
which include physicians and clinics.

- **Our role:** Clinic Notify sends messages for your clinic using your patients' contact details, so under PHIPA we act as
  your **agent**. We may only use patient information to provide the service you asked for, as your instructions and our
  agreement allow. **To confirm:** whether we're best described as an agent, an "electronic service provider", or both.
- **Consent:** telling a patient when to expect a call about their own test is part of providing their care, which PHIPA
  generally allows on the patient's implied consent. The "Add order" form also asks staff to confirm the patient agreed
  to be contacted by text or email.
- **Breaches:** we tell your clinic at the first reasonable opportunity. The clinic then notifies affected patients, and in
  the cases PHIPA's regulations set out, the Information and Privacy Commissioner of Ontario (IPC).

### Quebec: Law 25 and the health information act

Quebec clinics are covered by Quebec's private-sector privacy law as updated by **Law 25**. Many are also covered by the
*Act respecting health and social services information* (in force since July 2024). **To confirm:** which of the two
applies to which kinds of clinics.

What matters in practice:

- **Written agreement:** a clinic that has an outside service handle patient information must have a written contract
  setting out how it's protected. Ours will cover this.
- **Information leaving Quebec:** before patient information is sent outside Quebec (to another province or another
  country), the clinic must do a **privacy impact assessment** and have a written agreement covering it. Today our SMS and
  email providers are in the United States, so this applies. See [Where data is stored](#where-data-is-stored).
- **Person in charge of privacy:** every business must name someone responsible for personal information, and publish
  their title and contact details. For Clinic Notify that is the founder, reachable at hello@clinicnotify.ca.
- **Confidentiality incidents:** we tell your clinic promptly. Incidents that present a risk of serious injury must be
  reported to the Commission d'accès à l'information (CAI) and to the people affected, and every incident is recorded in a
  register.
- **Language:** patient messages are available in French (see [Messages to patients](#messages-to-patients)).

### Federal: PIPEDA

The *Personal Information Protection and Electronic Documents Act* (PIPEDA) covers businesses' handling of personal
information in provinces without their own equivalent law. Ontario's PHIPA and Quebec's law take its place for patient
information, but PIPEDA can still apply to Clinic Notify's own business records, such as staff logins and clinic contacts.
**To confirm:** exactly where the line falls for us.

- **Breaches under PIPEDA:** reported to the Office of the Privacy Commissioner of Canada and the people affected when there's a
  "real risk of significant harm". Every breach is recorded and the record is kept for at least 2 years.

### Text messages and CASL

Canada's anti-spam law (CASL) covers commercial messages. A clinic telling its own patient when to expect a call about their
test isn't marketing, so we understand CASL doesn't apply to it. **To confirm.** Every text still says how to stop them
(STOP, or ARRET in French), and we never send marketing to patients.

### Other provinces

We haven't reviewed the laws of other provinces yet (for example Alberta's *Health Information Act* or B.C.'s rules).
Talk to us before using Clinic Notify outside Ontario and Quebec.

## Where data is stored

| What | Where today | Plan before launch |
|------|-------------|--------------------|
| Database and servers (all patient contact details, encrypted) | Not set up yet | A Canadian data centre, e.g. AWS in Montreal (ca-central-1) |
| Text messages | Twilio, United States | Twilio, or a Canadian SMS provider. **Decision open** |
| Emails | SendGrid, United States | SendGrid, or a Canadian email provider. **Decision open** |

- **What the providers see:** each text or email passes through the provider, so it sees the patient's phone number or email
  address and the message. The message itself contains only the clinic's name and phone number, when results are expected
  and when the clinic will call. It never includes the test, the result or the patient's name. Providers keep their own
  delivery records for a period set in their terms.
- **Why it matters:** Ontario doesn't forbid storing health information outside Canada, but many clinics expect it to stay in
  Canada. Quebec requires a privacy impact assessment first. Information held by US companies can also be subject to US law.
  Choosing Canadian providers for texts and email would remove these questions, and is being looked at.

## Messages to patients

- **Content:** the clinic's name, the day results are expected, the callback window (for example "Thu, Oct 1, 10 AM - 12 PM"),
  the clinic's phone number, and how to opt out. Never the test, the result, or the patient's name: texts appear on lock screens.
- **Language:** English or French. Each clinic picks a default, and each patient can have their own.
- **Quiet hours:** messages are only sent 8 AM to 9 PM clinic time. Anything due overnight waits until morning.
- **Opting out:** a patient who replies STOP or ARRET (or STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, OPTOUT, REVOKE, ARRÊT)
  gets no more texts from Clinic Notify. Email still goes out if they have one, and staff see that they opted out and should call.

## Data handling

### What we store (the minimum)
- **Patient contact details:** phone number, email address and name, each encrypted.
- **Patient identifier:** the EMR patient ID or the chart number, only as a keyed hash, used to recognize the same patient on the
  next order. The ID itself is never stored.
- **Patient's language:** English or French, if the patient chose one.
- **Test order:** an order number, the test type (for example "Lipid profile"), when it was ordered and when results are expected.
- **Messages:** status (waiting, sent, delivered, failed, cancelled), channels, send times and the callback window.
- **Call outcomes:** reached, voicemail, no answer, wrong number or other. Never notes.

Test types are shown to clinic staff only. Patient messages never name the test.

### What we don't store
- ❌ Test results or values
- ❌ Diagnoses
- ❌ Medications
- ❌ Health card numbers
- ❌ Chart numbers or EMR IDs in readable form (only as a keyed hash)
- ❌ Provider notes or clinical impressions
- ❌ Insurance information

## Security controls (built into the software)

### Encryption at rest
- **Algorithm:** AES-256-GCM, which also detects tampering. Each value gets a fresh random IV.
- **Where:** in the application, before data reaches the database. The database only ever holds ciphertext for the patient's
  name, phone and email, so a database dump or backup alone doesn't reveal them.
- **Identifiers:** EMR patient IDs and chart numbers are stored as an HMAC-SHA256 hash with a secret key, not encrypted, so they
  can be matched but not read back.
- **Key management:** `ENCRYPTION_KEY`, kept in the hosting provider's secrets manager in production. Losing the key means losing
  access to the encrypted data, so it must be backed up securely.

### Encryption in transit
- **HTTPS only:** in production, the server refuses to start unless its public addresses are `https://`. TLS itself is provided
  by the hosting provider's load balancer, which will be configured for TLS 1.2 or newer.
- **HSTS:** both the API and the dashboard send HTTP Strict-Transport-Security, so browsers only ever connect over HTTPS.

### Access control
- **Authentication:**
  - **Dashboard logins:** JWT, 7-day expiry, HS256 only.
  - **EMR systems:** API keys. Only a hash of each key is stored.
  - **Passwords:** hashed with bcrypt.
  - **Idle logout:** the dashboard logs staff out after 15 minutes without activity.
- **Accounts:** every staff member has their own login, so the audit trail names who did what.
  - **Admins** invite and deactivate staff, replace the API key, change the clinic's details and message language, view the
    audit log, export data and delete patient data.
  - **Staff** add orders, work callbacks and view analytics.
  - **Deactivation** ends a person's access immediately, and a clinic can never lose its last admin.
- **Clinic isolation:** each clinic only sees its own data. Another clinic's records return the same "not found" as records
  that don't exist.
- **Masking:** the dashboard masks phone numbers and emails (`***-***-0142`) and never shows patient names. Staff find the
  patient by order number, in the EMR or on the chart.
- **Rate limiting:**
  - **Login:** 10 failed attempts per 15 minutes per IP.
  - **Registration:** 5 per hour per IP.
  - **Password reset:** 10 requests per hour per IP.
- **Provider webhooks:** Twilio callbacks must carry a valid signature.

### Audit logging
Every read and change of patient information is logged. That covers:
- staff viewing callbacks or the audit log
- orders creating or updating patients, whether from an EMR or typed in by staff
- the scheduler reading contact details to send a message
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

- **Redacted when written:** patient fields appear only as `"[encrypted]"` and secrets as `"[redacted]"`. The log shows that a
  field changed, never its value.
- **Append-only:** a database trigger blocks any update or delete of audit rows.
- **Two copies:** each record goes to the `audit_trail` table and, in production, to `logs/audit.log`. That log starts a new
  file every 50 MB, and old files are never deleted.
- **Clinic access:** admins can view their clinic's trail in the dashboard (Audit log), and download it (Settings → Export
  your data).

**Retention:** audit records are kept for at least 6 years and never purged. No Canadian law we know of sets a shorter
minimum for this; 6 years is our own policy.

### Security event logging
The application logs security events: failed logins, rate-limit hits, invalid webhook signatures and invalid reset links.

Automated alerting on these events is **planned**, and will be set up together with production hosting. Until then, they are
reviewed manually.

### Automated testing
Every code change runs over 250 automated backend tests and a set of browser tests before it can be released. These include
checks that:
- patient details never appear in logs, exports or API responses
- clinics can't see each other's data
- staff can't reach admin-only actions

## Our agreement with your clinic

Before Clinic Notify handles any of your patients' information, we sign a written agreement with your clinic. It's being
prepared with a Canadian health privacy lawyer; email hello@clinicnotify.ca to review the draft.

### What we commit to
✅ Use your patients' information only to send the notifications you ask for
✅ Keep the safeguards described in this document
✅ Limit access to patient information to what the service needs
✅ Encrypt patient information at rest and in transit
✅ Keep audit logs for at least 6 years
✅ Tell you about any breach at the first reasonable opportunity, and help you with your notifications
✅ Have each vendor that handles your patients' information sign an agreement with the same protections
✅ Return or delete your data when the agreement ends

### What your clinic commits to
✅ Only collect contact details from patients who agreed to be contacted this way
✅ Give logins only to staff who need them, and deactivate people who leave
✅ Use Clinic Notify data only for patient care and running the clinic
✅ Notify patients and regulators of breaches when your province's law requires it
✅ Do your privacy impact assessment before Quebec patients' information leaves Quebec (Quebec clinics)

## Privacy breaches

If we discover that your patients' information was lost, stolen, or seen or used without authorization, we will:

1. **Act immediately:**
   - contain it (revoke access, rotate keys, take affected systems offline if needed)
   - preserve the audit logs
   - work out which records and fields were affected
2. **Tell your clinic** by email and phone at the first reasonable opportunity, meaning within days, not weeks.
3. **Tell you what we know:** what happened, which patients and information were involved, and what we've done. We then help
   you with the notifications your province requires (see below), and record the incident in our breach register.

**Your clinic's role:**
- **Ontario:** notify affected patients at the first reasonable opportunity. Report to the IPC in the cases set out in PHIPA's
  regulations, and include breaches in your annual statistics report to the IPC.
- **Quebec:** report incidents that present a risk of serious injury to the CAI and to the people affected, and keep a
  register of all confidentiality incidents.

## Security features

### In the software today
- [x] **Encryption:** AES-256-GCM for patient name, phone and email
- [x] **Access control:** per-person logins with admin/staff roles; each clinic isolated to its own data
- [x] **Audit logs:** all reads and writes logged, append-only, kept at least 6 years
- [x] **Authentication:** JWT and hashed API keys; bcrypt passwords; idle logout
- [x] **Password policy:** 12 to 72 characters, login rate-limited
- [x] **Data retention:** contact details deleted after 90 days without activity
- [x] **Data export:** admins can download all clinic data at any time
- [x] **English and French:** messages in either language; ARRET works like STOP
- [x] **Automated tests:** run on every change

### Before the first real patient (not done yet)
- [ ] **Clinic agreement:** reviewed by a Canadian health privacy lawyer
- [ ] **Vendor agreements:** with the hosting, SMS and email providers
- [ ] **Canadian hosting:** HTTPS, encrypted database with automated backups, secrets manager
- [ ] **SMS and email providers chosen:** Canadian, or US with the Quebec assessment done
- [ ] **Privacy policy published:** including the person in charge of privacy (Law 25)
- [ ] **Monitoring:** alerts on security events and downtime
- [ ] **Incident plan:** written breach response steps and a breach register
- [ ] **Security review:** an independent review of the code and the hosting setup

### Ongoing (once live)
- [ ] **Updates:** dependency and security updates reviewed every month, urgent fixes as soon as possible
- [ ] **Backup testing:** restore from backup tested regularly
- [ ] **Penetration testing:** by an outside firm, as the service grows

## Data deletion and retention

### What deletion removes
Both automatic and manual deletion wipe the same fields:
- the patient's name, phone and email
- the hashed patient identifier

The patient is then marked deleted, and any pending message for them is cancelled.

**What's kept:** test orders, message history and call outcomes. They're kept for the clinic's analytics, and without contact
details or the identifier they no longer identify anyone. Audit logs are not deleted; every deletion is itself audited.

Deletion is not an opt-out. If a new order comes in for the same person later, they're enrolled again as a new patient.

**Text opt-outs are kept.** When a patient replies STOP or ARRET, we keep a keyed hash of their phone number (never the number
itself) so we never text it again. That record survives patient deletion and the 90-day purge on purpose: forgetting it would
mean texting someone who asked us to stop. A reply of START removes it.

### Automatic deletion (90 days)
A background job (every 6 hours) deletes a patient's details once nothing has happened for them in 90 days. That means no
pending message, and no test order, message change, call or contact update in that time. A patient with a new order keeps
their details until 90 days after that order is finished.

### Manual deletion
Admins can delete a patient's data at any time from the Callbacks screen ("Delete patient data"), or through the API:

```bash
DELETE /api/v1/admin/patients/{patient_id}
Authorization: Bearer <dashboard login token>

# Response: 204 No Content (also if the patient was already deleted)
```

## Checklist for clinics

Before you start:

- [ ] **Agreement:** signed with Clinic Notify
- [ ] **Quebec clinics:** privacy impact assessment done, if patient information will leave Quebec
- [ ] **Patients:** they've agreed to be contacted by text or email (the "Add order" form asks for this every time)
- [ ] **Training:** staff know your clinic's privacy policies
- [ ] **Access:** only staff who need it have logins; deactivate people who leave
- [ ] **Monitoring:** someone reviews the audit log regularly (monthly or more)
- [ ] **Encryption:** the dashboard address starts with https://
- [ ] **Retention:** you understand the 90-day deletion

## Vendors

Clinic Notify will use these vendors. Each handles patient information only on Clinic Notify's behalf, and each must have an
agreement with the same protections first.

| Vendor | Purpose | Where | Agreement |
|--------|---------|-------|-----------|
| Hosting provider (to be chosen; e.g. AWS Montreal) | Servers, database, secrets | Canada (planned) | Not yet: required before launch |
| Twilio, or a Canadian SMS provider | Text messages | United States (Twilio) | Not yet: required before launch |
| SendGrid, or a Canadian email provider | Email | United States (SendGrid) | Not yet: required before launch |

## Frequently asked questions

**Q: Do you encrypt patient names?**
Yes. Name, phone and email are encrypted with AES-256-GCM before they reach the database.

**Q: Is patient information stored in Canada?**
That's the plan for our servers and database. Texts and emails currently go through US providers; see
[Where data is stored](#where-data-is-stored).

**Q: How long do you keep data?**
Patient contact details are deleted after 90 days without activity, or any time you delete the patient. Audit logs are kept
for at least 6 years.

**Q: What if there's a privacy breach?**
We contain it, tell you at the first reasonable opportunity, and help with the notifications your province requires. See
[Privacy breaches](#privacy-breaches).

**Q: Can patients ask for their information?**
Patients ask your clinic, which handles the request. Admins can download all of the clinic's Clinic Notify data at any time
(Settings → Export your data): orders, messages, logged calls, staff, the audit log, the clinic's settings and closed days, as CSV files. The export leaves out
patient names and contact details, which the clinic already holds in its EMR.

**Q: Do you sell or share patient information?**
No. We only use it to send your clinic's notifications. No marketing, no advertising, no access for anyone beyond the vendors
listed above.

**Q: What if we stop using Clinic Notify?**
- **Your data:** download everything from Settings → Export your data at any time.
- **Deletion:** when the agreement ends, we delete your clinic's data on request and confirm in writing. Audit records are
  the exception: we keep them for at least 6 years.

**Q: Do you serve clinics in the United States?**
Not yet. US clinics would need a HIPAA Business Associate Agreement and US-specific breach rules. The technical safeguards
here were designed with HIPAA in mind, but the legal side would need its own work.

**Q: Are you SOC 2 certified?**
No. SOC 2 is an independent security audit. No Canadian law requires it, and we haven't started one; we may as the service
grows. The safeguards in this document are what's in place today.

**Q: How fast do you respond to problems?**
Clinic Notify is run by one person.
- **Security issues and suspected breaches:** handled first.
- **Everything else:** answered within one business day.

## Reporting a security issue

If you discover a vulnerability, email **security@clinicnotify.ca** rather than reporting it publicly.

Include:
- a description of the vulnerability
- steps to reproduce it
- what an attacker could do with it
- how to reach you

We'll acknowledge it within one business day and tell you how we plan to fix it.

---

**Questions, or to reach the person in charge of privacy:** hello@clinicnotify.ca
