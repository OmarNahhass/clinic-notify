# EHR Integration Guide

How lab orders get from a clinic's EHR into Clinic Notify, and what we do (and refuse to do) with that data.

## Overview

The clinic's EHR, or the interface engine in front of it, **pushes** messages to one webhook per EHR system. An adapter turns each message into a small set of events, and one shared pipeline (`backend/src/services/ehr/ingest.ts`) applies them:

| Event | What happens |
|-------|--------------|
| `order_placed` | Find or create the patient (contact info encrypted), save the test order, schedule a notification |
| `order_resulted` | Mark the test resulted (when, not what) |
| `order_cancelled` | Mark the test cancelled and cancel its pending notification |

The patient is told when to expect a call. The clinic calls with the results. **We never receive, store or send result values.**

### Status

| System | Format | Status |
|--------|--------|--------|
| `mock` | Simple JSON | Built. Development and tests only; disabled in production |
| `epic` | FHIR R4 (`ServiceRequest`, `DiagnosticReport`, `Patient`) | Built for pushed messages. Not yet tested against an Epic sandbox |
| `cerner` | HL7 v2 | Not built (returns 404) |

Not built yet: pulling data from Epic's FHIR API with OAuth (`EPIC_CLIENT_ID` / `EPIC_CLIENT_SECRET` / `EPIC_FHIR_URL` are reserved for that). Which route a clinic needs depends on how its Epic integration is set up; we'll settle that during sandbox testing and the first clinic onboarding.

## Minimum necessary (HIPAA)

Adapters may only produce: patient contact info (EHR patient id, name, phone, email), test type and code, and timing (ordered, resulted, cancelled). The event types have no field for anything else, so there is nowhere to put it.

- **Never read:** FHIR `Observation`, and a `DiagnosticReport`'s `result`, `conclusion`, `conclusionCode` or `presentedForm`; HL7 `OBX` and `NTE` segments.
- **Rejected:** the mock adapter rejects unknown fields, so a message carrying a result value fails loudly instead of being stored.
- **Enforced by tests:** `backend/tests/epic.test.ts` fails if the Epic adapter so much as reads a forbidden field.
- **Not in messages:** test names never appear in the SMS or email; only clinic staff see them in the dashboard.

## The webhook

```
POST /api/v1/integrations/{system}/webhook
X-API-Key: cn_live_...
Content-Type: application/json
```

- **Auth:** the clinic's API key, shown once at registration. Dashboard logins (JWT) are not accepted here.
- **Body:** one message, or a JSON array of up to 100.
- **All or nothing:** every message is parsed before anything is saved. If any message is malformed, the whole request gets a 400 and nothing is stored, so the sender can fix it and resend.
- **Safe to resend:** a repeated order comes back as `duplicate` and changes nothing. Duplicates still return 200, so the EHR does not keep retrying.

**Response (200):**
```json
{
  "received": 2,
  "events": 2,
  "results": [
    { "type": "order_placed", "ehrOrderId": "eW2yZ0aRsCGbRDdyoKV9x6w3", "outcome": "created",
      "testOrderId": "6f1c...", "notificationId": "a83b..." },
    { "type": "order_resulted", "ehrOrderId": "eAB12", "outcome": "unknown_order" }
  ]
}
```

| Outcome | Meaning |
|---------|---------|
| `created` | New order saved, plus a notification if we have a phone or email |
| `duplicate` | Order already known; nothing changed |
| `updated` | Order marked resulted or cancelled |
| `no_change` | Order exists but is already resulted or cancelled |
| `unknown_order` | Result or cancellation for an order we never received |
| `skipped_no_contact` | Order saved, but the patient has no phone or email |
| `skipped_patient_deleted` | Matched a deleted patient record; nothing saved |

**Errors:**
- **`400`:** a malformed message. The error says which message by its index, and the Epic adapter names resources by id only, never by their content.
- **`401`:** a missing or wrong API key.
- **`404`:** no adapter for that system.

## Epic (FHIR R4)

Send a single resource or a `Bundle`. Resources are mapped like this:

| Resource | Condition | Event |
|----------|-----------|-------|
| `ServiceRequest` | `intent` = `order`, `status` = `active` | `order_placed` |
| `ServiceRequest` | `status` = `revoked` or `entered-in-error` | `order_cancelled` (time from `meta.lastUpdated`) |
| `DiagnosticReport` | `status` = `final`, `amended`, `corrected` or `appended`, with `basedOn` a ServiceRequest | `order_resulted` (time from `issued`, else `effective[x]`) |
| `Patient` | Referenced by a ServiceRequest's `subject` | Contact info for that order |
| Anything else | | Ignored |

Other statuses (draft, on-hold, completed ServiceRequests; registered, partial, preliminary reports) are ignored, not rejected.

**For `order_placed`, the Bundle must include the `Patient`.** `subject.reference` can be `Patient/{id}`, a full URL ending in `/Patient/{id}`, or a `urn:uuid:` matching the entry's `fullUrl`. The adapter does not call back into Epic.

**What we take from each resource:**
- **Order id:** `ServiceRequest.id`. A `DiagnosticReport` is matched to it through `basedOn`.
- **Test type:** `code.text`, else the first coding's `display`.
- **Test code:** the LOINC code if present, else the first code.
- **Ordered at:** `authoredOn` (required).
- **Name:** the `official` name, else the first current one.
- **Phone:** a `mobile` number first, then `home`. Work and `old` numbers, and numbers whose `period` has ended, are skipped. US numbers without a country code ("(202) 555-0142") are converted to E.164 ("+12025550142"). If no number can be converted, we send by email only.
- **Email:** the first current `email`.

