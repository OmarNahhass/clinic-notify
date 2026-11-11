import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { db } from '../src/services/database';
import { env } from '../src/config/env';
import authRoutes from '../src/routes/auth';
import userRoutes from '../src/routes/users';
import adminRoutes from '../src/routes/admin';
import notificationRoutes from '../src/routes/notifications';
import { consoleEmailSender } from '../src/services/notification/senders';
import { authHeader, createClinic, createPatientWithNotification, createUser, resetDb, serve } from './helpers';

// Staff accounts: invitations, roles, deactivation, and who may do what.

describe('staff accounts', () => {
  const PASSWORD = 'correct horse battery staple';
  let api: ReturnType<typeof serve>;
  let clinicId: string;
  let adminId: string;
  let email: jest.SpyInstance;

  beforeAll(() => {
    const app = Router();
    app.use('/auth', authRoutes);
    app.use('/users', userRoutes);
    app.use('/admin', adminRoutes);
    app.use('/notifications', notificationRoutes);
    api = serve('/api/v1', app);
  });
  beforeEach(async () => {
    await resetDb();
    const clinic = await createClinic({ name: 'Maple Clinic' }, { name: 'Dana Admin', email: 'dana@example.com', password_hash: await bcrypt.hash(PASSWORD, 4) });
    clinicId = clinic.id;
    adminId = clinic.adminId;
    email = jest.spyOn(consoleEmailSender, 'sendEmail');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = authHeader(adminId)) => {
    const res = await fetch(`${api.base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const oldToken = (userId: string) =>
    ({ authorization: `Bearer ${jwt.sign({ iat: Math.floor(Date.now() / 1000) - 60 }, env.JWT_SECRET, { subject: userId, issuer: 'clinic-notify', expiresIn: '1h' })}` });
  const inviteToken = () => decodeURIComponent(/accept-invite\?token=([^\s"]+)/.exec(email.mock.calls.at(-1)![1].text)![1]);

  // ============================================
  // Invitations
  // ============================================

  it('invites someone: emails a link, and they appear as invited', async () => {
    const res = await call('POST', '/users', { email: 'Sam@Example.com', name: 'Sam Nurse' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'sam@example.com', name: 'Sam Nurse', role: 'staff', status: 'invited' });

    expect(email).toHaveBeenCalledTimes(1);
    const [to, content] = email.mock.calls[0];
    expect(to).toBe('sam@example.com');
    expect(content.subject).toBe("You're invited to Maple Clinic on Clinic Notify");
    expect(content.text).toContain('Dana Admin invited you');
    expect(content.text).toContain(`${env.APP_URL}/accept-invite?token=`);

    const list = await call('GET', '/users');
    expect(list.body.users.map((u: any) => [u.name, u.status])).toEqual([['Dana Admin', 'active'], ['Sam Nurse', 'invited']]);
    const audit = await db('audit_trail').where({ resource: 'user', resource_id: res.body.user.id, action: 'create' }).first();
    expect(audit).toMatchObject({ actor_type: 'user', actor_id: adminId, new_value: { role: 'staff', invited: true } });
  });

  it('accepting the invite sets the password; then they can log in as themselves', async () => {
    const { body } = await call('POST', '/users', { email: 'sam@example.com', name: 'Sam Nurse' });
    expect((await call('POST', '/auth/login', { email: 'sam@example.com', password: PASSWORD }, {})).status).toBe(401); // not yet

    expect((await call('POST', '/auth/reset-password', { token: inviteToken(), password: PASSWORD }, {})).status).toBe(204);
    const login = await call('POST', '/auth/login', { email: 'sam@example.com', password: PASSWORD }, {});
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ id: body.user.id, role: 'staff', status: 'active' });

    const audit = await db('audit_trail').where({ resource: 'user', resource_id: body.user.id, action: 'update' }).orderBy('id', 'desc').first();
    expect(audit.new_value).toMatchObject({ method: 'invite_accepted' });
  });

  it('refuses an email that already has an account, in any clinic', async () => {
    const other = await createClinic();
    await createUser(other.id, { email: 'taken@example.com' });
    expect((await call('POST', '/users', { email: 'TAKEN@example.com', name: 'X' })).status).toBe(409);
    expect((await call('POST', '/users', { email: 'dana@example.com', name: 'X' })).status).toBe(409);
  });

  it('resends a pending invitation (not too often), retiring the previous link', async () => {
    const { body } = await call('POST', '/users', { email: 'sam@example.com', name: 'Sam Nurse' });
    const first = inviteToken();
    expect((await call('POST', `/users/${body.user.id}/invite`)).status).toBe(429); // just sent

    await db('password_reset_tokens').update({ created_at: new Date(Date.now() - 3 * 60_000) });
    expect((await call('POST', `/users/${body.user.id}/invite`)).status).toBe(200);
    expect(inviteToken()).not.toBe(first);
    expect((await call('POST', '/auth/reset-password', { token: first, password: PASSWORD }, {})).status).toBe(400);
    expect((await call('POST', '/auth/reset-password', { token: inviteToken(), password: PASSWORD }, {})).status).toBe(204);

    // Once accepted there is nothing to resend
    expect((await call('POST', `/users/${body.user.id}/invite`)).status).toBe(422);
  });

  // ============================================
  // Roles and deactivation
  // ============================================

  it('staff can work notifications but not admin pages', async () => {
    const staff = await createUser(clinicId);
    await createPatientWithNotification(clinicId);
    const as = authHeader(staff.id);
    expect((await call('GET', '/notifications', undefined, as)).status).toBe(200);
    expect((await call('GET', '/users', undefined, as)).status).toBe(403);
    expect((await call('POST', '/users', { email: 'x@example.com', name: 'X' }, as)).status).toBe(403);
    expect((await call('GET', '/admin/audit-logs', undefined, as)).status).toBe(403);
    const { patientId } = await createPatientWithNotification(clinicId);
    expect((await call('DELETE', `/admin/patients/${patientId}`, undefined, as)).status).toBe(403);
  });

  it('a role change applies to existing sessions at once', async () => {
    const staff = await createUser(clinicId);
    const session = authHeader(staff.id);
    expect((await call('GET', '/users', undefined, session)).status).toBe(403);
    expect((await call('PATCH', `/users/${staff.id}`, { role: 'admin' })).body.user.role).toBe('admin');
    expect((await call('GET', '/users', undefined, session)).status).toBe(200);
  });

  it('deactivating logs the person out for good; reactivating lets them log in again', async () => {
    const staff = await createUser(clinicId, { email: 'sam@example.com', password_hash: await bcrypt.hash(PASSWORD, 4) });
    const session = oldToken(staff.id);
    expect((await call('GET', '/auth/me', undefined, session)).status).toBe(200);

    const off = await call('PATCH', `/users/${staff.id}`, { active: false });
    expect(off.body.user.status).toBe('deactivated');
    expect((await call('GET', '/auth/me', undefined, session)).status).toBe(401);
    expect((await call('POST', '/auth/login', { email: 'sam@example.com', password: PASSWORD }, {})).status).toBe(401);

    expect((await call('PATCH', `/users/${staff.id}`, { active: true })).body.user.status).toBe('active');
    expect((await call('GET', '/auth/me', undefined, session)).status).toBe(401); // old session stays dead
    expect((await call('POST', '/auth/login', { email: 'sam@example.com', password: PASSWORD }, {})).status).toBe(200);
  });

  it('deactivating someone retires their pending invitation link', async () => {
    const { body } = await call('POST', '/users', { email: 'sam@example.com', name: 'Sam Nurse' });
    await call('PATCH', `/users/${body.user.id}`, { active: false });
    expect((await call('POST', '/auth/reset-password', { token: inviteToken(), password: PASSWORD }, {})).status).toBe(400);
  });

  it('always keeps at least one active admin', async () => {
    const demote = await call('PATCH', `/users/${adminId}`, { role: 'staff' });
    expect(demote.status).toBe(422);
    expect(demote.body.details[0]).toEqual({ field: 'role', message: 'Make someone else an admin first' });
    expect((await call('PATCH', `/users/${adminId}`, { active: false })).status).toBe(422);

    // With a second admin, the first can step down
    const second = await createUser(clinicId, { role: 'admin' });
    expect((await call('PATCH', `/users/${adminId}`, { role: 'staff' })).status).toBe(200);
    // ...and now the second is the last one
    expect((await call('PATCH', `/users/${second.id}`, { active: false }, authHeader(second.id))).status).toBe(422);
  });

  it('records changes in the audit log under the admin, with the person named', async () => {
    const staff = await createUser(clinicId, { name: 'Sam Nurse' });
    await call('PATCH', `/users/${staff.id}`, { name: 'Sam R. Nurse', role: 'admin' });
    const log = await call('GET', `/admin/audit-logs?resource=user&resourceId=${staff.id}`);
    expect(log.body.items[0]).toMatchObject({
      actorType: 'user', actorName: 'Dana Admin', action: 'update',
      oldValue: { staff_name: 'Sam Nurse', role: 'staff', status: 'active' },
      newValue: { staff_name: 'Sam R. Nurse', role: 'admin', status: 'active' },
    });

    const mine = await call('GET', `/admin/audit-logs?userId=${staff.id}`);
    expect(mine.body.items).toEqual([]); // Sam hasn't done anything yet
  });

  it('another clinic\'s staff are invisible: 404 for their ids', async () => {
    const other = await createClinic();
    const outsider = await createUser(other.id);
    expect((await call('PATCH', `/users/${outsider.id}`, { name: 'Hacked' })).status).toBe(404);
    expect((await call('POST', `/users/${outsider.id}/invite`)).status).toBe(404);
    expect((await call('GET', '/users')).body.users.map((u: any) => u.id)).not.toContain(outsider.id);
  });

  it('validates input', async () => {
    expect((await call('POST', '/users', { email: 'not-an-email', name: 'X' })).status).toBe(422);
    expect((await call('POST', '/users', { email: 'x@example.com', name: 'X', role: 'owner' })).status).toBe(422);
    expect((await call('PATCH', `/users/${adminId}`, {})).status).toBe(422);
    expect((await call('PATCH', '/users/not-a-uuid', { name: 'X' })).status).toBe(404);
  });
});
