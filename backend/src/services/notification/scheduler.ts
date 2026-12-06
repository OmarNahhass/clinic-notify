import { db } from '../database';
import { decryptOptional } from '../crypto';
import { recordAudit } from '../audit';
import { env } from '../../config/env';
import { logError, logInfo } from '../../config/logger';
import { DeliveryChannel } from '../../models/Notification';
import { buildEmail, buildSmsText } from './messages';
import { getEmailSender, getSmsSender, SendError } from './senders';
import { isOptedOut, recordOptOut } from '../smsOptOut';
import { processDueWaitlistMessages, queueStillNeededChecks } from '../waitlist/messages';
import { refreshAllServices } from '../waitlist/queue';

// Twilio refuses to text a number that replied STOP to us (error 21610)
const TWILIO_UNSUBSCRIBED = 21610;
const OPTED_OUT_NOTE = 'sms: patient opted out of texts (replied STOP)';

// ============================================
// NOTIFICATION SCHEDULER
// ============================================
// Every minute: pick up pending notifications that are due, and for each one
//   - hold it during quiet hours (before 8 AM / from 9 PM, clinic time)
//   - cancel it if its callback window has already started (the message would be wrong)
//   - cancel it if the patient was deleted or has no usable contact info
//   - send it on its channels
//   - mark it sent, or schedule a retry, or mark it failed after the last attempt
// Rows are locked with FOR UPDATE SKIP LOCKED, so several servers can run this at once
// without ever sending the same notification twice.

const ACTOR = { actorType: 'system' as const, actorId: 'notification-scheduler' };
const QUIET_START_HOUR = 21; // 9 PM
const QUIET_END_HOUR = 8; // 8 AM
const BATCH_SIZE = 50;

export interface SchedulerRunSummary {
  sent: number;
  deferred: number; // quiet hours
  retrying: number;
  failed: number;
  cancelled: number;
}

interface DueRow {
  id: string;
  clinic_id: string;
  channels: DeliveryChannel[];
  attempts: number;
  callback_window_start: Date;
  callback_window_end: Date;
  expected_ready_at: Date;
  patient_id: string;
  phone_encrypted: string | null;
  email_encrypted: string | null;
  patient_deleted_at: Date | null;
  clinic_name: string;
  timezone: string;
  clinic_phone: string | null;
  reply_to_email: string | null;
  language: 'en' | 'fr'; // the patient's, or else the clinic's
}

// ============================================
// QUIET HOURS
// ============================================

// Minutes until quiet hours end, or 0 if sending is allowed now
export const minutesUntilSendAllowed = (now: Date, timeZone: string): number => {
  const [hour, minute] = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' })
    .format(now)
    .split(':')
    .map(Number);
  if (hour >= QUIET_END_HOUR && hour < QUIET_START_HOUR) return 0;
  const minutesNow = hour * 60 + minute;
  // Approximate on DST-change nights; the check runs again when the row comes due, so it self-corrects
  return (QUIET_END_HOUR * 60 - minutesNow + 24 * 60) % (24 * 60);
};

// ============================================
// ONE RUN
// ============================================

