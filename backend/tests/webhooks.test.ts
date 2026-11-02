import twilio from 'twilio';
import { db } from '../src/services/database';
import { env } from '../src/config/env';
import webhookRoutes from '../src/routes/webhooks';
import { createClinic, createPatientWithNotification, resetDb, serve } from './helpers';

describe('POST /api/v1/webhooks/twilio/status', () => {
  const TOKEN = 'test-twilio-auth-token';
  const SID = 'SM00000000000000000000000000000001';
  let api: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/webhooks', webhookRoutes);
  });
  beforeEach(async () => {
    env.TWILIO_AUTH_TOKEN = TOKEN; // read per request by the route
    await resetDb();
    clinicId = (await createClinic()).id;
  });
  afterAll(async () => {
    env.TWILIO_AUTH_TOKEN = '';
    await api.close();
    await db.destroy();
  });

  const url = () => `${api.base}/twilio/status`;
  // Signs exactly as Twilio does: HMAC-SHA1 of the full URL plus the sorted POST params, keyed with the auth token
  const post = (params: Record<string, string>, signature = twilio.getExpectedTwilioSignature(TOKEN, url(), params)) =>
    fetch(url(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature },
      body: new URLSearchParams(params).toString(),
    });

  const sentNotification = (channels = '{sms}') =>
    createPatientWithNotification(clinicId, {
      notification: { status: 'sent', channels, provider_message_id: SID, sent_at: new Date() },
    });
  const notification = (id: string) => db('notifications').where({ id }).first();

  it('marks a notification delivered and audits it', async () => {
    const { notificationId } = await sentNotification();
    expect((await post({ MessageSid: SID, MessageStatus: 'delivered' })).status).toBe(204);
    const n = await notification(notificationId);
    expect(n.status).toBe('delivered');
    expect(n.delivered_at).toBeInstanceOf(Date);
    const audit = await db('audit_trail').where({ resource: 'notification', resource_id: notificationId, action: 'update' }).first();
    expect(audit).toMatchObject({ actor_type: 'system', actor_id: 'twilio-status-callback', clinic_id: clinicId });
  });

  it('marks an SMS-only notification failed when the carrier rejects it', async () => {
    const { notificationId } = await sentNotification();
    await post({ MessageSid: SID, MessageStatus: 'undelivered', ErrorCode: '30003' });
    expect(await notification(notificationId)).toMatchObject({
      status: 'failed', last_error: 'sms: carrier reported undelivered (Twilio error 30003)',
    });
  });

  it('keeps "sent" when email also went out, recording only the SMS error', async () => {
    const { notificationId } = await sentNotification('{sms,email}');
    await post({ MessageSid: SID, MessageStatus: 'failed' });
    expect(await notification(notificationId)).toMatchObject({ status: 'sent', last_error: 'sms: carrier reported failed' });
  });

  it('ignores callbacks for notifications that are already final (retries / out of order)', async () => {
    const { notificationId } = await sentNotification();
    await post({ MessageSid: SID, MessageStatus: 'delivered' });
    expect((await post({ MessageSid: SID, MessageStatus: 'failed' })).status).toBe(204);
    expect((await notification(notificationId)).status).toBe('delivered');
  });

  it('ignores intermediate statuses and unknown SIDs', async () => {
    const { notificationId } = await sentNotification();
    expect((await post({ MessageSid: SID, MessageStatus: 'sending' })).status).toBe(204);
    expect((await post({ MessageSid: 'SM-unknown', MessageStatus: 'delivered' })).status).toBe(204);
    expect((await notification(notificationId)).status).toBe('sent');
  });

  it('rejects a missing or wrong signature with 403 and changes nothing', async () => {
    const { notificationId } = await sentNotification();
    expect((await post({ MessageSid: SID, MessageStatus: 'delivered' }, '')).status).toBe(403);
    expect((await post({ MessageSid: SID, MessageStatus: 'delivered' }, 'bm90LWEtcmVhbC1zaWduYXR1cmU=')).status).toBe(403);
    expect((await notification(notificationId)).status).toBe('sent');
  });

  it('rejects a valid signature replayed with tampered parameters', async () => {
    const { notificationId } = await sentNotification();
    const signedForDelivered = twilio.getExpectedTwilioSignature(TOKEN, url(), { MessageSid: SID, MessageStatus: 'delivered' });
    expect((await post({ MessageSid: SID, MessageStatus: 'failed' }, signedForDelivered)).status).toBe(403);
    expect((await notification(notificationId)).status).toBe('sent');
  });

  it('rejects a signature made with a different auth token', async () => {
    await sentNotification();
    const params = { MessageSid: SID, MessageStatus: 'delivered' };
    expect((await post(params, twilio.getExpectedTwilioSignature('someone-elses-token', url(), params))).status).toBe(403);
  });

  it('does not exist (404) until Twilio is configured', async () => {
    env.TWILIO_AUTH_TOKEN = '';
    expect((await post({ MessageSid: SID, MessageStatus: 'delivered' })).status).toBe(404);
  });
});
