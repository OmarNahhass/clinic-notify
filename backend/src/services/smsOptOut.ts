import { Knex } from 'knex';
import { db } from './database';
import { hashIdentifier } from './crypto';
import { recordAudit } from './audit';

// ============================================
// SMS OPT-OUT (STOP / START)
// ============================================
// Phones are stored encrypted with a random IV, so they can't be looked up; opt-outs are matched by a
// keyed hash of the E.164 number instead. The "phone:" prefix keeps these hashes apart from EHR id hashes.

// The keywords carriers and Twilio treat as opt-out / opt-in, plus the French ones our French texts ask for
// ("Repondez ARRET"). Twilio doesn't block texts after ARRET by itself; the scheduler's opt-out check does.
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'OPTOUT', 'REVOKE', 'ARRET', 'ARRÊT']);
const START_WORDS = new Set(['START', 'UNSTOP', 'YES']);

export type OptOutSource = 'reply' | 'carrier';

// "+1 (202) 555-0142" and "+12025550142" are the same number
export const phoneHash = (phone: string) => hashIdentifier(`phone:+${phone.replace(/\D/g, '')}`);

// The whole message must be the keyword ("stop", " Stop. "), as carriers do; "please don't stop" isn't one
export const keywordOf = (body: string): 'stop' | 'start' | null => {
  const word = body.trim().replace(/[.!]+$/, '').toUpperCase();
  if (STOP_WORDS.has(word)) return 'stop';
  if (START_WORDS.has(word)) return 'start';
  return null;
};

const ACTOR = { actorType: 'system' as const, actorId: 'sms-opt-out' };

export const recordOptOut = async (phone: string, source: OptOutSource, trx?: Knex.Transaction) => {
  const hash = phoneHash(phone);
  const inserted = await (trx ?? db)('sms_opt_outs').insert({ phone_hash: hash, source }).onConflict('phone_hash').ignore().returning('phone_hash');
  // Not tied to one clinic, so no clinicId; the hash is not stored in the audit (redact() would hide it anyway)
  if (inserted.length > 0) await recordAudit({ ...ACTOR, action: 'create', resource: 'sms_opt_out', newValue: { source } }, trx);
};

export const recordOptIn = async (phone: string) => {
  const removed = await db('sms_opt_outs').where({ phone_hash: phoneHash(phone) }).delete();
  if (removed > 0) await recordAudit({ ...ACTOR, action: 'delete', resource: 'sms_opt_out', newValue: { source: 'reply' } });
};

export const isOptedOut = async (phone: string, trx?: Knex.Transaction): Promise<boolean> =>
  !!(await (trx ?? db)('sms_opt_outs').where({ phone_hash: phoneHash(phone) }).first('phone_hash'));

// For a page of patients at once: which of these phones opted out
export const optedOutPhones = async (phones: string[]): Promise<Set<string>> => {
  if (phones.length === 0) return new Set();
  const byHash = new Map(phones.map((p) => [phoneHash(p), p]));
  const rows = await db('sms_opt_outs').whereIn('phone_hash', [...byHash.keys()]).select('phone_hash');
  return new Set(rows.map((r) => byHash.get(r.phone_hash)!));
};
