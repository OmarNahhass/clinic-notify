import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { db } from '../services/database';
import { recordAudit } from '../services/audit';
import { asyncHandler, NotFoundError, TooManyRequestsError, BadRequestError } from '../middleware/errorHandler';
import { daysWaiting, overTarget, Priority, TARGET_DAYS } from '../services/waitlist/estimate';
import { hashStatusToken, queueState, refreshService } from '../services/waitlist/queue';
import { cancelPending } from '../services/waitlist/messages';

// ============================================
// PATIENT STATUS PAGE  (mounted at /api/v1/status; no login)
// ============================================
//   GET  /:token          where the patient stands: position in their priority, estimate, timeline
//   POST /:token/confirm  "I still need this appointment"
//   POST /:token/leave    "I no longer need it": takes them off the list
//
// The token in the private link is the only credential, so this returns nothing that identifies the patient
// (no name, phone or email) and nothing about anyone else: only counts. Wrong tokens all get the same 404.

const router = Router();

const limiter = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, _res, next: NextFunction) => next(TooManyRequestsError('Too many requests. Try again in a minute.')),
});
router.use(limiter);

const ACTOR = { actorType: 'system' as const, actorId: 'patient-status-link' };
const TOKEN = /^[A-Za-z0-9_-]{32}$/;

const findEntry = async (token: string, lock?: import('knex').Knex.Transaction) => {
  if (!TOKEN.test(token)) throw NotFoundError('This link is not valid');
  const query = (lock ?? db)('waitlist_entries').where({ status_token_hash: hashStatusToken(token) });
  const entry = await (lock ? query.forUpdate() : query).first();
  if (!entry) throw NotFoundError('This link is not valid');
  return entry;
};

router.get('/:token', asyncHandler(async (req: Request, res: Response) => {
  const entry = await findEntry(req.params.token);
  const now = new Date();
  const [service, clinic, patient, events] = await Promise.all([
    db('waitlist_services').where({ id: entry.service_id }).first('name'),
    db('clinics').where({ id: entry.clinic_id }).first('name', 'phone', 'language', 'timezone'),
    db('patients').where({ id: entry.patient_id }).first('language'),
    db('waitlist_events').where({ entry_id: entry.id }).whereNot('type', 'link_sent').orderBy('occurred_at').orderBy('id').select('type', 'data', 'occurred_at'),
  ]);
  const state = entry.status === 'waiting' ? (await queueState(db, entry.service_id, now)).states.get(entry.id) : undefined;
  await recordAudit({ ...ACTOR, clinicId: entry.clinic_id, action: 'read', resource: 'waitlist_entry', resourceId: entry.id, ipAddress: req.ip });

  res.json({
    clinic: { name: clinic.name, phone: clinic.phone, timezone: clinic.timezone },
    service: service.name,
    language: patient?.language ?? clinic.language,
    priority: entry.priority as Priority,
    targetDays: TARGET_DAYS[entry.priority as Priority],
    status: entry.status,
    referredAt: entry.referred_at,
    daysWaiting: daysWaiting(new Date(entry.referred_at), now),
    overTarget: entry.status === 'waiting' && overTarget(entry.priority, new Date(entry.referred_at), now),
    bookedFor: entry.booked_for,
    lastConfirmedAt: entry.last_confirmed_at,
    position: state ? { inPriority: state.positionInPriority, priorityGroupSize: state.priorityGroupSize, moreUrgentAhead: state.moreUrgentAhead } : null,
    estimate: state?.estimate ?? null,
    timeline: events.map((e) => ({ type: e.type, data: e.data, at: e.occurred_at })),
  });
}));

router.post('/:token/confirm', asyncHandler(async (req: Request, res: Response) => {
  await db.transaction(async (trx) => {
    const entry = await findEntry(req.params.token, trx);
    if (entry.status !== 'waiting') throw BadRequestError('You are not on the waiting list anymore');
    await trx('waitlist_entries').where({ id: entry.id }).update({ last_confirmed_at: new Date() });
    await trx('waitlist_events').insert({ entry_id: entry.id, clinic_id: entry.clinic_id, type: 'confirmed', data: {} });
    await cancelPending(trx, entry.id, ['still_needed'], 'Patient already confirmed');
    await recordAudit({ ...ACTOR, clinicId: entry.clinic_id, action: 'update', resource: 'waitlist_entry', resourceId: entry.id,
      newValue: { confirmed_still_needed: true }, ipAddress: req.ip }, trx);
  });
  res.status(204).end();
}));

router.post('/:token/leave', asyncHandler(async (req: Request, res: Response) => {
  await db.transaction(async (trx) => {
    const entry = await findEntry(req.params.token, trx);
    if (!['waiting', 'booked'].includes(entry.status)) throw BadRequestError('You are not on the waiting list anymore');
    await trx('waitlist_entries').where({ id: entry.id }).update({ status: 'removed', removed_at: new Date(), removed_reason: 'patient_left' });
    await trx('waitlist_events').insert({ entry_id: entry.id, clinic_id: entry.clinic_id, type: 'removed', data: { reason: 'patient_left' } });
    await recordAudit({ ...ACTOR, clinicId: entry.clinic_id, action: 'update', resource: 'waitlist_entry', resourceId: entry.id,
      oldValue: { status: entry.status }, newValue: { status: 'removed', removed_reason: 'patient_left' }, ipAddress: req.ip }, trx);
    // Everyone behind them moves up
    await refreshService(trx, entry.clinic_id, entry.service_id);
  });
  res.status(204).end();
}));

export default router;
