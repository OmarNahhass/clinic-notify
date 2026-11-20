# HIPAA Compliance Guide

## Overview

Clinic Notify is designed to be HIPAA-compliant. This document outlines our security controls and your responsibilities as a covered entity or business associate.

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

## Security Controls

### Encryption at Rest
- **Algorithm:** AES-256-GCM, which also detects tampering. Each value gets a fresh random IV.
- **Where:** in the application, before data reaches the database. The database only ever holds ciphertext for the patient's name, phone and email, so a database dump or backup alone doesn't reveal them.
- **Identifiers:** EHR patient ids are stored as an HMAC-SHA256 hash with a secret key, not encrypted, so they can be matched but not read back.
- **Key Management:** `ENCRYPTION_KEY`, from AWS Secrets Manager in production. Losing the key means losing access to the encrypted data, so it must be backed up securely.

### Encryption in Transit
- **Protocol:** TLS 1.2+
- **Cipher Suites:** Only strong ciphers (no SSLv3, RC4)
- **Certificate:** Valid SSL/TLS certificate (AWS Certificate Manager)
- **HSTS:** HTTP Strict-Transport-Security enabled

### Access Control
- **Authentication:**
  - **Dashboard logins:** JWT, 7-day expiry, HS256 only.
  - **EHR systems:** API keys. Only a hash of each key is stored.
  - **Passwords:** hashed with bcrypt.
- **Accounts:** every staff member has their own login, so the audit trail names who did what.
  - **Admins** invite and deactivate staff, replace the API key, view the audit log and delete patient data.
  - **Staff** work callbacks and view analytics.
  - **Deactivation** ends a person's access immediately, and a clinic can never lose its last admin.
- **Clinic Isolation:** each clinic only sees its own data. Another clinic's records return the same "not found" as records that don't exist.
- **Masking:** the dashboard API masks phone numbers and emails (`***-***-0142`) and never returns patient names.
- **Rate Limiting:**
  - **Login:** 10 failed attempts per 15 minutes per IP.
  - **Registration:** 5 per hour per IP.
- **Provider webhooks:** Twilio callbacks must carry a valid signature.

### Audit Logging
Every read and change of PHI is logged. That covers:
- staff viewing notifications or the audit log
- EHR messages creating or updating patients
- the scheduler reading contact info to send a message
- deletions and the 90-day purge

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
- **Clinic access:** clinics can view their own trail through `GET /api/v1/admin/audit-logs`.

**Retention:** 6 years minimum (per HIPAA). Audit records are never purged.

### Intrusion Detection
- **Monitoring:** CloudWatch logs + alarms
- **Alerts:** Failed login attempts, data exfiltration patterns
- **Incident Response:** On-call 24/7, response within 1 hour

## Business Associate Agreement (BAA)

### What You Need
Before using Clinic Notify, sign a Business Associate Agreement (BAA). This:
- Outlines our duties as a Business Associate
- Defines liability if there's a breach
- Specifies data retention + deletion
- Requires HIPAA compliance from us

**Template Location:** `/docs/BAA_TEMPLATE.md`

### What We Guarantee
✅ Implement and maintain safeguards
✅ Limit access to authorized personnel
✅ Encrypt PHI at rest and in transit
✅ Maintain audit logs for 6 years
✅ Report breaches within 60 days
✅ Cooperate with HIPAA investigations
✅ Delete/return data upon contract termination

### What You Guarantee
✅ Only access data for legitimate purposes
✅ Notify patients of breaches (if applicable)
✅ Implement administrative safeguards
✅ Train staff on HIPAA compliance
✅ Have a breach response plan
✅ Don't resell PHI

## Data Breach Response

If we discover a breach:

1. **Immediate (within 24 hours):**
   - Investigate scope (which records, which fields)
   - Isolate affected systems
   - Preserve audit logs

2. **Within 48 hours:**
   - Notify clinic via email + phone
   - Provide initial incident report
   - Recommend next steps

