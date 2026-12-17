import { db } from '../src/services/database';
import waitlistRoutes from '../src/routes/waitlist';
import statusRoutes from '../src/routes/patientStatus';
import adminRoutes from '../src/routes/admin';
import {
  compareQueue, describeChange, estimateWait, MAX_ESTIMATE_WEEKS, paceFrom, positionsFor, QueueItem,
} from '../src/services/waitlist/estimate';
import { refreshService } from '../src/services/waitlist/queue';
import { purgeExpiredPatients } from '../src/services/retention';
import { authHeader, createClinic, createUser, resetDb, serve } from './helpers';

// The transparent waiting list (docs/WAITLIST.md)

const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000);
const item = (id: string, priority: QueueItem['priority'], referred: number): QueueItem => ({ id, priority, referredAt: day(referred) });

describe('queue order and positions', () => {
  it('orders by priority, then referral date, then id', () => {
    const sorted = [item('x', 'D', 1), item('y', 'B', 9), item('z', 'D', 0), item('a', 'D', 0)].sort(compareQueue).map((e) => e.id);
    expect(sorted).toEqual(['y', 'a', 'z', 'x']);
  });

  it('gives each patient a place within their priority, and counts the more urgent ones ahead', () => {
    const positions = positionsFor([item('d1', 'D', 1), item('b1', 'B', 5), item('d2', 'D', 2), item('c1', 'C', 0), item('d3', 'D', 3)]);
    expect(positions.get('b1')).toEqual({ positionInPriority: 1, priorityGroupSize: 1, moreUrgentAhead: 0, totalAhead: 0 });
    expect(positions.get('d1')).toEqual({ positionInPriority: 1, priorityGroupSize: 3, moreUrgentAhead: 2, totalAhead: 2 });
    expect(positions.get('d3')).toEqual({ positionInPriority: 3, priorityGroupSize: 3, moreUrgentAhead: 2, totalAhead: 4 });
  });
});

describe('wait estimates', () => {
  const position = (totalAhead: number) => ({ positionInPriority: 1, priorityGroupSize: 1, moreUrgentAhead: 0, totalAhead });

  it('uses real history once there are 4 weeks, the stated capacity before that, and nothing without either', () => {
    expect(paceFrom([4, 6, 5, 5], 20)).toMatchObject({ basis: 'history', typicalWeek: 5 });
    expect(paceFrom([4, 6], 10)).toMatchObject({ basis: 'capacity', typicalWeek: 10 });
    expect(paceFrom([0, 0, 0, 0], null)).toBeNull();
    expect(estimateWait(position(3), null, 0)).toBeNull();
  });

  it('turns patients ahead and weekly pace into a range of weeks', () => {
    const pace = paceFrom([5, 5, 5, 5], null)!; // a steady 5 a week
    expect(estimateWait(position(0), pace, 0)).toEqual({ lowWeeks: 0, highWeeks: 0, basis: 'history' }); // next up: this week
    expect(estimateWait(position(19), pace, 0)).toEqual({ lowWeeks: 3, highWeeks: 4, basis: 'history' }); // 20th: week 4, maybe 5
    const uneven = estimateWait(position(19), paceFrom([2, 8, 4, 6], null)!, 0)!;
    expect(uneven.highWeeks - uneven.lowWeeks).toBeGreaterThanOrEqual(3); // an uneven clinic gets a wider range
    expect(estimateWait(position(29), paceFrom([], 10)!, 0)).toEqual({ lowWeeks: 2, highWeeks: 3, basis: 'capacity' });
  });

  it('more urgent referrals slow the list down, and when they use all of it the answer is over two years', () => {
    const pace = paceFrom([10, 10, 10, 10], null)!;
    const calm = estimateWait(position(29), pace, 0)!;
    const busy = estimateWait(position(29), pace, 5)!; // half the capacity goes to more urgent newcomers
    expect(busy.lowWeeks).toBeGreaterThan(calm.lowWeeks);
    expect(busy.highWeeks).toBeGreaterThan(calm.highWeeks);
    expect(estimateWait(position(29), pace, 12)).toMatchObject({ lowWeeks: MAX_ESTIMATE_WEEKS, highWeeks: MAX_ESTIMATE_WEEKS });
    expect(estimateWait(position(5000), pace, 0)!.highWeeks).toBe(MAX_ESTIMATE_WEEKS);
  });

  it('the further away the visit, the wider the range', () => {
    const pace = paceFrom([8, 12, 9, 11], null)!;
    const width = (ahead: number) => { const e = estimateWait(position(ahead), pace, 0)!; return e.highWeeks - e.lowWeeks; };
    expect(width(300)).toBeGreaterThan(width(30));
  });

  it('patients ahead who leave the list shorten the wait', () => {
    const pace = paceFrom([10, 10, 10, 10], null)!;
    const stay = estimateWait(position(200), pace, 0)!;
    const leave = estimateWait(position(200), pace, 0, 0.01)!; // 1% of the list leaves each week
    expect(leave.highWeeks).toBeLessThan(stay.highWeeks);
  });

  it('only reports changes worth telling the patient, and says why', () => {
    const before = { lowWeeks: 6, highWeeks: 8, moreUrgentAhead: 2 };
    expect(describeChange(before, { lowWeeks: 6, highWeeks: 9, moreUrgentAhead: 2 })).toBeNull(); // a small drift
    expect(describeChange(before, { lowWeeks: 4, highWeeks: 5, moreUrgentAhead: 2 })).toBe('moved_up');
    expect(describeChange(before, { lowWeeks: 8, highWeeks: 11, moreUrgentAhead: 5 })).toBe('more_urgent_patients');
    expect(describeChange(before, { lowWeeks: 8, highWeeks: 11, moreUrgentAhead: 2 })).toBe('clinic_pace');
    expect(describeChange(null, { lowWeeks: 1, highWeeks: 2, moreUrgentAhead: 0 })).toBeNull(); // first estimate: nothing changed
  });
});

