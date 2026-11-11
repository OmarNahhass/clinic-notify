# Clinic Notify API

REST API for the clinic dashboard and for EHR integrations. All request and response bodies are JSON unless noted.

## Base URL

```
https://<your API host>/api/v1          # production
http://localhost:5000/api/v1            # local development
```

## Authentication

There are two kinds of credentials, both tied to one clinic. Every request only ever sees that clinic's data.

| Credential | Header | Used by |
|------------|--------|---------|
| Login token (JWT) | `Authorization: Bearer <token>` | The clinic dashboard (staff) |
| API key | `X-API-Key: cn_live_...` | EHR systems pushing orders |

- **Login token:** comes from `POST /auth/register` or `POST /auth/login`. It expires after `JWT_EXPIRY` (default 7 days).
- **API key:** shown **once**, in the register response. Only its hash is stored, so a lost key cannot be recovered.

Each endpoint below lists which credential it accepts. The wrong kind gets `401`.

## Endpoints at a glance

| Method | Path | Auth |
|--------|------|------|
| POST | `/auth/register` | None |
| POST | `/auth/login` | None |
| GET | `/auth/me` | Login token |
| POST | `/auth/forgot-password` | None |
| POST | `/auth/reset-password` | None (token from the email) |
| PUT | `/auth/password` | Login token + current password |
| POST | `/auth/api-key` | Login token + password |
| POST | `/integrations/{system}/webhook` | API key |
| GET | `/notifications` | Login token or API key |
| GET | `/notifications/{id}` | Login token or API key |
| POST | `/tests/{testId}/calls` | Login token |
| GET | `/tests/{testId}/calls` | Login token |
| GET | `/analytics/dashboard` | Login token |
| GET | `/admin/audit-logs` | Login token |
| DELETE | `/admin/patients/{id}` | Login token |
| POST | `/webhooks/twilio/status` | Twilio signature (Twilio only) |
| POST | `/webhooks/twilio/inbound` | Twilio signature (Twilio only) |
| GET | `/health` (no `/api/v1` prefix) | None |

---

## Auth

### POST /auth/register
Creates a clinic account. Limited to 5 requests per hour per IP.

**Request:**
```json
{
  "name": "City Medical Center",
  "email": "admin@citymedical.com",
  "password": "at-least-12-characters",
  "timezone": "America/Toronto",
  "ehrSystem": "epic"
}
```

- `password`: 12 to 72 characters.
- `timezone`: an IANA name, default `America/New_York`. It sets quiet hours, callback windows and analytics hours.
- `ehrSystem`: `epic`, `cerner` or `none` (default).
- Emails are stored lowercase, and each email can have one account.

**Response (201):**
```json
{
  "token": "eyJhbGciOiJIUzI1NiIs...",
  "apiKey": "cn_live_Ab3x...",
  "clinic": {
    "id": "2b0c6d1e-...",
    "name": "City Medical Center",
    "email": "admin@citymedical.com",
    "apiKeyPrefix": "cn_live_Ab3x",
    "ehrSystem": "epic",
    "timezone": "America/Toronto",
    "createdAt": "2026-10-05T12:00:00.000Z",
    "updatedAt": "2026-10-05T12:00:00.000Z"
  }
}
```

**Errors:** `409` email already registered, `422` invalid fields, `429` too many attempts.

### POST /auth/login

**Request:** `{ "email": "admin@citymedical.com", "password": "..." }`

**Response (200):** `{ "token": "...", "clinic": { ... } }` (same `clinic` shape as above).

**Errors:**
- **`401`:** wrong email or password. The response is the same in both cases, so it never reveals which emails have accounts.
- **`429`:** after 10 failed attempts in 15 minutes per IP. Successful logins don't count.

### GET /auth/me
Returns `{ "clinic": { ... } }` for the logged-in clinic.

### POST /auth/forgot-password
**Request:** `{ "email": "admin@citymedical.com" }`

**Response (202):** `{ "message": "If an account uses this email, a reset link is on its way." }`

- **Same answer for every email:** the response is identical whether or not the email has an account, so the endpoint can't reveal who is registered.
- **The link:** sent to the account's email, pointing to `APP_URL/reset-password?token=...`. It works once, for 60 minutes. Asking again replaces the previous link.
- **Limits:** at most one email per account every 2 minutes.

### POST /auth/reset-password
**Request:** `{ "token": "<from the email link>", "password": "a-new-password-of-12+" }`

