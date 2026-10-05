# HIPAA Compliance Guide

## Overview

Clinic Notify is designed to be HIPAA-compliant. This document outlines our security controls and your responsibilities as a covered entity or business associate.

## Data Handling

### What We Store (Minimal)
- Patient phone number
- Patient email address
- Patient name (first/last)
- Test type (e.g., "Complete Blood Count")
- Ordered date/time
- Expected delivery date/time
- Notification status (scheduled, delivered, failed)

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
- **Algorithm:** AES-256-CBC
- **Key Management:** AWS Secrets Manager
- **PHI Fields:** phone, email, patient_name all encrypted in database
- **Database:** PostgreSQL with `pgcrypto` extension

```sql
-- Example: Encrypted patient phone
SELECT email, decrypt(phone, encryption_key) as phone 
FROM patients 
WHERE clinic_id = '...'
```

### Encryption in Transit
- **Protocol:** TLS 1.2+
- **Cipher Suites:** Only strong ciphers (no SSLv3, RC4)
- **Certificate:** Valid SSL/TLS certificate (AWS Certificate Manager)
- **HSTS:** HTTP Strict-Transport-Security enabled

### Access Control
- **Authentication:** JWT tokens (7-day expiry) + API keys
- **Role-Based:** Clinic Admin, Clinic Staff, System Admin
- **Clinic Isolation:** Each clinic only sees their own data
- **Rate Limiting:** 100 requests/15min (prevents enumeration attacks)

### Audit Logging
Every access to PHI is logged:

```json
{
  "timestamp": "2026-10-05T12:00:00Z",
  "user_id": "user_123",
  "action": "read",
  "resource_type": "patient",
  "resource_id": "pat_123",
  "fields_accessed": ["phone", "email"],
  "status": "success",
  "ip_address": "192.168.1.100",
  "user_agent": "Mozilla/5.0..."
}
```

**Retention:** 6 years minimum (per HIPAA)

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
- [ ] **Access Control:** Role-based permissions enforced
- [ ] **Audit Logs:** All reads/writes logged (6-year retention)
- [ ] **Authentication:** JWT + API keys (no plain text)
- [ ] **TLS:** All traffic encrypted (1.2+)
- [ ] **Password Policy:** Min 12 chars, complexity requirements
- [ ] **Data Retention:** 90-day purge after notification complete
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

### Automatic Deletion
```
Event: Notification completed/failed
Trigger: 90 days after status = "delivered" or "failed"
Action: Permanently delete all PHI for that notification
  - phone number (decrypt first, then delete)
  - email address
  - patient name
  - encrypted fields
```

### Manual Deletion
Clinics can request deletion anytime via API:

```bash
DELETE /api/admin/patients/{patient_id}
Authorization: Bearer clinic_api_key

# Response: 
{
  "patient_id": "pat_123",
  "deleted_at": "2026-10-05T12:00:00Z",
  "records_deleted": 45,
  "audit_log_retained": true
}
```

Audit logs are NOT deleted (required by HIPAA).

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
Yes. All PHI fields encrypted at rest with AES-256.

**Q: How long do you keep data?**
90 days after notification delivered, then automatic deletion. Audit logs kept 6 years.

**Q: What if there's a data breach?**
We notify you within 48 hours and provide a forensic report within 60 days.

**Q: Can patients request their data?**
Yes. Clinics should handle patient data requests. Clinic Notify can export data via API.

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
