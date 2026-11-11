import crypto from 'crypto';
import { Knex } from 'knex';
import { env } from '../config/env';

// ============================================
// ONE-TIME ACCOUNT LINKS (password reset, staff invitation)
// ============================================
// The emailed link holds a random token; only its SHA-256 is stored (a leaked table can't be used),
// it works once, and issuing a new link for a person retires their older ones.

export type LinkPurpose = 'reset' | 'invite';

export const RESET_LINK_MINUTES = 60;
export const INVITE_LINK_HOURS = 72;

export const hashLinkToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

// Returns the URL to email
export const issueAccountLink = async (trx: Knex.Transaction, userId: string, purpose: LinkPurpose): Promise<string> => {
  const token = crypto.randomBytes(32).toString('base64url');
  const minutes = purpose === 'invite' ? INVITE_LINK_HOURS * 60 : RESET_LINK_MINUTES;
  await retireAccountLinks(trx, userId);
  await trx('password_reset_tokens').insert({
    user_id: userId,
    purpose,
    token_hash: hashLinkToken(token),
    expires_at: new Date(Date.now() + minutes * 60_000),
  });
  const page = purpose === 'invite' ? 'accept-invite' : 'reset-password';
  return `${env.APP_URL}/${page}?token=${encodeURIComponent(token)}`;
};

// After a password is set or changed, or the person is deactivated, no outstanding link should work
export const retireAccountLinks = (trx: Knex.Transaction, userId: string) =>
  trx('password_reset_tokens').where({ user_id: userId }).whereNull('used_at').update({ used_at: new Date() });

// The link's user id if it is valid (locked until the transaction ends), else null
export const findUsableLink = async (trx: Knex.Transaction, token: string): Promise<{ id: string; user_id: string; purpose: LinkPurpose } | null> =>
  (await trx('password_reset_tokens')
    .where({ token_hash: hashLinkToken(token) })
    .whereNull('used_at')
    .where('expires_at', '>', new Date())
    .forUpdate()
    .first('id', 'user_id', 'purpose')) ?? null;