**Response:** `204`. The clinic then logs in with the new password.

- **Logs out everywhere:** every login token issued before the reset stops working.
- **Errors:** `400` if the link is invalid, already used or expired; `422` if the password breaks the rules (12 to 72 characters).

### PUT /auth/password
Changes the password from the dashboard.

**Request:** `{ "currentPassword": "...", "newPassword": "..." }`

**Response (200):** `{ "token": "..." }`. Use this new token: every older token, including the one that made this request, stops working.

**Errors:** `422` with a `currentPassword` field error if the current password is wrong. It's not a `401`, so the session making the request stays valid.

### POST /auth/api-key
Replaces the clinic's API key.

**Request:** `{ "password": "..." }`

**Response (200):** `{ "apiKey": "cn_live_...", "clinic": { ... } }`

- **Shown once:** the new key appears only in this response.
- **Old key stops immediately:** the previous key stops working at once, so update the EHR integration right away.
- **Errors:** `422` with a `password` field error if the password is wrong.

---

## EHR integration

### POST /integrations/{system}/webhook
EHR systems push orders, results and cancellations here. `system` is `epic`, or `mock` outside production.

- **Body:** one message, or a JSON array of up to 100.
- **All or nothing:** if any message is malformed, the request gets a `400` and nothing is saved.
- **Safe to resend:** repeated messages are reported as duplicates with a `200`.

**Response (200):**
```json
{
  "received": 1,
  "events": 1,
  "results": [
    { "type": "order_placed", "ehrOrderId": "ORD-1", "outcome": "created", "testOrderId": "...", "notificationId": "..." }
  ]
}
```

Message formats, every outcome, and what data we refuse to read are in [EHR_INTEGRATION.md](EHR_INTEGRATION.md).

---

## Notifications

A notification is the SMS and/or email telling a patient when to expect a callback. Notifications are created by the EHR integration, not through this API.

**Statuses:**

| Status | Meaning |
|--------|---------|
| `pending` | Waiting to send. This includes quiet hours (9 PM–8 AM clinic time) and retries |
| `sent` | Accepted by the provider. Email stays `sent`, since there are no email delivery receipts |
| `delivered` | The carrier confirmed SMS delivery |
| `failed` | Could not be sent, or the carrier rejected it, and no other channel got through. See `lastError` |
| `cancelled` | Not sent: the order was cancelled, the patient was deleted, there was no contact info, or the callback window had already started |

### GET /notifications
Lists the clinic's notifications, ordered by callback window start.

**Query parameters:**
- `status`: one of the statuses above
- `from`, `to`: ISO dates; filter on the callback window start (`to` is exclusive)
- `page` (default 1), `pageSize` (default 25, max 100)

**Response (200):**
```json
{
  "items": [
    {
      "id": "a83b...",
      "status": "delivered",
      "channels": ["sms"],
      "attempts": 1,
      "lastError": null,
      "scheduledFor": "2026-10-07T14:00:00.000Z",
      "sentAt": "2026-10-07T14:00:02.000Z",
      "deliveredAt": "2026-10-07T14:00:09.000Z",
      "callbackWindow": { "start": "2026-10-08T14:00:00.000Z", "end": "2026-10-08T16:00:00.000Z" },
      "createdAt": "2026-10-07T13:59:58.000Z",
      "lastCall": { "outcome": "voicemail", "callTime": "2026-10-08T14:20:00+00:00" },
      "test": {
        "id": "6f1c...",
        "ehrOrderId": "ORD-1",
        "testType": "CBC",
        "orderedAt": "2026-10-06T15:00:00.000Z",
        "expectedReadyAt": "2026-10-08T12:00:00.000Z",
        "status": "ordered"
      },
      "patient": {
        "id": "91d2...",
        "phoneMasked": "***-***-0142",
        "emailMasked": null,
        "preferredChannel": "sms",
        "smsOptedOut": false
      }
    }
  ],
  "page": 1,
  "pageSize": 25,
  "total": 1,
  "totalPages": 1
}
```

- **Masked contact info:** phone and email are always masked, and the patient's name is never returned. Staff look the patient up in the EHR by `ehrOrderId`.
- **Test type:** `testType` is shown to clinic staff only. It never appears in patient messages.
- **Last call:** `lastCall` is the most recent staff callback logged for this test, or `null` if there is none.
- **Opted out:** `smsOptedOut` is `true` when the patient's number replied STOP. We no longer text it; staff should call.

