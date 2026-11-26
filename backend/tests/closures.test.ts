import { db } from '../src/services/database';
import closureRoutes from '../src/routes/closures';
import { calculateCallbackWindow } from '../src/services/notification/callbackWindow';
import { closedChecker } from '../src/services/closures';
import { ingestEvents } from '../src/services/ehr/ingest';
import { authHeader, createClinic, createPatientWithNotification, createUser, resetDb, serve } from './helpers';

// A clinic's own closed days. Dates are in 2030 so the tests never go stale (past closures are refused).
// April 2030: Monday the 1st to Friday the 5th; Good Friday is the 19th.

const TORONTO = 'America/Toronto';

describe('closed days in the window calculation', () => {
  it('skips them like a weekend', () => {
    const isClosed = closedChecker([{ id: 'x', startDate: '2030-04-01', endDate: '2030-04-05' }]);
    // Ready Friday March 29, 4 PM: the weekend, then the closed week -> Monday April 8, 9 AM (13:00 UTC)
    const window = calculateCallbackWindow(new Date('2030-03-29T20:00:00Z'), TORONTO, { isClosed });
    expect(window.start.toISOString()).toBe('2030-04-08T13:00:00.000Z');
  });

  it('a check covers both ends of the range', () => {
    const isClosed = closedChecker([{ id: 'x', startDate: '2030-04-01', endDate: '2030-04-05' }]);
    expect(['2030-03-31', '2030-04-01', '2030-04-05', '2030-04-06'].map(isClosed)).toEqual([false, true, true, false]);
  });
});

describe('closures API', () => {
  let api: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/closures', closureRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: TORONTO })).id;
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${api.base}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : ((await res.json()) as any) };
  };
  const add = (startDate: string, endDate: string, headers?: Record<string, string>) => call('POST', '/', { startDate, endDate }, headers);

  it('admins add one; everyone sees it; admins remove it; both are audited', async () => {
    const created = await add('2030-04-01', '2030-04-05');
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ closure: { startDate: '2030-04-01', endDate: '2030-04-05' }, rescheduled: 0, alreadyPromised: 0 });

    const staff = await createUser(clinicId);
    const list = await call('GET', '/', undefined, authHeader(staff.id));
    expect(list.body.closures).toEqual([{ id: created.body.closure.id, startDate: '2030-04-01', endDate: '2030-04-05', promisedCallbacks: 0 }]);

    expect((await call('DELETE', `/${created.body.closure.id}`)).status).toBe(204);
    expect((await call('GET', '/')).body.closures).toEqual([]);

    const audits = await db('audit_trail').where({ clinic_id: clinicId, resource: 'clinic' }).whereIn('action', ['create', 'delete']).orderBy('id');
    expect(audits.map((a) => [a.action, a.new_value?.closed_from ?? a.old_value?.closed_from])).toEqual([['create', '2030-04-01'], ['delete', '2030-04-01']]);
  });

  it('only admins change them', async () => {
    const staff = await createUser(clinicId);
    expect((await add('2030-04-01', '2030-04-05', authHeader(staff.id))).status).toBe(403);
    const created = await add('2030-04-01', '2030-04-05');
    expect((await call('DELETE', `/${created.body.closure.id}`, undefined, authHeader(staff.id))).status).toBe(403);
  });

  it('refuses bad dates, backwards or very long ranges, and closures already over', async () => {
    expect((await add('April 1', '2030-04-05')).body.details[0].message).toBe('"startDate" must be a date like 2026-12-24');
    expect((await add('2030-02-30', '2030-03-01')).body.details[0].message).toBe('"startDate" is not a real date');
    expect((await add('2030-04-05', '2030-04-01')).body.details[0]).toEqual({ field: 'endDate', message: 'The last day must be on or after the first day' });
    expect((await add('2030-01-01', '2030-04-03')).status).toBe(422); // 93 days; 92 is the most
    expect((await add('2030-01-01', '2030-04-03')).body.details[0].message).toMatch(/at most 92 days/);
    expect((await add('2030-01-01', '2030-04-02')).status).toBe(201); // exactly 92
    const past = await add('2020-01-01', '2020-01-02');
    expect(past.status).toBe(400);
    expect(past.body.message).toBe('This closure is already over');
  });

  it('another clinic\'s closure is not found, and isn\'t listed', async () => {
    const created = await add('2030-04-01', '2030-04-05');
    const other = await createClinic();
    expect((await call('DELETE', `/${created.body.closure.id}`, undefined, authHeader(other.id))).status).toBe(404);
    expect((await call('GET', '/', undefined, authHeader(other.id))).body.closures).toEqual([]);
    expect((await call('DELETE', '/not-a-uuid')).status).toBe(404);
  });

  it('new orders get a window after the closure', async () => {
    await add('2030-04-01', '2030-04-05');
    const [result] = await ingestEvents(clinicId, [{
      type: 'order_placed', ehrOrderId: 'CLOSED-1', testType: 'CBC', orderedAt: new Date('2030-03-29T19:00:00Z'),
      expectedTurnaroundHours: 1, patient: { ehrPatientId: 'P1', phone: '+14165550142' },
    }], { actorType: 'api_key', actorId: clinicId });
    const notification = await db('notifications').where({ id: result.notificationId }).first();
    expect(notification.callback_window_start.toISOString()).toBe('2030-04-08T13:00:00.000Z');
  });

  it('re-plans messages not sent yet, and counts patients already promised a call on a closed day', async () => {
    const inside = new Date('2030-04-02T14:00:00Z'); // Tuesday 10 AM
    const later = new Date('2030-04-02T16:00:00Z');
    const window = { callback_window_start: inside, callback_window_end: later };
    const test = { expected_ready_at: new Date('2030-04-01T12:00:00Z') }; // Monday 8 AM
    const unsent = await createPatientWithNotification(clinicId, { test, notification: { ...window, status: 'pending' } });
    await createPatientWithNotification(clinicId, { test, notification: { ...window, status: 'delivered' } });
    await createPatientWithNotification(clinicId, { test, notification: { ...window, status: 'sent' } });
    // Not counted: cancelled order, failed message, or a call promised outside the closure
    await createPatientWithNotification(clinicId, { test: { ...test, status: 'cancelled' }, notification: { ...window, status: 'sent' } });
    await createPatientWithNotification(clinicId, { test, notification: { ...window, status: 'failed' } });
    await createPatientWithNotification(clinicId, { test, notification: { callback_window_start: new Date('2030-04-08T14:00:00Z'), callback_window_end: new Date('2030-04-08T16:00:00Z'), status: 'sent' } });

    const res = await add('2030-04-01', '2030-04-05');
    expect(res.body).toMatchObject({ rescheduled: 1, alreadyPromised: 2 });

    const moved = await db('notifications').where({ id: unsent.notificationId }).first();
    expect(moved.callback_window_start.toISOString()).toBe('2030-04-08T13:00:00.000Z'); // next open day, 9 AM
    expect(moved.status).toBe('pending');
    const audit = await db('audit_trail').where({ resource: 'notification', resource_id: unsent.notificationId, action: 'update' }).first();
    expect(audit.new_value.reason).toBe('clinic_closure');

    expect((await call('GET', '/')).body.closures[0].promisedCallbacks).toBe(2);
  });
});
