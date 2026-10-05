# EHR Integration Guide

## Overview

Clinic Notify integrates with major EHR systems to automatically detect when test results are ready and schedule patient notifications.

## Supported EHR Systems

### Phase 1 (MVP)
- **Epic** (FHIR API) - 44% market share
- **Cerner/Oracle Health** (HL7 v2) - 22% market share

### Phase 2
- eClinicalWorks
- NextGen Healthcare
- Athenahealth

## Epic Integration

### Setup

1. **Register with Epic App Orchard**
   - Go to https://appmarket.epic.com/
   - Create developer account
   - Register your app (Clinic Notify)
   - Request FHIR API access

2. **Get Credentials**
   - Client ID: `YOUR_EPIC_CLIENT_ID`
   - Client Secret: `YOUR_EPIC_CLIENT_SECRET`
   - FHIR Endpoint: Usually `https://[instance].epic.com/interconnect-fhir-oauth/api/FHIR/R4/`

3. **Configure in Clinic Notify**
   ```bash
   # backend/.env
   EPIC_CLIENT_ID=YOUR_EPIC_CLIENT_ID
   EPIC_CLIENT_SECRET=YOUR_EPIC_CLIENT_SECRET
   EPIC_FHIR_URL=https://[instance].epic.com/interconnect-fhir-oauth/api/FHIR/R4/
   ```

4. **Clinic Dashboard Setup**
   - Clinic admin visits dashboard
   - Clicks "Connect Epic"
   - Redirected to Epic OAuth consent screen
   - Authorizes Clinic Notify to access FHIR data
   - Returned to dashboard with confirmation

### How It Works

```
Epic EHR
   │
   └─> FHIR API (OAuth 2.0)
        │
        ├─ GET /Patient/{id}
        ├─ GET /DiagnosticReport
        └─ GET /Observation
        │
        v
   Clinic Notify Backend
        │
        ├─ Parse FHIR resources
        ├─ Extract: phone, email, test_type, turnaround_time
        └─ Create notification
        │
        v
   Patient Notification
        └─> SMS/Email
```

### FHIR Resources Used

**Patient**
```json
{
  "resourceType": "Patient",
  "id": "Z1234567",
  "telecom": [
    { "system": "phone", "value": "+14165551234" },
    { "system": "email", "value": "patient@example.com" }
  ],
  "name": [{ "given": ["John"], "family": "Doe" }]
}
```

**ServiceRequest (Test Order)**
```json
{
  "resourceType": "ServiceRequest",
  "id": "SR123",
  "subject": { "reference": "Patient/Z1234567" },
  "code": {
    "coding": [{
      "system": "http://loinc.org",
      "code": "58410-2",
      "display": "Complete blood count (CBC)"
    }]
  },
  "authoredOn": "2026-10-04T14:30:00Z",
  "note": [{ "text": "STAT" }]
}
```

**DiagnosticReport (Result)**
```json
{
  "resourceType": "DiagnosticReport",
  "id": "DR123",
  "subject": { "reference": "Patient/Z1234567" },
  "basedOn": [{ "reference": "ServiceRequest/SR123" }],
  "status": "final",
  "issued": "2026-10-07T10:15:00Z"
}
```

### Code Example

```typescript
// backend/src/services/ehr/epic.ts
import axios from 'axios';

class EpicEHRAdapter {
  private fhirUrl: string;
  private clientId: string;
  private clientSecret: string;
  private accessToken?: string;

  constructor() {
    this.fhirUrl = process.env.EPIC_FHIR_URL!;
    this.clientId = process.env.EPIC_CLIENT_ID!;
    this.clientSecret = process.env.EPIC_CLIENT_SECRET!;
  }

  // Get access token via OAuth
  async authenticate(): Promise<string> {
    const response = await axios.post(`${this.fhirUrl}/../oauth2/token`, {
      grant_type: 'client_credentials',
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    this.accessToken = response.data.access_token;
    return this.accessToken;
  }

  // Fetch patient data
  async getPatient(patientId: string) {
    const response = await axios.get(
      `${this.fhirUrl}/Patient/${patientId}`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
    );
    return response.data;
  }

  // Fetch test results
  async getTestResults(patientId: string) {
    const response = await axios.get(
      `${this.fhirUrl}/DiagnosticReport?subject=Patient/${patientId}`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } }
    );
    return response.data.entry;
  }

  // Parse and extract notification data
  parseTestResult(fhirResource: any) {
    return {
      patient_id: fhirResource.subject.reference.split('/')[1],
      test_type: fhirResource.code?.coding[0]?.display || 'Lab Test',
      completed_at: fhirResource.issued,
    };
  }
}

export default EpicEHRAdapter;
```

## Cerner Integration

### Setup

1. **Register with Cerner**
   - Contact your Cerner account manager
   - Request HL7 v2 access
   - Get HL7 connection details

2. **Get Connection Info**
   - HL7 Host: `hl7.cerner.com`
   - HL7 Port: `2575` (or custom)
   - Sending facility: `CLINICNOTIFY`
   - Receiving facility: `CERNER`

3. **Configure in Clinic Notify**
   ```bash
   # backend/.env
   CERNER_HL7_HOST=hl7.cerner.com
   CERNER_HL7_PORT=2575
   CERNER_SENDING_FACILITY=CLINICNOTIFY
   CERNER_RECEIVING_FACILITY=CERNER
   ```

### How It Works

