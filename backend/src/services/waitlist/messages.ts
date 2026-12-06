import { Knex } from 'knex';
import { db } from '../database';
import { decryptOptional } from '../crypto';
import { recordAudit } from '../audit';
import { env } from '../../config/env';
import { logError, logInfo } from '../../config/logger';
import { getEmailSender, getSmsSender, SendError } from '../notification/senders';
import { minutesUntilSendAllowed } from '../notification/scheduler';
import { isOptedOut, recordOptOut } from '../smsOptOut';
import { buildWaitlistEmail, buildWaitlistSms, WaitlistMessageKind } from './messageText';

// ============================================
// WAITING LIST MESSAGES: WHAT TO SEND, AND SENDING IT  (docs/WAITLIST.md, phase 4)
// ============================================
// Messages are queued in the same transaction as the change that causes them, and sent by the scheduler with
// the same safeguards as callback messages: quiet hours, retries, STOP opt-outs, an audit record per send.
// The link is read (decrypted) at send time, so a message never carries a link that was since replaced.
//
// Not too many messages: an estimate change is sent at most once a week per patient (a newer change replaces
// one still waiting to go out), "you're nearly next" once, and "do you still need this?" after 8 weeks without
// hearing from the patient. Messages that no longer apply when their time comes (the patient was booked, seen,
// left the list or was deleted) are cancelled instead of sent.

const ACTOR = { actorType: 'system' as const, actorId: 'waitlist-messages' };
const DAY_MS = 86_400_000;
const ESTIMATE_MESSAGE_GAP_DAYS = 7;
export const STILL_NEEDED_AFTER_DAYS = 56; // 8 weeks
const NEARLY_NEXT_WEEKS = 1;
const BATCH_SIZE = 50;
const TWILIO_UNSUBSCRIBED = 21610;
const OPTED_OUT_NOTE = 'sms: patient opted out of texts (replied STOP)';

// Which entry statuses each message still makes sense for
const STILL_APPLIES: Record<WaitlistMessageKind, string[]> = {
  joined: ['waiting', 'booked'],
  new_link: ['waiting', 'booked'],
  estimate_changed: ['waiting'],
  nearly_next: ['waiting'],
  booked: ['booked'],
  rebooked: ['booked'],
  still_needed: ['waiting'],
};

const channelsFor = (preferred: string | null): string[] =>
  preferred === 'both' ? ['sms', 'email'] : preferred === 'email' ? ['email'] : ['sms'];

// ============================================
// QUEUEING
// ============================================

export const queueWaitlistMessage = async (
  trx: Knex.Transaction,
  entry: { id: string; clinic_id: string; patient_id: string },
  kind: WaitlistMessageKind,
  data: Record<string, unknown> | null = null,
  scheduledFor: Date = new Date(),
) => {
  // A newer appointment time or link replaces one not yet sent, so the patient gets one message, not two
  if (kind === 'booked' || kind === 'rebooked') await cancelPending(trx, entry.id, ['booked', 'rebooked'], 'Replaced by a newer appointment time');
  if (kind === 'new_link') await cancelPending(trx, entry.id, ['joined', 'new_link'], 'Replaced by a newer link');
  const patient = await trx('patients').where({ id: entry.patient_id }).first('preferred_channel');
  await trx('waitlist_messages').insert({
    clinic_id: entry.clinic_id, entry_id: entry.id, kind, data, channels: channelsFor(patient?.preferred_channel ?? null), scheduled_for: scheduledFor,
  });
};

export const cancelPending = (trx: Knex.Transaction, entryId: string, kinds: WaitlistMessageKind[], why: string) =>
  trx('waitlist_messages').where({ entry_id: entryId, status: 'pending' }).whereIn('kind', kinds)
    .update({ status: 'cancelled', last_error: why, updated_at: new Date() });

export interface EstimateChangeForMessage {
  entryId: string;
  reason: string;
  lowWeeks: number;
  highWeeks: number;
}

