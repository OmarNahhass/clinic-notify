import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { Knex } from 'knex';
import { db } from '../services/database';
import { env } from '../config/env';
import { auditRequest } from '../services/audit';
import { authenticate, requireAdmin } from '../middleware/auth';
import { asyncHandler, BadRequestError, ConflictError, NotFoundError, ValidationError } from '../middleware/errorHandler';
import { decryptOptional, encrypt, hashIdentifier } from '../services/crypto';
import { maskEmail, maskPhone, toPatientInsert } from '../models/Patient';
import { optionalPhoneRule } from '../services/phone';
import { daysWaiting, overTarget, PRIORITIES, Priority, TARGET_DAYS } from '../services/waitlist/estimate';
import { hashStatusToken, newStatusToken, queueState, refreshService } from '../services/waitlist/queue';
import { queueWaitlistMessage } from '../services/waitlist/messages';

// ============================================
// WAITING LIST: STAFF ROUTES  (mounted at /api/v1/waitlist; docs/WAITLIST.md)
// ============================================
//   GET    /services             services with how many wait at each priority
//   POST   /services             add a service (admins)
//   PATCH  /services/:id         rename, set weekly capacity, retire (admins)
//   GET    /                     the list, in queue order, with positions and estimates
//   POST   /                     add a referral; returns the patient's private status link
//   GET    /:id                  one entry, with its timeline
//   POST   /:id/priority         change priority (with a reason code)
//   POST   /:id/book             book (or rebook) the appointment
//   POST   /:id/seen             the patient was seen
//   POST   /:id/remove           take off the list (with a reason code)
//   POST   /:id/link             a new private link (the old one stops working)
// Adding, booking and new links also text/email the patient (services/waitlist/messages.ts).
// Every change recomputes the service's queue, so other patients' positions and estimates stay current.

const router = Router();
router.use(authenticate(['jwt']));

const uuid = Joi.string().uuid();
const priority = Joi.string().valid(...PRIORITIES);
const PRIORITY_REASONS = ['clinical_update', 'referral_corrected', 'other'] as const;
const REMOVE_REASONS = ['no_longer_needed', 'unreachable', 'duplicate', 'seen_elsewhere', 'other'] as const;

const validate = <T>(schema: Joi.Schema, body: unknown): T => {
  const { error, value } = schema.validate(body, { abortEarly: false });
  if (error) throw ValidationError('Validation failed', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));
  return value as T;
};
const statusUrl = (token: string) => `${env.APP_URL}/status/${token}`;

// ============================================
// SERVICES
// ============================================

const serviceSchema = Joi.object({
  name: Joi.string().trim().min(1).max(120),
  weeklyCapacity: Joi.number().integer().min(1).max(1000).allow(null),
  active: Joi.boolean(),
});

router.get('/services', asyncHandler(async (req: Request, res: Response) => {
  const services = await db('waitlist_services').where({ clinic_id: req.auth!.clinicId }).orderBy('name');
  const counts: { service_id: string; priority: Priority; count: string }[] = await db('waitlist_entries')
    .where({ clinic_id: req.auth!.clinicId, status: 'waiting' }).select('service_id', 'priority').count('* as count').groupBy('service_id', 'priority');
  res.json({
    services: services.map((s) => ({
      id: s.id, name: s.name, weeklyCapacity: s.weekly_capacity, active: s.active,
      waiting: Object.fromEntries(PRIORITIES.map((p) => [p, Number(counts.find((c) => c.service_id === s.id && c.priority === p)?.count ?? 0)])),
    })),
  });
}));

router.post('/services', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  const value = validate<{ name: string; weeklyCapacity?: number | null }>(serviceSchema.fork(['name'], (s) => s.required()), req.body);
  const exists = await db('waitlist_services').where({ clinic_id: req.auth!.clinicId }).whereRaw('lower(name) = lower(?)', [value.name]).first('id');
  if (exists) throw ConflictError('A service with this name already exists');
  const [service] = await db('waitlist_services')
    .insert({ clinic_id: req.auth!.clinicId, name: value.name, weekly_capacity: value.weeklyCapacity ?? null }).returning('*');
  await auditRequest(req, { action: 'create', resource: 'waitlist_service', resourceId: service.id,
    newValue: { service_name: service.name, weekly_capacity: service.weekly_capacity } });
  res.status(201).json({ service: { id: service.id, name: service.name, weeklyCapacity: service.weekly_capacity, active: service.active } });
}));