describe('waiting list API', () => {
  let api: ReturnType<typeof serve>;
  let status: ReturnType<typeof serve>;
  let admin: ReturnType<typeof serve>;
  let clinicId: string;
  let serviceId: string;

  beforeAll(() => {
    api = serve('/api/v1/waitlist', waitlistRoutes);
    status = serve('/api/v1/status', statusRoutes);
    admin = serve('/api/v1/admin', adminRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: 'America/Toronto', name: 'Clinique Plateau' })).id;
    serviceId = (await call('POST', '/services', { name: 'Rheumatology: new consultation', weeklyCapacity: 5 })).body.service.id;
  });
  afterAll(async () => {
    await api.close();
    await status.close();
    await admin.close();
    await db.destroy();
  });

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = authHeader(clinicId), base = api.base) {
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  const refer = (over: Record<string, unknown> = {}) => call('POST', '/', {
    serviceId, priority: 'D', referredAt: day(-1).toISOString(), phone: '(514) 555-0142', patientConsented: true,
    referringProvider: 'Dr. Martin, GMF du Plateau', ...over,
  });
  const tokenOf = (url: string) => url.split('/status/')[1];
  const statusPage = (token: string) => call('GET', `/${token}`, undefined, {}, status.base);

  beforeAll(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'], now: day(40) }));
  afterAll(() => jest.useRealTimers());

  describe('services', () => {
    it('admins add and change services; staff only read them', async () => {
      const staff = await createUser(clinicId);
      expect((await call('POST', '/services', { name: 'Cardiology' }, authHeader(staff.id))).status).toBe(403);
      expect((await call('POST', '/services', { name: 'rheumatology: NEW consultation' })).status).toBe(409); // same name
      const patched = await call('PATCH', `/services/${serviceId}`, { weeklyCapacity: 8 });
      expect(patched.body.service.weeklyCapacity).toBe(8);
      const listed = await call('GET', '/services', undefined, authHeader(staff.id));
      expect(listed.body.services).toEqual([expect.objectContaining({ name: 'Rheumatology: new consultation', weeklyCapacity: 8, waiting: { A: 0, B: 0, C: 0, D: 0, E: 0 } })]);
    });
  });

  describe('adding referrals', () => {
    it('adds the patient, starts their timeline, and returns their private status link', async () => {
      const res = await refer({ patientName: 'Jeanne Roy', email: 'jeanne@example.com' });
      expect(res.status).toBe(201);
      expect(res.body.statusUrl).toMatch(/\/status\/[A-Za-z0-9_-]{32}$/);
      expect(res.body.entry).toMatchObject({
        priority: 'D', status: 'waiting', targetDays: 90, overTarget: false,
        position: { inPriority: 1, priorityGroupSize: 1, moreUrgentAhead: 0, totalAhead: 0 },
        estimate: { lowWeeks: 0, highWeeks: 0, basis: 'capacity' },
        patient: { phoneMasked: '***-***-0142', emailMasked: 'j***@example.com' },
      });
      const stored = await db('waitlist_entries').where({ id: res.body.entry.id }).first();
      expect(stored.status_token_hash).not.toContain(tokenOf(res.body.statusUrl)); // only a hash is stored
      const audit = await db('audit_trail').where({ resource: 'waitlist_entry', resource_id: res.body.entry.id, action: 'create' }).first();
      expect(audit.new_value).toMatchObject({ contact_consent: 'confirmed_by_staff', phone: '[encrypted]' });
    });

    it('refuses future referral dates, missing contact or consent, inactive services and duplicates', async () => {
      const future = await refer({ referredAt: day(50).toISOString() });
      expect(future.status).toBe(422);
      const noContact = await refer({ phone: '', email: '' });
      expect(noContact.body.details).toContainEqual({ field: 'phone', message: 'Enter a phone number or an email so we can reach the patient' });
      expect((await refer({ patientConsented: false })).status).toBe(422);

      await refer({ chartNumber: 'C-1' });
      expect((await refer({ chartNumber: 'C-1' })).status).toBe(409); // same patient, same service

      await call('PATCH', `/services/${serviceId}`, { active: false });
      expect((await refer()).body.message).toBe('This service is no longer taking referrals');
    });

    it('another clinic can\'t see or touch this list', async () => {
      const mine = await refer();
      const other = await createClinic();
      expect((await call('GET', `/?serviceId=${serviceId}`, undefined, authHeader(other.id))).status).toBe(404);
      expect((await call('GET', `/${mine.body.entry.id}`, undefined, authHeader(other.id))).status).toBe(404);
      expect((await call('POST', `/${mine.body.entry.id}/seen`, {}, authHeader(other.id))).status).toBe(404);
    });
  });

  describe('the queue', () => {
    it('lists patients in queue order, with positions within each priority', async () => {
      await refer({ priority: 'D', referredAt: day(5).toISOString(), chartNumber: 'd-late' });
      await refer({ priority: 'D', referredAt: day(1).toISOString(), chartNumber: 'd-early' });
      await refer({ priority: 'B', referredAt: day(30).toISOString(), chartNumber: 'b' });
      const list = (await call('GET', `/?serviceId=${serviceId}`)).body.items;
      expect(list.map((e: any) => [e.priority, e.position.inPriority, e.position.moreUrgentAhead])).toEqual([['B', 1, 0], ['D', 1, 1], ['D', 2, 1]]);
      expect(list[2].overTarget).toBe(false);
    });

    it('a more urgent referral moves the others back, and their timelines explain why', async () => {
      // A slow service, so one urgent patient matters: 1 a week
      await call('PATCH', `/services/${serviceId}`, { weeklyCapacity: 1 });
      const first = await refer({ chartNumber: 'p1', referredAt: day(1).toISOString() });
      const second = await refer({ chartNumber: 'p2', referredAt: day(2).toISOString() });
      for (let i = 0; i < 3; i++) await refer({ priority: 'B', chartNumber: `urgent-${i}` });

      const detail = await call('GET', `/${second.body.entry.id}`);
      expect(detail.body.entry.position).toMatchObject({ inPriority: 2, moreUrgentAhead: 3 });
      const change = detail.body.timeline.find((e: any) => e.type === 'estimate_changed');
      expect(change.data).toMatchObject({ reason: 'more_urgent_patients' });
      expect(change.data.high).toBeGreaterThan(change.data.previousHigh);
      expect(first.status).toBe(201);
    });

    it('priority changes, booking, being seen and removal each show up in the timeline', async () => {
      const { entry } = (await refer()).body;
      expect((await call('POST', `/${entry.id}/priority`, { priority: 'C', reason: 'clinical_update' })).body.entry.priority).toBe('C');
      expect((await call('POST', `/${entry.id}/priority`, { priority: 'C', reason: 'clinical_update' })).status).toBe(400);
      const booked = await call('POST', `/${entry.id}/book`, { bookedFor: day(45).toISOString() });
      expect(booked.body.entry).toMatchObject({ status: 'booked', position: null });
      await call('POST', `/${entry.id}/book`, { bookedFor: day(46).toISOString() });
      const seen = await call('POST', `/${entry.id}/seen`, {});
      expect(seen.body.timeline.map((e: any) => e.type)).toEqual(['joined', 'priority_changed', 'booked', 'rebooked', 'seen']);
      expect((await call('POST', `/${entry.id}/remove`, { reason: 'other' })).status).toBe(400); // already seen
    });

    it('learns the clinic\'s real pace once there are 4 weeks of history', async () => {
      // 20 patients seen over the last 4 weeks: 5 a week
      const created = new Date(day(40).getTime() - 35 * 86_400_000);
      await db('waitlist_services').where({ id: serviceId }).update({ created_at: created, weekly_capacity: null });
      for (let i = 0; i < 20; i++) {
        const { entry } = (await refer({ chartNumber: `old-${i}` })).body;
        await db('waitlist_entries').where({ id: entry.id }).update({ status: 'seen', seen_at: new Date(day(40).getTime() - (i % 4) * 7 * 86_400_000 - 86_400_000), created_at: created });
      }
      const waiting = await refer({ chartNumber: 'now' });
      const list = (await call('GET', `/?serviceId=${serviceId}`)).body;
      expect(list.pace).toMatchObject({ basis: 'history', typicalWeek: expect.closeTo(20 / 5, 0) });
      expect(list.items[0].id).toBe(waiting.body.entry.id);
      expect(list.items[0].estimate.basis).toBe('history');
    });
  });

  describe('patient status page', () => {
    it('shows where they stand, with no name, contact details or anyone else\'s data', async () => {
      await refer({ priority: 'B', chartNumber: 'ahead' });
      const res = await refer({ patientName: 'Jeanne Roy', email: 'jeanne@example.com', chartNumber: 'C-77' });
      const page = await statusPage(tokenOf(res.body.statusUrl));
      expect(page.status).toBe(200);
      expect(page.body).toMatchObject({
        clinic: { name: 'Clinique Plateau' }, service: 'Rheumatology: new consultation', priority: 'D', targetDays: 90, status: 'waiting',
        position: { inPriority: 1, priorityGroupSize: 1, moreUrgentAhead: 1 }, estimate: { basis: 'capacity' },
        timeline: [expect.objectContaining({ type: 'joined' })],
      });
      const text = JSON.stringify(page.body);
      expect(text).not.toMatch(/Jeanne|Roy|jeanne@|0142|C-77|Dr\. Martin|patient/i);
    });

    it('wrong or malformed links all get the same 404', async () => {
      expect((await statusPage('x'.repeat(32))).status).toBe(404);
      expect((await statusPage('not-a-token')).status).toBe(404);
    });

    it('patients confirm they still need it, or leave, and everyone behind moves up', async () => {
      const leaving = await refer({ chartNumber: 'leaves', referredAt: day(1).toISOString() });
      const staying = await refer({ chartNumber: 'stays', referredAt: day(2).toISOString() });
      const token = tokenOf(leaving.body.statusUrl);
      expect((await call('POST', `/${token}/confirm`, {}, {}, status.base)).status).toBe(204);
      expect((await call('POST', `/${token}/leave`, {}, {}, status.base)).status).toBe(204);
      expect((await statusPage(token)).body).toMatchObject({ status: 'removed', position: null });
      expect((await call('POST', `/${token}/confirm`, {}, {}, status.base)).status).toBe(400);
      const after = await statusPage(tokenOf(staying.body.statusUrl));
      expect(after.body.position.inPriority).toBe(1);
    });

    it('a new link replaces the old one', async () => {
      const res = await refer();
      const fresh = await call('POST', `/${res.body.entry.id}/link`, {});
      expect(fresh.body.statusUrl).not.toBe(res.body.statusUrl);
      expect((await statusPage(tokenOf(res.body.statusUrl))).status).toBe(404);
      expect((await statusPage(tokenOf(fresh.body.statusUrl))).status).toBe(200);
    });
  });

  describe('privacy and retention', () => {
    it('the 90-day purge never wipes someone who is still waiting', async () => {
      const { entry } = (await refer()).body;
      const longAgo = new Date(day(40).getTime() - 200 * 86_400_000);
      await db('patients').where({ id: entry.patient.id }).update({ updated_at: longAgo });
      await db('waitlist_entries').where({ id: entry.id }).update({ updated_at: longAgo });
      await purgeExpiredPatients(day(40));
      expect((await db('patients').where({ id: entry.patient.id }).first()).deleted_at).toBeNull();
    });

    it('deleting a patient\'s data takes them off the list, and the next patient moves up', async () => {
      const first = await refer({ chartNumber: 'gone', referredAt: day(1).toISOString() });
      const second = await refer({ chartNumber: 'next', referredAt: day(2).toISOString() });
      expect((await call('DELETE', `/patients/${first.body.entry.patient.id}`, undefined, authHeader(clinicId), admin.base)).status).toBe(204);
      const removed = await db('waitlist_entries').where({ id: first.body.entry.id }).first();
      expect(removed).toMatchObject({ status: 'removed', removed_reason: 'other' });
      expect((await statusPage(tokenOf(second.body.statusUrl))).body.position.inPriority).toBe(1);
    });
  });

  it('refreshService records nothing when no estimate moved', async () => {
    await refer();
    expect(await db.transaction((trx) => refreshService(trx, clinicId, serviceId))).toEqual([]);
  });
});
