import { Router, Request, Response } from 'express';
import { env } from '../config/env';
import { authenticate } from '../middleware/auth';
import { asyncHandler, BadRequestError, NotFoundError } from '../middleware/errorHandler';
import { EhrAdapter, EhrEvent, EhrParseError } from '../services/ehr/adapter';
import { mockAdapter } from '../services/ehr/mock';
import { epicAdapter } from '../services/ehr/epic';
import { ingestEvents } from '../services/ehr/ingest';

// ============================================
// EHR INTEGRATION ROUTES  (mounted at /api/v1/integrations)
// ============================================
// EHR systems push messages here, authenticated with the clinic's API key (X-API-Key).
//
//   POST /api/v1/integrations/:system/webhook
//   body: one message, or an array of up to 100 messages

const router = Router();

const MAX_MESSAGES_PER_REQUEST = 100;

// Cerner is added here once its adapter is built
const adapters: Partial<Record<string, EhrAdapter>> = {
  epic: epicAdapter,
  // The mock accepts hand-written test data, so it must never be reachable in production
  ...(env.NODE_ENV !== 'production' && { mock: mockAdapter }),
};

router.post(
  '/:system/webhook',
  authenticate(['api_key']),
  asyncHandler(async (req: Request, res: Response) => {
    const adapter = adapters[req.params.system];
    if (!adapter) throw NotFoundError(`EHR integration "${req.params.system}" is not available`);

    const messages: unknown[] = Array.isArray(req.body) ? req.body : [req.body];
    if (messages.length === 0) throw BadRequestError('No messages in request body');
    if (messages.length > MAX_MESSAGES_PER_REQUEST) {
      throw BadRequestError(`Too many messages; send at most ${MAX_MESSAGES_PER_REQUEST} per request`);
    }

    // Parse everything first, so one malformed message rejects the batch before anything is saved
    // and the EHR can fix and resend it
    const events: EhrEvent[] = [];
    messages.forEach((message, index) => {
      try {
        events.push(...adapter.parseMessage(message));
      } catch (err) {
        if (err instanceof EhrParseError) {
          throw BadRequestError(`Message ${index}: ${err.message}`);
        }
        throw err;
      }
    });

    const results = await ingestEvents(req.auth!.clinicId, events, {
      actorType: 'api_key',
      actorId: req.auth!.clinicId,
      ipAddress: req.ip,
    });

    // 200 even for duplicates: the EHR delivered successfully and should not retry
    res.json({ received: messages.length, events: events.length, results });
  })
);

export default router;
