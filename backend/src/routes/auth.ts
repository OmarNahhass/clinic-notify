import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import Joi from 'joi';
import rateLimit from 'express-rate-limit';
import { db } from '../services/database';
import { logError, logSecurityEvent } from '../config/logger';
import { recordAudit } from '../services/audit';
import { buildPasswordResetEmail } from '../services/accountEmails';
import { findUsableLink, issueAccountLink, RESET_LINK_MINUTES, retireAccountLinks } from '../services/accountLinks';
import { getEmailSender } from '../services/notification/senders';
import { authenticate, signAccessToken, generateApiKey, requireAdmin } from '../middleware/auth';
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
import { toUser, UserRow } from '../models/User';
import { optionalPhoneRule } from '../services/phone';
import { PROVINCES } from '../services/notification/holidays';

// ============================================
// AUTH ROUTES  (mounted at /api/v1/auth)
// ============================================
// Everyone logs in as themselves (a user of one clinic). Registering creates the clinic and its first admin.

const router = Router();

export const BCRYPT_ROUNDS = 12;

// ============================================
// RATE LIMITING (blocks password guessing)
// ============================================

const tooManyAttempts = (req: Request, _res: Response, next: (err: unknown) => void) => {
  logSecurityEvent('rate_limit_exceeded', { path: req.path, ip: req.ip });
  next(TooManyRequestsError('Too many attempts, please try again later'));
};

// Only failed logins count, so someone logging in normally is never locked out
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

// Counts every request, unlike login: each forgot-password request can send an email
const resetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: tooManyAttempts,
});

const accountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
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

// bcrypt only uses the first 72 bytes, so longer passwords would be silently truncated
export const passwordRule = Joi.string().min(12).max(72);

const registerSchema = Joi.object({
  name: Joi.string().trim().min(1).max(255).required(), // the clinic's name
  adminName: Joi.string().trim().min(1).max(255).default('Administrator'), // the person signing up
  email: Joi.string().trim().lowercase().email().max(255).required(),
  password: passwordRule.required(),
  ehrSystem: Joi.string().valid('epic', 'cerner', 'none').default('none'),
  phone: optionalPhoneRule(Joi), // the clinic's number, shown to patients
  province: Joi.string().valid(...PROVINCES, '').allow(null), // whose statutory holidays have no callbacks
  timezone: Joi.string()
    .default('America/New_York')
    .custom((value, helpers) => (isValidTimezone(value) ? value : helpers.error('any.invalid')))
    .messages({ 'any.invalid': '"timezone" must be a valid IANA timezone, e.g. America/Chicago' }),
}).prefs({ abortEarly: false });

const loginSchema = Joi.object({
  email: Joi.string().trim().lowercase().email().required(),
  password: Joi.string().required(),
}).prefs({ abortEarly: false });

const forgotSchema = Joi.object({
  email: Joi.string().trim().lowercase().email().required(),
}).prefs({ abortEarly: false });

const resetSchema = Joi.object({
  token: Joi.string().trim().max(200).required(),
  password: passwordRule.required(),
}).prefs({ abortEarly: false });

const changePasswordSchema = Joi.object({
  currentPassword: Joi.string().required(),
  newPassword: passwordRule.required(),
}).prefs({ abortEarly: false });

const confirmPasswordSchema = Joi.object({
  password: Joi.string().required(),
}).prefs({ abortEarly: false });

// Compared against when the email doesn't exist, so a wrong email takes as long as a wrong password
// (otherwise response time would reveal which emails have accounts)
// Computed once at startup (in the background) so the first unknown-email login isn't slower either
const dummyHashPromise = bcrypt.hash('dummy-password-for-timing', BCRYPT_ROUNDS);

const userAudit = (user: Pick<UserRow, 'id' | 'clinic_id'>, req: Request) =>
  ({ actorType: 'user' as const, actorId: user.id, clinicId: user.clinic_id, ipAddress: req.ip });

const loadClinic = async (clinicId: string) => {
  const clinic = await db<ClinicRow>('clinics').where({ id: clinicId }).first();
  if (!clinic) throw NotFoundError('Clinic not found');
  return clinic;
};

