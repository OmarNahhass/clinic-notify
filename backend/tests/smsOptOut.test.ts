import twilio from 'twilio';
import { db } from '../src/services/database';
import { env } from '../src/config/env';
import webhookRoutes from '../src/routes/webhooks';
import notificationRoutes from '../src/routes/notifications';
import { encryptOptional } from '../src/services/crypto';
import { processDueNotifications } from '../src/services/notification/scheduler';
import { consoleEmailSender, consoleSmsSender, SendError } from '../src/services/notification/senders';
import { isOptedOut, keywordOf, phoneHash, recordOptOut } from '../src/services/smsOptOut';
import { authHeader, createClinic, createPatientWithNotification, resetDb, serve } from './helpers';

const PHONE = '+12025550142';

describe('SMS opt-out', () => {
  const TOKEN = 'test-twilio-auth-token';
  let hooks: ReturnType<typeof serve>;
  let notifications: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    hooks = serve('/api/v1/webhooks', webhookRoutes);
    notifications = serve('/api/v1/notifications', notificationRoutes);
  });
  beforeEach(async () => {
    env.TWILIO_AUTH_TOKEN = TOKEN;
    await resetDb();
    clinicId = (await createClinic({ timezone: 'America/New_York' })).id;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    env.TWILIO_AUTH_TOKEN = '';
    await hooks.close();
    await notifications.close();
    await db.destroy();
  });

  // ============================================
  // Inbound replies
  // ============================================

  const reply = (params: Record<string, string>, signature?: string) => {
    const url = `${hooks.base}/twilio/inbound`;
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature ?? twilio.getExpectedTwilioSignature(TOKEN, url, params) },
      body: new URLSearchParams(params).toString(),
    });
  };

  describe('POST /webhooks/twilio/inbound', () => {
    it('records STOP, answering with empty TwiML', async () => {
      const res = await reply({ From: PHONE, Body: 'STOP', MessageSid: 'SM1' });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/xml/);
      expect(await res.text()).toContain('<Response></Response>');
      expect(await isOptedOut(PHONE)).toBe(true);
    });

    it('accepts any carrier opt-out keyword, in any case', async () => {
      await reply({ From: PHONE, Body: ' unsubscribe. ' });
      expect(await isOptedOut(PHONE)).toBe(true);
    });

    it('START opts the number back in', async () => {
      await reply({ From: PHONE, Body: 'STOP' });
      await reply({ From: PHONE, Body: 'Start' });
      expect(await isOptedOut(PHONE)).toBe(false);
    });

    it('ignores ordinary replies, and never stores what the patient wrote', async () => {
      const res = await reply({ From: PHONE, Body: 'please stop calling about my HIV test' });
      expect(res.status).toBe(200);
      expect(await isOptedOut(PHONE)).toBe(false);
      expect(JSON.stringify(await db('audit_trail').orderBy('id', 'desc').limit(5))).not.toMatch(/HIV|please/);
    });

    it('stores only a hash of the number, and audits without it', async () => {
      await reply({ From: PHONE, Body: 'STOP' });
      const rows = await db('sms_opt_outs');
      expect(rows).toEqual([expect.objectContaining({ phone_hash: phoneHash(PHONE), source: 'reply' })]);
      expect(JSON.stringify(rows)).not.toContain('0142');
      const audit = await db('audit_trail').where({ resource: 'sms_opt_out' }).orderBy('id', 'desc').first();
      expect(audit).toMatchObject({ action: 'create', actor_id: 'sms-opt-out', clinic_id: null, new_value: { source: 'reply' } });
    });

    it('rejects unsigned requests, so nobody can opt out someone else', async () => {
      expect((await reply({ From: PHONE, Body: 'STOP' }, 'forged')).status).toBe(403);
      expect(await isOptedOut(PHONE)).toBe(false);
    });
  });

  describe('keywordOf', () => {
    it.each([
      ['STOP', 'stop'], ['stop', 'stop'], ['Stop!', 'stop'], ['STOPALL', 'stop'], ['cancel', 'stop'], ['quit', 'stop'],
      ['START', 'start'], ['unstop', 'start'], ['YES', 'start'],
      ['stop it please', null], ['HELP', null], ['', null], ['no', null],
    ])('%s -> %s', (body, expected) => {
      expect(keywordOf(body)).toBe(expected);
    });

    it('matches the same number however it is formatted', () => {
      expect(phoneHash('+1 (202) 555-0142')).toBe(phoneHash(PHONE));
    });
  });

  // ============================================
  // Scheduler
  // ============================================

  describe('scheduler', () => {
    const NOON = new Date('2026-10-20T16:00:00Z'); // 12:00 in New York
    const LATER = new Date('2026-10-20T22:00:00Z');
    const due = (opts: Parameters<typeof createPatientWithNotification>[1] = {}) =>
      createPatientWithNotification(clinicId, {
        ...opts,
        notification: { status: 'pending', scheduled_for: NOON, callback_window_start: LATER, callback_window_end: LATER, ...opts.notification },
      });

    it('never texts an opted-out number; with no other channel the notification is cancelled', async () => {
      const sms = jest.spyOn(consoleSmsSender, 'sendSms');
      await recordOptOut(PHONE, 'reply');
      const { notificationId } = await due();
      expect(await processDueNotifications(NOON)).toMatchObject({ cancelled: 1, sent: 0 });
      expect(sms).not.toHaveBeenCalled();
      expect(await db('notifications').where({ id: notificationId }).first()).toMatchObject({
        status: 'cancelled', last_error: 'sms: patient opted out of texts (replied STOP)',
      });
    });

    it('still emails a patient who opted out of texts', async () => {
      const sms = jest.spyOn(consoleSmsSender, 'sendSms');
      const email = jest.spyOn(consoleEmailSender, 'sendEmail');
      await recordOptOut(PHONE, 'reply');
      const { notificationId } = await due({
        patient: { email_encrypted: encryptOptional('jane@example.com') },
        notification: { channels: '{sms,email}' },
      });
      await processDueNotifications(NOON);
      expect(sms).not.toHaveBeenCalled();
      expect(email).toHaveBeenCalledTimes(1);
      expect(await db('notifications').where({ id: notificationId }).first()).toMatchObject({
        status: 'sent', last_error: 'sms: patient opted out of texts (replied STOP)',
      });
    });

    it('treats Twilio error 21610 as an opt-out and remembers it', async () => {
      jest.spyOn(consoleSmsSender, 'sendSms').mockRejectedValue(new SendError('Twilio error 21610 (HTTP 400)', false, 21610));
      const { notificationId } = await due();
      await processDueNotifications(NOON);
      expect((await db('notifications').where({ id: notificationId }).first()).status).toBe('cancelled');
      expect(await isOptedOut(PHONE)).toBe(true);
      expect((await db('sms_opt_outs').first()).source).toBe('carrier');
    });

    it('texts other patients as usual', async () => {
      const sms = jest.spyOn(consoleSmsSender, 'sendSms');
      await recordOptOut('+12025550199', 'reply');
      await due();
      expect(await processDueNotifications(NOON)).toMatchObject({ sent: 1 });
      expect(sms).toHaveBeenCalledWith(PHONE, expect.any(String));
    });
  });

  // ============================================
  // Dashboard
  // ============================================

  it('flags opted-out patients in the notifications API', async () => {
    const optedOut = await createPatientWithNotification(clinicId);
    const other = await createPatientWithNotification(clinicId, { patient: { phone_encrypted: encryptOptional('+12025550199') } });
    await recordOptOut(PHONE, 'reply');

    const list: any = await (await fetch(`${notifications.base}/`, { headers: authHeader(clinicId) })).json();
    const byId = Object.fromEntries(list.items.map((n: any) => [n.id, n.patient.smsOptedOut]));
    expect(byId).toEqual({ [optedOut.notificationId]: true, [other.notificationId]: false });

    const one: any = await (await fetch(`${notifications.base}/${optedOut.notificationId}`, { headers: authHeader(clinicId) })).json();
    expect(one.notification.patient.smsOptedOut).toBe(true);
  });

  it('keeps the opt-out after the patient is deleted or purged', async () => {
    const { patientId } = await createPatientWithNotification(clinicId);
    await recordOptOut(PHONE, 'reply');
    await db('patients').where({ id: patientId }).update({ phone_encrypted: null, deleted_at: new Date() });
    expect(await isOptedOut(PHONE)).toBe(true);
  });
});
