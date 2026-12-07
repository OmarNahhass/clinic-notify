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
| Login token (JWT) | `Authorization: Bearer <token>` | One staff member using the dashboard |
| API key | `X-API-Key: cn_live_...` | EHR systems pushing orders |

- **Login token:** comes from `POST /auth/register` or `POST /auth/login`. It belongs to one person, and expires after `JWT_EXPIRY` (default 7 days).
- **Roles:** each person is an `admin` or `staff`.
  - **Admins only:** managing staff (`/users`), replacing the API key, the audit log and deleting patient data. Staff get `403` on these.
  - **Changes apply at once:** role changes and deactivation take effect on the person's very next request.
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
| POST | `/auth/api-key` | Admin login token + password |
| POST | `/integrations/{system}/webhook` | API key |
| POST | `/orders` | Login token |
| POST | `/orders/{testId}/cancel` | Login token |
| GET | `/notifications` | Login token or API key |
| GET | `/notifications/{id}` | Login token or API key |
| POST | `/tests/{testId}/calls` | Login token |
| GET | `/tests/{testId}/calls` | Login token |
| GET | `/analytics/dashboard` | Login token |
| GET | `/admin/audit-logs` | Admin login token |
| DELETE | `/admin/patients/{id}` | Admin login token |
| GET | `/admin/export` | Admin login token |
| PATCH | `/admin/clinic` | Admin login token |
| GET | `/closures` | Login token |
| GET | `/waitlist/services` | Login token |
| POST | `/waitlist/services` | Admin login token |
| PATCH | `/waitlist/services/{id}` | Admin login token |
| GET | `/waitlist?serviceId=` | Login token |
| POST | `/waitlist` | Login token |
| GET | `/waitlist/{id}` | Login token |
| POST | `/waitlist/{id}/priority`, `/book`, `/seen`, `/remove`, `/link` | Login token |
| GET | `/status/{token}` | The patient's private link (no login) |
| POST | `/status/{token}/confirm`, `/leave` | The patient's private link (no login) |
| POST | `/closures` | Admin login token |
| DELETE | `/closures/{id}` | Admin login token |
| GET | `/users` | Admin login token |
| POST | `/users` | Admin login token |
| PATCH | `/users/{id}` | Admin login token |
| POST | `/users/{id}/invite` | Admin login token |
| POST | `/webhooks/twilio/status` | Twilio signature (Twilio only) |
| POST | `/webhooks/twilio/inbound` | Twilio signature (Twilio only) |
| GET | `/health` (no `/api/v1` prefix) | None |

---

## Auth

### POST /auth/register
Creates a clinic and its first admin (the person signing up). Limited to 5 requests per hour per IP.

**Request:**
```json
{
  "name": "City Medical Center",
  "adminName": "Dana Smith",
  "email": "admin@citymedical.com",
  "password": "at-least-12-characters",
  "timezone": "America/Toronto",
  "ehrSystem": "epic",
  "province": "ON",
  "phone": "(416) 555-0123"
}
```

