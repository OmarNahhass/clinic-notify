import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { auditRequest } from '../services/audit';
import { authenticate } from '../middleware/auth';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errorHandler';
import { decryptOptional } from '../services/crypto';
import { maskEmail, maskPhone } from '../models/Patient';
import { optedOutPhones } from '../services/smsOptOut';

// ============================================
// NOTIFICATION ROUTES  (mounted at /api/v1/notifications)
// ============================================
//   GET /            list this clinic's notifications (filters + pagination)
//   GET /:id         one notification
// Patient contact info is always masked here (***-***-0142); staff look patients up in the EHR
// by order ID. Every response is audited, since it is derived from PHI.

const router = Router();

const listQuerySchema = Joi.object({
  status: Joi.string().valid('pending', 'sent', 'delivered', 'failed', 'cancelled'),
  // Filter on the callback window, e.g. "today's callbacks"
  from: Joi.date().iso(),
  to: Joi.date().iso().greater(Joi.ref('from')),
  page: Joi.number().integer().min(1).default(1),
  pageSize: Joi.number().integer().min(1).max(100).default(25),
}).prefs({ abortEarly: false });

const NOTIFICATION_COLUMNS = [
  'n.id', 'n.status', 'n.channels', 'n.attempts', 'n.last_error', 'n.scheduled_for', 'n.sent_at', 'n.delivered_at',
  'n.callback_window_start', 'n.callback_window_end', 'n.created_at',
  't.id as test_id', 't.ehr_order_id', 't.test_type', 't.ordered_at', 't.expected_ready_at', 't.status as test_status', 't.source as test_source',
  'p.id as patient_id', 'p.phone_encrypted', 'p.email_encrypted', 'p.preferred_channel',
  // Latest staff callback, so the dashboard can show who has been called without a request per row
  db.raw(`(SELECT json_build_object('outcome', c.outcome, 'callTime', c.call_time) FROM call_logs c
    WHERE c.test_id = t.id ORDER BY c.call_time DESC LIMIT 1) AS last_call`),
];

const baseQuery = (clinicId: string) =>
  db('notifications as n')
    .join('tests_ordered as t', 't.id', 'n.test_id')
    .join('patients as p', 'p.id', 't.patient_id')
    .where('n.clinic_id', clinicId); // a clinic only ever sees its own data

const toResponse = (row: any, phone: string | null, smsOptedOut: boolean) => ({
  id: row.id,
  status: row.status,
  channels: row.channels,
  attempts: row.attempts,
  lastError: row.last_error,
  scheduledFor: row.scheduled_for,
  sentAt: row.sent_at,
  deliveredAt: row.delivered_at,
  callbackWindow: { start: row.callback_window_start, end: row.callback_window_end },
  createdAt: row.created_at,
  lastCall: row.last_call ?? null,
  test: {
    id: row.test_id,
    ehrOrderId: row.ehr_order_id,
    testType: row.test_type, // fine for clinic staff; never sent to patients
    orderedAt: row.ordered_at,
    expectedReadyAt: row.expected_ready_at,
    status: row.test_status,
    source: row.test_source, // 'ehr', or 'manual' when staff typed it into the dashboard
  },
  patient: {
    id: row.patient_id,
    phoneMasked: maskPhone(phone),
    emailMasked: maskEmail(decryptOptional(row.email_encrypted)),
    preferredChannel: row.preferred_channel,
    smsOptedOut, // replied STOP: we won't text this number
  },
});

// Decrypts each phone once, and checks opt-outs for the whole page in one query
const toResponses = async (rows: any[]) => {
  const phones = rows.map((row) => decryptOptional(row.phone_encrypted));
  const optedOut = await optedOutPhones(phones.filter((p): p is string => !!p));
  return rows.map((row, i) => toResponse(row, phones[i], !!phones[i] && optedOut.has(phones[i]!)));
};

// ============================================
// GET / - list
// ============================================

router.get(
  '/',
  authenticate(),
  asyncHandler(async (req: Request, res: Response) => {
    const { error, value } = listQuerySchema.validate(req.query);
    if (error) {
      throw ValidationError('Invalid query parameters',
        error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));
    }
    const { status, from, to, page, pageSize } = value;

    const query = baseQuery(req.auth!.clinicId);
    if (status) query.where('n.status', status);
    if (from) query.where('n.callback_window_start', '>=', from);
    if (to) query.where('n.callback_window_start', '<', to);

    const [{ total }] = await query.clone().count<{ total: string }[]>('* as total');
    const rows = await query
      .select(NOTIFICATION_COLUMNS)
      .orderBy('n.callback_window_start', 'asc')
      .orderBy('n.id', 'asc') // stable order across pages
      .limit(pageSize)
      .offset((page - 1) * pageSize);

    await auditRequest(req, {
      action: 'read',
      resource: 'notification',
      newValue: { filters: { status, from, to, page, pageSize }, returned: rows.length },
    });

    res.json({
      items: await toResponses(rows),
      page,
      pageSize,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / pageSize),
    });
  })
);

// ============================================
// GET /:id - one notification
// ============================================

router.get(
  '/:id',
  authenticate(),
  asyncHandler(async (req: Request, res: Response) => {
    const { error } = Joi.string().uuid().validate(req.params.id);
    if (error) throw NotFoundError('Notification not found');

    const row = await baseQuery(req.auth!.clinicId).where('n.id', req.params.id).first(NOTIFICATION_COLUMNS);
    // Same 404 whether it doesn't exist or belongs to another clinic, so IDs can't be probed
    if (!row) throw NotFoundError('Notification not found');

    await auditRequest(req, { action: 'read', resource: 'notification', resourceId: row.id });

    const [notification] = await toResponses([row]);
    res.json({ notification });
  })
);

export default router;
