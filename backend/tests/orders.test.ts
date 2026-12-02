import { db } from '../src/services/database';
import orderRoutes, { newOrderNumber } from '../src/routes/orders';
import notificationRoutes from '../src/routes/notifications';
import { ingestEvents } from '../src/services/ehr/ingest';
import { decryptOptional } from '../src/services/crypto';
import { authHeader, createClinic, createUser, resetDb, serve } from './helpers';

// Orders typed into the dashboard by staff, for clinics without an EHR connection

describe('manual orders', () => {
  let api: ReturnType<typeof serve>;
  let notifications: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/orders', orderRoutes);
    notifications = serve('/api/v1/notifications', notificationRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: 'America/Toronto' })).id;
  });
  afterAll(async () => {
    await api.close();
    await notifications.close();
    await db.destroy();
  });

  const valid = { testType: 'Lipid panel', turnaroundDays: 3, phone: '(416) 555-0142', patientConsented: true };
  const post = async (path: string, body: unknown, headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${api.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const add = (body: unknown = valid, headers?: Record<string, string>) => post('/', body, headers);

  it('order numbers are short and easy to copy by hand', () => {
    for (let i = 0; i < 50; i++) expect(newOrderNumber()).toMatch(/^M-[2-9A-HJKMNP-Z]{6}$/);
  });

  it('any staff member can add one: it gets a number, a callback window and a message, like an EHR order', async () => {
    const staff = await createUser(clinicId);
    const { status, body } = await add({ ...valid, patientName: 'Jane Doe', email: 'Jane@Example.com' }, authHeader(staff.id));

    expect(status).toBe(201);
    expect(body.outcome).toBe('created');
    expect(body.order).toMatchObject({ orderNumber: expect.stringMatching(/^M-/), testType: 'Lipid panel' });
    expect(body.notification).toMatchObject({ status: 'pending', callbackWindow: { start: expect.any(String), end: expect.any(String) } });
    // Three days from now
    const readyInHours = (new Date(body.order.expectedReadyAt).getTime() - Date.now()) / 3_600_000;
    expect(readyInHours).toBeGreaterThan(71.9);
    expect(readyInHours).toBeLessThanOrEqual(72);

    const order = await db('tests_ordered').where({ id: body.order.id }).first();
    expect(order.source).toBe('manual');
    const patient = await db('patients').where({ id: order.patient_id }).first();
    expect(decryptOptional(patient.phone_encrypted)).toBe('+14165550142');
    expect(decryptOptional(patient.email_encrypted)).toBe('jane@example.com');
    expect(patient.preferred_channel).toBe('both');
    const notification = await db('notifications').where({ id: body.notification.id }).first();
    expect(notification.channels).toEqual(['sms', 'email']);

    // Audited as the person who typed it in
    const audit = await db('audit_trail').where({ resource: 'test_order', resource_id: order.id, action: 'create' }).first();
    expect(audit).toMatchObject({ actor_type: 'user', actor_id: staff.id });
  });

  it('keeps a record of who confirmed the patient\'s consent', async () => {
    const staff = await createUser(clinicId);
    const { body } = await add(valid, authHeader(staff.id));
    const audit = await db('audit_trail').where({ resource: 'test_order', resource_id: body.order.id, action: 'create' }).first();
    expect(audit).toMatchObject({ actor_id: staff.id, new_value: { contact_consent: 'confirmed_by_staff' } });
  });

  it('a repeat patient is contacted the ways staff entered this time', async () => {
    const channelsOf = async (input: Record<string, unknown>) => {
      const { body } = await add({ ...valid, chartNumber: 'C-2002', ...input });
      return (await db('notifications').where({ id: body.notification.id }).first()).channels;
    };
    expect(await channelsOf({})).toEqual(['sms']);
    expect(await channelsOf({ email: 'jane@example.com' })).toEqual(['sms', 'email']);
    expect(await channelsOf({ phone: '', email: 'jane@example.com' })).toEqual(['email']);
  });

  it('shows up on the callbacks list as a manual order', async () => {
    const { body } = await add();
    const res = await fetch(`${notifications.base}?page=1`, { headers: authHeader(clinicId) });
    const list = (await res.json()) as any;
    expect(list.items[0].test).toMatchObject({ ehrOrderId: body.order.orderNumber, source: 'manual' });
  });

  it('the same chart number is the same patient; without one, each order is a new patient', async () => {
    const first = await add({ ...valid, chartNumber: 'C-1001' });
    const second = await add({ ...valid, chartNumber: 'C-1001', email: 'new@example.com' });
    const [a, b] = await db('tests_ordered').whereIn('id', [first.body.order.id, second.body.order.id]).orderBy('created_at');
    expect(a.patient_id).toBe(b.patient_id);
    const patient = await db('patients').where({ id: a.patient_id }).first();
    expect(decryptOptional(patient.email_encrypted)).toBe('new@example.com'); // contact details refreshed

    const third = await add();
    const fourth = await add();
    const [c, d] = await db('tests_ordered').whereIn('id', [third.body.order.id, fourth.body.order.id]);
    expect(c.patient_id).not.toBe(d.patient_id);
  });

  it('needs a test, a turnaround, a way to reach the patient, and their consent', async () => {
    const res = await add({ testType: '', turnaroundDays: 0, phone: '', email: '' });
    expect(res.status).toBe(422);
    const fields = res.body.details.map((d: any) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['testType', 'turnaroundDays', 'phone', 'patientConsented']));
    expect(res.body.details.find((d: any) => d.field === 'phone').message).toBe('Enter a phone number or an email so we can reach the patient');
    expect(res.body.details.find((d: any) => d.field === 'patientConsented').message).toBe('Confirm the patient agreed to get messages');

    expect((await add({ ...valid, patientConsented: false })).status).toBe(422);
    expect((await add({ ...valid, phone: 'call reception' })).status).toBe(422);
    expect((await add({ ...valid, phone: undefined, email: 'not-an-email' })).status).toBe(422);
    expect((await add({ ...valid, phone: undefined, email: 'jane@example.com' })).status).toBe(201); // email alone is enough
  });

  it('needs a signed-in person: EHR API keys use the integration webhook instead', async () => {
    expect((await add(valid, {})).status).toBe(401);
    expect((await add(valid, { 'x-api-key': 'cn_live_not-a-real-key' })).status).toBe(401);
  });

  describe('cancelling', () => {
    it('cancels the order and its unsent message, so nobody expects a call', async () => {
      const { body } = await add();
      const res = await post(`/${body.order.id}/cancel`, {});
      expect(res.status).toBe(200);
      expect((await db('tests_ordered').where({ id: body.order.id }).first()).status).toBe('cancelled');
      expect((await db('notifications').where({ id: body.notification.id }).first()).status).toBe('cancelled');

      // Only once
      expect((await post(`/${body.order.id}/cancel`, {})).body.message).toBe('This order is already cancelled');
    });

    it('refuses EHR orders: the EHR is the source of truth for those', async () => {
      const [result] = await ingestEvents(clinicId, [{
        type: 'order_placed', ehrOrderId: 'EPIC-1', testType: 'CBC', orderedAt: new Date(),
        patient: { ehrPatientId: 'P1', phone: '+14165550142' },
      }], { actorType: 'api_key', actorId: clinicId });
      const res = await post(`/${result.testOrderId}/cancel`, {});
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('This order came from your EHR. Cancel it there.');
    });

    it('another clinic\'s order, or a made-up id, is simply not found', async () => {
      const { body } = await add();
      const other = await createClinic();
      expect((await post(`/${body.order.id}/cancel`, {}, authHeader(other.id))).status).toBe(404);
      expect((await post('/not-a-uuid/cancel', {})).status).toBe(404);
    });
  });
});
