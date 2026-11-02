import { EhrAdapter, EhrEvent, EhrParseError, EhrPatientContact } from './adapter';

// ============================================
// EPIC ADAPTER (FHIR R4)
// ============================================
// Accepts FHIR R4 JSON pushed by the clinic's Epic integration (interface engine / event feed):
// a single resource, or a Bundle of them. Resources we use:
//
//   ServiceRequest (intent "order")    status active                     -> order_placed
//                                      status revoked / entered-in-error -> order_cancelled
//   DiagnosticReport                   status final / amended / corrected -> order_resulted
//   Patient                            only as the subject of a ServiceRequest in the same Bundle
//
// Minimum necessary (see adapter.ts): from a DiagnosticReport we read ONLY status, timing and
// basedOn (which order it belongs to). Never result, conclusion, conclusionCode or presentedForm.
// Observation resources hold result values and are ignored without being read.
// Everything else (Encounter, Appointment, ...) is not our concern and is skipped.
//
// Errors name resources by id only, never by content, since they are returned to the sender and logged.

type FhirResource = { resourceType?: unknown; id?: unknown; [key: string]: any };

const fail = (message: string): never => {
  throw new EhrParseError(message, 'epic');
};

const isObject = (value: unknown): value is FhirResource =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// ============================================
// BUNDLE + REFERENCES
// ============================================

interface Entry {
  fullUrl?: string;
  resource: FhirResource;
}

const entriesOf = (message: FhirResource): Entry[] => {
  if (message.resourceType !== 'Bundle') return [{ resource: message }];
  if (!Array.isArray(message.entry)) return [];
  return message.entry
    .filter((e: unknown) => isObject(e) && isObject((e as Entry).resource))
    .map((e: Entry) => ({ fullUrl: typeof e.fullUrl === 'string' ? e.fullUrl : undefined, resource: e.resource }));
};

// "Patient/abc", "https://fhir.example.org/api/FHIR/R4/Patient/abc" or "urn:uuid:..." (matched against fullUrl)
const resolve = (reference: unknown, entries: Entry[], resourceType: string): FhirResource | undefined => {
  if (typeof reference !== 'string') return undefined;
  return entries.find(({ fullUrl, resource }) =>
    resource.resourceType === resourceType &&
    (fullUrl === reference || (typeof resource.id === 'string' && (reference === `${resourceType}/${resource.id}` ||
      reference.endsWith(`/${resourceType}/${resource.id}`))))
  )?.resource;
};

// Logical id from a reference, for orders we only need the id of (DiagnosticReport.basedOn)
const idFromReference = (reference: unknown, resourceType: string): string | undefined => {
  if (typeof reference !== 'string') return undefined;
  const match = reference.match(new RegExp(`(?:^|/)${resourceType}/([^/]+)$`));
  return match?.[1];
};

const requireId = (resource: FhirResource): string =>
  typeof resource.id === 'string' && resource.id.trim() ? resource.id.trim() : fail(`${resource.resourceType} without an id`);

const parseDate = (value: unknown, what: string): Date => {
  const date = typeof value === 'string' ? new Date(value) : new Date(NaN);
  return Number.isNaN(date.getTime()) ? fail(what) : date;
};

// ============================================
// PATIENT CONTACT
// ============================================

// Epic usually stores US numbers without a country code: "(202) 555-0142", "202-555-0142".
// Returns E.164, or undefined if the number can't be normalized (the patient may still have email).
export const toE164 = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) return digits.length >= 8 && digits.length <= 15 && digits[0] !== '0' ? `+${digits}` : undefined;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return undefined;
};

const isCurrent = (contactPoint: any): boolean =>
  contactPoint.use !== 'old' && !(contactPoint.period?.end && new Date(contactPoint.period.end) < new Date());

// We text this number, so a mobile wins; work numbers are skipped (shared lines, and not the patient's own)
const pickPhone = (telecom: any[]): string | undefined => {
  const phones = telecom.filter((t) => (t.system === 'phone' || t.system === 'sms') && typeof t.value === 'string' && isCurrent(t));
  const ranked = [
    ...phones.filter((t) => t.use === 'mobile' || t.system === 'sms'),
    ...phones.filter((t) => t.use !== 'mobile' && t.system !== 'sms' && t.use !== 'work'),
  ].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  for (const t of ranked) {
    const e164 = toE164(t.value);
    if (e164) return e164;
  }
  return undefined;
};

const pickEmail = (telecom: any[]): string | undefined =>
  telecom.find((t) => t.system === 'email' && typeof t.value === 'string' && t.value.includes('@') && isCurrent(t))?.value.trim();