```
Cerner EHR
   │
   └─> HL7 v2 Message (MLLP protocol)
        │
        ├─ ORM^O01 (Order message)
        │  └─ OBR (Order detail)
        │  └─ OBX (Observation)
        │
        ├─ ORU^R01 (Result message)
        │  └─ OBX (Observation result)
        │  └─ NTE (Notes)
        │
        v
   Clinic Notify Backend
        │
        ├─ Parse HL7 segments
        ├─ Extract PID (patient), OBR (test), OBX (result)
        └─ Create notification
        │
        v
   Patient Notification
```

### HL7 Message Example

**Order Message (ORM^O01)**
```
MSH|^~\&|CERNER|HOSPITAL|CLINICNOTIFY|CLINIC|20261004143000||ORM^O01|MSG123|P|2.5
PID|||Z1234567||DOE^JOHN||19800101|M
OBR|1|SR123|DR123|58410-2^Complete blood count (CBC)^LN|R|||20261004|||||||||||F
```

**Result Message (ORU^R01)**
```
MSH|^~\&|CERNER|HOSPITAL|CLINICNOTIFY|CLINIC|20261007101500||ORU^R01|MSG124|P|2.5
PID|||Z1234567||DOE^JOHN||19800101|M
OBR|1|SR123|DR123|58410-2^Complete blood count (CBC)^LN|F|||20261004
OBX|1|NM|5821-4^Leukocytes^LN||7.2|K/uL|4.5-11.0|N|||F
OBX|2|NM|789-8^Erythrocytes^LN||4.8|M/uL|4.5-5.9|N|||F
```

### Code Example

```typescript
// backend/src/services/ehr/cerner.ts
import net from 'net';

class CernerEHRAdapter {
  private host: string;
  private port: number;

  constructor() {
    this.host = process.env.CERNER_HL7_HOST!;
    this.port = parseInt(process.env.CERNER_HL7_PORT || '2575');
  }

  // Connect and listen for HL7 messages
  async startListener() {
    const server = net.createServer((socket) => {
      socket.on('data', (buffer) => {
        const message = this.parseHL7(buffer.toString());
        this.handleMessage(message);
      });
    });

    server.listen(this.port, () => {
      console.log(`HL7 listener on port ${this.port}`);
    });
  }

  // Parse HL7 v2 message
  parseHL7(rawMessage: string) {
    const segments = rawMessage.split('\r');
    const parsed: any = {};

    segments.forEach((segment) => {
      const fields = segment.split('|');
      const segmentType = fields[0];

      if (segmentType === 'PID') {
        parsed.patient_id = fields[3];
        parsed.patient_name = fields[5];
        parsed.patient_phone = fields[13];
      }
      if (segmentType === 'OBR') {
        parsed.order_id = fields[3];
        parsed.test_code = fields[4];
        parsed.ordered_date = fields[7];
      }
      if (segmentType === 'OBX') {
        parsed.result_value = fields[5];
        parsed.result_unit = fields[6];
      }
    });

    return parsed;
  }

  // Handle incoming HL7 message
  async handleMessage(message: any) {
    // Extract turnaround time based on test type
    const turnaroundHours = this.getExpectedTurnaround(message.test_code);
    const expectedReadyAt = new Date();
    expectedReadyAt.setHours(expectedReadyAt.getHours() + turnaroundHours);

    // Create notification
    await createNotification({
      patient_id: message.patient_id,
      test_type: message.test_code,
      expected_ready_at: expectedReadyAt,
      phone: message.patient_phone,
      patient_name: message.patient_name,
    });
  }

  getExpectedTurnaround(testCode: string): number {
    const turnaroundMap: { [key: string]: number } = {
      '58410-2': 24, // CBC
      '2345-7': 24,  // Glucose
      '17861-6': 48, // Pathology
    };
    return turnaroundMap[testCode] || 48; // Default 48 hours
  }
}

export default CernerEHRAdapter;
```

## Webhook Integration

If your EHR supports webhooks, configure them to push events directly to Clinic Notify:

```bash
POST /api/webhooks/ehr
Content-Type: application/json
Authorization: Bearer webhook_secret_token

{
  "event": "test_result_ready",
  "patient_id": "Z1234567",
  "test_type": "CBC",
  "result_timestamp": "2026-10-07T10:15:00Z"
}
```

## Testing

### Local Testing
```bash
# Mock Epic FHIR API
npm run mock:epic

# Mock Cerner HL7 stream
npm run mock:cerner

# Run integration tests
npm run test:integration
```

### Sandbox Environment
- Epic Sandbox: https://sandbox.epic.com
- Cerner Sandbox: Contact Cerner representative

## Troubleshooting

### Epic OAuth Not Working
- Verify Client ID/Secret are correct
- Check FHIR endpoint URL includes `/api/FHIR/R4/`
- Ensure clinic admin is Epic user (not patient)

### Cerner HL7 Connection Failed
- Verify host/port in .env
- Check firewall rules allow outbound port 2575
- Confirm sending/receiving facilities match Cerner config

### Missing Patient Data
- Check FHIR resources include required fields (name, contact)
- Verify HL7 segments have PID with phone/email
- Enable audit logging to see what data was extracted

## Resources

- **Epic FHIR:** https://fhir.epic.com
- **Cerner Integration:** Contact your Cerner representative
- **HL7 Standard:** http://www.hl7.org/
- **LOINC Codes:** https://loinc.org/
