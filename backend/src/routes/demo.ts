import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { db } from '../services/database';
import { env } from '../config/env';
import { logError, logInfo } from '../config/logger';
import { signAccessToken } from '../middleware/auth';
import { asyncHandler, ForbiddenError, NotFoundError, TooManyRequestsError } from '../middleware/errorHandler';
import { seedDemoClinic } from '../demo/seed';
import { ClinicRow, toClinic } from '../models/Clinic';
import { toUser, UserRow } from '../models/User';

// ============================================
// PUBLIC DEMO  (DEMO_MODE only; mounted at /api/v1/demo)
// ============================================
//   POST /session   build a fresh fake clinic for this visitor and log them in as its admin
//
// Each visitor gets their own copy, so nobody sees what another visitor typed, and nobody can lock others
// out. Copies are deleted DEMO_TTL_HOURS after they're made. Without DEMO_MODE these routes don't exist.
// DEMO_MODE also refuses to start with any SMS or email provider configured (config/env.ts): the demo
// can never send a real message.

const router = Router();

export const DEMO_TTL_HOURS = 24;
export const MAX_DEMO_CLINICS = 300; // a cap on database growth if someone hammers the button

const sessionLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, _res, next) => next(TooManyRequestsError('Too many demo copies from this address. Try again in an hour.')),
});

router.post(
  '/session',
  (req: Request, _res: Response, next: NextFunction) => (env.DEMO_MODE ? next() : next(NotFoundError())),
  sessionLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const [{ count }] = await db('clinics').whereNotNull('demo_expires_at').count<{ count: string }[]>('* as count');
    if (Number(count) >= MAX_DEMO_CLINICS) throw TooManyRequestsError('The demo is busy right now. Please try again later.');

    const id = crypto.randomBytes(6).toString('hex');
    const french = req.body?.language === 'fr';
    const seeded = await seedDemoClinic({
      french,
      loginEmail: `demo-${id}@example.com`,
      password: crypto.randomBytes(24).toString('base64url'), // never shown: the visitor is logged in directly
      emailTag: `+${id}`,
      clinicEmail: `clinic-${id}@example.com`,
    });
    await db('clinics').where({ id: seeded.clinicId })
      .update({ demo_expires_at: new Date(Date.now() + DEMO_TTL_HOURS * 3_600_000) });

    const clinic = await db<ClinicRow>('clinics').where({ id: seeded.clinicId }).first();
    const user = await db<UserRow>('users').where({ id: seeded.adminId }).first();
    logInfo('Demo copy created', { clinicId: seeded.clinicId, french });
    res.status(201).json({ token: signAccessToken(seeded.adminId), clinic: toClinic(clinic!), user: toUser(user!), expiresInHours: DEMO_TTL_HOURS });
  })
);

// Things that make no sense in a demo where nothing is real: signing up a "real" clinic, and the
// emailed password-reset flow (no email is sent).
export const demoGuard = (req: Request, _res: Response, next: NextFunction) => {
  if (!env.DEMO_MODE) return next();
  const blocked = req.method === 'POST' && ['/api/v1/auth/register', '/api/v1/auth/forgot-password', '/api/v1/auth/reset-password'].includes(req.path);
  return blocked ? next(ForbiddenError('Turned off in the public demo')) : next();
};

// Deletes expired demo copies; everything in them goes with them (cascades), except the append-only audit trail
export const deleteExpiredDemoClinics = async (now = new Date()) =>
  db('clinics').whereNotNull('demo_expires_at').andWhere('demo_expires_at', '<', now).delete();

export const startDemoCleanup = (intervalMs = 15 * 60_000): (() => void) => {
  const tick = () => deleteExpiredDemoClinics()
    .then((n) => { if (n > 0) logInfo('Expired demo copies deleted', { count: n }); })
    .catch((err) => logError('Demo cleanup failed', err));
  const timer = setInterval(tick, intervalMs);
  void tick();
  return () => clearInterval(timer);
};

export default router;
