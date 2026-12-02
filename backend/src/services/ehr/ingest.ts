import { Knex } from 'knex';
import { db } from '../database';
import { encrypt, hashIdentifier } from '../crypto';
import { recordAudit, ActorType } from '../audit';
import { logInfo } from '../../config/logger';
import { NotFoundError } from '../../middleware/errorHandler';
import { callbackHoursOf, ClinicRow } from '../../models/Clinic';
import { PatientRow, NotificationChannel, toPatientInsert } from '../../models/Patient';
import { TestOrderRow, toTestOrderInsert } from '../../models/TestOrder';
import { DeliveryChannel, toNotificationInsert } from '../../models/Notification';
import { calculateCallbackWindow } from '../notification/callbackWindow';
import { closedChecker, upcomingClosures } from '../closures';
import { EhrEvent, OrderPlacedEvent, OrderResultedEvent, OrderCancelledEvent } from './adapter';

// ============================================
// EHR EVENT INGESTION
// ============================================
// Takes normalized events from any EHR adapter and applies them to the database:
//   order_placed    -> upsert patient (encrypted), save test order, schedule notification
//   order_resulted  -> mark the test resulted
//   order_cancelled -> mark the test cancelled, cancel pending notifications
//
// Each event runs in its own transaction together with its audit records.
// Safe to replay: EHRs often resend messages, and a repeated event changes nothing.

export interface IngestActor {
  actorType: ActorType; // 'api_key' for webhooks, 'system' for background jobs
  actorId?: string;
  ipAddress?: string;
}

export type IngestOutcome =
  | 'created' // new test order (+ notification if we have contact info)
  | 'duplicate' // order already known; nothing changed
  | 'updated' // status changed (resulted / cancelled)
  | 'no_change' // order exists but is not in a state this event applies to
  | 'unknown_order' // result/cancel for an order we never received
  | 'skipped_no_contact' // order saved, but patient has no phone or email to notify
  | 'skipped_patient_deleted'; // safety net: matched a deleted row that still has its real hash (admin deletion replaces the hash, so future orders re-enroll as a new patient)

export interface IngestResult {
  type: EhrEvent['type'];
  ehrOrderId: string;
  outcome: IngestOutcome;
  testOrderId?: string;
  notificationId?: string;
}

export const ingestEvents = async (
  clinicId: string,
  events: EhrEvent[],
  actor: IngestActor
): Promise<IngestResult[]> => {
  const clinic = await db<ClinicRow>('clinics').where({ id: clinicId }).first();
  if (!clinic) throw NotFoundError('Clinic not found');

  const results: IngestResult[] = [];
  for (const event of events) {
    const result = await db.transaction((trx) => {
      switch (event.type) {
        case 'order_placed':
          return handleOrderPlaced(trx, clinic, event, actor);
        case 'order_resulted':
          return handleOrderResulted(trx, clinic, event, actor);
        case 'order_cancelled':
          return handleOrderCancelled(trx, clinic, event, actor);
      }
    });
    results.push(result);
  }

  logInfo('EHR events ingested', {
    clinicId,
    outcomes: results.map((r) => `${r.type}:${r.outcome}`),
  });
  return results;
};

// ============================================
// ORDER PLACED
// ============================================

const handleOrderPlaced = async (
  trx: Knex.Transaction,
  clinic: ClinicRow,
  event: OrderPlacedEvent,
  actor: IngestActor
): Promise<IngestResult> => {
  const base = { type: event.type, ehrOrderId: event.ehrOrderId };
  const audit = (entry: Parameters<typeof recordAudit>[0]) => recordAudit(entry, trx);
  const auditBase = { ...actor, clinicId: clinic.id };

  // Replayed message: the order is already here
  const existingOrder = await trx<TestOrderRow>('tests_ordered')
    .where({ clinic_id: clinic.id, ehr_order_id: event.ehrOrderId })
    .first('id');
  if (existingOrder) return { ...base, outcome: 'duplicate', testOrderId: existingOrder.id };

  // ---- Patient: find by hashed EHR id, create or refresh contact info ----
  const { patient: contact } = event;
  let patient = await trx<PatientRow>('patients')
    .where({ clinic_id: clinic.id, ehr_patient_id_hash: hashIdentifier(contact.ehrPatientId) })
    .first();

  if (patient?.deleted_at) return { ...base, outcome: 'skipped_patient_deleted' };

  if (!patient) {
    [patient] = await trx<PatientRow>('patients')
      .insert(
        toPatientInsert({
          clinicId: clinic.id,
          ehrPatientId: contact.ehrPatientId,
          name: contact.name,
          phone: contact.phone,
          email: contact.email,
          preferredChannel: preferredChannelFor(contact.phone, contact.email),
          language: contact.language,
        })
      )
      .returning('*');
    await audit({ ...auditBase, action: 'create', resource: 'patient', resourceId: patient.id,
      newValue: { name: contact.name, phone: contact.phone, email: contact.email } });
  } else {
    // EHR is the source of truth: refresh only the contact fields it sent this time
    const changes: Partial<PatientRow> = {};
    if (contact.name) changes.name_encrypted = encrypt(contact.name);
    if (contact.phone) changes.phone_encrypted = encrypt(contact.phone);
    if (contact.email) changes.email_encrypted = encrypt(contact.email);
    if (contact.language) changes.language = contact.language;
    // Added by hand: staff just confirmed consent for exactly the contact details they typed, so use those
    if (actor.actorType === 'user') changes.preferred_channel = preferredChannelFor(contact.phone, contact.email);
    if (Object.keys(changes).length > 0) {
      [patient] = await trx<PatientRow>('patients').where({ id: patient.id }).update(changes).returning('*');
      await audit({ ...auditBase, action: 'update', resource: 'patient', resourceId: patient.id,
        newValue: { name: contact.name, phone: contact.phone, email: contact.email } });
    }
  }

  // ---- Test order ----
  const [order] = await trx<TestOrderRow>('tests_ordered')
    .insert(
      toTestOrderInsert({
        clinicId: clinic.id,
        patientId: patient.id,
        ehrOrderId: event.ehrOrderId,
        testType: event.testType,
        orderedAt: event.orderedAt,
        turnaroundHours: event.expectedTurnaroundHours,
        // A signed-in person (rather than an EHR or a job) means staff typed it into the dashboard
        source: actor.actorType === 'user' ? 'manual' : 'ehr',
      })
    )
    .returning('*');
  await audit({ ...auditBase, action: 'create', resource: 'test_order', resourceId: order.id,
    newValue: {
      test_type: order.test_type,
      expected_ready_at: order.expected_ready_at,
      ...(event.contactConsent && { contact_consent: 'confirmed_by_staff' }), // who and when: this audit record's actor and time
    } });

  // ---- Notification ----
  const channels = channelsFor(patient);
  if (channels.length === 0) {
    return { ...base, outcome: 'skipped_no_contact', testOrderId: order.id };
  }

  const window = calculateCallbackWindow(order.expected_ready_at, clinic.timezone, {
    province: clinic.province,
    businessHours: callbackHoursOf(clinic),
    isClosed: closedChecker(await upcomingClosures(clinic.id, trx)),
  });
  const [notification] = await trx('notifications')
    .insert(
      toNotificationInsert({
        clinicId: clinic.id,
        testId: order.id,
        // Send right away; the scheduler applies quiet hours when it actually sends
        scheduledFor: new Date(),
        callbackWindowStart: window.start,
        callbackWindowEnd: window.end,
        channels,
      })
    )
    .returning('id');
  await audit({ ...auditBase, action: 'create', resource: 'notification', resourceId: notification.id,
    newValue: { channels, callback_window_start: window.start, callback_window_end: window.end } });

  return { ...base, outcome: 'created', testOrderId: order.id, notificationId: notification.id };
};

