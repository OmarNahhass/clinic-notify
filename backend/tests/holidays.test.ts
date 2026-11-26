import { db } from '../src/services/database';
import adminRoutes from '../src/routes/admin';
import authRoutes from '../src/routes/auth';
import { calculateCallbackWindow } from '../src/services/notification/callbackWindow';
import { easterSunday, holidaysFor, isHoliday } from '../src/services/notification/holidays';
import { ingestEvents } from '../src/services/ehr/ingest';
import { authHeader, createClinic, resetDb, serve } from './helpers';

// Statutory holidays, and callback windows that never land on one

const TORONTO = 'America/Toronto';
const datesOf = (year: number, province?: 'ON' | 'QC') => holidaysFor(year, province).map((h) => h.date);

describe('holiday calendar', () => {
  it.each([
    [2024, '2024-03-31'], [2025, '2025-04-20'], [2026, '2026-04-05'], [2027, '2027-03-28'], [2038, '2038-04-25'],
  ])('Easter %i is %s', (year, date) => {
    const [y, m, d] = easterSunday(year);
    expect(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`).toBe(date);
  });

  it('Ontario 2026', () => {
    expect(holidaysFor(2026, 'ON')).toEqual([
      { date: '2026-01-01', name: "New Year's Day" },
      { date: '2026-02-16', name: 'Family Day' },
      { date: '2026-04-03', name: 'Good Friday' },
      { date: '2026-05-18', name: 'Victoria Day' },
      { date: '2026-07-01', name: 'Canada Day' },
      { date: '2026-09-07', name: 'Labour Day' },
      { date: '2026-10-12', name: 'Thanksgiving' },
      { date: '2026-12-25', name: 'Christmas Day' },
      { date: '2026-12-26', name: 'Boxing Day' },
      { date: '2026-12-28', name: 'Boxing Day (observed)' }, // Boxing Day is a Saturday
    ]);
  });

  it('Quebec 2026: Easter Monday, Patriots\' Day and the Fête nationale; no Family Day or Boxing Day', () => {
    expect(datesOf(2026, 'QC')).toEqual([
      '2026-01-01', '2026-04-03', '2026-04-06', '2026-05-18', '2026-06-24', '2026-07-01', '2026-09-07', '2026-10-12', '2026-12-25',
    ]);
  });

  it('other provinces, or none set: the five national holidays', () => {
    expect(datesOf(2026)).toEqual(['2026-01-01', '2026-04-03', '2026-07-01', '2026-09-07', '2026-12-25']);
    expect(datesOf(2026)).toEqual(holidaysFor(2026, 'BC' as never).map((h) => h.date));
  });

  it('weekend holidays move to the next free weekday', () => {
    // 2027: Christmas is a Saturday and Boxing Day a Sunday -> Monday and Tuesday off
    expect(datesOf(2027, 'ON').slice(-4)).toEqual(['2027-12-25', '2027-12-26', '2027-12-27', '2027-12-28']);
    expect(datesOf(2027, 'QC').slice(-2)).toEqual(['2027-12-25', '2027-12-27']);
    // 2028: New Year's Day and Canada Day are Saturdays
    expect(isHoliday(2028, 1, 3, 'ON')).toBe(true);
    expect(isHoliday(2028, 7, 3)).toBe(true);
    // 2029: the Fête nationale is a Sunday
    expect(isHoliday(2029, 6, 25, 'QC')).toBe(true);
    expect(isHoliday(2029, 6, 25, 'ON')).toBe(false);
  });

  it('Victoria Day is the Monday before May 25, even when May 24 is a Monday', () => {
    expect(isHoliday(2027, 5, 24, 'ON')).toBe(true); // May 24, 2027 is a Monday
    expect(isHoliday(2026, 5, 18, 'ON')).toBe(true);
    expect(isHoliday(2026, 5, 25, 'ON')).toBe(false);
  });
});

describe('callback windows', () => {
  // Wall-clock time in Toronto -> instant
  const toronto = (date: string, time: string) => {
    const guess = new Date(`${date}T${time}:00Z`);
    const offset = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' })).getTime()
      - new Date(guess.toLocaleString('en-US', { timeZone: TORONTO })).getTime();
    return new Date(guess.getTime() + offset);
  };
  const window = (ready: Date, province?: 'ON' | 'QC') => {
    const w = calculateCallbackWindow(ready, TORONTO, { province });
    const fmt = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TORONTO, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).replace(',', '');
    return `${fmt(w.start)} - ${fmt(w.end).slice(-5)}`;
  };

  it('starts an hour after results, on the next whole hour, for two hours', () => {
    expect(window(toronto('2026-09-30', '08:00'))).toBe('2026-09-30 09:00 - 11:00');
    expect(window(toronto('2026-09-30', '10:20'))).toBe('2026-09-30 12:00 - 14:00');
  });

  it('too late in the day, or a weekend: the next working morning', () => {
    expect(window(toronto('2026-09-30', '14:30'))).toBe('2026-10-01 09:00 - 11:00');
    expect(window(toronto('2026-10-02', '16:00'))).toBe('2026-10-05 09:00 - 11:00'); // Friday -> Monday
  });

  it('skips Good Friday everywhere, and Easter Monday in Quebec', () => {
    const thursdayAfternoon = toronto('2026-04-02', '16:00');
    expect(window(thursdayAfternoon, 'ON')).toBe('2026-04-06 09:00 - 11:00');
    expect(window(thursdayAfternoon, 'QC')).toBe('2026-04-07 09:00 - 11:00');
    expect(window(thursdayAfternoon)).toBe('2026-04-06 09:00 - 11:00');
  });

  it('a result ready on a provincial holiday waits for the next working day there', () => {
    const victoriaDayMorning = toronto('2026-05-18', '08:00');
    expect(window(victoriaDayMorning, 'ON')).toBe('2026-05-19 09:00 - 11:00');
    expect(window(victoriaDayMorning)).toBe('2026-05-18 09:00 - 11:00'); // not a national holiday
    expect(window(toronto('2026-06-24', '08:00'), 'QC')).toBe('2026-06-25 09:00 - 11:00');
  });

  it('over Christmas, skips the observed days too', () => {
    const christmasEve = toronto('2026-12-24', '15:00');
    expect(window(christmasEve, 'ON')).toBe('2026-12-29 09:00 - 11:00'); // Fri 25, weekend, Mon 28 (Boxing Day observed)
    expect(window(christmasEve, 'QC')).toBe('2026-12-28 09:00 - 11:00');
  });
});

describe('the clinic\'s province', () => {
  let admin: ReturnType<typeof serve>;
  let auth: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    admin = serve('/api/v1/admin', adminRoutes);
    auth = serve('/api/v1/auth', authRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: TORONTO })).id;
  });
  afterAll(async () => {
    await admin.close();
    await auth.close();
    await db.destroy();
  });

  const patch = async (body: unknown) => {
    const res = await fetch(`${admin.base}/clinic`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...authHeader(clinicId) }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('admins set it (audited) and clear it; anything but a province code is refused', async () => {
    const res = await patch({ province: 'QC' });
    expect(res.status).toBe(200);
    expect(res.body.clinic.province).toBe('QC');
    const audit = await db('audit_trail').where({ clinic_id: clinicId, resource: 'clinic', action: 'update' }).orderBy('id', 'desc').first();
    expect(audit.new_value.province).toBe('QC');

    expect((await patch({ province: '' })).body.clinic.province).toBeNull();
    expect((await patch({ province: 'Quebec' })).status).toBe(422);
    expect((await patch({ province: 'CA' })).status).toBe(422);
  });

  it('can be given at sign-up', async () => {
    const res = await fetch(`${auth.base}/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Clinique Test', email: 'province@example.com', password: 'a-long-test-password', province: 'QC' }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).clinic.province).toBe('QC');
  });

  it('new orders get a window that skips its holidays', async () => {
    await patch({ province: 'QC' });
    // Ready Thursday April 2, 4 PM: Good Friday, the weekend and Easter Monday are all closed in Quebec
    const [result] = await ingestEvents(clinicId, [{
      type: 'order_placed', ehrOrderId: 'EASTER-1', testType: 'CBC', orderedAt: new Date('2026-04-02T19:00:00Z'),
      expectedTurnaroundHours: 1, patient: { ehrPatientId: 'P1', phone: '+15145550142' },
    }], { actorType: 'api_key', actorId: clinicId });
    const notification = await db('notifications').where({ id: result.notificationId }).first();
    expect(notification.callback_window_start.toISOString()).toBe('2026-04-07T13:00:00.000Z'); // Tue 9 AM in Montreal
  });
});
