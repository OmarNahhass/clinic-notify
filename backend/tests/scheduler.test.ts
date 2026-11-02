import { db } from '../src/services/database';
import { env } from '../src/config/env';
import { encryptOptional } from '../src/services/crypto';
import { minutesUntilSendAllowed, processDueNotifications } from '../src/services/notification/scheduler';
import { consoleEmailSender, consoleSmsSender, SendError } from '../src/services/notification/senders';
import { createClinic, createPatientWithNotification, resetDb } from './helpers';

// Without provider credentials (tests/setup/env.ts) the scheduler uses the console senders; spying on
// them lets each test see what would have been sent, or make a send fail.

describe('notification scheduler', () => {
  // 16:00Z = 12:00 noon in New York (EDT): inside sending hours
  const NOON = new Date('2026-10-20T16:00:00Z');
  const LATER = new Date('2026-10-20T22:00:00Z'); // callback window, well after NOON
  let clinicId: string;
  let sms: jest.SpyInstance;
  let email: jest.SpyInstance;

  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ name: 'Maple Clinic', timezone: 'America/New_York' })).id;
    sms = jest.spyOn(consoleSmsSender, 'sendSms');
    email = jest.spyOn(consoleEmailSender, 'sendEmail');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => db.destroy());

  const due = (opts: Parameters<typeof createPatientWithNotification>[1] = {}) =>
    createPatientWithNotification(clinicId, {
      ...opts,
      test: { test_type: 'HIV Antibody', ...opts.test },
      notification: { status: 'pending', scheduled_for: NOON, callback_window_start: LATER,
        callback_window_end: new Date(LATER.getTime() + 2 * 3_600_000), ...opts.notification },
    });
  const notification = (id: string) => db('notifications').where({ id }).first();

  it('sends a due SMS and marks it sent', async () => {
    const { notificationId } = await due();
    expect(await processDueNotifications(NOON)).toMatchObject({ sent: 1 });
    expect(sms).toHaveBeenCalledWith('+12025550142', expect.stringContaining('Maple Clinic'));
    expect(await notification(notificationId)).toMatchObject({
      status: 'sent', attempts: 1, sent_at: NOON, last_error: null, provider_message_id: expect.stringMatching(/^console-sms-/),
    });
  });

  it('never puts the test name or patient name in the message', async () => {
    await due();
    await processDueNotifications(NOON);
    const body: string = sms.mock.calls[0][1];
    expect(body).not.toMatch(/HIV|Antibody|Jane|Doe/i);
  });

  it('audits reading the patient contact info for the send', async () => {
    const { notificationId, patientId } = await due();
    await processDueNotifications(NOON);
    const audit = await db('audit_trail').where({ resource: 'patient', resource_id: patientId, action: 'read' }).first();
    expect(audit).toMatchObject({ actor_type: 'system', actor_id: 'notification-scheduler' });
    expect(audit.new_value).toEqual({ purpose: 'send_notification', notification_id: notificationId });
  });

  it('leaves notifications that are not due yet', async () => {
    const { notificationId } = await due({ notification: { scheduled_for: new Date(NOON.getTime() + 60_000) } });
    await processDueNotifications(NOON);
    expect(sms).not.toHaveBeenCalled();
    expect((await notification(notificationId)).status).toBe('pending');
  });

  it('defers sends during quiet hours to 8 AM clinic time', async () => {
    const tenPm = new Date('2026-10-21T02:00:00Z'); // 22:00 in New York
    const { notificationId } = await due({ notification: { scheduled_for: tenPm,
      callback_window_start: new Date('2026-10-21T18:00:00Z'), callback_window_end: new Date('2026-10-21T20:00:00Z') } });
    expect(await processDueNotifications(tenPm)).toMatchObject({ deferred: 1, sent: 0 });
    expect(sms).not.toHaveBeenCalled();
    expect(await notification(notificationId)).toMatchObject({
      status: 'pending', scheduled_for: new Date('2026-10-21T12:00:00Z'), // 08:00 EDT
    });
  });

  it('cancels instead of sending once the callback window has started', async () => {
    const { notificationId } = await due({ notification: { callback_window_start: NOON } });
    expect(await processDueNotifications(NOON)).toMatchObject({ cancelled: 1 });
    expect(sms).not.toHaveBeenCalled();
    expect((await notification(notificationId)).status).toBe('cancelled');
  });

  it('cancels for a deleted patient', async () => {
    const { notificationId } = await due({ patient: { deleted_at: NOON } });
    await processDueNotifications(NOON);
    expect(sms).not.toHaveBeenCalled();
    expect(await notification(notificationId)).toMatchObject({ status: 'cancelled', last_error: 'Patient record deleted' });
  });

  it('cancels when there is no contact info for the chosen channels', async () => {
    const { notificationId } = await due({ patient: { phone_encrypted: null } });
    await processDueNotifications(NOON);
    expect(await notification(notificationId)).toMatchObject({ status: 'cancelled', last_error: 'No contact info for selected channels' });
  });

  it('retries retryable failures, then fails after the last attempt', async () => {
    sms.mockRejectedValue(new SendError('Twilio error 20500 (HTTP 500)', true));
    const { notificationId } = await due();

    let now = NOON;
    for (let attempt = 1; attempt < env.NOTIFICATION_RETRY_ATTEMPTS; attempt++) {
      expect(await processDueNotifications(now)).toMatchObject({ retrying: 1 });
      const n = await notification(notificationId);
      expect(n).toMatchObject({ status: 'pending', attempts: attempt });
      expect(n.scheduled_for.getTime() - now.getTime()).toBe(env.NOTIFICATION_RETRY_DELAY_MINUTES * 60_000);
      now = n.scheduled_for;
    }
    expect(await processDueNotifications(now)).toMatchObject({ failed: 1 });
    expect(await notification(notificationId)).toMatchObject({
      status: 'failed', attempts: env.NOTIFICATION_RETRY_ATTEMPTS, last_error: 'sms: Twilio error 20500 (HTTP 500)',
    });
  });

  it('fails immediately on a permanent error', async () => {
    sms.mockRejectedValue(new SendError('Twilio error 21211 (HTTP 400)', false));
    const { notificationId } = await due();
    expect(await processDueNotifications(NOON)).toMatchObject({ failed: 1 });
    expect(await notification(notificationId)).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('counts as sent when email gets through even if SMS fails', async () => {
    sms.mockRejectedValue(new SendError('Twilio error 21211 (HTTP 400)', false));
    const { notificationId } = await due({
      patient: { email_encrypted: encryptOptional('jane@example.com') },
      notification: { channels: '{sms,email}' },
    });
    await processDueNotifications(NOON);
    expect(email).toHaveBeenCalledWith('jane@example.com', expect.objectContaining({ subject: expect.any(String) }));
    expect(await notification(notificationId)).toMatchObject({
      status: 'sent', provider_message_id: expect.stringMatching(/^console-email-/), last_error: 'sms: Twilio error 21211 (HTTP 400)',
    });
  });

  it('never sends the same notification twice when two runs overlap', async () => {
    for (let i = 0; i < 5; i++) await due();
    const [a, b] = await Promise.all([processDueNotifications(NOON), processDueNotifications(NOON)]);
    expect(a.sent + b.sent).toBe(5);
    expect(sms).toHaveBeenCalledTimes(5);
  });
});

describe('minutesUntilSendAllowed', () => {
  // New York is UTC-4 on these dates (EDT)
  it.each([
    ['12:00', '2026-10-20T16:00:00Z', 0],
    ['08:00', '2026-10-20T12:00:00Z', 0],
    ['20:59', '2026-10-21T00:59:00Z', 0],
    ['21:00', '2026-10-21T01:00:00Z', 11 * 60],
    ['07:30', '2026-10-20T11:30:00Z', 30],
    ['00:00', '2026-10-20T04:00:00Z', 8 * 60],
  ])('at %s clinic time', (_label, iso, expected) => {
    expect(minutesUntilSendAllowed(new Date(iso), 'America/New_York')).toBe(expected);
  });
});
