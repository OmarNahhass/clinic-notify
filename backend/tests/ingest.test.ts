import { db } from '../src/services/database';
import integrationRoutes from '../src/routes/integrations';
import { generateApiKey } from '../src/middleware/auth';
import { decryptOptional, hashIdentifier } from '../src/services/crypto';
import { authHeader, createClinic, resetDb, serve } from './helpers';

// End to end through POST /api/v1/integrations/mock/webhook: mock adapter -> ingest -> database.

describe('EHR ingest (mock webhook)', () => {
  let api: ReturnType<typeof serve>;
  let clinicId: string;
  let apiKey: string;

  beforeAll(() => {
    api = serve('/api/v1/integrations', integrationRoutes);
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const clinicWithKey = async () => {
    const key = generateApiKey();
    const clinic = await createClinic({ api_key_hash: key.hash, api_key_prefix: key.prefix });
    return { clinicId: clinic.id, apiKey: key.key };
  };

  beforeEach(async () => {
    await resetDb();
    ({ clinicId, apiKey } = await clinicWithKey());
  });

  const send = async (body: unknown, headers: Record<string, string> = { 'x-api-key': apiKey }, system = 'mock') => {
    const res = await fetch(`${api.base}/${system}/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  const placed = (overrides: Record<string, unknown> = {}, patient: Record<string, unknown> = {}) => ({
    type: 'order_placed',
    orderId: 'ORD-1',
    testType: 'Lipid Panel',
    orderedAt: '2026-10-20T14:00:00Z',
    turnaroundHours: 24,
    ...overrides,
    patient: { id: 'E1', name: 'Jane Doe', phone: '+12025550142', ...patient },
  });

  const outcomes = (body: any) => body.results.map((r: any) => r.outcome);

  // ============================================
  // order_placed
  // ============================================

  it('creates an encrypted patient, the test order and a pending notification', async () => {
    const { status, body } = await send(placed());
    expect(status).toBe(200);
    expect(outcomes(body)).toEqual(['created']);

    const patient = await db('patients').where({ clinic_id: clinicId }).first();
    expect(patient.ehr_patient_id_hash).toBe(hashIdentifier('E1'));
    expect(patient.name_encrypted).not.toContain('Jane');
    expect(patient.phone_encrypted).not.toContain('0142');
    expect(decryptOptional(patient.phone_encrypted)).toBe('+12025550142');

    const order = await db('tests_ordered').where({ id: body.results[0].testOrderId }).first();
    expect(order).toMatchObject({ ehr_order_id: 'ORD-1', test_type: 'Lipid Panel', status: 'ordered', patient_id: patient.id });

    const notification = await db('notifications').where({ id: body.results[0].notificationId }).first();
    expect(notification).toMatchObject({ status: 'pending', channels: ['sms'], test_id: order.id });
    expect(notification.callback_window_start.getTime()).toBeLessThan(notification.callback_window_end.getTime());
  });

  it('treats a replayed order as a duplicate and creates nothing new', async () => {
    await send(placed());
    const { status, body } = await send(placed());
    expect(status).toBe(200); // the EHR delivered fine and must not retry
    expect(outcomes(body)).toEqual(['duplicate']);
    expect(await db('notifications').where({ clinic_id: clinicId })).toHaveLength(1);
  });

  it('reuses the patient for a new order and refreshes their contact info', async () => {
    await send(placed());
    await send(placed({ orderId: 'ORD-2' }, { phone: '+12025550199' }));
    const patients = await db('patients').where({ clinic_id: clinicId });
    expect(patients).toHaveLength(1);
    expect(decryptOptional(patients[0].phone_encrypted)).toBe('+12025550199');
    expect(await db('tests_ordered').where({ patient_id: patients[0].id })).toHaveLength(2);
  });

  it.each([
    ['phone only', { email: undefined }, ['sms']],
    ['email only', { phone: undefined, email: 'jane@example.com' }, ['email']],
    ['phone and email', { email: 'jane@example.com' }, ['sms', 'email']],
  ])('picks channels from contact info: %s', async (_label, patient, channels) => {
    const { body } = await send(placed({}, patient));
    expect((await db('notifications').where({ id: body.results[0].notificationId }).first()).channels).toEqual(channels);
  });

  it('saves the order but schedules nothing when there is no contact info', async () => {
    const { body } = await send(placed({}, { phone: undefined }));
    expect(outcomes(body)).toEqual(['skipped_no_contact']);
    expect(await db('tests_ordered').where({ clinic_id: clinicId })).toHaveLength(1);
    expect(await db('notifications').where({ clinic_id: clinicId })).toHaveLength(0);
  });

  it('audits patient creation as the API key, without PHI', async () => {
    await send(placed({}, { email: 'jane@example.com' }));
    const patient = await db('patients').where({ clinic_id: clinicId }).first();
    const audit = await db('audit_trail').where({ resource: 'patient', resource_id: patient.id, action: 'create' }).first();
    expect(audit).toMatchObject({ actor_type: 'api_key', clinic_id: clinicId });
    expect(audit.new_value).toEqual({ name: '[encrypted]', phone: '[encrypted]', email: '[encrypted]' });
  });

  it('keeps clinics separate: the same order and patient ids in two clinics are two records', async () => {
    const other = await clinicWithKey();
    await send(placed());
    const { body } = await send(placed(), { 'x-api-key': other.apiKey });
    expect(outcomes(body)).toEqual(['created']);
    expect(await db('patients')).toHaveLength(2);
  });

  // ============================================
  // order_resulted / order_cancelled
  // ============================================

  it('marks an order resulted once; repeats and unknown orders change nothing', async () => {
    await send(placed());
    const resulted = { type: 'order_resulted', orderId: 'ORD-1', resultedAt: '2026-10-21T09:30:00Z' };
    expect(outcomes((await send(resulted)).body)).toEqual(['updated']);
    expect(await db('tests_ordered').where({ ehr_order_id: 'ORD-1' }).first()).toMatchObject({
      status: 'resulted', resulted_at: new Date('2026-10-21T09:30:00Z'),
    });
    expect(outcomes((await send(resulted)).body)).toEqual(['no_change']);
    expect(outcomes((await send({ ...resulted, orderId: 'NOPE' })).body)).toEqual(['unknown_order']);
  });

  it('cancels the order and its pending notification', async () => {
    const { body } = await send(placed());
    expect(outcomes((await send({ type: 'order_cancelled', orderId: 'ORD-1' })).body)).toEqual(['updated']);
    expect((await db('tests_ordered').where({ ehr_order_id: 'ORD-1' }).first()).status).toBe('cancelled');
    expect((await db('notifications').where({ id: body.results[0].notificationId }).first()).status).toBe('cancelled');
  });

  it('processes a batch in order', async () => {
    const { body } = await send([placed(), placed({ orderId: 'ORD-2' }), { type: 'order_cancelled', orderId: 'ORD-2' }]);
    expect(body).toMatchObject({ received: 3, events: 3 });
    expect(outcomes(body)).toEqual(['created', 'created', 'updated']);
  });

  // ============================================
  // Validation and access
  // ============================================

  it('rejects the whole batch if any message is malformed, saving nothing', async () => {
    const { status, body } = await send([placed(), placed({ orderId: 'ORD-2' }, { phone: '202-555-0142' })]);
    expect(status).toBe(400);
    expect(JSON.stringify(body)).toContain('Message 1');
    expect(await db('tests_ordered').where({ clinic_id: clinicId })).toHaveLength(0);
  });

  it('rejects messages that carry result values (we never store results)', async () => {
    const { status } = await send(placed({ result: '7.2 mmol/L' }));
    expect(status).toBe(400);
    expect(await db('tests_ordered').where({ clinic_id: clinicId })).toHaveLength(0);
  });

  it('ignores message types we do not handle', async () => {
    const { status, body } = await send({ type: 'patient_admitted', patientId: 'E1' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ received: 1, events: 0, results: [] });
  });

  it('limits batches to 100 messages', async () => {
    expect((await send(Array.from({ length: 101 }, (_, i) => placed({ orderId: `ORD-${i}` })))).status).toBe(400);
    expect((await send([])).status).toBe(400);
  });

  it('accepts only API keys: no key, a wrong key or a dashboard login get 401', async () => {
    expect((await send(placed(), {})).status).toBe(401);
    expect((await send(placed(), { 'x-api-key': 'cn_live_wrong' })).status).toBe(401);
    expect((await send(placed(), authHeader(clinicId))).status).toBe(401);
  });

  it('returns 404 for an EHR system without an adapter', async () => {
    expect((await send(placed(), { 'x-api-key': apiKey }, 'cerner')).status).toBe(404);
  });
});
