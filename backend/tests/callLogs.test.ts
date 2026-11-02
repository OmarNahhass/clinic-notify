import { db } from '../src/services/database';
import callLogRoutes from '../src/routes/callLogs';
import { authHeader, createClinic, createPatientWithNotification, resetDb, serve } from './helpers';

describe('call log routes (/api/v1/tests/:testId/calls)', () => {
  let api: ReturnType<typeof serve>;
  let clinicId: string;
  let testId: string;

  beforeAll(() => {
    api = serve('/api/v1/tests', callLogRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic()).id;
    ({ testId } = await createPatientWithNotification(clinicId));
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const logCall = async (body: unknown, id = testId, headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${api.base}/${id}/calls`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const listCalls = async (id = testId, headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${api.base}/${id}/calls`, { headers });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('records a call outcome, defaulting the time to now, and audits it', async () => {
    const before = Date.now();
    const { status, body } = await logCall({ outcome: 'reached' });
    expect(status).toBe(201);
    expect(body.call).toMatchObject({ testId, outcome: 'reached' });
    expect(new Date(body.call.callTime).getTime()).toBeGreaterThanOrEqual(before - 1000);

    const audit = await db('audit_trail').where({ resource: 'call_log', resource_id: body.call.id, action: 'create' }).first();
    expect(audit).toMatchObject({ actor_type: 'clinic', clinic_id: clinicId });
  });

  it('accepts a call logged after the fact', async () => {
    const { status, body } = await logCall({ outcome: 'voicemail', callTime: '2026-10-20T15:00:00Z' });
    expect(status).toBe(201);
    expect(body.call.callTime).toBe('2026-10-20T15:00:00.000Z');
  });

  it.each([
    ['an unknown outcome', { outcome: 'patient was upset' }],
    ['free-text notes (we never store notes)', { outcome: 'reached', notes: 'discussed cholesterol' }],
    ['a call time in the future', { outcome: 'reached', callTime: new Date(Date.now() + 60 * 60_000).toISOString() }],
    ['no outcome', {}],
  ])('rejects %s with 422', async (_label, body) => {
    expect((await logCall(body)).status).toBe(422);
    expect(await db('call_logs')).toHaveLength(0);
  });

  it('lists calls newest first', async () => {
    await logCall({ outcome: 'no_answer', callTime: '2026-10-20T15:00:00Z' });
    await logCall({ outcome: 'reached', callTime: '2026-10-20T17:00:00Z' });
    const { status, body } = await listCalls();
    expect(status).toBe(200);
    expect(body.calls.map((c: any) => c.outcome)).toEqual(['reached', 'no_answer']);
  });

  it('returns 404 for another clinic\'s test, for both logging and listing', async () => {
    const other = await createClinic();
    expect((await logCall({ outcome: 'reached' }, testId, authHeader(other.id))).status).toBe(404);
    expect((await listCalls(testId, authHeader(other.id))).status).toBe(404);
    expect(await db('call_logs')).toHaveLength(0);
  });

  it('returns 404 for a malformed test id', async () => {
    expect((await listCalls('not-a-uuid')).status).toBe(404);
  });

  it('is dashboard-only: API keys get 401', async () => {
    expect((await logCall({ outcome: 'reached' }, testId, { 'x-api-key': 'cn_live_whatever' })).status).toBe(401);
  });
});
