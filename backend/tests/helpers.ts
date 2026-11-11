import express, { Router } from 'express';
import { AddressInfo } from 'net';
import { db } from '../src/services/database';
import { signAccessToken } from '../src/middleware/auth';
import { errorHandler } from '../src/middleware/errorHandler';
import { encryptOptional } from '../src/services/crypto';

// ============================================
// TEST HELPERS
// ============================================

export const daysAgo = (days: number, from = new Date()) => new Date(from.getTime() - days * 86_400_000);

// Empties every table except audit_trail (append-only by design; TRUNCATE isn't blocked by its trigger,
// but keeping it lets tests that read audit rows filter by their own resource ids instead).
export const resetDb = () => db.raw('TRUNCATE clinics, patients, tests_ordered, notifications, call_logs, sms_opt_outs CASCADE');

export const createClinic = async (overrides: Record<string, unknown> = {}) => {
  const n = Math.random().toString(36).slice(2, 10);
  const [clinic] = await db('clinics')
    .insert({ name: `Clinic ${n}`, email: `${n}@clinic.test`, password_hash: 'x', ...overrides })
    .returning(['id', 'timezone']);
  return clinic as { id: string; timezone: string };
};

export const authHeader = (clinicId: string) => ({ authorization: `Bearer ${signAccessToken(clinicId)}` });

// Patient + one test order + one notification. Timestamps can be set directly: the updated_at
// trigger only fires on UPDATE, not INSERT.
let seq = 0;
export const createPatientWithNotification = async (
  clinicId: string,
  opts: {
    patient?: Record<string, unknown>;
    test?: Record<string, unknown>;
    notification?: Record<string, unknown>;
  } = {}
) => {
  const i = ++seq;
  const at = new Date();
  const [patient] = await db('patients')
    .insert({
      clinic_id: clinicId,
      ehr_patient_id_hash: `test-hash-${i}`,
      name_encrypted: encryptOptional('Jane Doe'),
      phone_encrypted: encryptOptional('+12025550142'),
      ...opts.patient,
    })
    .returning('id');
  const [test] = await db('tests_ordered')
    .insert({
      clinic_id: clinicId,
      patient_id: patient.id,
      ehr_order_id: `order-${i}`,
      test_type: 'CBC',
      ordered_at: at,
      turnaround_hours: 24,
      expected_ready_at: at,
      ...opts.test,
    })
    .returning('id');
  const [notification] = await db('notifications')
    .insert({
      clinic_id: clinicId,
      test_id: test.id,
      status: 'delivered',
      scheduled_for: at,
      callback_window_start: at,
      callback_window_end: at,
      ...opts.notification,
    })
    .returning('id');
  return { patientId: patient.id as string, testId: test.id as string, notificationId: notification.id as string };
};

// Serves one router on a random local port, with the real error handler, for HTTP-level tests
export const serve = (mountPath: string, router: Router) => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true })); // Twilio webhooks post form data
  app.use(mountPath, router);
  app.use(errorHandler);
  const server = app.listen(0);
  const base = `http://localhost:${(server.address() as AddressInfo).port}${mountPath}`;
  return { base, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
};