// After a service's queue is recomputed: tell patients whose estimate really changed, and those nearly at the top
// (A patient who joins at the top of the list gets only "joined": their first estimate isn't a change.)
export const queueEstimateMessages = async (trx: Knex.Transaction, changes: EstimateChangeForMessage[], now: Date) => {
  for (const change of changes) {
    const entry = await trx('waitlist_entries').where({ id: change.entryId }).first('id', 'clinic_id', 'patient_id');

    // Moving to within a week of the top: "nearly next" says more than a new estimate, and is sent only once
    if (change.highWeeks <= NEARLY_NEXT_WEEKS) {
      const told = await trx('waitlist_messages').where({ entry_id: entry.id, kind: 'nearly_next' }).whereNot('status', 'cancelled').first('id');
      if (!told) {
        await cancelPending(trx, entry.id, ['estimate_changed'], 'Replaced by "nearly next"');
        await queueWaitlistMessage(trx, entry, 'nearly_next', null, now);
        continue;
      }
    }

    const data = { reason: change.reason, low: change.lowWeeks, high: change.highWeeks };
    const pending = await trx('waitlist_messages').where({ entry_id: change.entryId, kind: 'estimate_changed', status: 'pending' }).first('id');
    if (pending) {
      // Not sent yet: say the newest estimate instead, at the same time
      await trx('waitlist_messages').where({ id: pending.id }).update({ data, updated_at: now });
      continue;
    }
    const lastSent = await trx('waitlist_messages').where({ entry_id: change.entryId, kind: 'estimate_changed', status: 'sent' }).max('sent_at as at').first();
    const earliest = lastSent?.at ? new Date(new Date(lastSent.at).getTime() + ESTIMATE_MESSAGE_GAP_DAYS * DAY_MS) : now;
    await queueWaitlistMessage(trx, entry, 'estimate_changed', data, earliest > now ? earliest : now);
  }
};

// Patients who haven't confirmed (or joined) in 8 weeks, and haven't been asked since: ask if they still need it
export const queueStillNeededChecks = async (now = new Date()) => {
  const cutoff = new Date(now.getTime() - STILL_NEEDED_AFTER_DAYS * DAY_MS);
  return db.transaction(async (trx) => {
    const due: { id: string; clinic_id: string; patient_id: string }[] = await trx('waitlist_entries as e')
      .where('e.status', 'waiting').where('e.last_confirmed_at', '<', cutoff)
      .whereNotExists(trx('waitlist_messages as m').whereRaw('m.entry_id = e.id').where('m.kind', 'still_needed')
        .whereRaw('m.created_at > e.last_confirmed_at'))
      .forUpdate('e').skipLocked()
      .select('e.id', 'e.clinic_id', 'e.patient_id');
    for (const entry of due) await queueWaitlistMessage(trx, entry, 'still_needed', null, now);
    return due.length;
  });
};

// ============================================
// SENDING
// ============================================

export interface WaitlistSendSummary {
  sent: number;
  deferred: number;
  retrying: number;
  failed: number;
  cancelled: number;
}

