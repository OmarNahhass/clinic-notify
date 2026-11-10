import { db } from '../src/services/database';
import notificationRoutes from '../src/routes/notifications';
import { encryptOptional } from '../src/services/crypto';
import { authHeader, createClinic, createPatientWithNotification, resetDb, serve } from './helpers';

describe('notification routes (/api/v1/notifications)', () => {
  const T = (iso: string) => new Date(iso);
  let api: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/notifications', notificationRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic()).id;
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const get = async (path: string, headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${api.base}${path}`, { headers });
    return { status: res.status, body: (await res.json()) as any };
  };
  const seed = (status: string, windowStart: string, id = clinicId) =>
    createPatientWithNotification(id, {
      patient: { email_encrypted: encryptOptional('jane@example.com') },
      notification: { status, callback_window_start: T(windowStart), callback_window_end: T(windowStart) },
    });

  it('masks contact info and never returns the patient name', async () => {
    const { notificationId } = await seed('sent', '2026-10-20T18:00:00Z');
    const { status, body } = await get(`/${notificationId}`);
    expect(status).toBe(200);
    expect(body.notification.patient).toMatchObject({ phoneMasked: '***-***-0142', emailMasked: 'j***@example.com' });
    expect(JSON.stringify(body)).not.toMatch(/Jane|2025550142|jane@/);
  });

  it('lists by callback window, filters by status and date, and paginates', async () => {
    await seed('sent', '2026-10-20T18:00:00Z');
    await seed('pending', '2026-10-21T18:00:00Z');
    await seed('sent', '2026-10-22T18:00:00Z');

    const all = await get('/');
    expect(all.body.items.map((n: any) => n.callbackWindow.start)).toEqual([
      '2026-10-20T18:00:00.000Z', '2026-10-21T18:00:00.000Z', '2026-10-22T18:00:00.000Z',
    ]);

    expect((await get('/?status=pending')).body.total).toBe(1);
    expect((await get('/?from=2026-10-21T00:00:00Z&to=2026-10-22T00:00:00Z')).body.total).toBe(1);

    const page2 = await get('/?pageSize=2&page=2');
    expect(page2.body).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
    expect(page2.body.items).toHaveLength(1);
  });

  it('includes the most recent call for the test, or null if none', async () => {
    const called = await seed('sent', '2026-10-20T18:00:00Z');
    const notCalled = await seed('sent', '2026-10-21T18:00:00Z');
    await db('call_logs').insert([
      { clinic_id: clinicId, test_id: called.testId, call_time: T('2026-10-20T19:00:00Z'), outcome: 'no_answer' },
      { clinic_id: clinicId, test_id: called.testId, call_time: T('2026-10-20T20:00:00Z'), outcome: 'reached' },
    ]);

    const { body } = await get('/');
    expect(body.items[0].lastCall.outcome).toBe('reached');
    expect(new Date(body.items[0].lastCall.callTime).toISOString()).toBe('2026-10-20T20:00:00.000Z');
    expect(body.items[1].lastCall).toBeNull();

    expect((await get(`/${called.notificationId}`)).body.notification.lastCall.outcome).toBe('reached');
    expect((await get(`/${notCalled.notificationId}`)).body.notification.lastCall).toBeNull();
  });

  it('only shows the caller\'s own clinic, with the same 404 for others\' ids', async () => {
    const other = await createClinic();
    const { notificationId } = await seed('sent', '2026-10-20T18:00:00Z', other.id);
    expect((await get('/')).body.total).toBe(0);
    expect((await get(`/${notificationId}`)).status).toBe(404);
    expect((await get('/00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await get('/not-a-uuid')).status).toBe(404);
  });

  it('rejects invalid filters with 422', async () => {
    expect((await get('/?status=lost')).status).toBe(422);
    expect((await get('/?pageSize=1000')).status).toBe(422);
  });

  it('accepts dashboard logins and API keys, and audits reads', async () => {
    const { notificationId } = await seed('sent', '2026-10-20T18:00:00Z');
    expect((await get('/', {})).status).toBe(401);
    await get(`/${notificationId}`);
    const audit = await db('audit_trail').where({ resource: 'notification', resource_id: notificationId, action: 'read' }).first();
    expect(audit).toMatchObject({ actor_type: 'clinic', clinic_id: clinicId });
  });
});
