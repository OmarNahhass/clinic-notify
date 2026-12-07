import crypto from 'crypto';
import { db } from '../src/services/database';
import analyticsRoutes from '../src/routes/analytics';
import { toPatientInsert } from '../src/models/Patient';
import { authHeader, createClinic, daysAgo, resetDb, serve } from './helpers';

// Waiting list insight (docs/WAITLIST.md, phase 5): waits against the provincial targets, throughput, list growth.
// A hand-built list; each expected number is worked out next to the patient it comes from.

// Every date counts back from one moment, so a 15-day wait is exactly 15 days
const base = new Date();
const ago = (days: number) => daysAgo(days, base);

describe('GET /api/v1/analytics/waitlist', () => {
  let api: ReturnType<typeof serve>;
  let clinicId: string;
  let serviceId: string;
  let otherServiceId: string;

  beforeAll(() => {
    api = serve('/api/v1/analytics', analyticsRoutes);
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const addService = async (clinic: string, name: string) =>
    (await db('waitlist_services').insert({ clinic_id: clinic, name, created_at: ago(400) }).returning('id'))[0].id as string;

  const add = async (clinic: string, service: string, priority: string, referredDaysAgo: number, end: Record<string, unknown> = {}) => {
    const [patient] = await db('patients').insert(toPatientInsert({ clinicId: clinic, ehrPatientId: crypto.randomUUID(), phone: '+15145550142' })).returning('id');
    await db('waitlist_entries').insert({
      clinic_id: clinic, service_id: service, patient_id: patient.id, priority, referred_at: ago(referredDaysAgo),
      created_at: ago(referredDaysAgo), status_token_hash: crypto.randomBytes(16).toString('hex'), status: 'waiting', ...end,
    });
  };

  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic()).id;
    serviceId = await addService(clinicId, 'Rheumatology');
    otherServiceId = await addService(clinicId, 'Cardiology');

    await add(clinicId, serviceId, 'A', 5); // on the list, past its 3-day target
    await add(clinicId, serviceId, 'D', 100); // on the list since before the period, past its 90-day target
    await add(clinicId, serviceId, 'D', 30, { status: 'booked', booked_for: ago(-7) }); // on the list (booked), within target
    await add(clinicId, serviceId, 'D', 70, { status: 'seen', seen_at: ago(10) }); // seen after 60 days: within 90
    await add(clinicId, serviceId, 'B', 35, { status: 'seen', seen_at: ago(20) }); // seen after 15 days: past 10
    await add(clinicId, serviceId, 'C', 40, { status: 'removed', removed_at: ago(3), removed_reason: 'no_longer_needed' });
    await add(clinicId, serviceId, 'E', 400, { status: 'seen', seen_at: ago(200) }); // seen long before the period: not counted
    await add(clinicId, otherServiceId, 'C', 50); // another service

    const otherClinic = (await createClinic()).id;
    await add(otherClinic, await addService(otherClinic, 'Rheumatology'), 'A', 30); // another clinic: never counted
  });

  const get = async (query: string) => {
    const res = await fetch(`${api.base}/waitlist${query}`, { headers: authHeader(clinicId) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('compares waits with the targets for each priority', async () => {
    const { status, body } = await get(`?serviceId=${serviceId}&weeks=12`);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      onList: 3, overTarget: 2, overTargetRate: 0.667,
      seen: 2, seenPerWeek: 0.2, seenWithinTargetRate: 0.5, medianWaitDays: 15,
    });
    const d = body.byPriority.find((p: { priority: string }) => p.priority === 'D');
    expect(d).toEqual({
      priority: 'D', targetDays: 90, onList: 2, overTarget: 1, medianDaysWaiting: 30, longestDaysWaiting: 100,
      seen: 1, seenWithinTarget: 1, seenWithinTargetRate: 1, medianWaitDays: 60, p90WaitDays: 60,
    });
    const b = body.byPriority.find((p: { priority: string }) => p.priority === 'B');
    expect(b).toMatchObject({ onList: 0, medianDaysWaiting: null, seen: 1, seenWithinTargetRate: 0 });
    expect(body.byPriority.find((p: { priority: string }) => p.priority === 'E')).toMatchObject({ seen: 0, seenWithinTargetRate: null });
  });

  it('shows the list week by week, and whether it grew', async () => {
    const { body } = await get(`?serviceId=${serviceId}&weeks=12`);
    expect(body.weeks).toHaveLength(12);
    const total = (key: string) => body.weeks.reduce((n: number, w: Record<string, number>) => n + w[key], 0);
    expect([total('added'), total('seen'), total('removed')]).toEqual([5, 2, 1]);
    expect(body.weeks[11].onList).toBe(3);
    expect(body.listChange).toBe(2); // 1 on the list when the period began (the 100-day D), 3 now
  });

  it('covers every service unless one is chosen, and only this clinic', async () => {
    const { body } = await get('');
    expect(body.range.weeks).toBe(26);
    expect(body.onList).toBe(4); // the Cardiology patient too; never the other clinic's
  });

  it('refuses unknown services and odd periods, and audits the read', async () => {
    expect((await get(`?serviceId=${crypto.randomUUID()}`)).status).toBe(404);
    expect((await get('?weeks=10')).status).toBe(422);
    await get(`?serviceId=${serviceId}`);
    const audit = await db('audit_trail').where({ clinic_id: clinicId, resource: 'waitlist_entry', action: 'read' }).first();
    expect(audit.new_value).toMatchObject({ analytics: 'waitlist', service_id: serviceId, weeks: 26 });
  });
});
