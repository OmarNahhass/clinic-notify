import { Router, Request, Response } from 'express';
import twilio from 'twilio';
import { env } from '../config/env';
import { db } from '../services/database';
import { recordAudit } from '../services/audit';
import { logSecurityEvent } from '../config/logger';
import { asyncHandler, ForbiddenError, NotFoundError } from '../middleware/errorHandler';

// ============================================
// PROVIDER WEBHOOKS  (mounted at /api/v1/webhooks)
// ============================================
//   POST /twilio/status   Twilio delivery receipts: sent -> delivered / failed
//
// Twilio calls this from the internet, so every request must carry a valid X-Twilio-Signature
// (an HMAC of the URL + parameters, keyed with our auth token). Without that check, anyone could
// mark notifications delivered or failed.

const router = Router();

const ACTOR = { actorType: 'system' as const, actorId: 'twilio-status-callback' };

// Twilio signs the exact public URL it called. Behind the load balancer, `trust proxy` (server.ts)
// makes req.protocol reflect the original https.
const requestUrl = (req: Request) => `${req.protocol}://${req.get('host')}${req.originalUrl}`;

router.post(
  '/twilio/status',
  asyncHandler(async (req: Request, res: Response) => {
    // Can't verify anything without our auth token, so the endpoint doesn't exist until Twilio is set up
    if (!env.TWILIO_AUTH_TOKEN) throw NotFoundError('Not found');

    const signature = req.get('x-twilio-signature') ?? '';
    const params = (req.body ?? {}) as Record<string, string>;
    if (!twilio.validateRequest(env.TWILIO_AUTH_TOKEN, signature, requestUrl(req), params)) {
      logSecurityEvent('invalid_webhook_signature', { provider: 'twilio', ip: req.ip });
      throw ForbiddenError('Invalid signature');
    }

    const { MessageSid: messageSid, MessageStatus: messageStatus, ErrorCode: errorCode } = params;
    // Twilio also reports queued/sending/sent; only final outcomes change anything here
    if (!messageSid || !['delivered', 'undelivered', 'failed'].includes(messageStatus)) {
      res.sendStatus(204);
      return;
    }

    await db.transaction(async (trx) => {
      const notification = await trx('notifications')
        .where({ provider_message_id: messageSid })
        .forUpdate()
        .first('id', 'clinic_id', 'status', 'channels');

      // Unknown SID, or already final (Twilio retries and can deliver callbacks out of order)
      if (!notification || notification.status !== 'sent') return;

      let changes: Record<string, unknown>;
      if (messageStatus === 'delivered') {
        changes = { status: 'delivered', delivered_at: new Date() };
      } else {
        const error = `sms: carrier reported ${messageStatus}${errorCode ? ` (Twilio error ${errorCode})` : ''}`;
        // If email went out too, the patient was still reached: keep "sent", just record the SMS problem
        changes = notification.channels.includes('email')
          ? { last_error: error }
          : { status: 'failed', last_error: error };
      }

      await trx('notifications').where({ id: notification.id }).update(changes);
      await recordAudit({ ...ACTOR, clinicId: notification.clinic_id, action: 'update', resource: 'notification',
        resourceId: notification.id, oldValue: { status: notification.status }, newValue: changes }, trx);
    });

    // Twilio only needs a 2xx; anything else makes it retry
    res.sendStatus(204);
  })
);

export default router;
