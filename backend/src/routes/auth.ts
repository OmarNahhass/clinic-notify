import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import Joi from 'joi';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';
import { db } from '../services/database';
import { logError, logSecurityEvent } from '../config/logger';
import { recordAudit } from '../services/audit';
import { buildPasswordResetEmail } from '../services/accountEmails';
import { getEmailSender } from '../services/notification/senders';
import { authenticate, signAccessToken, generateApiKey } from '../middleware/auth';
import {
  asyncHandler,
  handleValidationError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
  UnauthorizedError,
  ValidationError,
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

// ============================================
// PASSWORD RESET
// ============================================
//   POST /forgot-password  { email }            -> 202, always (never reveals whether the email has an account)
//   POST /reset-password   { token, password }  -> 204; logs out every existing session
// The emailed link holds a random token; only its SHA-256 is stored, it works once, for RESET_LINK_MINUTES.

const RESET_LINK_MINUTES = 60;
const RESET_EMAIL_COOLDOWN_MS = 2 * 60_000; // one email per account per 2 minutes, so the form can't flood an inbox

const hashResetToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

const passwordRule = Joi.string().min(12).max(72); // same as registration: bcrypt only uses 72 bytes

// Counts every request, unlike login: each one can send an email
const resetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: tooManyAttempts,
});

const forgotSchema = Joi.object({
  email: Joi.string().trim().lowercase().email().required(),
}).prefs({ abortEarly: false });

const resetSchema = Joi.object({
  token: Joi.string().trim().max(200).required(),
  password: passwordRule.required(),
}).prefs({ abortEarly: false });