router.patch('/services/:id', requireAdmin, asyncHandler(async (req: Request, res: Response) => {
  if (uuid.validate(req.params.id).error) throw NotFoundError('Service not found');
  const value = validate<{ name?: string; weeklyCapacity?: number | null; active?: boolean }>(serviceSchema.min(1), req.body);
  const updated = await db.transaction(async (trx) => {
    const before = await trx('waitlist_services').where({ id: req.params.id, clinic_id: req.auth!.clinicId }).forUpdate().first();
    if (!before) throw NotFoundError('Service not found');
    const [saved] = await trx('waitlist_services').where({ id: before.id }).update({
      ...(value.name !== undefined && { name: value.name }),
      ...(value.weeklyCapacity !== undefined && { weekly_capacity: value.weeklyCapacity }),
      ...(value.active !== undefined && { active: value.active }),
    }).returning('*');
    await auditRequest(req, { action: 'update', resource: 'waitlist_service', resourceId: saved.id,
      oldValue: { service_name: before.name, weekly_capacity: before.weekly_capacity, active: before.active },
      newValue: { service_name: saved.name, weekly_capacity: saved.weekly_capacity, active: saved.active } }, trx);
    // A new capacity changes the estimates of everyone waiting
    await refreshService(trx, req.auth!.clinicId, saved.id);
    return saved;
  });
  res.json({ service: { id: updated.id, name: updated.name, weeklyCapacity: updated.weekly_capacity, active: updated.active } });
}));

// ============================================
// THE LIST
// ============================================

const listSchema = Joi.object({
  serviceId: uuid.required(),
  priority,
  status: Joi.string().valid('waiting', 'booked', 'seen', 'removed').default('waiting'),
  page: Joi.number().integer().min(1).default(1),
  pageSize: Joi.number().integer().min(1).max(100).default(50),
});

const toEntry = (row: any, state: any, now: Date) => ({
  id: row.id,
  serviceId: row.service_id,
  priority: row.priority as Priority,
  status: row.status,
  referredAt: row.referred_at,
  referringProvider: row.referring_provider,
  daysWaiting: daysWaiting(new Date(row.referred_at), now),
  targetDays: TARGET_DAYS[row.priority as Priority],
  overTarget: row.status === 'waiting' && overTarget(row.priority, new Date(row.referred_at), now),
  bookedFor: row.booked_for,
  seenAt: row.seen_at,
  removedAt: row.removed_at,
  removedReason: row.removed_reason,
  lastConfirmedAt: row.last_confirmed_at,
  position: state ? { inPriority: state.positionInPriority, priorityGroupSize: state.priorityGroupSize, moreUrgentAhead: state.moreUrgentAhead, totalAhead: state.totalAhead } : null,
  estimate: state?.estimate ?? null,
  patient: {
    id: row.patient_id,
    phoneMasked: maskPhone(decryptOptional(row.phone_encrypted)),
    emailMasked: maskEmail(decryptOptional(row.email_encrypted)),
  },
});

const ENTRY_COLUMNS = ['e.*', 'p.phone_encrypted', 'p.email_encrypted'];

