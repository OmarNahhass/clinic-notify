import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import Joi from 'joi';
import rateLimit from 'express-rate-limit';
import { db } from '../services/database';
import { logSecurityEvent } from '../config/logger';
import { recordAudit } from '../services/audit';
import { authenticate, signAccessToken, generateApiKey } from '../middleware/auth';
import {
  asyncHandler,
  handleValidationError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
  UnauthorizedError,
} from '../middleware/errorHandler';
import { ClinicRow, toClinic } from '../models/Clinic';

// ============================================
// AUTH ROUTES  (mounted at /api/v1/auth)
// ============================================

const router = Router();

const BCRYPT_ROUNDS = 12;

// ============================================
// RATE LIMITING (blocks password guessing)
// ============================================

const tooManyAttempts = (req: Request, _res: Response, next: (err: unknown) => void) => {
  logSecurityEvent('rate_limit_exceeded', { path: req.path, ip: req.ip });
  next(TooManyRequestsError('Too many attempts, please try again later'));
};

// Only failed logins count, so a clinic logging in normally is never locked out
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: tooManyAttempts,
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: tooManyAttempts,
});

// ============================================
// VALIDATION
// ============================================

const isValidTimezone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const registerSchema = Joi.object({
  name: Joi.string().trim().min(1).max(255).required(),
  email: Joi.string().trim().lowercase().email().max(255).required(),
  // bcrypt only uses the first 72 bytes, so longer passwords would be silently truncated
  password: Joi.string().min(12).max(72).required(),
  ehrSystem: Joi.string().valid('epic', 'cerner', 'none').default('none'),
  timezone: Joi.string()
    .default('America/New_York')
    .custom((value, helpers) => (isValidTimezone(value) ? value : helpers.error('any.invalid')))
    .messages({ 'any.invalid': '"timezone" must be a valid IANA timezone, e.g. America/Chicago' }),
}).prefs({ abortEarly: false });

const loginSchema = Joi.object({
  email: Joi.string().trim().lowercase().email().required(),
  password: Joi.string().required(),
}).prefs({ abortEarly: false });

// Compared against when the email doesn't exist, so a wrong email takes as long as a wrong password
// (otherwise response time would reveal which emails have accounts)
// Computed once at startup (in the background) so the first unknown-email login isn't slower either
const dummyHashPromise = bcrypt.hash('dummy-password-for-timing', BCRYPT_ROUNDS);

// ============================================
// POST /register - create a clinic account
// ============================================

router.post(
  '/register',
  registerLimiter,
  handleValidationError(registerSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { name, email, password, ehrSystem, timezone } = (req as any).validatedBody;

    const existing = await db('clinics').where({ email }).first('id');
    if (existing) throw ConflictError('An account with this email already exists');

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const apiKey = generateApiKey();

    let row: ClinicRow;
    try {
      // Account and its audit record are saved together, or neither is
      row = await db.transaction(async (trx) => {
        const [created] = await trx<ClinicRow>('clinics')
          .insert({
            name,
            email,
            password_hash: passwordHash,
            api_key_hash: apiKey.hash,
            api_key_prefix: apiKey.prefix,
            ehr_system: ehrSystem,
            timezone,
          })
          .returning('*');

        await recordAudit(
          {
            action: 'create',
            resource: 'clinic',
            resourceId: created.id,
            actorType: 'clinic',
            actorId: created.id,
            clinicId: created.id,
            newValue: { ehr_system: created.ehr_system, timezone: created.timezone },
            ipAddress: req.ip,
          },
          trx
        );

        return created;
      });
    } catch (err: any) {
      // Two signups with the same email at the same moment
      if (err.code === '23505') throw ConflictError('An account with this email already exists');
      throw err;
    }

    res.status(201).json({
      token: signAccessToken(row.id),
      apiKey: apiKey.key, // shown only this once; we store just its hash
      clinic: toClinic(row),
    });
  })
);

// ============================================
// POST /login - email + password -> token
// ============================================

router.post(
  '/login',
  loginLimiter,
  handleValidationError(loginSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { email, password } = (req as any).validatedBody;

    const row = await db<ClinicRow>('clinics').where({ email }).first();
    const passwordOk = await bcrypt.compare(password, row?.password_hash ?? (await dummyHashPromise));

    if (!row || !passwordOk) {
      logSecurityEvent('failed_login', { email, ip: req.ip });
      // Same message either way, so attackers can't tell which emails exist
      throw UnauthorizedError('Invalid email or password');
    }

    await recordAudit({
      action: 'login',
      resource: 'clinic',
      resourceId: row.id,
      actorType: 'clinic',
      actorId: row.id,
      clinicId: row.id,
      ipAddress: req.ip,
    });

    res.json({
      token: signAccessToken(row.id),
      clinic: toClinic(row),
    });
  })
);

// ============================================
// GET /me - current clinic (dashboard)
// ============================================

router.get(
  '/me',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const row = await db<ClinicRow>('clinics').where({ id: req.auth!.clinicId }).first();
    if (!row) throw NotFoundError('Clinic not found');

    res.json({ clinic: toClinic(row) });
  })
);

export default router;
