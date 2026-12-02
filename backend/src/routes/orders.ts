import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { authenticate } from '../middleware/auth';
import { asyncHandler, BadRequestError, NotFoundError, ValidationError } from '../middleware/errorHandler';
import { ingestEvents, IngestActor } from '../services/ehr/ingest';
import { optionalPhoneRule } from '../services/phone';
import { TestOrderRow } from '../models/TestOrder';

// ============================================
// MANUAL ORDER ROUTES  (mounted at /api/v1/orders)
// ============================================
// For clinics without an EHR connection: staff type the order into the dashboard, and it goes
// through exactly the same pipeline as an order from an EHR (patient record, callback window, message).
//   POST /              add an order
//   POST /:testId/cancel  cancel an order added here (EHR orders are cancelled in the EHR)
// Dashboard (JWT) only, any role: entering orders is front-desk work.

const router = Router();

// Easy to read aloud and copy by hand: no 0/O or 1/I/L
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const newOrderNumber = () =>
  `M-${Array.from(crypto.randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')}`;

const createSchema = Joi.object({
  testType: Joi.string().trim().min(1).max(100).required(),
  // When the result should be back, counted from now
  turnaroundDays: Joi.number().integer().min(1).max(60).required(),
  patientName: Joi.string().trim().max(200).allow(''),
  // The patient's chart number in the clinic's EMR: lets us recognize the same patient next time
  chartNumber: Joi.string().trim().max(100).allow(''),
  phone: optionalPhoneRule(Joi),
  email: Joi.string().trim().lowercase().email().max(255).allow('', null),
  // The patient's language for messages; empty: the clinic's
  language: Joi.string().valid('en', 'fr').allow(''),
  // Staff confirm the patient agreed to be contacted this way; we don't message people who didn't
  patientConsented: Joi.boolean().valid(true).required()
    .messages({ 'any.only': 'Confirm the patient agreed to get messages', 'any.required': 'Confirm the patient agreed to get messages' }),
}).prefs({ abortEarly: false });

const validate = (body: unknown) => {
  const { error, value } = createSchema.validate(body);
  const details = (error?.details ?? []).map((d) => ({ field: d.path.join('.'), message: d.message }));
  // Checked here rather than with Joi's .or(), which counts an empty field as filled in
  if (!value.phone && !value.email && !details.some((d) => d.field === 'phone' || d.field === 'email')) {
    details.push({ field: 'phone', message: 'Enter a phone number or an email so we can reach the patient' });
  }
  if (details.length > 0) throw ValidationError('Validation failed', details);
  return value as {
    testType: string; turnaroundDays: number; patientName?: string; chartNumber?: string;
    phone?: string; email?: string; language?: 'en' | 'fr' | '';
  };
};

const actorOf = (req: Request): IngestActor => ({ actorType: 'user', actorId: req.auth!.userId, ipAddress: req.ip });

// ============================================
// POST / - add an order
// ============================================

router.post(
  '/',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const input = validate(req.body);
    const clinicId = req.auth!.clinicId;

    // Without a chart number, every order is a patient of its own
    const ehrPatientId = input.chartNumber || `manual-${crypto.randomUUID()}`;

    // A fresh number almost never exists already, but if it does, ingest reports a duplicate: pick another
    for (let attempt = 0; attempt < 3; attempt++) {
      const orderNumber = newOrderNumber();
      const [result] = await ingestEvents(clinicId, [{
        type: 'order_placed',
        ehrOrderId: orderNumber,
        testType: input.testType,
        orderedAt: new Date(),
        expectedTurnaroundHours: input.turnaroundDays * 24,
        contactConsent: true, // required by the schema
        patient: {
          ehrPatientId,
          name: input.patientName || undefined,
          phone: input.phone || undefined,
          email: input.email || undefined,
          language: input.language || undefined,
        },
      }], actorOf(req));

      if (result.outcome === 'duplicate') continue;

      const order = await db<TestOrderRow>('tests_ordered').where({ id: result.testOrderId }).first();
      const notification = result.notificationId
        ? await db('notifications').where({ id: result.notificationId })
          .first('id', 'status', 'callback_window_start', 'callback_window_end')
        : undefined;

      res.status(201).json({
        // skipped_patient_deleted: this chart number belongs to a patient whose data an admin deleted
        outcome: result.outcome,
        order: order && { id: order.id, orderNumber: order.ehr_order_id, testType: order.test_type, expectedReadyAt: order.expected_ready_at },
        notification: notification && {
          id: notification.id,
          status: notification.status,
          callbackWindow: { start: notification.callback_window_start, end: notification.callback_window_end },
        },
      });
      return;
    }
    throw new Error('Could not pick an unused order number');
  })
);

// ============================================
// POST /:testId/cancel
// ============================================

router.post(
  '/:testId/cancel',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const { error } = Joi.string().uuid().validate(req.params.testId);
    if (error) throw NotFoundError('Order not found');

    const order = await db<TestOrderRow>('tests_ordered')
      .where({ id: req.params.testId, clinic_id: req.auth!.clinicId })
      .first();
    if (!order) throw NotFoundError('Order not found');
    if (order.source !== 'manual') throw BadRequestError('This order came from your EHR. Cancel it there.');
    if (order.status !== 'ordered') throw BadRequestError(`This order is already ${order.status}`);

    await ingestEvents(req.auth!.clinicId, [{ type: 'order_cancelled', ehrOrderId: order.ehr_order_id, cancelledAt: new Date() }], actorOf(req));
    res.json({ order: { id: order.id, orderNumber: order.ehr_order_id, status: 'cancelled' } });
  })
);

export default router;
