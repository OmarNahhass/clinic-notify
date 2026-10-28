import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { auditRequest } from '../services/audit';
import { authenticate } from '../middleware/auth';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errorHandler';

// ============================================
// ADMIN ROUTES  (mounted at /api/v1/admin)
// ============================================
//   GET    /audit-logs        this clinic's HIPAA audit trail (filters + pagination)
//   DELETE /patients/:id      delete a patient's contact info and stop all messages to them
//
// Dashboard (JWT) only: these are account-owner actions, never something an EHR integration does.

const router = Router();

const validationError = (error: Joi.ValidationError) =>
  ValidationError('Invalid query parameters', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));

// ============================================
// GET /audit-logs
// ============================================

const auditQuerySchema = Joi.object({
  action: Joi.string().valid('read', 'create', 'update', 'delete', 'login', 'export'),
  resource: Joi.string().valid('clinic', 'patient', 'test_order', 'notification', 'call_log', 'audit_log'),
  resourceId: Joi.string().max(255),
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
  asyncHandler(async (req: Request, res: Response) => {
    const { error, value } = auditQuerySchema.validate(req.query);
    if (error) throw validationError(error);
    const { action, resource, resourceId, from, to, page, pageSize } = value;

    const query = db('audit_trail').where('clinic_id', req.auth!.clinicId); // a clinic only ever sees its own trail
    if (action) query.where('action', action);
    if (resource) query.where('resource', resource);
    if (resourceId) query.where('resource_id', resourceId);
    if (from) query.where('occurred_at', '>=', from);
    if (to) query.where('occurred_at', '<', to);

    const [{ total }] = await query.clone().count<{ total: string }[]>('* as total');
    const rows = await query
      .select('id', 'occurred_at', 'actor_type', 'actor_id', 'action', 'resource', 'resource_id', 'old_value', 'new_value', 'ip_address')
      .orderBy('occurred_at', 'desc')
      .orderBy('id', 'desc') // stable order across pages
      .limit(pageSize)
      .offset((page - 1) * pageSize);

    // Who looked at the audit trail is itself auditable
    await auditRequest(req, {
      action: 'read',
      resource: 'audit_log',
      newValue: { filters: { action, resource, resourceId, from, to, page, pageSize }, returned: rows.length },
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

      const deletedAt = new Date();
      const wiped = {
        name_encrypted: null,
        phone_encrypted: null,
        email_encrypted: null,
        // The column is NOT NULL and unique per clinic; a SHA-256 hex digest can never look like this
        ehr_patient_id_hash: `deleted:${patient.id}`,
        deleted_at: deletedAt,
      };
      await trx('patients').where({ id: patient.id }).update(wiped);

      const cancelled = await trx('notifications')
        .whereIn('test_id', trx('tests_ordered').select('id').where({ patient_id: patient.id }))
        .where({ status: 'pending' })
        .update({ status: 'cancelled', last_error: 'Patient record deleted' });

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
        newValue: { ...wiped, cancelledNotifications: cancelled },
      }, trx);
    });

    res.sendStatus(204);
  })
);

export default router;