### GET /notifications/{id}
Returns `{ "notification": { ... } }`, same shape as a list item. Returns `404` if it doesn't exist or belongs to another clinic.

---

## Callback logs

Staff record the outcome of each call to a patient. Only the outcome is stored, never free-text notes, since notes invite medical details we must not hold.

### POST /tests/{testId}/calls

**Request:** `{ "outcome": "reached", "callTime": "2026-10-08T14:20:00Z" }`

- `outcome`: `reached`, `voicemail`, `no_answer`, `wrong_number` or `other`.
- `callTime`: optional, defaults to now. It can be in the past (logging a call afterwards), but not more than 5 minutes in the future.
- Any other field, such as `notes`, is rejected with `422`.

**Response (201):**
```json
{ "call": { "id": "c0ff...", "testId": "6f1c...", "callTime": "2026-10-08T14:20:00.000Z", "outcome": "reached", "createdAt": "..." } }
```

### GET /tests/{testId}/calls
Returns `{ "calls": [ ... ] }` for that test, newest first.

Both return `404` if the test doesn't exist or belongs to another clinic.

---

## Analytics

### GET /analytics/dashboard
Aggregate metrics for the clinic dashboard. Counts and rates only: no patient, contact or order identifiers are returned.

**Query parameters:**
- `from`: ISO date (default: 30 days before `to`)
- `to`: ISO date, must be after `from` (default: now)
- The range can be at most 366 days.

Notifications are counted by when they were scheduled to send; callbacks by call time.

**Response (200):**
```json
{
  "range": { "from": "2026-09-21T00:00:00.000Z", "to": "2026-10-21T00:00:00.000Z", "timezone": "America/New_York" },
  "notifications": {
    "byStatus": { "pending": 12, "sent": 140, "delivered": 1080, "failed": 18, "cancelled": 4 },
    "attempted": 1238,
    "failedRate": 0.015,
    "deliveredRate": 0.872,
    "avgSmsDeliveryMinutes": 0.4,
    "byHour": [
      { "hour": "09:00", "count": 45 },
      { "hour": "10:00", "count": 68 }
    ]
  },
  "callbacks": {
    "byOutcome": { "reached": 760, "voicemail": 210, "no_answer": 95, "wrong_number": 6, "other": 9 },
    "total": 1080,
    "reachedRate": 0.704,
    "coverageRate": 0.91
  },
  "topTestTypes": [
    { "testType": "CBC", "count": 350 },
    { "testType": "CMP", "count": 280 },
    { "testType": "Lipid Panel", "count": 200 }
  ]
}
```

- `attempted` = sent + delivered + failed (pending and cancelled were never sent).
- `deliveredRate` is carrier-confirmed delivery. Only SMS gets delivery receipts, so email-only notifications stay `sent` and this rate undercounts them.
- `byHour` uses the clinic's own timezone (`range.timezone`), based on when each notification was sent.
- `coverageRate` = share of notified tests (sent or delivered) where staff logged at least one call.
- `topTestTypes` lists at most 10 types.
- Any rate is `null` when there is nothing to divide by (e.g. no notifications in the range).

---

## Admin

### GET /admin/audit-logs
The clinic's HIPAA audit trail: who read or changed what, and when. Viewing it is itself recorded.

**Query parameters:**
- `action`: `read`, `create`, `update`, `delete`, `login` or `export`
- `resource`: `clinic`, `patient`, `test_order`, `notification`, `call_log` or `audit_log`
- `resourceId`: one record's id
- `from`, `to`: ISO dates (`to` is exclusive)
- `page` (default 1), `pageSize` (default 50, max 200)

**Response (200):**
```json
{
  "items": [
    {
      "id": "1042",
      "occurredAt": "2026-10-08T14:20:00.000Z",
      "actorType": "clinic",
      "actorId": "2b0c6d1e-...",
      "action": "delete",
      "resource": "patient",
      "resourceId": "91d2...",
      "oldValue": { "phone_encrypted": "[encrypted]", "deleted_at": null },
      "newValue": { "phone_encrypted": null, "deleted_at": "2026-10-08T14:20:00.000Z" },
      "ipAddress": "203.0.113.7"
    }
  ],
  "page": 1,
  "pageSize": 50,
  "total": 1,
  "totalPages": 1
}
```

- **Newest first.**
- **`id` is a string:** it can exceed JavaScript's safe integer range.
- **`actorType`:**
  - `clinic`: dashboard staff
  - `api_key`: the EHR integration
  - `system`: background jobs; `actorId` names the job (`notification-scheduler`, `retention-purge`, `twilio-status-callback`)
