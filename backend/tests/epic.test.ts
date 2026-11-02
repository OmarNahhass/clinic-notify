import { db } from '../src/services/database';
import { epicAdapter, toE164 } from '../src/services/ehr/epic';
import { EhrParseError } from '../src/services/ehr/adapter';
import { ingestEvents } from '../src/services/ehr/ingest';
import { createClinic, resetDb } from './helpers';

// FHIR R4 shapes as Epic sends them (ids are opaque strings; US phones often lack a country code)
const patient = (overrides: Record<string, unknown> = {}) => ({
  resourceType: 'Patient',
  id: 'eq081-VQEgP8drUUqCWzHfw3',
  name: [
    { use: 'old', family: 'Smith', given: ['Jane'] },
    { use: 'official', family: 'Doe', given: ['Jane', 'Q'] },
  ],
  telecom: [
    { system: 'phone', value: '608-555-0100', use: 'work' },
    { system: 'phone', value: '(202) 555-0142', use: 'mobile' },
    { system: 'email', value: 'jane@example.com' },
  ],
  ...overrides,
});

const serviceRequest = (overrides: Record<string, unknown> = {}) => ({
  resourceType: 'ServiceRequest',
  id: 'eW2yZ0aRsCGbRDdyoKV9x6w3',
  status: 'active',
  intent: 'order',
  code: {
    coding: [
      { system: 'urn:oid:1.2.840.114350.1.13.0.1.7.2.696580', code: 'LAB123', display: 'LIPID PANEL' },
      { system: 'http://loinc.org', code: '57698-3', display: 'Lipid panel with direct LDL' },
    ],
    text: 'Lipid Panel',
  },
  subject: { reference: 'Patient/eq081-VQEgP8drUUqCWzHfw3' },
  authoredOn: '2026-10-20T14:00:00Z',
  ...overrides,
});

const bundle = (...resources: object[]) => ({
  resourceType: 'Bundle',
  type: 'collection',
  entry: resources.map((resource: any) => ({ fullUrl: `https://fhir.epic.example/api/FHIR/R4/${resource.resourceType}/${resource.id}`, resource })),
});

const parse = (message: unknown) => epicAdapter.parseMessage(message);

