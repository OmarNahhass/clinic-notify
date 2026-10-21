# Clinic Notify API Documentation

## Overview

The Clinic Notify API provides endpoints for clinics to:
- Manage EHR integrations
- Schedule and track notifications
- View analytics
- Access audit logs

All endpoints require authentication via JWT token or API key.

## Authentication

### API Key
```bash
curl -H "Authorization: Bearer YOUR_API_KEY" \
  https://api.clinicnotify.com/v1/notifications
```

### JWT Token
```bash
# Login to get token
POST /api/auth/login
Content-Type: application/json

{
  "email": "clinic@example.com",
  "password": "secure_password"
}

# Use token in header
Authorization: Bearer eyJhbGciOiJIUzI1NiIs...
```

## Base URL
```
https://api.clinicnotify.com/v1
```

## Endpoints

### Authentication

#### POST /auth/register
Register a new clinic.

**Request:**
```json
{
  "clinic_name": "City Medical Center",
  "email": "admin@citymedical.com",
  "password": "secure_password",
  "timezone": "America/Toronto"
}
```

**Response (201):**
```json
{
  "clinic_id": "clinic_123",
  "api_key": "sk_live_abc123...",
  "jwt_token": "eyJhbGciOiJIUzI1NiIs...",
  "created_at": "2026-10-05T12:00:00Z"
}
```

### Integrations

#### POST /integrations/epic/oauth
Start Epic OAuth flow.

**Request:**
```json
{
  "redirect_uri": "https://yourapp.com/oauth/callback"
}
```

**Response:**
```json
{
  "auth_url": "https://fhir.epic.com/interconnect-fhir-oauth/oauth2/authorize?client_id=...",
  "state": "random_state_value"
}
```

#### POST /integrations/epic/callback
Handle Epic OAuth callback.

**Request:**
```json
{
  "code": "authorization_code_from_epic",
  "state": "random_state_value"
}
```

**Response (200):**
```json
{
  "clinic_id": "clinic_123",
  "ehr_system": "epic",
  "status": "connected",
  "connected_at": "2026-10-05T12:30:00Z"
}
```

### Notifications

#### POST /notifications/schedule
Schedule a notification for a patient.

**Request:**
```json
{
  "patient_id": "pat_123",
  "test_type": "Complete Blood Count",
  "expected_ready_at": "2026-10-07T12:00:00Z",
  "phone": "+14165551234",
  "email": "patient@example.com",
  "notification_channels": ["sms", "email"],
  "patient_name": "John Doe"
}
```

**Response (201):**
```json
{
  "notification_id": "notif_123",
  "scheduled_for": "2026-10-07T10:00:00Z",
  "window_start": "2026-10-07T10:00:00Z",
  "window_end": "2026-10-07T12:00:00Z",
  "status": "scheduled",
  "channels": ["sms", "email"]
}
```

#### GET /notifications/:notification_id
Get notification status.

**Response (200):**
```json
{
  "notification_id": "notif_123",
  "patient_id": "pat_123",
  "test_type": "Complete Blood Count",
  "status": "delivered",
  "scheduled_for": "2026-10-07T10:00:00Z",
  "delivered_at": "2026-10-07T10:15:30Z",
  "channels_status": {
    "sms": "delivered",
    "email": "delivered"
  }
}
```

#### GET /notifications
List all notifications for clinic.

**Query Parameters:**
- `status`: pending, delivered, failed, cancelled
- `date_from`: ISO date (filter by scheduled date)
- `date_to`: ISO date
- `page`: pagination (default 1)
- `limit`: results per page (default 50)

**Response (200):**
```json
{
  "total": 250,
  "page": 1,
  "limit": 50,
  "notifications": [
    {
      "notification_id": "notif_123",
      "patient_name": "John Doe",
      "test_type": "CBC",
      "status": "delivered",
      "scheduled_for": "2026-10-07T10:00:00Z"
    }
  ]
}
```

### Analytics

#### GET /analytics/dashboard
Aggregate metrics for the clinic dashboard. Dashboard login (JWT) only; API keys are rejected.
Counts and rates only: no patient, contact or order identifiers are returned.

**Query Parameters:**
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
- Validation errors return 422.

### Audit Logs

#### GET /admin/audit-logs
Get HIPAA audit trail.

**Query Parameters:**
- `action`: read, write, delete
- `resource`: clinic, patient, notification
- `date_from`: ISO date
- `date_to`: ISO date
- `limit`: results per page

**Response (200):**
```json
{
  "total": 1250,
  "logs": [
    {
      "timestamp": "2026-10-05T12:00:00Z",
      "user_id": "user_123",
      "action": "read",
      "resource": "patient_pat_123",
      "status": "success",
      "ip_address": "192.168.1.1"
    }
  ]
}
```

## Error Handling

All errors return a JSON response with status code and message.

### Error Response Format
```json
{
  "error": "invalid_request",
  "message": "Phone number is required",
  "status": 400
}
```

### Common Error Codes
- `400` - Bad Request
- `401` - Unauthorized (invalid/expired token)
- `403` - Forbidden (insufficient permissions)
- `404` - Not Found
- `429` - Too Many Requests (rate limited)
- `500` - Internal Server Error
- `503` - Service Unavailable

## Rate Limiting

- **Free tier:** 100 requests per 15 minutes
- **Pro tier:** 1000 requests per 15 minutes
- **Enterprise:** Custom limits

Rate limit headers:
```
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 45
X-RateLimit-Reset: 1696524000
```

## Webhooks

Clinics can subscribe to events:
- `notification.scheduled`
- `notification.delivered`
- `notification.failed`
- `patient.confirmed`

### Webhook Payload
```json
{
  "event": "notification.delivered",
  "timestamp": "2026-10-07T10:15:30Z",
  "data": {
    "notification_id": "notif_123",
    "patient_id": "pat_123",
    "channel": "sms"
  }
}
```

## Pagination

List endpoints support pagination via `page` and `limit` query parameters.

```
GET /notifications?page=2&limit=50
```

Response includes:
- `total` - Total number of records
- `page` - Current page number
- `limit` - Records per page
- `data` - Array of records

## Versioning

Current API version: `v1`

Future versions will be available at `/v2`, `/v3`, etc. Older versions will be supported for 12 months after a new version is released.