**Example** (order placed):
```json
{
  "resourceType": "Bundle",
  "type": "collection",
  "entry": [
    {
      "fullUrl": "https://fhir.epic.example/api/FHIR/R4/Patient/eq081-VQEgP8drUUqCWzHfw3",
      "resource": {
        "resourceType": "Patient",
        "id": "eq081-VQEgP8drUUqCWzHfw3",
        "name": [{ "use": "official", "family": "Doe", "given": ["Jane"] }],
        "telecom": [
          { "system": "phone", "value": "(202) 555-0142", "use": "mobile" },
          { "system": "email", "value": "jane@example.com" }
        ]
      }
    },
    {
      "resource": {
        "resourceType": "ServiceRequest",
        "id": "eW2yZ0aRsCGbRDdyoKV9x6w3",
        "status": "active",
        "intent": "order",
        "code": {
          "coding": [{ "system": "http://loinc.org", "code": "57698-3", "display": "Lipid panel with direct LDL" }],
          "text": "Lipid Panel"
        },
        "subject": { "reference": "Patient/eq081-VQEgP8drUUqCWzHfw3" },
        "authoredOn": "2026-10-20T14:00:00Z"
      }
    }
  ]
}
```

**Example** (order resulted). Only `status`, `issued` and `basedOn` are read:
```json
{
  "resourceType": "DiagnosticReport",
  "id": "eDR123",
  "status": "final",
  "basedOn": [{ "reference": "ServiceRequest/eW2yZ0aRsCGbRDdyoKV9x6w3" }],
  "issued": "2026-10-21T09:30:00Z"
}
```

## Mock (development)

Hand-written JSON for local testing. It is only available when `NODE_ENV` is not `production`.

```json
{ "type": "order_placed", "orderId": "ORD-1", "testType": "Lipid Panel", "orderedAt": "2026-10-20T14:00:00Z",
  "turnaroundHours": 44, "patient": { "id": "E1", "name": "Jane Doe", "phone": "+12025550142" } }
{ "type": "order_resulted",  "orderId": "ORD-1", "resultedAt": "2026-10-21T09:30:00Z" }
{ "type": "order_cancelled", "orderId": "ORD-1" }
```

Phones must already be E.164. Unknown `type` values are ignored; unknown fields are rejected.

## Patients across orders

- **Matching:** a patient is matched by a keyed hash (HMAC-SHA256) of their EHR patient id within the clinic; the raw id is never stored. The same EHR id at two clinics is two separate patients.
- **Contact updates:** each new order refreshes the contact fields it carries (the EHR is the source of truth). Fields it leaves out are kept.
- **Deletion:** when a clinic deletes a patient, or after 90 days without activity (`services/retention.ts`), we wipe their contact info and the EHR id hash. A later order for the same person creates a new patient record.

## When messages are sent

Ingest schedules the notification right away. The scheduler (`services/notification/scheduler.ts`) runs every minute and:
- **Quiet hours:** holds messages between 9 PM and 8 AM, clinic time.
- **Too late:** cancels a message whose callback window has already started.
- **Retries:** retries temporary send failures.

The expected-ready time comes from the EHR's turnaround if it sends one; otherwise we use `DEFAULT_TURNAROUND_HOURS`.

## Trying it locally

```bash
docker compose up -d                 # Postgres
cd backend && npm run migrate && npm run dev

# Register a clinic; the response contains its API key (shown once)
curl -s -X POST http://localhost:5000/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"name":"Test Clinic","email":"you@example.com","password":"a-long-test-password"}'

curl -s -X POST http://localhost:5000/api/v1/integrations/mock/webhook \
  -H 'Content-Type: application/json' -H 'X-API-Key: cn_live_...' \
  -d '{"type":"order_placed","orderId":"ORD-1","testType":"CBC","orderedAt":"2026-10-20T14:00:00Z","patient":{"id":"E1","phone":"+12025550142"}}'
```

Without Twilio and SendGrid credentials, the "sent" SMS or email is printed to the server log instead of sent.

Automated tests: `cd backend && npm test` (needs Docker running). The adapter and ingest tests are `tests/epic.test.ts` and `tests/ingest.test.ts`.

## Adding an EHR

1. **Write the adapter:** create `backend/src/services/ehr/<system>.ts` implementing `EhrAdapter` from `adapter.ts`.
   - `parseMessage` returns events, or `[]` for messages you don't handle.
   - Throw `EhrParseError` for malformed input, naming resources by id only.
   - Read only the fields listed under Minimum necessary.
2. **Register it** in `backend/src/routes/integrations.ts`.
3. **Test it** in `backend/tests/<system>.test.ts`. Include a test that fails if a result field is read (see `epic.test.ts`).

## Resources

- **Epic FHIR:** https://fhir.epic.com
- **FHIR R4 ServiceRequest:** https://hl7.org/fhir/R4/servicerequest.html
- **FHIR R4 DiagnosticReport:** https://hl7.org/fhir/R4/diagnosticreport.html
- **LOINC:** https://loinc.org
