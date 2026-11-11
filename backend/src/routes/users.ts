import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { logError } from '../config/logger';
import { auditRequest } from '../services/audit';
import { buildInviteEmail } from '../services/accountEmails';
import { INVITE_LINK_HOURS, issueAccountLink, retireAccountLinks } from '../services/accountLinks';
import { getEmailSender } from '../services/notification/senders';
import { authenticate, requireAdmin } from '../middleware/auth';
import { asyncHandler, ConflictError, NotFoundError, TooManyRequestsError, ValidationError } from '../middleware/errorHandler';
import { toUser, UserRow, userStatus } from '../models/User';

// ============================================
// STAFF ROUTES  (mounted at /api/v1/users)  admins only
// ============================================
//   GET   /                 everyone in the clinic
//   POST  /                 { email, name, role }   invite someone: emails them a link to set their password
//   PATCH /:id              { name?, role?, active? }
//   POST  /:id/invite       send the invitation again
// A clinic always keeps at least one active admin, so it can never be locked out of its own account.

const router = Router();
router.use(authenticate(['jwt']), requireAdmin);

const INVITE_COOLDOWN_MS = 2 * 60_000;

const inviteSchema = Joi.object({
  email: Joi.string().trim().lowercase().email().max(255).required(),
  name: Joi.string().trim().min(1).max(255).required(),
  role: Joi.string().valid('admin', 'staff').default('staff'),
}).prefs({ abortEarly: false });

const updateSchema = Joi.object({
  name: Joi.string().trim().min(1).max(255),
  role: Joi.string().valid('admin', 'staff'),
  active: Joi.boolean(),
}).min(1).prefs({ abortEarly: false });

const validate = <T>(schema: Joi.ObjectSchema, body: unknown): T => {
  const { error, value } = schema.validate(body);
  if (error) throw ValidationError('Validation failed', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));
  return value as T;
};

// Same 404 for another clinic's user as for one that doesn't exist
const findOwnUser = async (req: Request, trx = db) => {
  const { error } = Joi.string().uuid().validate(req.params.id);
  if (error) throw NotFoundError('User not found');
  const user = await trx<UserRow>('users').where({ id: req.params.id, clinic_id: req.auth!.clinicId }).forUpdate().first();
  if (!user) throw NotFoundError('User not found');
  return user;
};

// Emails the invitation after the transaction commits; a failed email is logged, and can be resent from the dashboard
const sendInvite = async (req: Request, user: UserRow, url: string) => {
  const [clinic, inviter] = await Promise.all([
    db('clinics').where({ id: user.clinic_id }).first('name'),
    db('users').where({ id: req.auth!.userId }).first('name'),
  ]);
  await getEmailSender().sendEmail(user.email, buildInviteEmail(clinic.name, inviter.name, url, INVITE_LINK_HOURS))
    .catch((err) => logError('Invitation email failed', err, { userId: user.id }));
};

router.get(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const users = await db<UserRow>('users').where({ clinic_id: req.auth!.clinicId }).orderBy('name').orderBy('email');
    res.json({ users: users.map(toUser) });
  })
);

router.post(
  '/',
  asyncHandler(async (req: Request, res: Response) => {
    const { email, name, role } = validate<{ email: string; name: string; role: 'admin' | 'staff' }>(inviteSchema, req.body);
    if (await db('users').where({ email }).first('id')) throw ConflictError('This email already has a Clinic Notify account');

    let created: { user: UserRow; url: string };
    try {
      created = await db.transaction(async (trx) => {
        const [user] = await trx<UserRow>('users').insert({ clinic_id: req.auth!.clinicId, email, name, role }).returning('*');
        const url = await issueAccountLink(trx, user.id, 'invite');
        await auditRequest(req, { action: 'create', resource: 'user', resourceId: user.id, newValue: { role, invited: true } }, trx);
        return { user, url };
      });
    } catch (err: any) {
      if (err.code === '23505') throw ConflictError('This email already has a Clinic Notify account');
      throw err;
    }

    await sendInvite(req, created.user, created.url);
    res.status(201).json({ user: toUser(created.user) });
  })
);

router.patch(
  '/:id',
  asyncHandler(async (req: Request, res: Response) => {
    const changes = validate<{ name?: string; role?: 'admin' | 'staff'; active?: boolean }>(updateSchema, req.body);

    const updated = await db.transaction(async (trx) => {
      const user = await findOwnUser(req, trx);
      const wasActiveAdmin = user.role === 'admin' && !user.deactivated_at;
      const staysActiveAdmin = (changes.role ?? user.role) === 'admin' && (changes.active ?? !user.deactivated_at);

      if (wasActiveAdmin && !staysActiveAdmin) {
        // Lock every admin row of the clinic, so two admins can't demote each other at the same moment
        const otherAdmins = await trx('users')
          .where({ clinic_id: user.clinic_id, role: 'admin' })
          .whereNull('deactivated_at')
          .whereNot({ id: user.id })
          .forUpdate()
          .select('id');
        if (otherAdmins.length === 0) {
          throw ValidationError('A clinic needs at least one active admin', [
            { field: changes.active === false ? 'active' : 'role', message: 'Make someone else an admin first' },
          ]);
        }
      }

      const update: Partial<UserRow> = {};
      if (changes.name !== undefined) update.name = changes.name;
      if (changes.role !== undefined) update.role = changes.role;
      if (changes.active === false && !user.deactivated_at) {
        update.deactivated_at = new Date();
        // Log them out everywhere for good: reactivating later must not revive old sessions
        update.password_changed_at = update.deactivated_at;
      }
      if (changes.active === true && user.deactivated_at) update.deactivated_at = null;
      if (Object.keys(update).length === 0) return user;

      const [saved] = await trx<UserRow>('users').where({ id: user.id }).update(update).returning('*');
      // A deactivated person's outstanding invite or reset link must not let them back in
      if (update.deactivated_at) await retireAccountLinks(trx, user.id);
      await auditRequest(req, { action: 'update', resource: 'user', resourceId: user.id,
        // staff_name, not name: redact() hides any field called "name", assuming a patient's
        oldValue: { staff_name: user.name, role: user.role, status: userStatus(user) },
        newValue: { staff_name: saved.name, role: saved.role, status: userStatus(saved) } }, trx);
      return saved;
    });

    res.json({ user: toUser(updated) });
  })
);

router.post(
  '/:id/invite',
  asyncHandler(async (req: Request, res: Response) => {
    const result = await db.transaction(async (trx) => {
      const user = await findOwnUser(req, trx);
      if (userStatus(user) !== 'invited') {
        throw ValidationError('Only pending invitations can be resent', [{ field: 'id', message: 'This person has already set a password' }]);
      }
      const recent = await trx('password_reset_tokens').where({ user_id: user.id })
        .where('created_at', '>', new Date(Date.now() - INVITE_COOLDOWN_MS)).first('id');
      if (recent) throw TooManyRequestsError('An invitation was just sent. Wait a couple of minutes before sending another.');

      const url = await issueAccountLink(trx, user.id, 'invite');
      await auditRequest(req, { action: 'update', resource: 'user', resourceId: user.id, newValue: { invite_resent: true } }, trx);
      return { user, url };
    });

    await sendInvite(req, result.user, result.url);
    res.json({ user: toUser(result.user) });
  })
);

export default router;
