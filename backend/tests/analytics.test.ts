import { db } from '../src/services/database';
import analyticsRoutes from '../src/routes/analytics';
import { authHeader, createClinic, createPatientWithNotification, resetDb, serve } from './helpers';

describe('GET /api/v1/analytics/dashboard', () => {
  const T = (iso: string) => new Date(iso);
  const RANGE = 'from=2026-09-25T00:00:00Z&to=2026-10-22T00:00:00Z';
  let api: ReturnType<typeof serve>;
  let clinicId: string;
  let otherClinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/analytics', analyticsRoutes);
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  // Hand-computed scenario; expected numbers are worked out in each test
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: 'America/Los_Angeles' })).id;
    otherClinicId = (await createClinic()).id;

    const seed = (testType: string, notification: Record<string, unknown>, id = clinicId) =>
      createPatientWithNotification(id, { test: { test_type: testType }, notification });

    // 16:xxZ = 09:xx and 17:xxZ = 10:xx in Los Angeles (PDT)
    const t1 = await seed('CBC', { status: 'delivered', scheduled_for: T('2026-10-20T16:00Z'), sent_at: T('2026-10-20T16:00Z'), delivered_at: T('2026-10-20T16:04Z') });
    await seed('CBC', { status: 'delivered', scheduled_for: T('2026-10-20T16:30Z'), sent_at: T('2026-10-20T16:30Z'), delivered_at: T('2026-10-20T16:36Z') });
    await seed('Lipid Panel', { status: 'failed', scheduled_for: T('2026-10-20T17:00Z'), sent_at: T('2026-10-20T17:00Z') });
    const t4 = await seed('CMP', { status: 'sent', channels: '{email}', scheduled_for: T('2026-10-20T17:10Z'), sent_at: T('2026-10-20T17:10Z') });
    await seed('CBC', { status: 'pending', scheduled_for: T('2026-10-21T15:00Z') });
    // Out of range, and another clinic's data: must never be counted
    const t6 = await seed('CBC', { status: 'delivered', scheduled_for: T('2026-08-01T16:00Z'), sent_at: T('2026-08-01T16:00Z'), delivered_at: T('2026-08-01T17:00Z') });
    await seed('CBC', { status: 'delivered', scheduled_for: T('2026-10-20T16:00Z'), sent_at: T('2026-10-20T16:00Z'), delivered_at: T('2026-10-20T18:00Z') }, otherClinicId);

    await db('call_logs').insert([
      { clinic_id: clinicId, test_id: t1.testId, call_time: T('2026-10-20T19:00Z'), outcome: 'voicemail' },
      { clinic_id: clinicId, test_id: t1.testId, call_time: T('2026-10-20T19:30Z'), outcome: 'reached' },
      { clinic_id: clinicId, test_id: t4.testId, call_time: T('2026-10-20T19:45Z'), outcome: 'no_answer' },
      { clinic_id: clinicId, test_id: t6.testId, call_time: T('2026-08-01T19:00Z'), outcome: 'reached' },
    ]);
  });

  const get = (query = RANGE, headers: Record<string, string> = authHeader(clinicId)) =>
    fetch(`${api.base}/dashboard?${query}`, { headers });

  it('counts notifications by status and computes rates over attempted sends', async () => {
    const body: any = await (await get()).json();
    expect(body.range.timezone).toBe('America/Los_Angeles');
    expect(body.notifications).toMatchObject({
      byStatus: { pending: 1, sent: 1, delivered: 2, failed: 1, cancelled: 0 },
      attempted: 4, // sent + delivered + failed
      failedRate: 0.25,
      deliveredRate: 0.5,
      avgSmsDeliveryMinutes: 5, // (4 + 6) / 2
    });
  });

  it('buckets sends by hour in the clinic timezone', async () => {
    const body: any = await (await get()).json();
    expect(body.notifications.byHour).toEqual([{ hour: '09:00', count: 2 }, { hour: '10:00', count: 2 }]);
  });

  it('summarizes callbacks and coverage', async () => {
    const body: any = await (await get()).json();
    expect(body.callbacks).toEqual({
      byOutcome: { reached: 1, voicemail: 1, no_answer: 1, wrong_number: 0, other: 0 },
      total: 3,
      reachedRate: 0.333,
      coverageRate: 0.667, // 2 of 3 notified tests (t1, t2, t4) have a call
    });
  });

  it('lists top test types by count, then name', async () => {
    const body: any = await (await get()).json();
    expect(body.topTestTypes).toEqual([
      { testType: 'CBC', count: 3 },
      { testType: 'CMP', count: 1 },
      { testType: 'Lipid Panel', count: 1 },
    ]);
  });

  it('returns no patient, order or record identifiers', async () => {
    const text = await (await get()).text();
    expect(text).not.toMatch(/order-\d|test-hash|"id"/);
  });

  it('returns null rates for an empty range', async () => {
    const body: any = await (await get('from=2025-01-01T00:00:00Z&to=2025-02-01T00:00:00Z')).json();
    expect(body.notifications.failedRate).toBeNull();
    expect(body.notifications.avgSmsDeliveryMinutes).toBeNull();
    expect(body.callbacks.coverageRate).toBeNull();
  });

  it('defaults to the last 30 days', async () => {
    const res = await get('');
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const days = (new Date(body.range.to).getTime() - new Date(body.range.from).getTime()) / 86_400_000;
    expect(days).toBe(30);
  });

  it.each([
    ['to before from', 'from=2026-10-10T00:00:00Z&to=2026-10-01T00:00:00Z'],
    ['a range over 366 days', 'from=2024-01-01T00:00:00Z&to=2026-01-01T00:00:00Z'],
    ['an invalid date', 'from=yesterday'],
  ])('rejects %s with 422', async (_label, query) => {
    expect((await get(query)).status).toBe(422);
  });

  it('rejects API keys and missing auth', async () => {
    expect((await get(RANGE, { 'x-api-key': 'cn_live_whatever' })).status).toBe(401);
    expect((await get(RANGE, {})).status).toBe(401);
  });

  it('audits each dashboard read', async () => {
    await get();
    const audit = await db('audit_trail').where({ clinic_id: clinicId, action: 'read', resource: 'notification' }).orderBy('id', 'desc').first();
    expect(audit.new_value.analytics).toBe('dashboard');
  });
});