router.get('/', asyncHandler(async (req: Request, res: Response) => {
  const q = validate<{ serviceId: string; priority?: Priority; status: string; page: number; pageSize: number }>(listSchema, req.query);
  const service = await db('waitlist_services').where({ id: q.serviceId, clinic_id: req.auth!.clinicId }).first('id');
  if (!service) throw NotFoundError('Service not found');
  const now = new Date();

  const base = db('waitlist_entries as e').join('patients as p', 'p.id', 'e.patient_id')
    .where({ 'e.clinic_id': req.auth!.clinicId, 'e.service_id': q.serviceId, 'e.status': q.status });
  if (q.priority) base.where('e.priority', q.priority);
  const [{ total }] = await base.clone().count<{ total: string }[]>('* as total');
  const ordered = base.clone().select(ENTRY_COLUMNS);
  // Waiting: queue order (priority, then referral date). Others: most recent first.
  if (q.status === 'waiting') ordered.orderByRaw("e.priority ASC, e.referred_at ASC, e.id ASC");
  else ordered.orderBy(q.status === 'booked' ? 'e.booked_for' : 'e.updated_at', q.status === 'booked' ? 'asc' : 'desc');
  const rows = await ordered.limit(q.pageSize).offset((q.page - 1) * q.pageSize);

  const { states, stats } = q.status === 'waiting' ? await queueState(db, q.serviceId, now) : { states: new Map(), stats: null };
  await auditRequest(req, { action: 'read', resource: 'waitlist_entry', newValue: { service_id: q.serviceId, status: q.status, returned: rows.length } });
  res.json({
    items: rows.map((r) => toEntry(r, states.get(r.id), now)),
    page: q.page, pageSize: q.pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / q.pageSize),
    pace: stats?.pace ?? null,
  });
}));

// ============================================
// ADD A REFERRAL
// ============================================

const addSchema = Joi.object({
  serviceId: uuid.required(),
  priority: priority.required(),
  // When the referral was made: the wait counts from then. Not in the future; at most two years back.
  referredAt: Joi.date().iso().max('now').min(Joi.ref('$earliest')).required(),
  referringProvider: Joi.string().trim().max(200).allow(''),
  patientName: Joi.string().trim().max(200).allow(''),
  chartNumber: Joi.string().trim().max(100).allow(''),
  phone: optionalPhoneRule(Joi),
  email: Joi.string().trim().lowercase().email().max(255).allow('', null),
  language: Joi.string().valid('en', 'fr').allow(''),
  patientConsented: Joi.boolean().valid(true).required()
    .messages({ 'any.only': 'Confirm the patient agreed to get messages', 'any.required': 'Confirm the patient agreed to get messages' }),
});

router.post('/', asyncHandler(async (req: Request, res: Response) => {
  const { error, value } = addSchema.validate(req.body, { abortEarly: false, context: { earliest: new Date(Date.now() - 730 * 86_400_000) } });
  const details = (error?.details ?? []).map((d) => ({ field: d.path.join('.'), message: d.message }));
  if (!value.phone && !value.email && !details.some((d) => d.field === 'phone' || d.field === 'email')) {
    details.push({ field: 'phone', message: 'Enter a phone number or an email so we can reach the patient' });
  }
  if (details.length > 0) throw ValidationError('Validation failed', details);
  const clinicId = req.auth!.clinicId;

  const result = await db.transaction(async (trx) => {
    const service = await trx('waitlist_services').where({ id: value.serviceId, clinic_id: clinicId }).first();
    if (!service) throw NotFoundError('Service not found');
    if (!service.active) throw BadRequestError('This service is no longer taking referrals');

    // The same chart number is the same patient; their contact details are refreshed. Without one, a new patient.
    const ehrPatientId = value.chartNumber || `waitlist-${crypto.randomUUID()}`;
    let patient = await trx('patients').where({ clinic_id: clinicId, ehr_patient_id_hash: hashIdentifier(ehrPatientId) }).whereNull('deleted_at').first();
    if (patient) {
      const changes: Record<string, unknown> = {};
      if (value.patientName) changes.name_encrypted = encrypt(value.patientName);
      if (value.phone) changes.phone_encrypted = encrypt(value.phone);
      if (value.email) changes.email_encrypted = encrypt(value.email);
      if (value.language) changes.language = value.language;
      if (Object.keys(changes).length > 0) [patient] = await trx('patients').where({ id: patient.id }).update(changes).returning('*');
    } else {
      [patient] = await trx('patients').insert(toPatientInsert({
        clinicId, ehrPatientId, name: value.patientName || null, phone: value.phone || null, email: value.email || null,
        preferredChannel: value.phone && value.email ? 'both' : value.email ? 'email' : 'sms', language: value.language || undefined,
      })).returning('*');
    }
    const duplicate = await trx('waitlist_entries').where({ patient_id: patient.id, service_id: service.id }).whereIn('status', ['waiting', 'booked']).first('id');
    if (duplicate) throw ConflictError('This patient is already on the list for this service');

    const token = newStatusToken();
    const [entry] = await trx('waitlist_entries').insert({
      clinic_id: clinicId, service_id: service.id, patient_id: patient.id, priority: value.priority, referred_at: value.referredAt,
      referring_provider: value.referringProvider || null, status_token_hash: hashStatusToken(token), status_token_encrypted: encrypt(token), last_confirmed_at: new Date(),
    }).returning('*');
    await trx('waitlist_events').insert({ entry_id: entry.id, clinic_id: clinicId, type: 'joined', occurred_at: entry.created_at,
      data: { priority: entry.priority, referredAt: entry.referred_at } });
    await auditRequest(req, { action: 'create', resource: 'waitlist_entry', resourceId: entry.id, newValue: {
      service_id: service.id, priority: entry.priority, referred_at: entry.referred_at, contact_consent: 'confirmed_by_staff',
      name: value.patientName || null, phone: value.phone || null, email: value.email || null } }, trx);
    await queueWaitlistMessage(trx, entry, 'joined');
    await refreshService(trx, clinicId, service.id);
    return { entry, token };
  });

  const { states } = await queueState(db, result.entry.service_id, new Date());
  const row = await db('waitlist_entries as e').join('patients as p', 'p.id', 'e.patient_id').where('e.id', result.entry.id).first(ENTRY_COLUMNS);
  res.status(201).json({ entry: toEntry(row, states.get(row.id), new Date()), statusUrl: statusUrl(result.token) });
}));