describe('Epic FHIR adapter', () => {
  describe('ServiceRequest -> order_placed', () => {
    it('maps the order and the patient contact from the Bundle', () => {
      expect(parse(bundle(patient(), serviceRequest()))).toEqual([{
        type: 'order_placed',
        ehrOrderId: 'eW2yZ0aRsCGbRDdyoKV9x6w3',
        testType: 'Lipid Panel',
        testCode: '57698-3', // LOINC preferred over Epic's local code
        orderedAt: new Date('2026-10-20T14:00:00Z'),
        patient: {
          ehrPatientId: 'eq081-VQEgP8drUUqCWzHfw3',
          name: 'Jane Q Doe', // official name, not the old one
          phone: '+12025550142', // the mobile, normalized; the work number is skipped
          email: 'jane@example.com',
        },
      }]);
    });

    it('resolves subject references by full URL and urn:uuid too', () => {
      const p = patient();
      const byUrl = serviceRequest({ subject: { reference: 'https://fhir.epic.example/api/FHIR/R4/Patient/eq081-VQEgP8drUUqCWzHfw3' } });
      expect(parse(bundle(p, byUrl))).toHaveLength(1);

      const byUuid = {
        resourceType: 'Bundle',
        entry: [
          { fullUrl: 'urn:uuid:61ebe359-bfdc-4613-8bf2-c5e300945f0a', resource: p },
          { resource: serviceRequest({ subject: { reference: 'urn:uuid:61ebe359-bfdc-4613-8bf2-c5e300945f0a' } }) },
        ],
      };
      expect(parse(byUuid)).toHaveLength(1);
    });

    it('falls back to coding display, and to the first code without LOINC', () => {
      const [event] = parse(bundle(patient(), serviceRequest({
        code: { coding: [{ system: 'urn:oid:local', code: 'LAB123', display: 'LIPID PANEL' }] },
      }))) as any[];
      expect(event).toMatchObject({ testType: 'LIPID PANEL', testCode: 'LAB123' });
    });

    it('skips work and old numbers, and returns no phone if none is usable', () => {
      const [event] = parse(bundle(patient({ telecom: [
        { system: 'phone', value: '608-555-0100', use: 'work' },
        { system: 'phone', value: '202-555-0199', use: 'old' },
        { system: 'phone', value: '202-555-0198', use: 'home', period: { end: '2020-01-01' } },
        { system: 'email', value: 'jane@example.com' },
      ] }), serviceRequest())) as any[];
      expect(event.patient.phone).toBeUndefined();
      expect(event.patient.email).toBe('jane@example.com');
    });

    it('uses a home number when there is no mobile', () => {
      const [event] = parse(bundle(patient({ telecom: [{ system: 'phone', value: '202.555.0177', use: 'home' }] }), serviceRequest())) as any[];
      expect(event.patient.phone).toBe('+12025550177');
    });

    it.each([
      ['a draft', { status: 'draft' }],
      ['on hold', { status: 'on-hold' }],
      ['completed', { status: 'completed' }],
      ['a plan, not an order', { intent: 'plan' }],
    ])('ignores a ServiceRequest that is %s', (_label, overrides) => {
      expect(parse(bundle(patient(), serviceRequest(overrides)))).toEqual([]);
    });

    it.each([
      ['the Patient is missing from the Bundle', bundle(serviceRequest()), /subject Patient/],
      ['authoredOn is missing', bundle(patient(), serviceRequest({ authoredOn: undefined })), /authoredOn/],
      ['the code has no name', bundle(patient(), serviceRequest({ code: { coding: [{ code: 'X' }] } })), /code/],
      ['the message is not FHIR', { hello: 'world' }, /FHIR/],
    ])('rejects the message when %s', (_label, message, error) => {
      expect(() => parse(message)).toThrow(EhrParseError);
      expect(() => parse(message)).toThrow(error);
    });

    it('never puts patient details in error messages', () => {
      try {
        parse(bundle(patient(), serviceRequest({ authoredOn: 'not a date' })));
      } catch (err) {
        expect((err as Error).message).not.toMatch(/Jane|Doe|0142|jane@/);
        return;
      }
      throw new Error('expected a parse error');
    });
  });

  describe('ServiceRequest -> order_cancelled', () => {
    it.each(['revoked', 'entered-in-error'])('maps status %s', (status) => {
      expect(parse(serviceRequest({ status, meta: { lastUpdated: '2026-10-21T08:00:00Z' } }))).toEqual([
        { type: 'order_cancelled', ehrOrderId: 'eW2yZ0aRsCGbRDdyoKV9x6w3', cancelledAt: new Date('2026-10-21T08:00:00Z') },
      ]);
    });
  });

  describe('DiagnosticReport -> order_resulted (minimum necessary)', () => {
    const report = (overrides: Record<string, unknown> = {}) => ({
      resourceType: 'DiagnosticReport',
      id: 'eDR123',
      status: 'final',
      basedOn: [{ reference: 'ServiceRequest/eW2yZ0aRsCGbRDdyoKV9x6w3' }],
      issued: '2026-10-21T09:30:00Z',
      ...overrides,
    });

    it('maps a final report to its order', () => {
      expect(parse(report())).toEqual([
        { type: 'order_resulted', ehrOrderId: 'eW2yZ0aRsCGbRDdyoKV9x6w3', resultedAt: new Date('2026-10-21T09:30:00Z') },
      ]);
    });

    it.each(['registered', 'partial', 'preliminary', 'cancelled'])('ignores a %s report', (status) => {
      expect(parse(report({ status }))).toEqual([]);
    });

    it('ignores reports not tied to an order', () => {
      expect(parse(report({ basedOn: undefined }))).toEqual([]);
    });

    it('never reads result values, conclusions or attached reports', () => {
      const FORBIDDEN = ['result', 'conclusion', 'conclusionCode', 'presentedForm'];
      const trap = <T extends object>(target: T, isForbidden: (prop: string) => boolean): T =>
        new Proxy(target, {
          get(obj, prop, receiver) {
            if (typeof prop === 'string' && isForbidden(prop)) throw new Error(`adapter read forbidden field "${prop}"`);
            return Reflect.get(obj, prop, receiver);
          },
        });

      const guardedReport = trap(report({
        result: [{ reference: 'Observation/eOBS1' }],
        conclusion: 'LDL markedly elevated',
        presentedForm: [{ contentType: 'application/pdf', data: 'JVBERi0...' }],
      }), (prop) => FORBIDDEN.includes(prop));
      // An Observation holds the actual value: only its resourceType may be looked at
      const guardedObservation = trap({ resourceType: 'Observation', id: 'eOBS1', valueQuantity: { value: 212, unit: 'mg/dL' } },
        (prop) => prop !== 'resourceType');

      const events = parse({ resourceType: 'Bundle', entry: [{ resource: guardedReport }, { resource: guardedObservation }] });
      expect(events).toHaveLength(1);
      expect(JSON.stringify(events)).not.toMatch(/LDL|212|mg\/dL|JVBER/);
    });
  });

  it('skips resources we do not use', () => {
    expect(parse({ resourceType: 'Encounter', id: 'e1', status: 'finished' })).toEqual([]);
    expect(parse(patient())).toEqual([]);
    expect(parse({ resourceType: 'Bundle', type: 'collection' })).toEqual([]);
  });
});

describe('toE164', () => {
  it.each([
    ['(202) 555-0142', '+12025550142'],
    ['202-555-0142', '+12025550142'],
    ['1 202 555 0142', '+12025550142'],
    ['+44 20 7946 0958', '+442079460958'],
    ['555-0142', undefined],
    ['+0 123', undefined],
    ['', undefined],
  ])('%s -> %s', (raw, expected) => {
    expect(toE164(raw)).toBe(expected);
  });
});

describe('Epic adapter end to end through ingest', () => {
  beforeEach(() => resetDb());
  afterAll(() => db.destroy());

  it('places, then results an order', async () => {
    const clinicId = (await createClinic()).id;
    const actor = { actorType: 'system' as const, actorId: 'test' };

    const [placed] = await ingestEvents(clinicId, parse(bundle(patient(), serviceRequest())), actor);
    expect(placed.outcome).toBe('created');
    const notification = await db('notifications').where({ id: placed.notificationId }).first();
    expect(notification.channels).toEqual(['sms', 'email']);

    const resultedEvents = parse({ resourceType: 'DiagnosticReport', id: 'eDR1', status: 'final',
      basedOn: [{ reference: 'ServiceRequest/eW2yZ0aRsCGbRDdyoKV9x6w3' }], issued: '2026-10-21T09:30:00Z' });
    const [resulted] = await ingestEvents(clinicId, resultedEvents, actor);
    expect(resulted.outcome).toBe('updated');
    expect((await db('tests_ordered').where({ id: placed.testOrderId }).first()).status).toBe('resulted');
  });
});