// ============================================
// POST /register - create a clinic and its first admin
// ============================================

router.post(
  '/register',
  registerLimiter,
  handleValidationError(registerSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { name, adminName, email, password, ehrSystem, timezone, phone, province } = (req as any).validatedBody;

    const existing = await db('users').where({ email }).first('id');
    if (existing) throw ConflictError('An account with this email already exists');

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const apiKey = generateApiKey();

    let created: { clinic: ClinicRow; user: UserRow };
    try {
      // Clinic, admin and audit records are saved together, or none are
      created = await db.transaction(async (trx) => {
        const [clinic] = await trx<ClinicRow>('clinics')
          .insert({ name, email, phone: phone || null, province: province || null, api_key_hash: apiKey.hash, api_key_prefix: apiKey.prefix, ehr_system: ehrSystem, timezone })
          .returning('*');
        const [user] = await trx<UserRow>('users')
          .insert({ clinic_id: clinic.id, email, name: adminName, role: 'admin', password_hash: passwordHash, last_login_at: new Date() })
          .returning('*');

        await recordAudit({ ...userAudit(user, req), action: 'create', resource: 'clinic', resourceId: clinic.id,
          newValue: { ehr_system: clinic.ehr_system, timezone: clinic.timezone } }, trx);
        await recordAudit({ ...userAudit(user, req), action: 'create', resource: 'user', resourceId: user.id,
          newValue: { role: 'admin' } }, trx);
        return { clinic, user };
      });
    } catch (err: any) {
      // Two signups with the same email at the same moment
      if (err.code === '23505') throw ConflictError('An account with this email already exists');
      throw err;
    }

    res.status(201).json({
      token: signAccessToken(created.user.id),
      apiKey: apiKey.key, // shown only this once; we store just its hash
      clinic: toClinic(created.clinic),
      user: toUser(created.user),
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

    const user = await db<UserRow>('users').where({ email }).first();
    const passwordOk = await bcrypt.compare(password, user?.password_hash ?? (await dummyHashPromise));

    // Deactivated people and invitations not yet accepted get the same answer as a wrong password
    if (!user || !user.password_hash || !passwordOk || user.deactivated_at) {
      logSecurityEvent('failed_login', { email, ip: req.ip });
      throw UnauthorizedError('Invalid email or password');
    }

    const [updated] = await db<UserRow>('users').where({ id: user.id }).update({ last_login_at: new Date() }).returning('*');
    await recordAudit({ ...userAudit(user, req), action: 'login', resource: 'user', resourceId: user.id });

    res.json({
      token: signAccessToken(user.id),
      clinic: toClinic(await loadClinic(user.clinic_id)),
      user: toUser(updated),
    });
  })
);

// ============================================
// GET /me - who is signed in, and their clinic
// ============================================

router.get(
  '/me',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const user = await db<UserRow>('users').where({ id: req.auth!.userId }).first();
    if (!user) throw NotFoundError('User not found');
    res.json({ clinic: toClinic(await loadClinic(user.clinic_id)), user: toUser(user) });
  })
);

// ============================================
// PASSWORD RESET (also how invited staff set their first password)
// ============================================
//   POST /forgot-password  { email }            -> 202, always (never reveals whether the email has an account)
//   POST /reset-password   { token, password }  -> 204; logs out every existing session of that person

const RESET_EMAIL_COOLDOWN_MS = 2 * 60_000; // one email per person per 2 minutes, so the form can't flood an inbox