// ============================================
// ONE ENTRY
// ============================================

const loadEntry = async (q: Knex | Knex.Transaction, req: Request, lock = false) => {
  if (uuid.validate(req.params.id).error) throw NotFoundError('Entry not found');
  const query = q('waitlist_entries').where({ id: req.params.id, clinic_id: req.auth!.clinicId });
  const entry = await (lock ? query.forUpdate() : query).first();
  if (!entry) throw NotFoundError('Entry not found');
  return entry;
};

const timeline = async (entryId: string) =>
  (await db('waitlist_events').where({ entry_id: entryId }).orderBy('occurred_at').orderBy('id').select('type', 'data', 'occurred_at'))
    .map((e) => ({ type: e.type, data: e.data, at: e.occurred_at }));

// What was sent to the patient and when; never the text itself (it holds their private link)
const messages = async (entryId: string) =>
  (await db('waitlist_messages').where({ entry_id: entryId }).orderBy('created_at', 'desc').limit(50)
    .select('id', 'kind', 'status', 'channels', 'scheduled_for', 'sent_at', 'last_error', 'created_at'))
    .map((m) => ({ id: m.id, kind: m.kind, status: m.status, channels: m.channels, scheduledFor: m.scheduled_for, sentAt: m.sent_at,
      lastError: m.last_error, createdAt: m.created_at }));

const respondWithEntry = async (req: Request, res: Response, entryId: string, extra: Record<string, unknown> = {}) => {
  const row = await db('waitlist_entries as e').join('patients as p', 'p.id', 'e.patient_id').where('e.id', entryId).first(ENTRY_COLUMNS);
  const { states } = await queueState(db, row.service_id, new Date());
  res.json({ entry: toEntry(row, states.get(row.id), new Date()), timeline: await timeline(row.id), messages: await messages(row.id), ...extra });
};

router.get('/:id', asyncHandler(async (req: Request, res: Response) => {
  const entry = await loadEntry(db, req);
  await auditRequest(req, { action: 'read', resource: 'waitlist_entry', resourceId: entry.id });
  await respondWithEntry(req, res, entry.id);
}));

// One change to an entry: done in a transaction with its timeline event, its audit record and a refreshed queue
const change = (handler: (trx: Knex.Transaction, entry: any, req: Request) => Promise<Record<string, unknown> | void>) =>
  asyncHandler(async (req: Request, res: Response) => {
    let entryId = '';
    let extra: Record<string, unknown> = {};
    await db.transaction(async (trx) => {
      const entry = await loadEntry(trx, req, true);
      entryId = entry.id;
      extra = (await handler(trx, entry, req)) ?? {};
      await refreshService(trx, entry.clinic_id, entry.service_id);
    });
    await respondWithEntry(req, res, entryId, extra);
  });

