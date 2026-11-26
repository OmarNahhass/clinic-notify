import { db } from '../src/services/database';
import adminRoutes from '../src/routes/admin';
import authRoutes from '../src/routes/auth';
import { buildEmail, buildSmsText, MessageInput } from '../src/services/notification/messages';
import { processDueNotifications } from '../src/services/notification/scheduler';
import { consoleEmailSender, consoleSmsSender } from '../src/services/notification/senders';
import { encryptOptional } from '../src/services/crypto';
import { formatPhone, toE164 } from '../src/services/phone';
import { authHeader, createClinic, createPatientWithNotification, createUser, resetDb, serve } from './helpers';

const NY = 'America/New_York';
// A long-ish but realistic window: two-digit hours on a long day name
const input = (overrides: Partial<MessageInput> = {}): MessageInput => ({
  clinicName: 'Maple Clinic',
  timeZone: NY,
  resultsReadyAt: new Date('2026-09-30T12:00:00Z'), // Wed, Sep 30
  callbackWindow: { start: new Date('2026-09-30T14:00:00Z'), end: new Date('2026-09-30T16:00:00Z') }, // 10 AM - 12 PM
  ...overrides,
});
const GSM7 = /^[A-Za-z0-9 @£$¥èéùìòÇØøÅå_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà\n\r]*$/;

describe('phone helpers', () => {
  it.each([
    ['(416) 555-0123', '+14165550123'], ['416.555.0123', '+14165550123'], ['1 416 555 0123', '+14165550123'],
    ['+44 20 7946 0958', '+442079460958'], ['555-0123', undefined], ['call me', undefined],
  ])('toE164(%s) = %s', (raw, expected) => expect(toE164(raw)).toBe(expected));

  it('formats North American numbers for people, others as stored', () => {
    expect(formatPhone('+14165550123')).toBe('(416) 555-0123');
    expect(formatPhone('+442079460958')).toBe('+442079460958');
  });
});

describe('patient messages with the clinic phone', () => {
  it('SMS: "we\'ll call you ... from <number>", and never the test name', () => {
    const sms = buildSmsText(input({ clinicPhone: '+14165550123' }));
    expect(sms).toContain("We'll call you");
    expect(sms).toContain('from (416) 555-0123. Reply STOP to opt out');
    expect(sms).toMatch(GSM7);
  });

  it('SMS stays in one 160-character segment: 27-character names with a phone, 47 without', () => {
    expect(buildSmsText(input({ clinicName: 'x'.repeat(27), clinicPhone: '+14165550123' })).length).toBeLessThanOrEqual(160);
    expect(buildSmsText(input({ clinicName: 'x'.repeat(47) })).length).toBeLessThanOrEqual(160);
  });

  it('SMS without a phone is unchanged', () => {
    expect(buildSmsText(input())).not.toContain('from (');
  });

  it('email names the number to call, as a tap-to-call link, under the clinic\'s name, with replies to the clinic', () => {
    const email = buildEmail(input({ clinicPhone: '+14165550123', replyToEmail: 'frontdesk@example.com' }));
    expect(email.text).toContain('from (416) 555-0123 to go over them.');
    expect(email.text).toContain('If that time does not work for you, call us at (416) 555-0123.');
    expect(email.html).toContain('<a href="tel:+14165550123">(416) 555-0123</a>');
    expect(email).toMatchObject({ fromName: 'Maple Clinic', replyTo: 'frontdesk@example.com' });
  });

  it('email without a phone falls back to "please contact the clinic", with no reply-to', () => {
    const email = buildEmail(input());
    expect(email.text).toContain('please contact the clinic.');
    expect(email.replyTo).toBeUndefined();
  });
});

describe('clinic contact details', () => {
  let api: ReturnType<typeof serve>;
  let auth: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/admin', adminRoutes);
    auth = serve('/api/v1/auth', authRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ timezone: NY })).id;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await api.close();
    await auth.close();
    await db.destroy();
  });

  const patch = async (body: unknown, headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${api.base}/clinic`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('admins set the phone (any format, stored E.164) and reply-to email; the change is audited readably', async () => {
    const { status, body } = await patch({ name: 'Maple Clinic', phone: '(416) 555-0123', replyToEmail: 'FrontDesk@Example.com' });
    expect(status).toBe(200);
    expect(body.clinic).toMatchObject({ name: 'Maple Clinic', phone: '+14165550123', replyToEmail: 'frontdesk@example.com' });

    const audit = await db('audit_trail').where({ clinic_id: clinicId, resource: 'clinic', action: 'update' }).orderBy('id', 'desc').first();
    expect(audit.new_value).toEqual({ clinic_name: 'Maple Clinic', clinic_phone: '+14165550123', reply_to_email: 'frontdesk@example.com', language: 'en', province: null,
      callback_hours: { openHour: 9, closeHour: 17, workDays: [1, 2, 3, 4, 5] } });
  });

  it('an empty value clears a field', async () => {
    await patch({ phone: '416-555-0123' });
    expect((await patch({ phone: '' })).body.clinic.phone).toBeNull();
  });

  it('rejects a number that isn\'t one, and an empty request', async () => {
    const bad = await patch({ phone: 'call reception' });
    expect(bad.status).toBe(422);
    expect(bad.body.details[0]).toEqual({ field: 'phone', message: '"phone" must be a phone number, e.g. (416) 555-0123' });
    expect((await patch({})).status).toBe(422);
  });

  it('is for admins only', async () => {
    const staff = await createUser(clinicId);
    expect((await patch({ phone: '4165550123' }, authHeader(staff.id))).status).toBe(403);
  });

  it('sign-up takes an optional phone', async () => {
    const res = await fetch(`${auth.base}/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'New Clinic', email: 'new@example.com', password: 'a-long-test-password', phone: '1 (647) 555-0199' }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).clinic.phone).toBe('+16475550199');
  });

  it('the scheduler puts the clinic\'s number in the text and email, and sends email replies to the clinic', async () => {
    await patch({ phone: '4165550123', replyToEmail: 'frontdesk@example.com' });
    const sms = jest.spyOn(consoleSmsSender, 'sendSms');
    const email = jest.spyOn(consoleEmailSender, 'sendEmail');
    const noon = new Date('2026-10-20T16:00:00Z');
    const later = new Date('2026-10-20T22:00:00Z');
    await createPatientWithNotification(clinicId, {
      patient: { email_encrypted: encryptOptional('jane@example.com') },
      notification: { status: 'pending', channels: '{sms,email}', scheduled_for: noon, callback_window_start: later, callback_window_end: later },
    });

    await processDueNotifications(noon);
    expect(sms.mock.calls[0][1]).toContain('from (416) 555-0123');
    expect(email.mock.calls[0][1]).toMatchObject({ replyTo: 'frontdesk@example.com' });
    expect(email.mock.calls[0][1].text).toContain('call us at (416) 555-0123');
  });
});