const pickName = (names: unknown): string | undefined => {
  if (!Array.isArray(names) || names.length === 0) return undefined;
  const name = names.find((n) => n?.use === 'official') ?? names.find((n) => n?.use !== 'old') ?? names[0];
  if (typeof name?.text === 'string' && name.text.trim()) return name.text.trim();
  const parts = [...(Array.isArray(name?.given) ? name.given : []), name?.family].filter((p) => typeof p === 'string' && p.trim());
  return parts.length > 0 ? parts.join(' ').slice(0, 255) : undefined;
};

const toContact = (patient: FhirResource): EhrPatientContact => {
  const telecom = Array.isArray(patient.telecom) ? patient.telecom.filter(isObject) : [];
  return {
    ehrPatientId: requireId(patient),
    name: pickName(patient.name),
    phone: pickPhone(telecom),
    email: pickEmail(telecom),
  };
};

// ============================================
// RESOURCES -> EVENTS
// ============================================

const LOINC = 'http://loinc.org';

const fromServiceRequest = (sr: FhirResource, entries: Entry[]): EhrEvent | null => {
  if (sr.intent !== 'order') return null; // plans and proposals aren't orders yet
  const ehrOrderId = requireId(sr);

  if (sr.status === 'revoked' || sr.status === 'entered-in-error') {
    return { type: 'order_cancelled', ehrOrderId, cancelledAt: sr.meta?.lastUpdated ? parseDate(sr.meta.lastUpdated, `ServiceRequest ${ehrOrderId}: invalid meta.lastUpdated`) : new Date() };
  }
  if (sr.status !== 'active') return null; // draft, on-hold, completed: nothing to schedule

  const patient = resolve(sr.subject?.reference, entries, 'Patient');
  if (!patient) fail(`ServiceRequest ${ehrOrderId}: subject Patient must be included in the Bundle`);

  const codings: any[] = Array.isArray(sr.code?.coding) ? sr.code.coding.filter(isObject) : [];
  const loinc = codings.find((c) => c.system === LOINC && typeof c.code === 'string');
  const testType = [sr.code?.text, ...codings.map((c) => c.display)].find((t) => typeof t === 'string' && t.trim())?.trim();
  if (!testType) fail(`ServiceRequest ${ehrOrderId}: code has no text or display`);

  return {
    type: 'order_placed',
    ehrOrderId,
    testType: testType!.slice(0, 255),
    testCode: loinc?.code ?? codings.find((c) => typeof c.code === 'string')?.code,
    orderedAt: parseDate(sr.authoredOn, `ServiceRequest ${ehrOrderId}: missing or invalid authoredOn`),
    patient: toContact(patient!),
  };
};

const RESULTED_STATUSES = ['final', 'amended', 'corrected', 'appended'];

// Reads status, issued/effective and basedOn ONLY (minimum necessary)
const fromDiagnosticReport = (report: FhirResource): EhrEvent[] => {
  if (!RESULTED_STATUSES.includes(report.status)) return []; // registered / partial / preliminary: not ready yet
  const basedOn: unknown[] = Array.isArray(report.basedOn) ? report.basedOn : [];
  const orderIds = basedOn
    .map((ref) => idFromReference(isObject(ref) ? ref.reference : undefined, 'ServiceRequest'))
    .filter((id): id is string => !!id);
  if (orderIds.length === 0) return []; // not tied to an order we could have scheduled

  const when = report.issued ?? report.effectiveDateTime ?? report.effectivePeriod?.end;
  const resultedAt = when ? parseDate(when, `DiagnosticReport ${requireId(report)}: invalid issued/effective time`) : new Date();
  return [...new Set(orderIds)].map((ehrOrderId) => ({ type: 'order_resulted' as const, ehrOrderId, resultedAt }));
};

export const epicAdapter: EhrAdapter = {
  system: 'epic',

  parseMessage(message: unknown): EhrEvent[] {
    if (!isObject(message) || typeof message.resourceType !== 'string') fail('Message must be a FHIR R4 resource or Bundle');
    const entries = entriesOf(message as FhirResource);

    const events: EhrEvent[] = [];
    for (const { resource } of entries) {
      switch (resource.resourceType) {
        case 'ServiceRequest': {
          const event = fromServiceRequest(resource, entries);
          if (event) events.push(event);
          break;
        }
        case 'DiagnosticReport':
          events.push(...fromDiagnosticReport(resource));
          break;
        default:
          // Patient is read via ServiceRequest.subject; Observation (result values) and the rest are skipped
          break;
      }
    }
    return events;
  },
};