- **No PHI or secrets:** PHI and secret fields were redacted when the record was written. The log shows that a field changed (`"[encrypted]"`), never its value.

### DELETE /admin/patients/{id}
Deletes a patient's personal data. In one transaction, it:
- wipes their name, phone, email and EHR id hash
- marks them deleted
- cancels their pending notifications
- writes an audit record

Test orders, notification history and call logs are kept for analytics; without contact info they no longer identify anyone. Audit records are never deleted.

This is not an opt-out. If the EHR sends a new order for the same person, they are enrolled again as a new patient.

**Response:** `204` with no body, including when the patient was already deleted. Returns `404` if the patient doesn't exist or belongs to another clinic.

Patient ids come from the `patient.id` field of a notification.

---

## Provider webhooks

### POST /webhooks/twilio/status
Twilio's SMS delivery receipts. This endpoint is for Twilio only, not for clinics.

- **Signature required:** every request must carry a valid `X-Twilio-Signature`, or it gets a `403`.
- **Turned off until Twilio is set up:** the endpoint returns `404` until `TWILIO_AUTH_TOKEN` is configured.
- **Receipts only go out with a public URL:** Twilio is only asked to send receipts when `PUBLIC_BASE_URL` is set.
- **Effect:** final statuses move a `sent` notification to `delivered` or `failed`.

### POST /webhooks/twilio/inbound
Patients' replies to our texts. In Twilio, set this as the phone number's "A message comes in" webhook: `PUBLIC_BASE_URL/api/v1/webhooks/twilio/inbound`.

- **Signature required:** the same `X-Twilio-Signature` check as the status webhook.
- **Opt-out words:** a reply that is exactly STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, OPTOUT or REVOKE opts the number out of texts. START, UNSTOP or YES opts it back in. Case and a trailing "." or "!" don't matter.
- **Other replies:** ignored, and never stored or logged, since a patient could write anything.
- **Response:** empty TwiML, so we send no reply of our own. Twilio sends the standard STOP and START confirmations itself.
- **Effect:** the scheduler stops texting that number, from any clinic. Email still goes out if the patient has one, and a text-only notification is cancelled with `lastError` explaining why. Twilio error 21610 (the number unsubscribed) is recorded as an opt-out too.

---

## Health

### GET /health
For load balancers. It returns `200` when the database is reachable, and `503` otherwise.
```json
{ "status": "ok", "database": "ok", "timestamp": "...", "environment": "production", "uptime": 1234.5 }
```

---

## Errors

Every error has the same shape:
```json
{
  "error": "validation_error",
  "message": "Validation failed",
  "statusCode": 422,
  "timestamp": "2026-10-08T14:20:00.000Z"
}
```

| Status | `error` | When |
|--------|---------|------|
| 400 | `bad_request` | Malformed JSON or EHR message, or an invalid password reset link |
| 401 | `unauthorized` | Missing, invalid or expired credentials, or the wrong kind for this endpoint |
| 403 | `forbidden` | Invalid provider webhook signature |
| 404 | `not_found` | Unknown route, or a record that doesn't exist or belongs to another clinic |
| 409 | `conflict` | Email already registered |
| 422 | `validation_error` | Invalid body or query parameters |
| 429 | `rate_limit_exceeded` | Too many attempts on an auth endpoint (see Rate limits) |
| 500 | `internal_error` | Unexpected server error. Internals are never exposed outside development |

- **Same 404 for another clinic's records:** a record that belongs to another clinic gets the same `404` as one that doesn't exist, so ids can't be probed.
- **Field errors:** `422` responses include `details`, the list of fields that failed and why:
  ```json
  "details": [{ "field": "password", "message": "\"password\" length must be at least 12 characters long" }]
  ```
  The submitted values are never echoed back.
- **Development only:** responses also include `stack`.

## Rate limits

Only the auth endpoints are rate-limited, per IP:
- **Register:** 5 requests per hour.
- **Login:** 10 failed attempts per 15 minutes; successful logins don't count.
- **Forgot and reset password:** 10 requests per hour, combined.
- **Change password and replace API key:** 10 failed attempts per 15 minutes.

Responses include the standard `RateLimit` and `RateLimit-Policy` headers.

## Versioning

All endpoints are under `/api/v1`. Breaking changes will go to a new version prefix.