- `name`: the clinic. `adminName`: the person signing up (default "Administrator").
- `email` and `password`: that person's login. The password must be 12 to 72 characters.
- `timezone`: an IANA name, default `America/New_York`. It sets quiet hours, callback windows and analytics hours.
- `ehrSystem`: `epic`, `cerner` or `none` (default).
- `province` (optional): the clinic's two-letter province or territory code (`ON`, `QC`, `BC`, ...). Callback windows never fall on its statutory holidays: Ontario's and Quebec's in full; for other provinces, or none, the five national ones (New Year's Day, Good Friday, Canada Day, Labour Day, Christmas). A holiday on a weekend also closes the next weekday.
- `phone` (optional): the clinic's number, in any common format. It's stored as `+14165550123`, and patients see it in their messages as the number to call and the one callbacks come from.
- Emails are stored lowercase, and each email can have one account across all clinics.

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
    "phone": "+14165550123",
    "replyToEmail": null,
    "createdAt": "2026-10-05T12:00:00.000Z",
    "updatedAt": "2026-10-05T12:00:00.000Z"
  },
  "user": {
    "id": "7c41...",
    "email": "admin@citymedical.com",
    "name": "Dana Smith",
    "role": "admin",
    "status": "active",
    "lastLoginAt": "2026-10-05T12:00:00.000Z",
    "createdAt": "2026-10-05T12:00:00.000Z"
  }
}
```

**Errors:** `409` email already registered, `422` invalid fields, `429` too many attempts.

### POST /auth/login

**Request:** `{ "email": "admin@citymedical.com", "password": "..." }`

**Response (200):** `{ "token": "...", "clinic": { ... }, "user": { ... } }` (same shapes as above).

**Errors:**
- **`401`:** wrong email or password, a deactivated account, or an invitation not yet accepted. The response is the same in every case, so it never reveals which emails have accounts.
- **`429`:** after 10 failed attempts in 15 minutes per IP. Successful logins don't count.

### GET /auth/me
Returns `{ "clinic": { ... }, "user": { ... } }` for the person signed in.

### POST /auth/forgot-password
**Request:** `{ "email": "admin@citymedical.com" }`

**Response (202):** `{ "message": "If an account uses this email, a reset link is on its way." }`

- **Same answer for every email:** the response is identical whether or not the email has an account, so the endpoint can't reveal who is registered.
- **The link:** sent to the account's email, pointing to `APP_URL/reset-password?token=...`. It works once, for 60 minutes. Asking again replaces the previous link.
- **Limits:** at most one email per account every 2 minutes.

### POST /auth/reset-password
Also how invited staff set their first password: an invitation link (`APP_URL/accept-invite?token=...`) carries a token for this endpoint.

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

## Manual orders

For clinics without an EHR connection. Staff type in the order, and it goes through the same steps as an EHR order: patient record (encrypted), callback window, and message. Any signed-in staff member can use these; API keys can't (EHRs use the webhook above).

### POST /orders

**Request:**
```json
{
  "testType": "Lipid panel",
  "turnaroundDays": 3,
  "patientName": "Jane Doe",
  "chartNumber": "C-1001",
  "phone": "(416) 555-0142",
  "email": "jane@example.com",
  "language": "fr",
  "patientConsented": true
}
```

- `testType` (required, up to 100 characters): shown to staff only, never to the patient.
- `turnaroundDays` (required, 1 to 60): when the result should be back, counted from now.
- `phone`, `email`: at least one is required. The phone can be in any common format; it's stored as E.164.
- `chartNumber` (optional): the patient's chart number in the clinic's EMR. Orders with the same chart number belong to the same patient, their contact details are refreshed, and they're contacted the ways entered on the newest order. It's stored only as a hash. Without one, each order creates a new patient.
- `patientName` (optional): stored encrypted, never shown in the dashboard or the messages.
- `language` (optional): `en` or `fr`, the patient's language for messages. Empty or missing means the clinic's language.
- `patientConsented` (required, must be `true`): staff confirm the patient agreed to be contacted. Who confirmed it, and when, is kept in the audit log (`contact_consent`).

**Response (201):**
```json
{
  "outcome": "created",
  "order": { "id": "6f1c...", "orderNumber": "M-4FXK8N", "testType": "Lipid panel", "expectedReadyAt": "2026-10-10T15:00:00.000Z" },
  "notification": { "id": "a83b...", "status": "pending", "callbackWindow": { "start": "...", "end": "..." } }
}
```

- `orderNumber` is generated: `M-` and six characters without look-alikes (no 0/O, 1/I/L). It's what the callback list shows, so staff write it on the patient's chart.
- `outcome` is `skipped_patient_deleted` (with no `notification`) when the chart number belongs to a patient an admin deleted. Add the order again without the chart number to notify them.
- `422` with field `details` for invalid input.

### POST /orders/{testId}/cancel

Cancels an order added by hand, and any message not sent yet. Returns `{ "order": { "id", "orderNumber", "status": "cancelled" } }`.

- `400` if the order came from the EHR (cancel it there) or isn't open anymore.
- `404` if it doesn't exist or belongs to another clinic.

---

## Notifications

A notification is the SMS and/or email telling a patient when to expect a callback. Notifications are created by the EHR integration, or when staff add an order by hand (see [Manual orders](#manual-orders)).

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
        "status": "ordered",
        "source": "ehr"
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
- **Source:** `test.source` is `ehr` for orders from the EHR, or `manual` for orders staff added by hand.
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

### GET /analytics/waitlist

Waiting list insight: waits against the provincial target for each priority (A 3 days, B 10, C 28, D 90, E 365), throughput and list growth. JWT only. Counts and durations only, nothing about an individual patient.

| Query | |
|---|---|
| `serviceId` | One service; every service of the clinic if left out (`404` if it isn't the clinic's) |
| `weeks` | `12`, `26` (default) or `52` |

"On the list" means not yet seen (waiting or booked). A wait is referral to seen, in whole days; medians and the 90th percentile are nearest-rank, and `null` when there is nothing to measure.

```json
{
  "range": { "from": "…", "to": "…", "weeks": 26 },
  "onList": 15, "overTarget": 5, "overTargetRate": 0.333,
  "seen": 15, "seenPerWeek": 0.6, "seenWithinTargetRate": 0.8, "medianWaitDays": 18,
  "listChange": 15,
  "byPriority": [
    { "priority": "D", "targetDays": 90, "onList": 6, "overTarget": 0, "medianDaysWaiting": 40, "longestDaysWaiting": 80,
      "seen": 6, "seenWithinTarget": 6, "seenWithinTargetRate": 1, "medianWaitDays": 24, "p90WaitDays": 31 }
  ],
  "weeks": [ { "weekStart": "…", "added": 3, "seen": 2, "removed": 0, "onList": 14 } ]
}
```

`listChange` is how many more (or fewer, if negative) are on the list now than when the period began. Weeks are 7-day periods ending now, oldest first.

## Admin

### GET /admin/audit-logs
The clinic's audit trail: who read or changed what, and when. Viewing it is itself recorded.

`userId` (query parameter): only what one staff member did.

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
      "actorType": "user",
      "actorName": "Dana Smith",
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
  - `user`: a staff member. `actorId` is their user id, and `actorName` their name, even after deactivation.
  - `clinic`: the shared clinic login, on records from before staff accounts existed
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

### GET /admin/export
Downloads everything the clinic has in Clinic Notify as a ZIP of CSV files: `orders.csv`, `notifications.csv`, `calls.csv`, `staff.csv`, `audit_log.csv`, `clinic_settings.csv`, `closed_days.csv` and a `README.txt` describing them.

- **Response:** `200`, `Content-Type: application/zip`, with a file name like `clinic-notify-export-2026-11-20.zip` in `Content-Disposition`. It's never cached.
- **What's left out:** patient names, phone numbers, emails and raw EHR patient ids (minimum necessary). Rows link to patients by EHR order number.
- **The files:** times are in UTC; closed days are dates in the clinic's timezone. The CSVs open in Excel, and cells that could run as spreadsheet formulas are neutralised.
- **Audited:** each export is recorded as an `export` action.

### PATCH /admin/clinic
Changes what patients see in their messages.

**Request:** any of `{ "name": "...", "phone": "(416) 555-0123", "replyToEmail": "frontdesk@clinic.com", "language": "fr", "province": "QC", "callbackHours": { "openHour": 8, "closeHour": 12, "workDays": [1, 2, 3, 4, 5, 6] } }`. An empty string clears `phone`, `replyToEmail` or `province`.

**Response (200):** `{ "clinic": { ... } }`

- **`phone`:** shown in texts ("We'll call you ... from (416) 555-0123") and emails ("call us at ..."). Any common format is accepted. Numbers that aren't phone numbers get a `422`.
- **`replyToEmail`:** where patients' replies to the notification email go. Without it, replies go to the sending address.
- **Sender name:** emails always show the clinic's name as the sender.
- **`callbackHours`:** when the clinic's team calls patients back, in clinic time. `openHour` (6 to 20) and `closeHour` (8 to 22) are whole hours, at least two apart; `workDays` lists days from 0 (Sunday) to 6 (Saturday). Patients are only promised two-hour windows inside these hours. New clinics start at Monday to Friday, 9 to 17. Changing them affects new orders, not messages already sent.
- **`province`:** see [POST /auth/register](#post-authregister). Changing it affects new orders' callback windows, not ones already sent.
- **`language`:** `en` (the default) or `fr`. The language of texts and emails for patients who don't have their own (see `language` on [POST /orders](#post-orders)). French texts end with "ARRET pour vous désabonner" instead of "Reply STOP to opt out".

## Clinic closures

Days the clinic is closed beyond statutory holidays (a vacation week, a renovation). Callback windows never fall on them. Dates are `YYYY-MM-DD` in the clinic's timezone, and both ends are included.

### GET /closures
Upcoming closures (not yet over), oldest first. Any signed-in staff member.

```json
{ "closures": [ { "id": "5c1e...", "startDate": "2026-12-21", "endDate": "2027-01-04", "promisedCallbacks": 2 } ] }
```

- `promisedCallbacks`: patients whose message already went out promising a call during the closure (it was added afterwards). Staff should call them to rearrange.

### POST /closures
Admins only. **Request:** `{ "startDate": "2026-12-21", "endDate": "2027-01-04" }`

**Response (201):** `{ "closure": { "id", "startDate", "endDate" }, "rescheduled": 1, "alreadyPromised": 2 }`

- **Rescheduled:** messages not sent yet whose window fell in the closure get a new window right away (`rescheduled` counts them).
- **Already promised:** messages already sent can't be changed; `alreadyPromised` counts those patients.
- **Limits:** at most 92 days per closure and 50 upcoming closures. `422` for invalid or backwards dates, `400` for a closure that's already over.

### DELETE /closures/{id}
Admins only. `204`, or `404` if it doesn't exist or belongs to another clinic. Windows already given out don't move back.

## Waiting list

A specialist clinic's own waiting list, transparent to the patients on it. Design and principles: [WAITLIST.md](WAITLIST.md).

- **Order:** priority first (`A` most urgent to `E` least), then the referral date. Positions are given **within a priority**, plus how many more urgent patients are waiting, because urgent patients always go first.
- **Targets** (Quebec's CRDS): A ≤ 3 days, B ≤ 10, C ≤ 28, D ≤ 90, E ≤ 365. `overTarget` is true for a waiting patient past theirs.
- **Estimates** are a range of weeks (`lowWeeks` to `highWeeks`; 0 means within the coming week), from the service's weekly pace and the more urgent referrals arriving each week. `basis` is `history` (from the last 8 weeks, once there are 4) or `capacity` (the service's `weeklyCapacity`). With neither, the estimate is `null`: no number is invented.
- **Timeline events:** `joined`, `priority_changed`, `estimate_changed` (with `reason`: `moved_up`, `more_urgent_patients` or `clinic_pace`; only for changes worth telling the patient), `booked`, `rebooked`, `seen`, `removed`, `confirmed`. Reasons are codes, never free text.

### Services
- `GET /waitlist/services`: each service with how many wait at each priority (`waiting: {A, B, C, D, E}`).
- `POST /waitlist/services` (admins): `{ "name": "Rheumatology: new consultation", "weeklyCapacity": 5 }`. `409` for a duplicate name.
- `PATCH /waitlist/services/{id}` (admins): any of `name`, `weeklyCapacity` (or `null`), `active`. Changing the capacity updates everyone's estimate.

### The list
`GET /waitlist?serviceId=…&status=waiting&priority=D&page=1&pageSize=50`: entries in queue order (other statuses: most recent first), each with `position` (`inPriority`, `priorityGroupSize`, `moreUrgentAhead`, `totalAhead`), `estimate`, `daysWaiting`, `targetDays`, `overTarget` and masked contact details. Also returns the service's `pace`.

### Add a referral
`POST /waitlist`:
```json
{ "serviceId": "…", "priority": "D", "referredAt": "2026-11-02", "referringProvider": "Dr. Martin, GMF du Plateau",
  "patientName": "…", "chartNumber": "C-1001", "phone": "(514) 555-0142", "email": "…", "language": "fr", "patientConsented": true }