const event = (trx: Knex.Transaction, entry: any, type: string, data: Record<string, unknown>) =>
  trx('waitlist_events').insert({ entry_id: entry.id, clinic_id: entry.clinic_id, type, data });

const openOnly = (entry: any) => {
  if (!['waiting', 'booked'].includes(entry.status)) throw BadRequestError(`This patient is no longer on the list (${entry.status})`);
};

router.post('/:id/priority', change(async (trx, entry, req) => {
  const value = validate<{ priority: Priority; reason: string }>(
    Joi.object({ priority: priority.required(), reason: Joi.string().valid(...PRIORITY_REASONS).required() }), req.body);
  openOnly(entry);
  if (value.priority === entry.priority) throw BadRequestError(`The priority is already ${entry.priority}`);
  await trx('waitlist_entries').where({ id: entry.id }).update({ priority: value.priority });
  await event(trx, entry, 'priority_changed', { from: entry.priority, to: value.priority, reason: value.reason });
  await auditRequest(req, { action: 'update', resource: 'waitlist_entry', resourceId: entry.id,
    oldValue: { priority: entry.priority }, newValue: { priority: value.priority, reason: value.reason } }, trx);
}));

router.post('/:id/book', change(async (trx, entry, req) => {
  const value = validate<{ bookedFor: Date }>(Joi.object({ bookedFor: Joi.date().iso().greater('now').required()
    .messages({ 'date.greater': 'Pick a time in the future' }) }), req.body);
  openOnly(entry);
  await trx('waitlist_entries').where({ id: entry.id }).update({ status: 'booked', booked_for: value.bookedFor });
  const kind = entry.status === 'booked' ? 'rebooked' : 'booked';
  await event(trx, entry, kind, { bookedFor: value.bookedFor });
  await queueWaitlistMessage(trx, entry, kind);
  await auditRequest(req, { action: 'update', resource: 'waitlist_entry', resourceId: entry.id,
    oldValue: { status: entry.status, booked_for: entry.booked_for }, newValue: { status: 'booked', booked_for: value.bookedFor } }, trx);
}));

router.post('/:id/seen', change(async (trx, entry, req) => {
  openOnly(entry);
  const seenAt = new Date();
  await trx('waitlist_entries').where({ id: entry.id }).update({ status: 'seen', seen_at: seenAt });
  await event(trx, entry, 'seen', {});
  await auditRequest(req, { action: 'update', resource: 'waitlist_entry', resourceId: entry.id,
    oldValue: { status: entry.status }, newValue: { status: 'seen', seen_at: seenAt } }, trx);
}));

router.post('/:id/remove', change(async (trx, entry, req) => {
  const value = validate<{ reason: string }>(Joi.object({ reason: Joi.string().valid(...REMOVE_REASONS).required() }), req.body);
  openOnly(entry);
  await trx('waitlist_entries').where({ id: entry.id }).update({ status: 'removed', removed_at: new Date(), removed_reason: value.reason });
  await event(trx, entry, 'removed', { reason: value.reason });
  await auditRequest(req, { action: 'update', resource: 'waitlist_entry', resourceId: entry.id,
    oldValue: { status: entry.status }, newValue: { status: 'removed', removed_reason: value.reason } }, trx);
}));

router.post('/:id/link', change(async (trx, entry, req) => {
  openOnly(entry);
  const token = newStatusToken();
  await trx('waitlist_entries').where({ id: entry.id }).update({ status_token_hash: hashStatusToken(token), status_token_encrypted: encrypt(token) });
  await event(trx, entry, 'link_sent', {});
  await queueWaitlistMessage(trx, entry, 'new_link');
  await auditRequest(req, { action: 'update', resource: 'waitlist_entry', resourceId: entry.id, newValue: { status_link: 'replaced' } }, trx);
  return { statusUrl: statusUrl(token) };
}));

export default router;
