import { db } from '../src/services/database';
import adminRoutes from '../src/routes/admin';
import { encryptOptional, hashIdentifier } from '../src/services/crypto';
import { ingestEvents } from '../src/services/ehr/ingest';
import { authHeader, createClinic, createPatientWithNotification, resetDb, serve } from './helpers';

describe('admin routes', () => {
  let api: ReturnType<typeof serve>;
  let clinicId: string;
  let otherClinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/admin', adminRoutes);
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic()).id;
    otherClinicId = (await createClinic()).id;
  });

  // ============================================
  // DELETE /patients/:id
  // ============================================

  describe('DELETE /patients/:id', () => {
    let patientId: string;
    let testId: string;
    let pendingId: string;

    beforeEach(async () => {
      ({ patientId, testId, notificationId: pendingId } = await createPatientWithNotification(clinicId, {
        patient: { ehr_patient_id_hash: hashIdentifier('EHR-1'), email_encrypted: encryptOptional('jane@example.com') },
        notification: { status: 'pending' },
      }));
    });

    const del = (id: string, headers: Record<string, string> = authHeader(clinicId)) =>
      fetch(`${api.base}/patients/${id}`, { method: 'DELETE', headers });
    const patient = () => db('patients').where({ id: patientId }).first();

    it('wipes contact info and the EHR id hash', async () => {
      expect((await del(patientId)).status).toBe(204);
      const p = await patient();
      expect([p.name_encrypted, p.phone_encrypted, p.email_encrypted]).toEqual([null, null, null]);
      expect(p.ehr_patient_id_hash).toBe(`deleted:${patientId}`);
      expect(p.deleted_at).toBeInstanceOf(Date);
    });

    it('cancels pending notifications but leaves sent ones', async () => {
      const [sent] = await db('notifications').insert({ clinic_id: clinicId, test_id: testId, status: 'sent',
        scheduled_for: new Date(), callback_window_start: new Date(), callback_window_end: new Date() }).returning('id');
      await del(patientId);
      expect((await db('notifications').where({ id: pendingId }).first()).status).toBe('cancelled');
      expect((await db('notifications').where({ id: sent.id }).first()).status).toBe('sent');
    });

    it('re-enrolls the person as a new patient on their next order', async () => {
      await del(patientId);
      const [result] = await ingestEvents(clinicId, [{ type: 'order_placed', ehrOrderId: 'order-new', testType: 'CMP',
        orderedAt: new Date(), expectedTurnaroundHours: 24, patient: { ehrPatientId: 'EHR-1', phone: '+12025550142' } }],
        { actorType: 'system', actorId: 'test' });
      expect(result.outcome).toBe('created');
      const fresh = await db('patients').where({ clinic_id: clinicId, ehr_patient_id_hash: hashIdentifier('EHR-1') }).first();
      expect(fresh.id).not.toBe(patientId);
      expect(fresh.deleted_at).toBeNull();
    });

    it('audits the deletion without PHI', async () => {
      await del(patientId);
      const audits = await db('audit_trail').where({ resource: 'patient', resource_id: patientId, action: 'delete' });
      expect(audits).toHaveLength(1);
      expect(audits[0].old_value).toMatchObject({ name_encrypted: '[encrypted]', phone_encrypted: '[encrypted]', email_encrypted: '[encrypted]' });
      expect(audits[0].new_value.cancelledNotifications).toBe(1);
      expect(JSON.stringify(audits[0])).not.toMatch(/Jane|0142|jane@/);
    });

    it('is idempotent: deleting again returns 204 and changes nothing', async () => {
      await del(patientId);
      expect((await del(patientId)).status).toBe(204);
      expect(await db('audit_trail').where({ resource: 'patient', resource_id: patientId, action: 'delete' })).toHaveLength(1);
    });

    it('returns 404 for another clinic\'s patient and leaves it untouched', async () => {
      expect((await del(patientId, authHeader(otherClinicId))).status).toBe(404);
      expect((await patient()).phone_encrypted).not.toBeNull();
    });

    it('returns 404 for a malformed id', async () => {
      expect((await del('not-a-uuid')).status).toBe(404);
    });

    it('rejects API keys', async () => {
      expect((await del(patientId, { 'x-api-key': 'cn_live_whatever' })).status).toBe(401);
    });
  });

  // ============================================
  // GET /audit-logs
  // ============================================

  describe('GET /audit-logs', () => {
    const list = async (query = '', headers: Record<string, string> = authHeader(clinicId)) => {
      const res = await fetch(`${api.base}/audit-logs?${query}`, { headers });
      return { status: res.status, body: (await res.json()) as any };
    };

    it('filters by resource and id, and returns ids as strings', async () => {
      const { patientId } = await createPatientWithNotification(clinicId);
      await fetch(`${api.base}/patients/${patientId}`, { method: 'DELETE', headers: authHeader(clinicId) });
      const { body } = await list(`resource=patient&action=delete&resourceId=${patientId}`);
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({ resourceId: patientId, action: 'delete', actorType: 'user', actorName: 'Admin' });
      expect(typeof body.items[0].id).toBe('string');
    });

    it('only shows the caller\'s own clinic', async () => {
      const { patientId } = await createPatientWithNotification(clinicId);
      await fetch(`${api.base}/patients/${patientId}`, { method: 'DELETE', headers: authHeader(clinicId) });
      const { body } = await list(`resourceId=${patientId}`, authHeader(otherClinicId));
      expect(body.items).toEqual([]);
    });

    it('paginates newest first, and audits its own reads', async () => {
      await list(); // this read is itself audited
      const { body } = await list('pageSize=1&page=1');
      expect(body).toMatchObject({ page: 1, pageSize: 1 });
      expect(body.total).toBeGreaterThanOrEqual(1);
      expect(body.items[0].resource).toBe('audit_log');
    });

    it('rejects invalid filters with 422', async () => {
      expect((await list('action=hack')).status).toBe(422);
      expect((await list('pageSize=500')).status).toBe(422);
    });
  });
});