// ============================================
// ORDER RESULTED
// ============================================

const handleOrderResulted = async (
  trx: Knex.Transaction,
  clinic: ClinicRow,
  event: OrderResultedEvent,
  actor: IngestActor
): Promise<IngestResult> => {
  const base = { type: event.type, ehrOrderId: event.ehrOrderId };

  const order = await trx<TestOrderRow>('tests_ordered')
    .where({ clinic_id: clinic.id, ehr_order_id: event.ehrOrderId })
    .first();
  if (!order) return { ...base, outcome: 'unknown_order' };
  if (order.status !== 'ordered') return { ...base, outcome: 'no_change', testOrderId: order.id };

  await trx('tests_ordered').where({ id: order.id }).update({ status: 'resulted', resulted_at: event.resultedAt });
  await recordAudit({ ...actor, clinicId: clinic.id, action: 'update', resource: 'test_order', resourceId: order.id,
    oldValue: { status: 'ordered' }, newValue: { status: 'resulted', resulted_at: event.resultedAt } }, trx);

  return { ...base, outcome: 'updated', testOrderId: order.id };
};

// ============================================
// ORDER CANCELLED
// ============================================

const handleOrderCancelled = async (
  trx: Knex.Transaction,
  clinic: ClinicRow,
  event: OrderCancelledEvent,
  actor: IngestActor
): Promise<IngestResult> => {
  const base = { type: event.type, ehrOrderId: event.ehrOrderId };

  const order = await trx<TestOrderRow>('tests_ordered')
    .where({ clinic_id: clinic.id, ehr_order_id: event.ehrOrderId })
    .first();
  if (!order) return { ...base, outcome: 'unknown_order' };
  if (order.status !== 'ordered') return { ...base, outcome: 'no_change', testOrderId: order.id };

  await trx('tests_ordered').where({ id: order.id }).update({ status: 'cancelled' });
  const cancelled: { id: string }[] = await trx('notifications')
    .where({ test_id: order.id, status: 'pending' })
    .update({ status: 'cancelled' })
    .returning('id');

  await recordAudit({ ...actor, clinicId: clinic.id, action: 'update', resource: 'test_order', resourceId: order.id,
    oldValue: { status: 'ordered' }, newValue: { status: 'cancelled', cancelled_at: event.cancelledAt } }, trx);
  for (const { id } of cancelled) {
    await recordAudit({ ...actor, clinicId: clinic.id, action: 'update', resource: 'notification', resourceId: id,
      oldValue: { status: 'pending' }, newValue: { status: 'cancelled' } }, trx);
  }

  return { ...base, outcome: 'updated', testOrderId: order.id };
};

// ============================================
// HELPERS
// ============================================

const preferredChannelFor = (phone?: string, email?: string): NotificationChannel =>
  phone && email ? 'both' : email && !phone ? 'email' : 'sms';

// Channels we can actually use for this patient, honoring their preference
const channelsFor = (patient: PatientRow): DeliveryChannel[] => {
  const canSms = !!patient.phone_encrypted;
  const canEmail = !!patient.email_encrypted;
  const wantsSms = patient.preferred_channel !== 'email';
  const wantsEmail = patient.preferred_channel !== 'sms';

  const channels: DeliveryChannel[] = [];
  if (canSms && wantsSms) channels.push('sms');
  if (canEmail && wantsEmail) channels.push('email');
  // Preference can't be met (e.g. prefers email but only has a phone): use whatever we have
  if (channels.length === 0) {
    if (canSms) channels.push('sms');
    if (canEmail) channels.push('email');
  }
  return channels;
};
