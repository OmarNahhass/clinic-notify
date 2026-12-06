import { Request } from 'express';
import { Knex } from 'knex';
import { db } from './database';
import { auditLogger } from '../config/logger';

// ============================================
// HIPAA AUDIT TRAIL
// ============================================
// Records who read or changed what, in two places:
//   1. the `audit_trail` table (append-only, enforced by a database trigger)
//   2. logs/audit.log via auditLogger
// PHI and secrets are redacted before anything is written, so audit records never contain them.

export type AuditAction = 'read' | 'create' | 'update' | 'delete' | 'login' | 'export';
export type AuditResource = 'clinic' | 'user' | 'patient' | 'test_order' | 'notification' | 'call_log' | 'audit_log' | 'sms_opt_out'
  | 'waitlist_service' | 'waitlist_entry';
// 'user' = a staff member (actorId is their user id); 'clinic' only appears on records from before staff accounts
export type ActorType = 'user' | 'clinic' | 'api_key' | 'system';

export interface AuditEntry {
  action: AuditAction;
  resource: AuditResource;
  resourceId?: string;
  actorType: ActorType;
  actorId?: string; // user id, clinic id (api_key), or job name for system actions (e.g. "notification-scheduler")
  clinicId?: string;
  oldValue?: Record<string, unknown>; // only the fields that changed
  newValue?: Record<string, unknown>;
  ipAddress?: string;
}

// ============================================
// REDACTION
// ============================================

// Field names that hold PHI: we record THAT they changed, never their value
const PHI_FIELD = /^(name|first_name|last_name|patient_name|phone|email|dob|date_of_birth|address|mrn|ehr_patient_id)$|_encrypted$|_hash$/i;
// Field names that hold secrets
const SECRET_FIELD = /password|secret|token|api_?key/i;

export const redact = (value: unknown, key = ''): unknown => {
  if (SECRET_FIELD.test(key)) return '[redacted]';
  if (PHI_FIELD.test(key)) return value === null || value === undefined ? value : '[encrypted]';
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  }
  return value;
};

// ============================================
// RECORDING
// ============================================

// Pass `trx` when auditing a change made inside a transaction: the audit row then commits
// or rolls back together with the change, so a change can never exist without its audit record.
export const recordAudit = async (entry: AuditEntry, trx?: Knex.Transaction): Promise<void> => {
  const oldValue = entry.oldValue ? (redact(entry.oldValue) as Record<string, unknown>) : null;
  const newValue = entry.newValue ? (redact(entry.newValue) as Record<string, unknown>) : null;

  await (trx ?? db)('audit_trail').insert({
    action: entry.action,
    resource: entry.resource,
    resource_id: entry.resourceId ?? null,
    actor_type: entry.actorType,
    actor_id: entry.actorId ?? null,
    clinic_id: entry.clinicId ?? null,
    old_value: oldValue,
    new_value: newValue,
    ip_address: entry.ipAddress ?? null,
  });

  auditLogger(entry.action, entry.resource, {
    resourceId: entry.resourceId,
    actorType: entry.actorType,
    actorId: entry.actorId,
    clinicId: entry.clinicId,
    oldValue,
    newValue,
    ipAddress: entry.ipAddress,
  });
};

// Convenience for route handlers: fills in actor, clinic and IP from the authenticated request
//   await auditRequest(req, { action: 'read', resource: 'patient', resourceId: patient.id });
export const auditRequest = (
  req: Request,
  entry: Omit<AuditEntry, 'actorType' | 'actorId' | 'clinicId' | 'ipAddress'>,
  trx?: Knex.Transaction
): Promise<void> =>
  recordAudit(
    {
      ...entry,
      actorType: req.auth?.method === 'api_key' ? 'api_key' : 'user',
      actorId: req.auth?.method === 'api_key' ? req.auth.clinicId : req.auth?.userId,
      clinicId: req.auth?.clinicId,
      ipAddress: req.ip,
    },
    trx
  );