// Runs after the response is sent, so known and unknown emails take the same time to answer
const sendResetLink = async (email: string, ip: string | undefined) => {
  const clinic = await db<ClinicRow>('clinics').where({ email }).first('id', 'name', 'email');
  if (!clinic) return;

  const recent = await db('password_reset_tokens')
    .where({ clinic_id: clinic.id })
    .where('created_at', '>', new Date(Date.now() - RESET_EMAIL_COOLDOWN_MS))
    .first('id');
  if (recent) return;

  const token = crypto.randomBytes(32).toString('base64url');
  await db.transaction(async (trx) => {
    // Only the newest link works
    await trx('password_reset_tokens').where({ clinic_id: clinic.id }).whereNull('used_at').update({ used_at: new Date() });
    await trx('password_reset_tokens').insert({
      clinic_id: clinic.id,
      token_hash: hashResetToken(token),
      expires_at: new Date(Date.now() + RESET_LINK_MINUTES * 60_000),
    });
    await recordAudit({ action: 'create', resource: 'clinic', resourceId: clinic.id, actorType: 'system', actorId: 'password-reset',
      clinicId: clinic.id, newValue: { reset_link_sent: true }, ipAddress: ip }, trx);
  });

  const url = `${env.APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
  await getEmailSender().sendEmail(clinic.email, buildPasswordResetEmail(clinic.name, url, RESET_LINK_MINUTES));
};

router.post(
  '/forgot-password',
  resetLimiter,
  handleValidationError(forgotSchema),
  (req: Request, res: Response) => {
    const { email } = (req as any).validatedBody;
    sendResetLink(email, req.ip).catch((err) => logError('Password reset email failed', err));
    res.status(202).json({ message: 'If an account uses this email, a reset link is on its way.' });
  }
);

router.post(
  '/reset-password',
  resetLimiter,
  handleValidationError(resetSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { token, password } = (req as any).validatedBody;
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    await db.transaction(async (trx) => {
      const link = await trx('password_reset_tokens')
        .where({ token_hash: hashResetToken(token) })
        .whereNull('used_at')
        .where('expires_at', '>', new Date())
        .forUpdate()
        .first('id', 'clinic_id');
      if (!link) {
        logSecurityEvent('invalid_password_reset_token', { ip: req.ip });
        throw BadRequestError('This reset link is invalid or has expired. Ask for a new one.');
      }

      const now = new Date();
      await trx('clinics').where({ id: link.clinic_id }).update({ password_hash: passwordHash, password_changed_at: now });
      await trx('password_reset_tokens').where({ clinic_id: link.clinic_id }).whereNull('used_at').update({ used_at: now });
      await recordAudit({ action: 'update', resource: 'clinic', resourceId: link.clinic_id, actorType: 'clinic', actorId: link.clinic_id,
        clinicId: link.clinic_id, newValue: { credential: 'password', method: 'reset_link', sessions_revoked: true }, ipAddress: req.ip }, trx);
    });

    res.sendStatus(204);
  })
);

// ============================================
// SIGNED-IN ACCOUNT CHANGES (dashboard)
// ============================================
//   PUT  /password  { currentPassword, newPassword } -> { token }  other sessions are logged out
//   POST /api-key   { password }                      -> { apiKey, clinic }  the old key stops working at once
// Both ask for the current password again, so an unattended, logged-in screen isn't enough.
// A wrong password is a 422 on that field, not a 401, which would end the session that is asking.

const accountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: tooManyAttempts,
});

const changePasswordSchema = Joi.object({
  currentPassword: Joi.string().required(),
  newPassword: passwordRule.required(),
}).prefs({ abortEarly: false });

const confirmPasswordSchema = Joi.object({
  password: Joi.string().required(),
}).prefs({ abortEarly: false });

const checkPassword = async (req: Request, password: string, field: string) => {
  const row = await db<ClinicRow>('clinics').where({ id: req.auth!.clinicId }).first();
  if (!row) throw NotFoundError('Clinic not found');
  if (!(await bcrypt.compare(password, row.password_hash))) {
    logSecurityEvent('failed_password_confirmation', { clinicId: row.id, ip: req.ip });
    throw ValidationError('Password is incorrect', [{ field, message: 'Password is incorrect' }]);
  }
  return row;
};

router.put(
  '/password',
  accountLimiter,
  authenticate(['jwt']),
  handleValidationError(changePasswordSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { currentPassword, newPassword } = (req as any).validatedBody;
    const row = await checkPassword(req, currentPassword, 'currentPassword');
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

    await db.transaction(async (trx) => {
      const now = new Date();
      await trx('clinics').where({ id: row.id }).update({ password_hash: passwordHash, password_changed_at: now });
      await trx('password_reset_tokens').where({ clinic_id: row.id }).whereNull('used_at').update({ used_at: now });
      await recordAudit({ action: 'update', resource: 'clinic', resourceId: row.id, actorType: 'clinic', actorId: row.id,
        clinicId: row.id, newValue: { credential: 'password', method: 'signed_in', sessions_revoked: true }, ipAddress: req.ip }, trx);
    });

    // The caller's own token predates the change too, so hand back a fresh one
    res.json({ token: signAccessToken(row.id) });
  })
);

router.post(
  '/api-key',
  accountLimiter,
  authenticate(['jwt']),
  handleValidationError(confirmPasswordSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const row = await checkPassword(req, (req as any).validatedBody.password, 'password');
    const apiKey = generateApiKey();

    const updated = await db.transaction(async (trx) => {
      const [saved] = await trx<ClinicRow>('clinics').where({ id: row.id })
        .update({ api_key_hash: apiKey.hash, api_key_prefix: apiKey.prefix }).returning('*');
      await recordAudit({ action: 'update', resource: 'clinic', resourceId: row.id, actorType: 'clinic', actorId: row.id,
        clinicId: row.id, oldValue: { key_prefix: row.api_key_prefix }, newValue: { key_prefix: apiKey.prefix }, ipAddress: req.ip }, trx);
      return saved;
    });

    res.json({ apiKey: apiKey.key, clinic: toClinic(updated) }); // shown only this once, like at registration
  })
);

export default router;
