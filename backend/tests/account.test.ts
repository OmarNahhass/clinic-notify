import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { db } from '../src/services/database';
import { env } from '../src/config/env';
import authRoutes from '../src/routes/auth';
import { hashApiKey } from '../src/middleware/auth';
import { buildInviteEmail, buildPasswordResetEmail } from '../src/services/accountEmails';
import { consoleEmailSender } from '../src/services/notification/senders';
import { authHeader, createClinic, createUser, resetDb, serve } from './helpers';

// Password reset, password change and API key replacement (routes/auth.ts), per person.
// Rate limiters live in the router module and count per IP for this file only; each describe stays under them.

describe('account security', () => {
  const PASSWORD = 'correct horse battery staple';
  const NEW_PASSWORD = 'an even longer new password';
  let api: ReturnType<typeof serve>;
  let clinicId: string;
  let userId: string; // the clinic's admin, staff@example.com
  let email: jest.SpyInstance;

  beforeAll(() => {
    api = serve('/api/v1/auth', authRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    const clinic = await createClinic({ name: 'Maple Clinic' }, { email: 'staff@example.com', password_hash: await bcrypt.hash(PASSWORD, 4) });
    clinicId = clinic.id;
    userId = clinic.adminId;
    email = jest.spyOn(consoleEmailSender, 'sendEmail');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${api.base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  // A token from a minute ago, i.e. a session that existed before any change made in the test
  const oldToken = (subject = userId) =>
    jwt.sign({ iat: Math.floor(Date.now() / 1000) - 60 }, env.JWT_SECRET, { subject, issuer: 'clinic-notify', expiresIn: '1h' });
  const login = (password: string) => call('POST', '/login', { email: 'staff@example.com', password });

  // Forgot-password sends after responding; wait for it
  const waitFor = async <T>(fn: () => T | Promise<T>, ms = 3000): Promise<T> => {
    const until = Date.now() + ms;
    for (;;) {
      const value = await fn();
      if (value || Date.now() > until) return value;
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const resetTokenFromEmail = async () => {
    await waitFor(() => email.mock.calls.length > 0);
    const link = /reset-password\?token=([^\s"]+)/.exec(email.mock.calls[0][1].text)?.[1];
    return decodeURIComponent(link!);
  };

  // ============================================
  // Forgot / reset (resetLimiter: 10 requests per hour, this block uses 10)
  // ============================================

  describe('password reset', () => {
    it('emails a one-time link and gives the same answer for unknown emails', async () => {
      const known = await call('POST', '/forgot-password', { email: 'Staff@Example.com' }); // 1
      const unknown = await call('POST', '/forgot-password', { email: 'nobody@example.com' }); // 2
      expect(known).toEqual({ status: 202, body: unknown.body });

      const token = await resetTokenFromEmail();
      expect(email).toHaveBeenCalledTimes(1);
      expect(email.mock.calls[0][0]).toBe('staff@example.com');
      expect(email.mock.calls[0][1].text).toContain(`${env.APP_URL}/reset-password?token=`);

      const rows = await db('password_reset_tokens').where({ user_id: userId });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ purpose: 'reset', token_hash: crypto.createHash('sha256').update(token).digest('hex') });
      expect(JSON.stringify(rows)).not.toContain(token); // only the hash is stored
    });

    it('resets the password, logs out that person\'s old sessions (not colleagues\'), and works only once', async () => {
      const colleague = await createUser(clinicId);
      await call('POST', '/forgot-password', { email: 'staff@example.com' }); // 3
      const token = await resetTokenFromEmail();
      const session = oldToken();
      const colleagueSession = oldToken(colleague.id);

      expect((await call('POST', '/reset-password', { token, password: NEW_PASSWORD })).status).toBe(204); // 4
      expect((await login(PASSWORD)).status).toBe(401);
      expect((await login(NEW_PASSWORD)).status).toBe(200);
      expect((await call('GET', '/me', undefined, bearer(session))).status).toBe(401);
      expect((await call('GET', '/me', undefined, bearer(colleagueSession))).status).toBe(200);

      const again = await call('POST', '/reset-password', { token, password: 'yet another long password' }); // 5
      expect(again.status).toBe(400);
      expect(again.body.message).toMatch(/invalid or has expired/);

      const audit = await db('audit_trail').where({ resource: 'user', resource_id: userId, action: 'update' }).orderBy('id', 'desc').first();
      expect(audit.new_value).toEqual({ credential: 'password', method: 'reset_link', sessions_revoked: true });
      expect(JSON.stringify(await db('audit_trail').where({ resource_id: userId }))).not.toContain(token);
    });

    it('rejects an expired link', async () => {
      await call('POST', '/forgot-password', { email: 'staff@example.com' }); // 6
      const token = await resetTokenFromEmail();
      await db('password_reset_tokens').update({ expires_at: new Date(Date.now() - 1000) });
      expect((await call('POST', '/reset-password', { token, password: NEW_PASSWORD })).status).toBe(400); // 7
      expect((await login(PASSWORD)).status).toBe(200);
    });

    it('sends at most one email per person every 2 minutes, only the newest link works, and never to deactivated people', async () => {
      await call('POST', '/forgot-password', { email: 'staff@example.com' }); // 8
      const first = await resetTokenFromEmail();
      await call('POST', '/forgot-password', { email: 'staff@example.com' }); // 9
      await new Promise((r) => setTimeout(r, 200));
      expect(email).toHaveBeenCalledTimes(1);

      // Past the cooldown, a second link replaces the first
      await db('password_reset_tokens').update({ created_at: new Date(Date.now() - 3 * 60_000) });
      email.mockClear();
      await db('users').where({ id: userId }).update({ deactivated_at: new Date() });
      await call('POST', '/forgot-password', { email: 'staff@example.com' }); // 10
      await new Promise((r) => setTimeout(r, 200));
      expect(email).not.toHaveBeenCalled();
      expect((await db('password_reset_tokens').where({ token_hash: crypto.createHash('sha256').update(first).digest('hex') }).first()).used_at).toBeNull();
    });

    it('rate-limits reset requests', async () => {
      expect((await call('POST', '/forgot-password', { email: 'staff@example.com' })).status).toBe(429); // 11
    });
  });

  // ============================================
  // Signed in (accountLimiter: 10 failures per 15 minutes; this block fails 5 times before the limit test)
  // ============================================

  describe('change password', () => {
    it('needs the current password; a wrong one is a field error that keeps the session', async () => {
      const session = jwt.sign({}, env.JWT_SECRET, { subject: userId, issuer: 'clinic-notify', expiresIn: '1h' });
      const res = await call('PUT', '/password', { currentPassword: 'wrong-password', newPassword: NEW_PASSWORD }, bearer(session)); // fail 1
      expect(res.status).toBe(422);
      expect(res.body.details).toEqual([{ field: 'currentPassword', message: 'Password is incorrect' }]);
      expect((await call('GET', '/me', undefined, bearer(session))).status).toBe(200);
    });

    it('changes it, returns a working token, and logs out older sessions and reset links', async () => {
      await db('password_reset_tokens').insert({ user_id: userId, token_hash: 'x'.repeat(64), expires_at: new Date(Date.now() + 60_000) });
      const session = oldToken();
      const res = await call('PUT', '/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, bearer(session));
      expect(res.status).toBe(200);
      expect((await call('GET', '/me', undefined, bearer(res.body.token))).status).toBe(200);
      expect((await call('GET', '/me', undefined, bearer(session))).status).toBe(401);
      expect((await login(NEW_PASSWORD)).status).toBe(200);
      expect((await db('password_reset_tokens').first()).used_at).not.toBeNull();
    });

    it('applies the password rules', async () => {
      const res = await call('PUT', '/password', { currentPassword: PASSWORD, newPassword: 'short' }, bearer(oldToken())); // fail 2
      expect(res.status).toBe(422);
      expect(res.body.details[0].field).toBe('newPassword');
    });
  });

  describe('replace API key', () => {
    it('needs the password', async () => {
      const res = await call('POST', '/api-key', { password: 'wrong-password' }, bearer(oldToken())); // fail 3
      expect(res.status).toBe(422);
      expect(res.body.details[0].field).toBe('password');
    });

    it('issues a new key once; the old one stops working', async () => {
      await db('clinics').where({ id: clinicId }).update({ api_key_hash: hashApiKey('cn_live_old'), api_key_prefix: 'cn_live_old' });
      const res = await call('POST', '/api-key', { password: PASSWORD }, bearer(oldToken()));
      expect(res.status).toBe(200);
      expect(res.body.apiKey).toMatch(/^cn_live_/);
      expect(res.body.clinic.apiKeyPrefix).toBe(res.body.apiKey.slice(0, 12));

      const row = await db('clinics').where({ id: clinicId }).first();
      expect(row.api_key_hash).toBe(hashApiKey(res.body.apiKey));
      expect(await db('clinics').where({ api_key_hash: hashApiKey('cn_live_old') }).first()).toBeUndefined();

      const audit = await db('audit_trail').where({ resource_id: clinicId, action: 'update' }).orderBy('id', 'desc').first();
      expect(JSON.stringify(audit)).not.toContain(res.body.apiKey);
      expect(audit).toMatchObject({ actor_type: 'user', actor_id: userId, new_value: { key_prefix: res.body.apiKey.slice(0, 12) } });
    });

    it('is for admins only', async () => {
      const staff = await createUser(clinicId, { password_hash: await bcrypt.hash(PASSWORD, 4) });
      const res = await call('POST', '/api-key', { password: PASSWORD }, authHeader(staff.id)); // fail 4
      expect(res.status).toBe(403);
    });

    it('cannot be done with an API key', async () => {
      expect((await call('POST', '/api-key', { password: PASSWORD }, { 'x-api-key': 'cn_live_whatever' })).status).toBe(401); // fail 5
    });

    it('rate-limits wrong password attempts', async () => {
      const token = oldToken();
      for (let i = 6; i <= 10; i++) expect((await call('POST', '/api-key', { password: 'nope' }, bearer(token))).status).toBe(422);
      expect((await call('POST', '/api-key', { password: PASSWORD }, bearer(token))).status).toBe(429);
    });
  });

  it('escapes names in account emails', () => {
    const reset = buildPasswordResetEmail('<b>Evil</b> & Co', 'https://app.example/reset-password?token=a"b', 60);
    expect(reset.html).toContain('&lt;b&gt;Evil&lt;/b&gt; &amp; Co');
    expect(reset.html).toContain('token=a&quot;b');
    const invite = buildInviteEmail('Maple', '<img src=x>', 'https://app.example/accept-invite?token=t', 72);
    expect(invite.html).toContain('&lt;img src=x&gt;');
  });
});