export const processDueWaitlistMessages = async (now: Date = new Date()): Promise<WaitlistSendSummary> => {
  const summary: WaitlistSendSummary = { sent: 0, deferred: 0, retrying: 0, failed: 0, cancelled: 0 };

  await db.transaction(async (trx) => {
    const rows = await trx('waitlist_messages as m')
      .join('waitlist_entries as e', 'e.id', 'm.entry_id')
      .join('patients as p', 'p.id', 'e.patient_id')
      .join('clinics as c', 'c.id', 'm.clinic_id')
      .where('m.status', 'pending')
      .andWhere('m.scheduled_for', '<=', now)
      .orderBy('m.scheduled_for')
      .limit(BATCH_SIZE)
      .forUpdate('m')
      .skipLocked()
      .select(
        'm.id', 'm.clinic_id', 'm.entry_id', 'm.kind', 'm.data', 'm.channels', 'm.attempts',
        'e.status as entry_status', 'e.status_token_encrypted', 'e.booked_for',
        'p.id as patient_id', 'p.phone_encrypted', 'p.email_encrypted', 'p.deleted_at as patient_deleted_at',
        'c.name as clinic_name', 'c.timezone', 'c.phone as clinic_phone',
        db.raw('COALESCE(p.language, c.language) AS language'),
      );

    for (const row of rows) {
      const update = async (changes: Record<string, unknown>) => {
        await trx('waitlist_messages').where({ id: row.id }).update({ ...changes, updated_at: now });
        await recordAudit({ ...ACTOR, clinicId: row.clinic_id, action: 'update', resource: 'waitlist_entry', resourceId: row.entry_id,
          newValue: { waitlist_message_id: row.id, kind: row.kind, ...changes } }, trx);
      };

      const wait = minutesUntilSendAllowed(now, row.timezone);
      if (wait > 0) {
        await trx('waitlist_messages').where({ id: row.id }).update({ scheduled_for: new Date(now.getTime() + wait * 60_000) });
        summary.deferred++;
        continue;
      }

      const kind = row.kind as WaitlistMessageKind;
      const cancelWhy = row.patient_deleted_at ? 'Patient record deleted'
        : !STILL_APPLIES[kind].includes(row.entry_status) ? `No longer applies (patient is ${row.entry_status})`
          : (kind === 'booked' || kind === 'rebooked') && new Date(row.booked_for) <= now ? 'Appointment time already passed'
            : !row.status_token_encrypted ? 'No status link stored for this patient'
              : null;
      if (cancelWhy) {
        await update({ status: 'cancelled', last_error: cancelWhy });
        summary.cancelled++;
        continue;
      }

      const errors: string[] = [];
      const providerIds: string[] = [];
      let anyRetryable = false;
      let attempted = 0;
      let optedOut = false;

      try {
        const phone = decryptOptional(row.phone_encrypted);
        const email = decryptOptional(row.email_encrypted);
        const token = decryptOptional(row.status_token_encrypted)!;
        await recordAudit({ ...ACTOR, clinicId: row.clinic_id, action: 'read', resource: 'patient', resourceId: row.patient_id,
          newValue: { purpose: 'send_waitlist_message', waitlist_message_id: row.id } }, trx);

        const input = {
          kind, language: row.language, clinicName: row.clinic_name, clinicPhone: row.clinic_phone, timeZone: row.timezone,
          link: `${env.APP_URL}/status/${token}`,
          // The appointment time is always the current one, even if it moved after this message was queued
          data: kind === 'booked' || kind === 'rebooked' ? { bookedFor: new Date(row.booked_for).toISOString() } : row.data,
        };

        for (const channel of row.channels as string[]) {
          const to = channel === 'sms' ? phone : email;
          if (!to) continue;
          if (channel === 'sms' && await isOptedOut(to, trx)) {
            optedOut = true;
            continue;
          }
          attempted++;
          try {
            const result = channel === 'sms'
              ? await getSmsSender().sendSms(to, buildWaitlistSms(input))
              : await getEmailSender().sendEmail(to, buildWaitlistEmail(input));
            providerIds.push(result.providerMessageId);
          } catch (err) {
            if (!(err instanceof SendError)) throw err;
            if (channel === 'sms' && Number(err.code) === TWILIO_UNSUBSCRIBED) {
              await recordOptOut(to, 'carrier', trx);
              optedOut = true;
              continue;
            }
            errors.push(`${channel}: ${err.message}`);
            anyRetryable ||= err.retryable;
          }
        }
      } catch (err) {
        logError('Could not process waiting list message', err, { waitlistMessageId: row.id });
        errors.push('Internal error preparing message');
        anyRetryable = false;
      }

      const attempts = row.attempts + 1;
      const notes = optedOut ? [...errors, OPTED_OUT_NOTE] : errors;
      if (optedOut && providerIds.length === 0 && errors.length === 0) {
        await update({ status: 'cancelled', attempts, last_error: OPTED_OUT_NOTE });
        summary.cancelled++;
      } else if (attempted === 0 && errors.length === 0) {
        await update({ status: 'cancelled', attempts, last_error: 'No contact info for selected channels' });
        summary.cancelled++;
      } else if (providerIds.length > 0) {
        await update({ status: 'sent', attempts, sent_at: now, provider_message_id: providerIds[0], last_error: notes.length > 0 ? notes.join('; ') : null });
        summary.sent++;
      } else if (anyRetryable && attempts < env.NOTIFICATION_RETRY_ATTEMPTS) {
        await update({ attempts, last_error: notes.join('; '), scheduled_for: new Date(now.getTime() + env.NOTIFICATION_RETRY_DELAY_MINUTES * 60_000) });
        summary.retrying++;
      } else {
        await update({ status: 'failed', attempts, last_error: notes.join('; ') });
        summary.failed++;
      }
    }
  });

  if (Object.values(summary).some((n) => n > 0)) logInfo('Waiting list messages run', { ...summary });
  return summary;
};
