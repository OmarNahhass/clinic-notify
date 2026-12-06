import { Knex } from 'knex';
import { db } from './database';
import { recordAudit } from './audit';
import { logError, logInfo } from '../config/logger';

// ============================================
// DATA RETENTION (90-day purge)
// ============================================
// docs/PRIVACY.md promises patient contact info is deleted 90 days after notification is complete.
// A patient is purged once nothing has happened for them in 90 days: no pending notification, and no
// test, notification, call log or contact update newer than the cutoff. A patient with a new order
// keeps their contact info until 90 days after that order is done.
//
// Purging wipes the same fields as an admin deletion (routes/admin.ts): name, phone, email and the
// hashed EHR id. Test orders, notification history and call logs stay for analytics; without contact
// info or the EHR id they no longer identify anyone. A later order re-enrolls the person as new.
// Audit records are never purged (6-year retention).

export const RETENTION_DAYS = 90;
const BATCH_SIZE = 100;
const ACTOR = { actorType: 'system' as const, actorId: 'retention-purge' };

// Wipes a patient's identifying fields and marks them deleted. Returns what was written, for the audit record.
// Shared by the purge job and admin deletion so both remove exactly the same data.
export const wipePatient = async (trx: Knex.Transaction, patientId: string, deletedAt = new Date()) => {
  const wiped = {
    name_encrypted: null,
    phone_encrypted: null,
    email_encrypted: null,
    // The column is NOT NULL and unique per clinic; a SHA-256 hex digest can never look like this
    ehr_patient_id_hash: `deleted:${patientId}`,
    deleted_at: deletedAt,
  };
  await trx('patients').where({ id: patientId }).update(wiped);
  return wiped;
};

// Purges one batch inside a transaction. Rows are locked with SKIP LOCKED, so several servers can run
// this at once, and a patient being updated by ingest right now is simply picked up next time.
const purgeBatch = async (cutoff: Date): Promise<number> =>
  db.transaction(async (trx) => {
    const patients = await trx('patients as p')
      .whereNull('p.deleted_at')
      .where('p.updated_at', '<', cutoff)
      .whereNotExists((q) =>
        q.select(trx.raw('1')).from('tests_ordered as t').whereRaw('t.patient_id = p.id').where('t.updated_at', '>=', cutoff))
      .whereNotExists((q) =>
        q.select(trx.raw('1')).from('notifications as n').join('tests_ordered as t', 't.id', 'n.test_id')
          .whereRaw('t.patient_id = p.id')
          .where((w) => w.where('n.status', 'pending').orWhere('n.updated_at', '>=', cutoff)))
      // On a waiting list, or recently off one: waits can last far longer than 90 days
      .whereNotExists((q) =>
        q.select(trx.raw('1')).from('waitlist_entries as w').whereRaw('w.patient_id = p.id')
          .where((w) => w.whereIn('w.status', ['waiting', 'booked']).orWhere('w.updated_at', '>=', cutoff)))
      .whereNotExists((q) =>
        q.select(trx.raw('1')).from('call_logs as c').join('tests_ordered as t', 't.id', 'c.test_id')
          .whereRaw('t.patient_id = p.id').where('c.created_at', '>=', cutoff))
      .orderBy('p.updated_at')
      .limit(BATCH_SIZE)
      .forUpdate()
      .skipLocked()
      .select('p.id', 'p.clinic_id', 'p.name_encrypted', 'p.phone_encrypted', 'p.email_encrypted');

    const deletedAt = new Date();
    for (const patient of patients) {
      const wiped = await wipePatient(trx, patient.id, deletedAt);
      // redact() records these fields only as "[encrypted]" (or null if they were already empty)
      await recordAudit({ ...ACTOR, clinicId: patient.clinic_id, action: 'delete', resource: 'patient', resourceId: patient.id,
        oldValue: { name_encrypted: patient.name_encrypted, phone_encrypted: patient.phone_encrypted,
          email_encrypted: patient.email_encrypted, ehr_patient_id_hash: '[hash]', deleted_at: null },
        newValue: { ...wiped, reason: `retention_${RETENTION_DAYS}_days` } }, trx);
    }
    return patients.length;
  });

export const purgeExpiredPatients = async (now = new Date()): Promise<number> => {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86_400_000);
  let total = 0;
  for (;;) {
    const purged = await purgeBatch(cutoff);
    total += purged;
    if (purged < BATCH_SIZE) break;
  }
  if (total > 0) logInfo('Retention purge removed patient contact info', { patients: total, retentionDays: RETENTION_DAYS });
  return total;
};

// Runs every 6 hours (and once at startup). Being a few hours past the 90 days is fine; missing it is not,
// so failures are logged and simply retried on the next run.
export const startRetentionJob = (intervalMs = 6 * 60 * 60_000): (() => void) => {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await purgeExpiredPatients();
    } catch (err) {
      logError('Retention purge run failed', err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, intervalMs);
  void tick();
  logInfo('Retention purge job started', { intervalHours: intervalMs / 3_600_000, retentionDays: RETENTION_DAYS });

  return () => clearInterval(timer);
};