export const processDueNotifications = async (now: Date = new Date()): Promise<SchedulerRunSummary> => {
  const summary: SchedulerRunSummary = { sent: 0, deferred: 0, retrying: 0, failed: 0, cancelled: 0 };

  await db.transaction(async (trx) => {
    const rows: DueRow[] = await trx('notifications as n')
      .join('tests_ordered as t', 't.id', 'n.test_id')
      .join('patients as p', 'p.id', 't.patient_id')
      .join('clinics as c', 'c.id', 'n.clinic_id')
      .where('n.status', 'pending')
      .andWhere('n.scheduled_for', '<=', now)
      .orderBy('n.scheduled_for')
      .limit(BATCH_SIZE)
      .forUpdate('n')
      .skipLocked()
      .select(
        'n.id', 'n.clinic_id', 'n.channels', 'n.attempts', 'n.callback_window_start', 'n.callback_window_end',
        't.expected_ready_at', 'p.id as patient_id', 'p.phone_encrypted', 'p.email_encrypted',
        'p.deleted_at as patient_deleted_at', 'c.name as clinic_name', 'c.timezone', 'c.phone as clinic_phone', 'c.reply_to_email',
        db.raw('COALESCE(p.language, c.language) AS language')
      );

    for (const row of rows) {
      const update = async (changes: Record<string, unknown>) => {
        await trx('notifications').where({ id: row.id }).update(changes);
        await recordAudit({ ...ACTOR, clinicId: row.clinic_id, action: 'update', resource: 'notification',
          resourceId: row.id, newValue: changes }, trx);
      };

      // ---- Quiet hours ----
      const wait = minutesUntilSendAllowed(now, row.timezone);
      if (wait > 0) {
        await trx('notifications').where({ id: row.id }).update({ scheduled_for: new Date(now.getTime() + wait * 60_000) });
        summary.deferred++;
        continue;
      }

      // ---- Too late: never tell a patient "we'll call you" about a time that has already started ----
      if (row.callback_window_start <= now) {
        await update({ status: 'cancelled', last_error: 'Callback window already started before message could be sent' });
        summary.cancelled++;
        continue;
      }

      // ---- Patient gone or unreachable ----
      if (row.patient_deleted_at) {
        await update({ status: 'cancelled', last_error: 'Patient record deleted' });
        summary.cancelled++;
        continue;
      }

      // ---- Send ----
      const errors: string[] = [];
      const providerIds: string[] = [];
      let anyRetryable = false;
      let attempted = 0;
      let optedOut = false; // not an error: the patient asked us to stop texting

      try {
        const phone = decryptOptional(row.phone_encrypted);
        const email = decryptOptional(row.email_encrypted);
        await recordAudit({ ...ACTOR, clinicId: row.clinic_id, action: 'read', resource: 'patient',
          resourceId: row.patient_id, newValue: { purpose: 'send_notification', notification_id: row.id } }, trx);

        const input = {
          clinicName: row.clinic_name,
          timeZone: row.timezone,
          resultsReadyAt: row.expected_ready_at,
          callbackWindow: { start: row.callback_window_start, end: row.callback_window_end },
          clinicPhone: row.clinic_phone,
          replyToEmail: row.reply_to_email,
          language: row.language,
        };

        for (const channel of row.channels) {
          const to = channel === 'sms' ? phone : email;
          if (!to) continue;
          // Replied STOP: never text them again; email still goes out if they have one
          if (channel === 'sms' && await isOptedOut(to, trx)) {
            optedOut = true;
            continue;
          }
          attempted++;
          try {
            const result = channel === 'sms'
              ? await getSmsSender().sendSms(to, buildSmsText(input))
              : await getEmailSender().sendEmail(to, buildEmail(input));
            providerIds.push(result.providerMessageId);
          } catch (err) {
            if (!(err instanceof SendError)) throw err;
            // Opted out somewhere we didn't hear about (e.g. before this webhook existed): remember it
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
        // Unexpected (e.g. decryption failed): don't let one bad row block the rest of the batch
        logError('Scheduler could not process notification', err, { notificationId: row.id });
        errors.push('Internal error preparing message');
        anyRetryable = false;
      }

      const attempts = row.attempts + 1;
      const notes = optedOut ? [...errors, OPTED_OUT_NOTE] : errors;

      if (optedOut && providerIds.length === 0 && errors.length === 0) {
        // Texts were the only way to reach them, and they asked us to stop
        await update({ status: 'cancelled', attempts, last_error: OPTED_OUT_NOTE });
        summary.cancelled++;
      } else if (attempted === 0 && errors.length === 0) {
        await update({ status: 'cancelled', attempts, last_error: 'No contact info for selected channels' });
        summary.cancelled++;
      } else if (providerIds.length > 0) {
        // At least one channel reached the patient
        await update({ status: 'sent', attempts, sent_at: now, provider_message_id: providerIds[0],
          last_error: notes.length > 0 ? notes.join('; ') : null });
        summary.sent++;
      } else if (anyRetryable && attempts < env.NOTIFICATION_RETRY_ATTEMPTS) {
        await update({ attempts, last_error: notes.join('; '),
          scheduled_for: new Date(now.getTime() + env.NOTIFICATION_RETRY_DELAY_MINUTES * 60_000) });
        summary.retrying++;
      } else {
        await update({ status: 'failed', attempts, last_error: notes.join('; ') });
        summary.failed++;
      }
    }
  });

  if (Object.values(summary).some((n) => n > 0)) logInfo('Notification scheduler run', { ...summary });
  return summary;
};

// ============================================
// START / STOP
// ============================================

const HOURLY_MS = 60 * 60_000;

export const startScheduler = (intervalMs = 60_000): (() => void) => {
  let running = false;
  let lastHourly = 0;

  const tick = async () => {
    if (running) return; // previous run still going; skip instead of overlapping
    running = true;
    try {
      await processDueNotifications();
    } catch (err) {
      logError('Notification scheduler run failed', err);
    }
    try {
      // Waiting lists: estimates drift with the clinic's pace even when nothing else changes, and patients
      // who haven't been heard from in 8 weeks are asked if they still need their appointment
      if (Date.now() - lastHourly >= HOURLY_MS) {
        lastHourly = Date.now();
        await refreshAllServices();
        await queueStillNeededChecks();
      }
      await processDueWaitlistMessages();
    } catch (err) {
      logError('Waiting list messages run failed', err);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, intervalMs);
  void tick(); // run once right away on startup
  logInfo('Notification scheduler started', { intervalSeconds: intervalMs / 1000 });

  return () => clearInterval(timer);
};
