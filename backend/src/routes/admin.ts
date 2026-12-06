import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { auditRequest } from '../services/audit';
import { wipePatient } from '../services/retention';
import { buildClinicExport } from '../services/dataExport';
import { optionalPhoneRule } from '../services/phone';
import { PROVINCES } from '../services/notification/holidays';
import { refreshService } from '../services/waitlist/queue';
import { callbackHoursOf, ClinicRow, toClinic } from '../models/Clinic';
import { authenticate, requireAdmin } from '../middleware/auth';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errorHandler';

// ============================================
// ADMIN ROUTES  (mounted at /api/v1/admin)
// ============================================
//   GET    /audit-logs        this clinic's HIPAA audit trail (filters + pagination)
//   DELETE /patients/:id      delete a patient's contact info and stop all messages to them
//   GET    /export            everything the clinic has here, as CSV files in a ZIP (no patient contact info)
//   PATCH  /clinic            the clinic's name, phone, reply-to email, message language, province (holidays) and callback hours
//
// Dashboard admins only (JWT + admin role): never something an EHR integration or regular staff do.

const router = Router();

const validationError = (error: Joi.ValidationError) =>
  ValidationError('Invalid query parameters', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));

// ============================================
// GET /audit-logs
// ============================================

const auditQuerySchema = Joi.object({
  action: Joi.string().valid('read', 'create', 'update', 'delete', 'login', 'export'),
  resource: Joi.string().valid('clinic', 'user', 'patient', 'test_order', 'notification', 'call_log', 'audit_log', 'sms_opt_out', 'waitlist_service', 'waitlist_entry'),
  resourceId: Joi.string().max(255),
  userId: Joi.string().uuid(), // everything one staff member did
  from: Joi.date().iso(),
  to: Joi.date().iso().greater(Joi.ref('from')),
  page: Joi.number().integer().min(1).default(1),
  pageSize: Joi.number().integer().min(1).max(200).default(50),
}).prefs({ abortEarly: false });

// old_value/new_value were redacted when written (services/audit.ts), so they are safe to return as-is
const toAuditLog = (row: any) => ({
  id: String(row.id), // bigint; a string so JavaScript clients don't lose precision
  occurredAt: row.occurred_at,
  actorType: row.actor_type,
  actorName: row.actor_name ?? null, // the staff member's name, for actorType 'user'
  actorId: row.actor_id,
  action: row.action,
  resource: row.resource,
  resourceId: row.resource_id,
  oldValue: row.old_value,
  newValue: row.new_value,
  ipAddress: row.ip_address,
});

router.get(
  '/audit-logs',
  authenticate(['jwt']),
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { error, value } = auditQuerySchema.validate(req.query);
    if (error) throw validationError(error);
    const { action, resource, resourceId, userId, from, to, page, pageSize } = value;

    const query = db('audit_trail as a').where('a.clinic_id', req.auth!.clinicId); // a clinic only ever sees its own trail
    if (action) query.where('a.action', action);
    if (resource) query.where('a.resource', resource);
    if (resourceId) query.where('a.resource_id', resourceId);
    if (userId) query.where({ 'a.actor_type': 'user', 'a.actor_id': userId });
    if (from) query.where('a.occurred_at', '>=', from);
    if (to) query.where('a.occurred_at', '<', to);

    const [{ total }] = await query.clone().count<{ total: string }[]>('* as total');
    const rows = await query
      // Name the person, even if they have since been deactivated. Compared as text: actor_id also holds
      // job names like "notification-scheduler", which can't be cast to a uuid.
      .joinRaw("LEFT JOIN users u ON a.actor_type = 'user' AND u.id::text = a.actor_id")
      .select('a.id', 'a.occurred_at', 'a.actor_type', 'a.actor_id', 'u.name as actor_name', 'a.action', 'a.resource', 'a.resource_id',
        'a.old_value', 'a.new_value', 'a.ip_address')
      .orderBy('a.occurred_at', 'desc')
      .orderBy('a.id', 'desc') // stable order across pages
      .limit(pageSize)
      .offset((page - 1) * pageSize);

    // Who looked at the audit trail is itself auditable
    await auditRequest(req, {
      action: 'read',
      resource: 'audit_log',
      newValue: { filters: { action, resource, resourceId, userId, from, to, page, pageSize }, returned: rows.length },
    });

    res.json({
      items: rows.map(toAuditLog),
      page,
      pageSize,
      total: Number(total),
      totalPages: Math.ceil(Number(total) / pageSize),
    });
  })
);

// ============================================
// DELETE /patients/:id
// ============================================
// Wipes the encrypted name/phone/email and the hashed EHR id, and marks the patient deleted, in one
// transaction with its audit record. Pending notifications are cancelled so nothing more is sent.
//
// Not an opt-out: with the hash gone, a future order for the same person no longer matches this row,
// so ingest (services/ehr/ingest.ts) enrolls them as a new patient and they are notified again.
// The row stays (tests, notification history and call logs point at it); without contact info or the
// EHR id it no longer identifies anyone.