3. **Within 60 days:**
   - Full forensic report
   - Individual notification letters (if required)
   - Credit monitoring offer (if required)
   - Documentation for regulatory filing

**Your Clinic's Role:**
- Notify affected patients within 60 days
- Notify HHS (Health & Human Services) if 500+ people
- Document everything

## Minimum Required Security Features

### Before Going Live

- [ ] **Encryption:** AES-256 for all PHI fields
- [ ] **Access Control:** Per-person logins with admin/staff roles; each clinic isolated to its own data
- [ ] **Audit Logs:** All reads/writes logged (6-year retention)
- [ ] **Authentication:** JWT + API keys (no plain text)
- [ ] **TLS:** All traffic encrypted (1.2+)
- [ ] **Password Policy:** 12–72 characters, bcrypt-hashed, login rate-limited
- [ ] **Data Retention:** Contact info purged after 90 days without activity
- [ ] **BAA Signed:** Legal agreement in place
- [ ] **Incident Response:** On-call team + playbook
- [ ] **Annual Audit:** Security audit completed

### Ongoing

- [ ] **Patch Management:** Security updates within 48 hours
- [ ] **Penetration Testing:** Annual third-party test
- [ ] **Vulnerability Scanning:** Weekly automated scans
- [ ] **Backup Testing:** Monthly restore verification
- [ ] **Staff Training:** Annual HIPAA certification
- [ ] **Disaster Recovery:** RTO ≤ 4 hours, RPO ≤ 1 hour
- [ ] **Compliance Reviews:** Quarterly self-assessment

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
Clinics can delete a patient at any time from the dashboard, using their dashboard login:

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
- [ ] **Access Controls:** Only authorized staff can access
- [ ] **Monitoring:** Logs reviewed regularly (monthly+)
- [ ] **Data Integrity:** Verify no unauthorized changes
- [ ] **Backup:** Regular backups tested (monthly)
- [ ] **Encryption:** Confirmed TLS in use (verify in browser)
- [ ] **Retention:** Understand 90-day deletion policy

## Third-Party Vendors

Clinic Notify uses these vendors (all HIPAA-compliant):

| Vendor | Purpose | Compliance |
|--------|---------|-----------|
| AWS | Hosting, database, secrets | HIPAA-eligible, BAA signed |
| Twilio | SMS | HIPAA-compliant, BAA signed |
| SendGrid | Email | HIPAA-compliant, BAA signed |

**Note:** Clinic Notify signs BAAs with these vendors. You don't need separate BAAs.

## Frequently Asked Questions

**Q: Do you encrypt patient names?**
Yes. Name, phone and email are encrypted with AES-256-GCM before they reach the database.

**Q: How long do you keep data?**
Patient contact info is deleted after 90 days without activity, or any time you delete the patient. Audit logs are kept 6 years.

**Q: What if there's a data breach?**
We notify you within 48 hours and provide a forensic report within 60 days.

**Q: Can patients request their data?**
Clinics handle patient data requests. Admins can download all of the clinic's Clinic Notify data at any time (Settings → Export your data): orders, messages, logged calls, staff and the audit log, as CSV files. The export leaves out patient names and contact details, which the clinic already holds in its EHR.

**Q: Do you sell or share patient data?**
No. We only use PHI to provide the notification service. No marketing, no analytics, no third-party access.

**Q: What if I want to migrate away?**
We provide full data export in 48 hours. All PHI deleted after migration confirmed.

**Q: Is this SOC 2 Type II certified?**
Annual audit scheduled. Current status: In Progress (target: Q2 2026).

## Reporting a Security Issue

If you discover a vulnerability:

📧 **security@clinicnotify.com** (not public issues)

Include:
- Description of vulnerability
- Steps to reproduce
- Impact assessment
- Your contact info

We'll acknowledge within 24 hours and provide a fix timeline.

---

**For questions, contact:** compliance@clinicnotify.com
