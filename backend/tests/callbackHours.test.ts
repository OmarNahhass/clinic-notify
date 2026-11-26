import { db } from '../src/services/database';
import adminRoutes from '../src/routes/admin';
import { calculateCallbackWindow } from '../src/services/notification/callbackWindow';
import { ingestEvents } from '../src/services/ehr/ingest';
import { authHeader, createClinic, createUser, resetDb, serve } from './helpers';

// Each clinic's callback hours: when its team calls patients back

const TORONTO = 'America/Toronto';

describe('callback windows inside a clinic\'s own hours', () => {
  const at = (iso: string) => new Date(iso);
  const local = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TORONTO, weekday: 'short', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

  it('a Saturday-morning clinic (Mon–Sat, 8 AM to noon) calls on Saturday, and never after noon', () => {
    const hours = { openHour: 8, closeHour: 12, workDays: [1, 2, 3, 4, 5, 6] };
    // Ready Friday Oct 2, 3 PM -> too late Friday -> Saturday 8 AM
    const friday = calculateCallbackWindow(at('2026-10-02T19:00:00Z'), TORONTO, { businessHours: hours });
    expect(local(friday.start)).toBe('Sat, 10-03, 08:00');
    expect(local(friday.end)).toBe('Sat, 10-03, 10:00');
    // Ready Saturday 9:30 AM -> earliest 11:00, but a 2-hour window must end by noon -> Monday 8 AM
    const saturday = calculateCallbackWindow(at('2026-10-03T13:30:00Z'), TORONTO, { businessHours: hours });
    expect(local(saturday.start)).toBe('Mon, 10-05, 08:00');
  });

  it('a clinic that only calls back on Tuesday and Thursday afternoons', () => {
    const hours = { openHour: 13, closeHour: 17, workDays: [2, 4] };
    const mondayMorning = calculateCallbackWindow(at('2026-10-05T13:00:00Z'), TORONTO, { businessHours: hours });
    expect(local(mondayMorning.start)).toBe('Tue, 10-06, 13:00');
  });
});

describe('setting callback hours', () => {
  let admin: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    admin = serve('/api/v1/admin', adminRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: TORONTO })).id;
  });
  afterAll(async () => {
    await admin.close();
    await db.destroy();
  });

  const patch = async (body: unknown, headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${admin.base}/clinic`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('clinics start at Monday to Friday, 9 to 5', async () => {
    const res = await patch({ language: 'en' });
    expect(res.body.clinic.callbackHours).toEqual({ openHour: 9, closeHour: 17, workDays: [1, 2, 3, 4, 5] });
  });

  it('admins change them; the change is audited', async () => {
    const res = await patch({ callbackHours: { openHour: 8, closeHour: 12, workDays: [6, 1, 3] } });
    expect(res.status).toBe(200);
    expect(res.body.clinic.callbackHours).toEqual({ openHour: 8, closeHour: 12, workDays: [1, 3, 6] }); // sorted
    const audit = await db('audit_trail').where({ clinic_id: clinicId, resource: 'clinic', action: 'update' }).orderBy('id', 'desc').first();
    expect(audit.old_value.callback_hours).toEqual({ openHour: 9, closeHour: 17, workDays: [1, 2, 3, 4, 5] });
    expect(audit.new_value.callback_hours).toEqual({ openHour: 8, closeHour: 12, workDays: [1, 3, 6] });
  });

  it('there must be room for a two-hour window, on at least one real day', async () => {
    const tooShort = await patch({ callbackHours: { openHour: 9, closeHour: 10, workDays: [1] } });
    expect(tooShort.status).toBe(422);
    expect(tooShort.body.details).toContainEqual({ field: 'callbackHours.closeHour', message: 'Leave at least two hours between the first and last callback time' });
    expect((await patch({ callbackHours: { openHour: 9, closeHour: 11, workDays: [1] } })).status).toBe(200); // exactly two hours

    const noDays = await patch({ callbackHours: { openHour: 9, closeHour: 17, workDays: [] } });
    expect(noDays.body.details).toContainEqual({ field: 'callbackHours.workDays', message: 'Pick at least one day' });
    expect((await patch({ callbackHours: { openHour: 9, closeHour: 17, workDays: [7] } })).status).toBe(422);
    expect((await patch({ callbackHours: { openHour: 9, closeHour: 17, workDays: [1, 1] } })).status).toBe(422);
    expect((await patch({ callbackHours: { openHour: 3, closeHour: 17, workDays: [1] } })).status).toBe(422); // middle of the night
    expect((await patch({ callbackHours: { openHour: 9, workDays: [1] } })).status).toBe(422); // all three together
  });

  it('staff can\'t change them', async () => {
    const staff = await createUser(clinicId);
    expect((await patch({ callbackHours: { openHour: 8, closeHour: 12, workDays: [1] } }, authHeader(staff.id))).status).toBe(403);
  });

  it('new orders get a window inside the clinic\'s hours', async () => {
    await patch({ callbackHours: { openHour: 13, closeHour: 17, workDays: [2, 4] } });
    // Ready Monday Oct 5, 9 AM: this clinic only calls Tuesday and Thursday afternoons
    const [result] = await ingestEvents(clinicId, [{
      type: 'order_placed', ehrOrderId: 'HOURS-1', testType: 'CBC', orderedAt: new Date('2026-10-05T12:00:00Z'),
      expectedTurnaroundHours: 1, patient: { ehrPatientId: 'P1', phone: '+14165550142' },
    }], { actorType: 'api_key', actorId: clinicId });
    const notification = await db('notifications').where({ id: result.notificationId }).first();
    expect(notification.callback_window_start.toISOString()).toBe('2026-10-06T17:00:00.000Z'); // Tue 1 PM in Toronto
    expect(notification.callback_window_end.toISOString()).toBe('2026-10-06T19:00:00.000Z');
  });
});
