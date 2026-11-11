import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { db } from '../src/services/database';
import { env } from '../src/config/env';
import authRoutes from '../src/routes/auth';
import { hashApiKey } from '../src/middleware/auth';
import { authHeader, createClinic, createUser, resetDb, serve } from './helpers';

// The rate limiters live in the router module and count by IP (always ::1 here), so the
// order of tests matters: /register allows 5 requests per hour and /login 10 failures per 15 minutes.
// Each describe uses its budget exactly and ends by checking the limit itself.

describe('auth routes', () => {
  const PASSWORD = 'correct horse battery staple';
  let api: ReturnType<typeof serve>;

  beforeAll(() => {
    api = serve('/api/v1/auth', authRoutes);
  });
  beforeEach(() => resetDb());
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${api.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const me = async (headers: Record<string, string>) => {
    const res = await fetch(`${api.base}/me`, { headers });
    return { status: res.status, body: (await res.json()) as any };
  };

  // ============================================
  // POST /register  (5 requests allowed)
  // ============================================

  describe('POST /register', () => {
    const register = (overrides: Record<string, unknown> = {}) =>
      post('/register', { name: 'Maple Clinic', adminName: 'Dana Admin', email: 'Front.Desk@Example.com', password: PASSWORD, timezone: 'America/Chicago', ...overrides });

    it('creates the clinic and its first admin, and returns a token and a one-time API key', async () => {
      const { status, body } = await register(); // 1
      expect(status).toBe(201);
      expect(body.clinic).toMatchObject({ name: 'Maple Clinic', email: 'front.desk@example.com', timezone: 'America/Chicago' });
      expect(body.user).toMatchObject({ name: 'Dana Admin', email: 'front.desk@example.com', role: 'admin', status: 'active' });
      expect(body.apiKey).toMatch(/^cn_live_/);

      const clinic = await db('clinics').where({ id: body.clinic.id }).first();
      expect(clinic.api_key_hash).toBe(hashApiKey(body.apiKey)); // only the hash is stored
      const user = await db('users').where({ id: body.user.id }).first();
      expect(user.clinic_id).toBe(body.clinic.id);
      expect(user.password_hash).not.toContain(PASSWORD);
      expect(await bcrypt.compare(PASSWORD, user.password_hash)).toBe(true);
      expect(JSON.stringify(body)).not.toMatch(/password|api_key_hash/i);

      const signedIn = await me({ authorization: `Bearer ${body.token}` });
      expect(signedIn.body).toMatchObject({ clinic: { id: body.clinic.id }, user: { id: body.user.id, role: 'admin' } });
      const audit = await db('audit_trail').where({ resource: 'clinic', resource_id: body.clinic.id, action: 'create' }).first();
      expect(audit).toMatchObject({ actor_type: 'user', actor_id: body.user.id });
    });

    it('rejects an email that already has an account, in any letter case', async () => {
      const clinic = await createClinic();
      await createUser(clinic.id, { email: 'front.desk@example.com' });
      expect((await register()).status).toBe(409); // 2
    });

    it.each([
      ['a short password', { password: 'short' }], // 3
      ['an invalid timezone', { timezone: 'Mars/Olympus' }], // 4
      ['a password over 72 bytes', { password: 'x'.repeat(73) }], // 5
    ])('rejects %s with 422', async (_label, overrides) => {
      expect((await register(overrides)).status).toBe(422);
    });

    it('rate-limits registration after 5 attempts per hour', async () => {
      expect((await register({ email: 'another@example.com' })).status).toBe(429); // 6
    });
  });

  // ============================================
  // POST /login  (10 failures allowed)
  // ============================================

  describe('POST /login', () => {
    let clinicId: string;
    let userId: string;
    beforeEach(async () => {
      clinicId = (await createClinic()).id;
      // Low bcrypt cost keeps tests fast; compare() reads the cost from the hash
      userId = (await createUser(clinicId, { email: 'staff@example.com', password_hash: await bcrypt.hash(PASSWORD, 4) })).id;
    });

    it('signs in a staff member, returns their clinic, and audits the login under their name', async () => {
      const { status, body } = await post('/login', { email: 'STAFF@example.com', password: PASSWORD });
      expect(status).toBe(200);
      expect(body).toMatchObject({ clinic: { id: clinicId }, user: { id: userId, role: 'staff', status: 'active' } });
      expect(body.user.lastLoginAt).toBeTruthy();
      expect((await me({ authorization: `Bearer ${body.token}` })).body.user.id).toBe(userId);
      const audit = await db('audit_trail').where({ resource_id: userId, action: 'login' }).first();
      expect(audit).toMatchObject({ actor_type: 'user', actor_id: userId, clinic_id: clinicId });
    });

    it('gives the same 401 for a wrong password, an unknown email, a deactivated person and an unaccepted invite', async () => {
      await createUser(clinicId, { email: 'gone@example.com', password_hash: await bcrypt.hash(PASSWORD, 4), deactivated_at: new Date() });
      await createUser(clinicId, { email: 'invited@example.com', password_hash: null });
      const answers = [
        await post('/login', { email: 'staff@example.com', password: 'nope' }), // failure 1
        await post('/login', { email: 'nobody@example.com', password: PASSWORD }), // failure 2
        await post('/login', { email: 'gone@example.com', password: PASSWORD }), // failure 3
        await post('/login', { email: 'invited@example.com', password: PASSWORD }), // failure 4
      ];
      for (const answer of answers) {
        expect(answer.status).toBe(401);
        const { timestamp: _t, ...body } = answer.body;
        expect(body).toEqual({ error: 'unauthorized', message: 'Invalid email or password', statusCode: 401 });
      }
    });

    it('locks out after 10 failed attempts, but successful logins never count', async () => {
      for (let i = 5; i <= 10; i++) {
        expect((await post('/login', { email: 'staff@example.com', password: 'nope' })).status).toBe(401);
        if (i === 7) expect((await post('/login', { email: 'staff@example.com', password: PASSWORD })).status).toBe(200);
      }
      expect((await post('/login', { email: 'staff@example.com', password: 'nope' })).status).toBe(429);
    });
  });

  // ============================================
  // Token checks (via GET /me)
  // ============================================

  describe('JWT verification', () => {
    let userId: string;
    beforeEach(async () => {
      const clinic = await createClinic();
      userId = (await createUser(clinic.id)).id;
    });
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const sign = (secret: string, options: jwt.SignOptions) => jwt.sign({}, secret, { subject: userId, issuer: 'clinic-notify', ...options });

    it('accepts a valid token', async () => {
      expect((await me(authHeader(userId))).status).toBe(200);
    });

    it.each([
      ['missing', () => ({})],
      ['expired', () => bearer(sign(env.JWT_SECRET, { expiresIn: -10 }))],
      ['signed with another secret', () => bearer(sign('some-other-secret-that-is-32-chars-long!', {}))],
      ['from another issuer', () => bearer(sign(env.JWT_SECRET, { issuer: 'evil' }))],
      ['unsigned (alg "none")', () => bearer(jwt.sign({}, '', { subject: userId, issuer: 'clinic-notify', algorithm: 'none' }))],
      ['garbage', () => bearer('not.a.token')],
    ])('rejects a %s token', async (_label, headers) => {
      expect((await me(headers())).status).toBe(401);
    });

    it('rejects a valid token while the person is deactivated', async () => {
      const headers = authHeader(userId);
      await db('users').where({ id: userId }).update({ deactivated_at: new Date() });
      expect((await me(headers)).status).toBe(401);
      await db('users').where({ id: userId }).update({ deactivated_at: null });
      expect((await me(headers)).status).toBe(200);
    });

    it('rejects a valid token once the account no longer exists', async () => {
      const headers = authHeader(userId);
      await db('users').where({ id: userId }).delete();
      expect((await me(headers)).status).toBe(401);
    });

    it('does not accept API keys for dashboard-only routes', async () => {
      expect((await me({ 'x-api-key': 'cn_live_whatever' })).status).toBe(401);
    });
  });
});