```
Returns `201` with the `entry` and `statusUrl`, the patient's private link. The link is looked up only by a hash of its token; the token is also kept encrypted so messages to the patient can include it. `referredAt` can't be in the future or more than two years back; a phone or email and consent are required; `409` if the patient is already waiting for this service.

### One entry
- `GET /waitlist/{id}`: the entry, its `timeline`, and its `messages` (kind, status, channels, when scheduled and sent, and any error; never the text, which holds the private link).
- `POST /waitlist/{id}/priority` `{ "priority": "C", "reason": "clinical_update" | "referral_corrected" | "other" }`
- `POST /waitlist/{id}/book` `{ "bookedFor": "<future ISO time>" }` (again to rebook)
- `POST /waitlist/{id}/seen`
- `POST /waitlist/{id}/remove` `{ "reason": "no_longer_needed" | "unreachable" | "duplicate" | "seen_elsewhere" | "other" }`
- `POST /waitlist/{id}/link`: a new private link; the old one stops working.

Every change recomputes the service's queue, so the other patients' positions and estimates stay current.

### Messages to patients
Sent by the scheduler, with the same safeguards as callback messages (quiet hours 9 PM to 8 AM clinic time, retries, STOP opt-outs, an audit record for each read of contact details), by text, email or both as the patient prefers, in their language:

| Kind | When |
|---|---|
| `joined` | Added to the list: their private link |
| `new_link` | Staff made a new link (an unsent older one is dropped) |
| `estimate_changed` | The estimate moved enough to tell them; at most once a week (a newer change replaces an unsent one) |
| `nearly_next` | The estimate moved to a week or less; once |
| `booked`, `rebooked` | An appointment was booked or moved; always the current time |
| `still_needed` | 8 weeks without hearing from them; once until they confirm |

Messages name the clinic but never the service, priority or patient, and are cancelled if they no longer apply when their time comes (booked, seen, left the list, data deleted).

Deleting a patient's data (`DELETE /admin/patients/{id}`) also takes them off every waiting list.

## Patient status page

The patient's private link, `…/status/{token}`, needs no login. Rate-limited to 60 requests a minute per IP; every wrong token gets the same `404`.

- `GET /status/{token}`: the clinic's name and phone, the service, priority and its target, status, days waiting, `position` (within their priority, and how many more urgent patients wait), `estimate`, the `timeline` and the language to show it in. **Never** the patient's name or contact details, and nothing about other patients except counts.
- `POST /status/{token}/confirm`: "I still need this appointment".
- `POST /status/{token}/leave`: "I no longer need it". Everyone behind them moves up.

## Staff (admins only)

Each person has their own login. Admins invite people by email; the invitee sets their own password from the link. Nobody is ever deleted: deactivating someone stops their access at once and keeps their name on the audit trail.

User shape: `{ "id", "email", "name", "role": "admin" | "staff", "status": "active" | "invited" | "deactivated", "lastLoginAt", "createdAt" }`

### GET /users
`{ "users": [ ... ] }`, everyone in the clinic, by name.

### POST /users
**Request:** `{ "email": "sam@citymedical.com", "name": "Sam Lee", "role": "staff" }` (`role` defaults to `staff`)

**Response (201):** `{ "user": { ... "status": "invited" } }`. An email with a link to `APP_URL/accept-invite?token=...` goes to them. It works once, for 72 hours.

**Errors:** `409` if the email already has an account (in any clinic).

### PATCH /users/{id}
**Request:** any of `{ "name": "...", "role": "admin" | "staff", "active": true | false }`

**Response (200):** `{ "user": { ... } }`

- **Deactivating:** logs the person out everywhere, permanently: reactivating them later doesn't revive old sessions. It also cancels any pending invitation link.
- **At least one admin:** a clinic must keep at least one active admin. Demoting or deactivating the last one is a `422` (`Make someone else an admin first`).

### POST /users/{id}/invite
Sends the invitation again, replacing the previous link.

**Errors:** `422` if the person already set a password; `429` if an invitation went out in the last 2 minutes.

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
- **Opt-out words:** a reply that is exactly STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, OPTOUT, REVOKE, or the French ARRET or ARRÊT opts the number out of texts. START, UNSTOP or YES opts it back in. Case and a trailing "." or "!" don't matter.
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