// Runs after the response is sent, so known and unknown emails take the same time to answer
const sendResetLink = async (email: string, ip: string | undefined) => {
  const user = await db<UserRow>('users').where({ email }).whereNull('deactivated_at').first();
  if (!user) return;

  const recent = await db('password_reset_tokens')
    .where({ user_id: user.id })
    .where('created_at', '>', new Date(Date.now() - RESET_EMAIL_COOLDOWN_MS))
    .first('id');
  if (recent) return;

  const url = await db.transaction(async (trx) => {
    const link = await issueAccountLink(trx, user.id, 'reset');
    await recordAudit({ action: 'create', resource: 'user', resourceId: user.id, actorType: 'system', actorId: 'password-reset',
      clinicId: user.clinic_id, newValue: { reset_link_sent: true }, ipAddress: ip }, trx);
    return link;
  });

  const clinic = await loadClinic(user.clinic_id);
  await getEmailSender().sendEmail(user.email, buildPasswordResetEmail(clinic.name, url, RESET_LINK_MINUTES));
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
      const link = await findUsableLink(trx, token);
      const user = link && await trx<UserRow>('users').where({ id: link.user_id }).whereNull('deactivated_at').first();
      if (!link || !user) {
        logSecurityEvent('invalid_password_reset_token', { ip: req.ip });
        throw BadRequestError('This link is invalid or has expired. Ask for a new one.');
      }

      await trx('users').where({ id: user.id }).update({ password_hash: passwordHash, password_changed_at: new Date() });
      await retireAccountLinks(trx, user.id);
      await recordAudit({ ...userAudit(user, req), action: 'update', resource: 'user', resourceId: user.id,
        newValue: { credential: 'password', method: link.purpose === 'invite' ? 'invite_accepted' : 'reset_link', sessions_revoked: true } }, trx);
    });

    res.sendStatus(204);
  })
);

// ============================================
// SIGNED-IN ACCOUNT CHANGES (dashboard)
// ============================================
//   PUT  /password  { currentPassword, newPassword } -> { token }  your other sessions are logged out
//   POST /api-key   { password }                      -> { apiKey, clinic }  admins only; the old key stops at once
// Both ask for the current password again, so an unattended, logged-in screen isn't enough.
// A wrong password is a 422 on that field, not a 401, which would end the session that is asking.

const checkPassword = async (req: Request, password: string, field: string) => {
  const user = await db<UserRow>('users').where({ id: req.auth!.userId }).first();
  if (!user || !user.password_hash) throw NotFoundError('User not found');
  if (!(await bcrypt.compare(password, user.password_hash))) {
    logSecurityEvent('failed_password_confirmation', { userId: user.id, ip: req.ip });
    throw ValidationError('Password is incorrect', [{ field, message: 'Password is incorrect' }]);
  }
  return user;
};

router.put(
  '/password',
  accountLimiter,
  authenticate(['jwt']),
  handleValidationError(changePasswordSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const { currentPassword, newPassword } = (req as any).validatedBody;
    const user = await checkPassword(req, currentPassword, 'currentPassword');
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

    await db.transaction(async (trx) => {
      await trx('users').where({ id: user.id }).update({ password_hash: passwordHash, password_changed_at: new Date() });
      await retireAccountLinks(trx, user.id);
      await recordAudit({ ...userAudit(user, req), action: 'update', resource: 'user', resourceId: user.id,
        newValue: { credential: 'password', method: 'signed_in', sessions_revoked: true } }, trx);
    });

    // The caller's own token predates the change too, so hand back a fresh one
    res.json({ token: signAccessToken(user.id) });
  })
);

router.post(
  '/api-key',
  accountLimiter,
  authenticate(['jwt']),
  requireAdmin,
  handleValidationError(confirmPasswordSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const user = await checkPassword(req, (req as any).validatedBody.password, 'password');
    const clinic = await loadClinic(user.clinic_id);
    const apiKey = generateApiKey();

    const updated = await db.transaction(async (trx) => {
      const [saved] = await trx<ClinicRow>('clinics').where({ id: clinic.id })
        .update({ api_key_hash: apiKey.hash, api_key_prefix: apiKey.prefix }).returning('*');
      await recordAudit({ ...userAudit(user, req), action: 'update', resource: 'clinic', resourceId: clinic.id,
        oldValue: { key_prefix: clinic.api_key_prefix }, newValue: { key_prefix: apiKey.prefix } }, trx);
      return saved;
    });

    res.json({ apiKey: apiKey.key, clinic: toClinic(updated) }); // shown only this once, like at registration
  })
);

export default router;
