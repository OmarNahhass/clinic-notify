import { execFileSync } from 'child_process';
import path from 'path';
import express from 'express';
import { AddressInfo } from 'net';
import { db } from '../src/services/database';
import { env } from '../src/config/env';
import { errorHandler } from '../src/middleware/errorHandler';
import demoRoutes, { deleteExpiredDemoClinics, demoGuard, DEMO_TTL_HOURS } from '../src/routes/demo';
import notificationRoutes from '../src/routes/notifications';
import { createClinic, resetDb, serve } from './helpers';

// The public demo (DEMO_MODE): a fresh fake clinic per visitor, deleted after a day, and never a real message

// Each demo copy is six months of history and takes a few seconds to build, so Jest's usual 5 seconds isn't enough
jest.setTimeout(30_000);

const setDemoMode = (on: boolean) => { (env as { DEMO_MODE: boolean }).DEMO_MODE = on; };

describe('public demo', () => {
  let demo: ReturnType<typeof serve>;
  let notifications: ReturnType<typeof serve>;

  beforeAll(() => {
    demo = serve('/api/v1/demo', demoRoutes);
    notifications = serve('/api/v1/notifications', notificationRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    setDemoMode(true);
  });
  afterAll(async () => {
    setDemoMode(false);
    await demo.close();
    await notifications.close();
    await db.destroy();
  });

  const startSession = async (body: unknown = {}) => {
    const res = await fetch(`${demo.base}/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const callbacks = async (token: string) => {
    const res = await fetch(`${notifications.base}?pageSize=100`, { headers: { authorization: `Bearer ${token}` } });
    return (await res.json()) as any;
  };

  it('doesn\'t exist without DEMO_MODE', async () => {
    setDemoMode(false);
    expect((await startSession()).status).toBe(404);
  });

  it('gives each visitor their own logged-in copy of the demo clinic, which expires', async () => {
    const before = Date.now();
    const { status, body } = await startSession();
    expect(status).toBe(201);
    expect(body).toMatchObject({ token: expect.any(String), clinic: { name: 'Riverside Medical Centre', language: 'en' }, user: { role: 'admin' }, expiresInHours: DEMO_TTL_HOURS });

    const row = await db('clinics').where({ id: body.clinic.id }).first();
    const ttl = row.demo_expires_at.getTime() - before;
    expect(ttl).toBeGreaterThan((DEMO_TTL_HOURS - 0.1) * 3_600_000);
    expect(ttl).toBeLessThanOrEqual(DEMO_TTL_HOURS * 3_600_000 + 60_000);

    // Logged in for real: the token reads this copy's callbacks
    const list = await callbacks(body.token);
    expect(list.total).toBeGreaterThan(30);
  });

  it('two visitors never see each other\'s copy', async () => {
    const a = await startSession();
    const b = await startSession();
    expect(a.body.clinic.id).not.toBe(b.body.clinic.id);
    const idsA = new Set((await callbacks(a.body.token)).items.map((n: any) => n.id));
    const idsB = (await callbacks(b.body.token)).items.map((n: any) => n.id);
    expect(idsB.some((id: string) => idsA.has(id))).toBe(false);
  });

  it('can be the French clinic', async () => {
    const { body } = await startSession({ language: 'fr' });
    expect(body.clinic).toMatchObject({ name: 'Centre médical du Plateau', language: 'fr', province: 'QC' });
  });

  it('deletes expired copies, and never a real clinic', async () => {
    const { body } = await startSession();
    const real = await createClinic();
    expect(await deleteExpiredDemoClinics(new Date())).toBe(0); // not expired yet

    const later = new Date(Date.now() + (DEMO_TTL_HOURS + 1) * 3_600_000);
    expect(await deleteExpiredDemoClinics(later)).toBe(1);
    expect(await db('clinics').where({ id: body.clinic.id }).first()).toBeUndefined();
    expect(await db('patients').where({ clinic_id: body.clinic.id }).first()).toBeUndefined(); // everything in it went too
    expect(await db('clinics').where({ id: real.id }).first()).toBeDefined();
  });

  it('turns off sign-up and the emailed password reset, and nothing else', async () => {
    const app = express();
    app.use(demoGuard);
    app.all('*', (_req, res) => { res.status(200).json({ ok: true }); });
    app.use(errorHandler);
    const server = app.listen(0);
    const base = `http://localhost:${(server.address() as AddressInfo).port}/api/v1`;
    const post = async (p: string) => (await fetch(`${base}${p}`, { method: 'POST' })).status;
    try {
      expect(await post('/auth/register')).toBe(403);
      expect(await post('/auth/forgot-password')).toBe(403);
      expect(await post('/auth/reset-password')).toBe(403);
      expect(await post('/auth/login')).toBe(200);
      expect(await post('/orders')).toBe(200);
      setDemoMode(false);
      expect(await post('/auth/register')).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('DEMO_MODE configuration', () => {
  // Loads config/env.ts in a separate process with the given variables, and reports whether it starts
  const startsWith = (vars: Record<string, string>) => {
    const script = `try { require('./src/config/env'); console.log('STARTED') } catch (e) { console.log('REFUSED: ' + e.message) }`;
    return execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', script], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', QUIET_ENV_WARNING: '1',
        // Blank values win over backend/.env (dotenv never overrides), so a developer's own keys can't leak in
        TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_PHONE_NUMBER: '', SENDGRID_API_KEY: '', SENDGRID_FROM_EMAIL: '',
        PUBLIC_BASE_URL: '',
        ...vars,
      },
      encoding: 'utf8',
    }).trim().split('\n').pop()!;
  };
  const production = {
    NODE_ENV: 'production', DATABASE_URL: 'postgresql://x@localhost/x', JWT_SECRET: 'x'.repeat(40),
    ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), APP_URL: 'https://demo.example.com', CORS_ORIGIN: 'https://demo.example.com',
  };

  it('a production demo starts without any SMS or email provider', () => {
    expect(startsWith({ ...production, DEMO_MODE: 'true' })).toBe('STARTED');
  }, 30_000);

  it('refuses to start if any provider is configured, so it can never send a real message', () => {
    expect(startsWith({ ...production, DEMO_MODE: 'true', SENDGRID_API_KEY: 'SG.something' })).toMatch(/^REFUSED: .*SENDGRID_API_KEY/);
    expect(startsWith({ DEMO_MODE: 'true', TWILIO_ACCOUNT_SID: 'AC123' })).toMatch(/^REFUSED: .*TWILIO_ACCOUNT_SID/); // in development too
  }, 30_000);

  it('real production still requires the providers', () => {
    expect(startsWith(production)).toMatch(/^REFUSED: .*Missing critical .*TWILIO_ACCOUNT_SID/);
  }, 30_000);
});
