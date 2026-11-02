import { db } from '../src/services/database';
import { purgeExpiredPatients } from '../src/services/retention';
import { createClinic, createPatientWithNotification, daysAgo, resetDb } from './helpers';

describe('retention purge', () => {
  const now = new Date();
  const OLD = daysAgo(100, now);
  let clinicId: string;

  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic()).id;
  });
  afterAll(() => db.destroy());

  // A patient whose patient row, test and notification were all last touched `days` ago
  const inactiveFor = (days: number, extra: Parameters<typeof createPatientWithNotification>[1] = {}) => {
    const at = daysAgo(days, now);
    return createPatientWithNotification(clinicId, {
      patient: { created_at: at, updated_at: at, ...extra.patient },
      test: { created_at: at, updated_at: at, ...extra.test },
      notification: { created_at: at, updated_at: at, ...extra.notification },
    });
  };

  const isPurged = async (patientId: string) => {
    const p = await db('patients').where({ id: patientId }).first();
    return p.phone_encrypted === null && p.name_encrypted === null && p.ehr_patient_id_hash === `deleted:${patientId}` && p.deleted_at !== null;
  };

  it('purges patients inactive for more than 90 days', async () => {
    const { patientId } = await inactiveFor(100);
    expect(await purgeExpiredPatients(now)).toBe(1);
    expect(await isPurged(patientId)).toBe(true);
  });

  it('purges email-only patients whose notification stays "sent" forever', async () => {
    const { patientId } = await inactiveFor(100, { notification: { status: 'sent', channels: '{email}' } });
    await purgeExpiredPatients(now);
    expect(await isPurged(patientId)).toBe(true);
  });

  it('respects the 90-day boundary', async () => {
    const over = await inactiveFor(90.01);
    const under = await inactiveFor(89.99);
    await purgeExpiredPatients(now);
    expect(await isPurged(over.patientId)).toBe(true);
    expect(await isPurged(under.patientId)).toBe(false);
  });

  it.each([
    ['a pending notification', { notification: { status: 'pending' } }],
    ['a recent contact update', { patient: { updated_at: daysAgo(10, now) } }],
    ['a recent test order', { test: { updated_at: daysAgo(10, now) } }],
    ['a recent notification change', { notification: { updated_at: daysAgo(10, now) } }],
  ])('keeps a patient with %s', async (_label, extra) => {
    const { patientId } = await inactiveFor(100, extra);
    expect(await purgeExpiredPatients(now)).toBe(0);
    expect(await isPurged(patientId)).toBe(false);
  });

  it('keeps a patient with a recent call log', async () => {
    const { patientId, testId } = await inactiveFor(100);
    const recent = daysAgo(10, now);
    await db('call_logs').insert({ clinic_id: clinicId, test_id: testId, call_time: recent, outcome: 'reached', created_at: recent });
    await purgeExpiredPatients(now);
    expect(await isPurged(patientId)).toBe(false);
  });

  it('leaves already-deleted patients alone', async () => {
    const { patientId } = await inactiveFor(100, { patient: { deleted_at: OLD } });
    expect(await purgeExpiredPatients(now)).toBe(0);
    expect((await db('patients').where({ id: patientId }).first()).phone_encrypted).not.toBeNull();
  });

  it('keeps test and notification history', async () => {
    const { patientId, notificationId } = await inactiveFor(100);
    await purgeExpiredPatients(now);
    expect(await db('tests_ordered').where({ patient_id: patientId }).first()).toBeDefined();
    expect(await db('notifications').where({ id: notificationId }).first()).toBeDefined();
  });

  it('audits each purge as the system, without PHI', async () => {
    const { patientId } = await inactiveFor(100);
    await purgeExpiredPatients(now);
    const audit = await db('audit_trail').where({ resource: 'patient', resource_id: patientId, action: 'delete' }).first();
    expect(audit).toMatchObject({ actor_type: 'system', actor_id: 'retention-purge', clinic_id: clinicId });
    expect(audit.old_value).toMatchObject({ name_encrypted: '[encrypted]', phone_encrypted: '[encrypted]' });
    expect(audit.new_value.reason).toBe('retention_90_days');
    expect(JSON.stringify(audit)).not.toMatch(/Jane|0142/);
  });

  it('is idempotent and works across batches', async () => {
    for (let i = 0; i < 150; i++) await inactiveFor(100); // more than one batch of 100
    expect(await purgeExpiredPatients(now)).toBe(150);
    expect(await purgeExpiredPatients(now)).toBe(0);
  });
});
