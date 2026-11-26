import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { Knex } from 'knex';
import { db } from '../services/database';
import { auditRequest } from '../services/audit';
import { authenticate, requireAdmin } from '../middleware/auth';
import { asyncHandler, BadRequestError, NotFoundError, ValidationError } from '../middleware/errorHandler';
import { callbackHoursOf, ClinicRow } from '../models/Clinic';
import { calculateCallbackWindow } from '../services/notification/callbackWindow';
import { closedChecker, upcomingClosures } from '../services/closures';

// ============================================
// CLINIC CLOSURE ROUTES  (mounted at /api/v1/closures)
// ============================================
// Days the clinic is closed beyond statutory holidays; no callback windows fall on them.
//   GET    /      upcoming closures, with how many patients were already promised a call in each (any staff)
//   POST   /      { "startDate": "2026-12-21", "endDate": "2027-01-04" }  add one (admins)
//   DELETE /:id   remove one (admins)
// Adding a closure re-plans messages that haven't gone out yet. Patients who already got their message keep
// the time they were told; the response says how many, so staff can call them.

const router = Router();

const MAX_DAYS = 92; // about three months
const MAX_UPCOMING = 50;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const isoDate = Joi.string().pattern(DATE).custom((value: string, helpers) => {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? value : helpers.error('any.invalid');
}).messages({ 'string.pattern.base': '{#label} must be a date like 2026-12-24', 'any.invalid': '{#label} is not a real date' });

const createSchema = Joi.object({
  startDate: isoDate.required(),
  endDate: isoDate.required(),
}).prefs({ abortEarly: false });

const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

// Messages already sent whose callback falls in the range: those patients are waiting for a call on a closed day
const promisedCallbacks = async (clinic: ClinicRow, startDate: string, endDate: string, trx?: Knex.Transaction) => {
  const [{ count }] = await (trx ?? db)('notifications as n')
    .join('tests_ordered as t', 't.id', 'n.test_id')
    .where('n.clinic_id', clinic.id)
    .whereIn('n.status', ['sent', 'delivered'])
    .whereNot('t.status', 'cancelled')
    .whereRaw('(n.callback_window_start AT TIME ZONE ?)::date BETWEEN ?::date AND ?::date', [clinic.timezone, startDate, endDate])
    .count<{ count: string }[]>('* as count');
  return Number(count);
};

const loadClinic = (req: Request, trx?: Knex.Transaction) =>
  (trx ?? db)<ClinicRow>('clinics').where({ id: req.auth!.clinicId }).first() as Promise<ClinicRow>;

// ============================================
// GET /
// ============================================

router.get(
  '/',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const clinic = await loadClinic(req);
    const closures = await upcomingClosures(clinic.id);
    const today = todayIn(clinic.timezone);
    const current = closures.filter((c) => c.endDate >= today);
    res.json({
      closures: await Promise.all(current.map(async (c) => ({
        ...c,
        promisedCallbacks: await promisedCallbacks(clinic, c.startDate, c.endDate),
      }))),
    });
  })
);

// ============================================
// POST /
// ============================================

router.post(
  '/',
  authenticate(['jwt']),
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { error, value } = createSchema.validate(req.body);
    const details = (error?.details ?? []).map((d) => ({ field: d.path.join('.'), message: d.message }));
    if (details.length === 0) {
      if (value.endDate < value.startDate) details.push({ field: 'endDate', message: 'The last day must be on or after the first day' });
      else if (daysBetween(value.startDate, value.endDate) + 1 > MAX_DAYS) {
        details.push({ field: 'endDate', message: `A closure can be at most ${MAX_DAYS} days; add another for longer` });
      }
    }
    if (details.length > 0) throw ValidationError('Validation failed', details);
    const { startDate, endDate } = value as { startDate: string; endDate: string };

    const result = await db.transaction(async (trx) => {
      const clinic = await trx<ClinicRow>('clinics').where({ id: req.auth!.clinicId }).forUpdate().first() as ClinicRow;
      if (endDate < todayIn(clinic.timezone)) throw BadRequestError('This closure is already over');
      if ((await upcomingClosures(clinic.id, trx)).length >= MAX_UPCOMING) {
        throw BadRequestError(`At most ${MAX_UPCOMING} upcoming closures; remove an old one first`);
      }

      const [closure] = await trx('clinic_closures').insert({ clinic_id: clinic.id, start_date: startDate, end_date: endDate }).returning('id');
      const isClosed = closedChecker(await upcomingClosures(clinic.id, trx));

      // Messages not sent yet (waiting for quiet hours to end, or a retry) get a new window outside the closure
      const unsent: { id: string; expected_ready_at: Date; callback_window_start: Date }[] = await trx('notifications as n')
        .join('tests_ordered as t', 't.id', 'n.test_id')
        .where({ 'n.clinic_id': clinic.id, 'n.status': 'pending' })
        .whereRaw('(n.callback_window_start AT TIME ZONE ?)::date BETWEEN ?::date AND ?::date', [clinic.timezone, startDate, endDate])
        .forUpdate('n')
        .select('n.id', 't.expected_ready_at', 'n.callback_window_start');
      for (const n of unsent) {
        const window = calculateCallbackWindow(n.expected_ready_at, clinic.timezone, {
          province: clinic.province, businessHours: callbackHoursOf(clinic), isClosed,
        });
        await trx('notifications').where({ id: n.id }).update({ callback_window_start: window.start, callback_window_end: window.end });
        await auditRequest(req, { action: 'update', resource: 'notification', resourceId: n.id,
          oldValue: { callback_window_start: n.callback_window_start },
          newValue: { callback_window_start: window.start, callback_window_end: window.end, reason: 'clinic_closure' } }, trx);
      }

      const alreadyPromised = await promisedCallbacks(clinic, startDate, endDate, trx);
      await auditRequest(req, { action: 'create', resource: 'clinic', resourceId: clinic.id,
        newValue: { closure_id: closure.id, closed_from: startDate, closed_until: endDate, rescheduled: unsent.length } }, trx);
      return { closure: { id: closure.id as string, startDate, endDate }, rescheduled: unsent.length, alreadyPromised };
    });

    res.status(201).json(result);
  })
);

// ============================================
// DELETE /:id
// ============================================

router.delete(
  '/:id',
  authenticate(['jwt']),
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { error } = Joi.string().uuid().validate(req.params.id);
    if (error) throw NotFoundError('Closure not found');

    await db.transaction(async (trx) => {
      const removed = await trx('clinic_closures').where({ id: req.params.id, clinic_id: req.auth!.clinicId }).delete()
        .returning([db.raw("to_char(start_date, 'YYYY-MM-DD') AS start"), db.raw("to_char(end_date, 'YYYY-MM-DD') AS end")]);
      if (removed.length === 0) throw NotFoundError('Closure not found');
      await auditRequest(req, { action: 'delete', resource: 'clinic', resourceId: req.auth!.clinicId,
        oldValue: { closure_id: req.params.id, closed_from: removed[0].start, closed_until: removed[0].end } }, trx);
    });
    res.status(204).end();
  })
);

export default router;
