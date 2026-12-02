import { EhrSystem } from '../../models/Clinic';

// ============================================
// EHR ADAPTER INTERFACE
// ============================================
// Every EHR (Epic FHIR, Cerner HL7 v2, the dev mock) is translated into the same small set of
// events. The rest of the app only ever sees these events, so EHRs are swappable.
//
// Minimum-necessary rule (HIPAA): events carry contact info, test type and timing ONLY.
// There is deliberately no field for result values, diagnoses or notes. Adapters must not
// read Observation / OBX result data at all.

export type ConcreteEhrSystem = Exclude<EhrSystem, 'none'> | 'mock';

// Patient contact details as received from the EHR (encrypted by models/Patient before saving)
export interface EhrPatientContact {
  ehrPatientId: string;
  name?: string;
  phone?: string; // E.164 format, e.g. "+12025550142" - adapters normalize before returning
  email?: string;
  language?: 'en' | 'fr'; // the patient's preferred language for messages, if the EHR knows it
}

// A test was ordered -> we create the patient (if new), the test order, and schedule a notification
export interface OrderPlacedEvent {
  type: 'order_placed';
  ehrOrderId: string;
  testType: string; // human-readable name, e.g. "Lipid Panel"
  testCode?: string; // LOINC / local code, used later to predict turnaround
  orderedAt: Date;
  expectedTurnaroundHours?: number; // if the EHR provides one; otherwise we estimate
  contactConsent?: boolean; // staff confirmed the patient agreed to be contacted (orders added by hand)
  patient: EhrPatientContact;
}

// The result is available (we never receive what it is) -> mark resulted, prompt the callback
export interface OrderResultedEvent {
  type: 'order_resulted';
  ehrOrderId: string;
  resultedAt: Date;
}

// The order was cancelled -> cancel any pending notifications
export interface OrderCancelledEvent {
  type: 'order_cancelled';
  ehrOrderId: string;
  cancelledAt: Date;
}

export type EhrEvent = OrderPlacedEvent | OrderResultedEvent | OrderCancelledEvent;

export interface EhrAdapter {
  readonly system: ConcreteEhrSystem;

  // Turns one incoming message (FHIR JSON from an Epic webhook, an HL7 v2 string from Cerner,
  // ...) into zero or more events. Messages we don't care about return [].
  // Throws EhrParseError for malformed input.
  parseMessage(message: unknown): EhrEvent[];
}

// Thrown for malformed EHR messages; the webhook route turns it into a 400 for the sender
export class EhrParseError extends Error {
  constructor(message: string, public readonly system: ConcreteEhrSystem) {
    super(message);
    this.name = 'EhrParseError';
    Object.setPrototypeOf(this, EhrParseError.prototype);
  }
}