router.delete(
  '/patients/:id',
  authenticate(['jwt']),
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { error } = Joi.string().uuid().validate(req.params.id);
    if (error) throw NotFoundError('Patient not found');

    await db.transaction(async (trx) => {
      const patient = await trx('patients')
        .where({ id: req.params.id, clinic_id: req.auth!.clinicId })
        .forUpdate()
        .first('id', 'deleted_at', 'name_encrypted', 'phone_encrypted', 'email_encrypted');
      // Same 404 whether it doesn't exist or belongs to another clinic, so IDs can't be probed
      if (!patient) throw NotFoundError('Patient not found');
      if (patient.deleted_at) return; // already deleted: nothing to do, still 204

      // Same fields the 90-day purge wipes (services/retention.ts)
      const wiped = await wipePatient(trx, patient.id);

      const cancelled = await trx('notifications')
        .whereIn('test_id', trx('tests_ordered').select('id').where({ patient_id: patient.id }))
        .where({ status: 'pending' })
        .update({ status: 'cancelled', last_error: 'Patient record deleted' });

      // Off every waiting list too, so an anonymous entry doesn't hold a place; everyone behind moves up
      const leftLists: { id: string; service_id: string }[] = await trx('waitlist_entries')
        .where({ patient_id: patient.id }).whereIn('status', ['waiting', 'booked'])
        .update({ status: 'removed', removed_at: new Date(), removed_reason: 'other' })
        .returning(['id', 'service_id']);
      for (const entry of leftLists) {
        await trx('waitlist_events').insert({ entry_id: entry.id, clinic_id: req.auth!.clinicId, type: 'removed', data: { reason: 'patient_data_deleted' } });
      }
      for (const serviceId of new Set(leftLists.map((e) => e.service_id))) await refreshService(trx, req.auth!.clinicId, serviceId);

      // redact() records these fields only as "[encrypted]" (or null if they were already empty)
      await auditRequest(req, {
        action: 'delete',
        resource: 'patient',
        resourceId: patient.id,
        oldValue: {
          name_encrypted: patient.name_encrypted,
          phone_encrypted: patient.phone_encrypted,
          email_encrypted: patient.email_encrypted,
          ehr_patient_id_hash: '[hash]', // redacted either way; not selected, so no need to read it
          deleted_at: null,
        },
        newValue: { ...wiped, cancelledNotifications: cancelled, removedFromWaitlists: leftLists.length },
      }, trx);
    });

    res.sendStatus(204);
  })
);

// ============================================
// GET /export
// ============================================
// See services/dataExport.ts for what is (and deliberately isn't) included.

router.get(
  '/export',
  authenticate(['jwt']),
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const exportedAt = new Date();
    const { zip, counts } = await buildClinicExport(req.auth!.clinicId, exportedAt);

    await auditRequest(req, { action: 'export', resource: 'clinic', resourceId: req.auth!.clinicId, newValue: { files: counts } });

    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="clinic-notify-export-${exportedAt.toISOString().slice(0, 10)}.zip"`,
      'Cache-Control': 'no-store', // clinic data: never kept by browsers or proxies
    });
    res.send(zip);
  })
);

// ============================================
// PATCH /clinic
// ============================================

const clinicSchema = Joi.object({
  name: Joi.string().trim().min(1).max(255),
  phone: optionalPhoneRule(Joi),
  replyToEmail: Joi.string().trim().lowercase().email().max(255).allow('', null),
  language: Joi.string().valid('en', 'fr'),
  province: Joi.string().valid(...PROVINCES, '').allow(null),
  // When the team makes callbacks; there must be room for one two-hour window
  callbackHours: Joi.object({
    openHour: Joi.number().integer().min(6).max(20).required(),
    closeHour: Joi.number().integer().min(8).max(22).required()
      .greater(Joi.ref('openHour', { adjust: (open: number) => open + 1 }))
      .messages({ 'number.greater': 'Leave at least two hours between the first and last callback time' }),
    workDays: Joi.array().items(Joi.number().integer().min(0).max(6)).min(1).unique().required()
      .messages({ 'array.min': 'Pick at least one day' }),
  }),
}).min(1).prefs({ abortEarly: false });

// What the audit records about a clinic's settings (clinic_ prefixes: redact() hides any field named plainly
// "name", "phone" or "email", assuming a patient's)
const auditedSettings = (row: ClinicRow) => ({
  clinic_name: row.name, clinic_phone: row.phone, reply_to_email: row.reply_to_email, language: row.language,
  province: row.province, callback_hours: callbackHoursOf(row),
});

router.patch(
  '/clinic',
  authenticate(['jwt']),
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { error, value } = clinicSchema.validate(req.body);
    if (error) throw ValidationError('Validation failed', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));

    const changes: Partial<ClinicRow> = {};
    if (value.name !== undefined) changes.name = value.name;
    if (value.phone !== undefined) changes.phone = value.phone || null;
    if (value.replyToEmail !== undefined) changes.reply_to_email = value.replyToEmail || null;
    if (value.language !== undefined) changes.language = value.language;
    if (value.province !== undefined) changes.province = value.province || null;
    if (value.callbackHours !== undefined) {
      changes.callback_open_hour = value.callbackHours.openHour;
      changes.callback_close_hour = value.callbackHours.closeHour;
      changes.callback_days = value.callbackHours.workDays;
    }

    const updated = await db.transaction(async (trx) => {
      const before = await trx<ClinicRow>('clinics').where({ id: req.auth!.clinicId }).forUpdate().first();
      const [saved] = await trx<ClinicRow>('clinics').where({ id: req.auth!.clinicId }).update(changes).returning('*');
      await auditRequest(req, { action: 'update', resource: 'clinic', resourceId: saved.id,
        oldValue: auditedSettings(before!), newValue: auditedSettings(saved) }, trx);
      return saved;
    });

    res.json({ clinic: toClinic(updated) });
  })
);

export default router;
