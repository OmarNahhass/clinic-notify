import crypto from 'crypto';
import { Knex } from 'knex';
import { db } from '../database';
import {
  describeChange, Estimate, EstimateChangeReason, estimateWait, paceFrom, Pace, Position, positionsFor, Priority, PRIORITIES, priorityRank,
} from './estimate';
import { queueEstimateMessages } from './messages';

// ============================================
// WAITING LIST: QUEUE STATE FROM THE DATABASE
// ============================================
// Recomputes positions and estimates for one service whenever its list changes (and once a day, since the
// clinic's pace drifts). An "estimate_changed" event is written only when the change is big enough to tell the
// patient about (estimate.ts describeChange); its reason is a code shown on the patient's page.

const HISTORY_WEEKS = 8;
const WEEK_MS = 7 * 86_400_000;

export interface ServiceStats {
  pace: Pace | null;
  arrivalsPerWeek: Record<Priority, number>; // new referrals per week, by priority
  leaveRatePerWeek: number; // share of the waiting list that leaves it in a week (removed, not seen)
}

export interface EntryState extends Position {
  estimate: Estimate | null;
}

type Q = Knex | Knex.Transaction;

// The private link's token: random, shown once (in the link), stored only as a hash
export const newStatusToken = () => crypto.randomBytes(24).toString('base64url');
export const hashStatusToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

// How fast this service moves: patients seen per week, and referrals arriving per week by priority
export const serviceStats = async (q: Q, serviceId: string, now: Date): Promise<ServiceStats> => {
  const service = await q('waitlist_services').where({ id: serviceId }).first('created_at', 'weekly_capacity');
  // Only weeks the service existed for count; a new service has no "zero" weeks of history
  const weeks = Math.max(1, Math.min(HISTORY_WEEKS, Math.floor((now.getTime() - new Date(service.created_at).getTime()) / WEEK_MS)));
  const since = new Date(now.getTime() - weeks * WEEK_MS);

  const seenRows: { week: number; count: string }[] = await q('waitlist_entries')
    .where({ service_id: serviceId })
    .whereNotNull('seen_at')
    .where('seen_at', '>=', since)
    .where('seen_at', '<', now)
    .select(q.raw('floor(extract(epoch from (?::timestamptz - seen_at)) / ?)::int AS week', [now, WEEK_MS / 1000]))
    .count('* as count')
    .groupBy('week');
  const weeklySeen = Array.from({ length: weeks }, (_, w) => Number(seenRows.find((r) => r.week === w)?.count ?? 0));

  const arrivalRows: { priority: Priority; count: string }[] = await q('waitlist_entries')
    .where({ service_id: serviceId })
    .where('created_at', '>=', since)
    .where('created_at', '<', now)
    .select('priority')
    .count('* as count')
    .groupBy('priority');
  const arrivalsPerWeek = Object.fromEntries(PRIORITIES.map((p) => [p, 0])) as Record<Priority, number>;
  for (const r of arrivalRows) arrivalsPerWeek[r.priority] = Number(r.count) / weeks;

  // Patients who left the list without being seen, as a share of those waiting
  const [{ removed }] = await q('waitlist_entries').where({ service_id: serviceId, status: 'removed' })
    .where('removed_at', '>=', since).where('removed_at', '<', now).count('* as removed');
  const [{ waiting }] = await q('waitlist_entries').where({ service_id: serviceId, status: 'waiting' }).count('* as waiting');
  const leaveRatePerWeek = Math.min(Number(removed) / weeks / Math.max(Number(waiting) + Number(removed), 1), 0.1);

  return { pace: paceFrom(weeklySeen, service.weekly_capacity), arrivalsPerWeek, leaveRatePerWeek };
};

export const moreUrgentArrivals = (stats: ServiceStats, priority: Priority) =>
  PRIORITIES.filter((p) => priorityRank(p) < priorityRank(priority)).reduce((sum, p) => sum + stats.arrivalsPerWeek[p], 0);

// Positions and estimates for every waiting patient of a service
export const queueState = async (q: Q, serviceId: string, now: Date) => {
  const waiting: { id: string; priority: Priority; referred_at: Date }[] = await q('waitlist_entries')
    .where({ service_id: serviceId, status: 'waiting' })
    .select('id', 'priority', 'referred_at');
  const positions = positionsFor(waiting.map((e) => ({ id: e.id, priority: e.priority, referredAt: new Date(e.referred_at) })));
  const stats = await serviceStats(q, serviceId, now);
  const states = new Map<string, EntryState>();
  for (const e of waiting) {
    const position = positions.get(e.id)!;
    states.set(e.id, { ...position, estimate: estimateWait(position, stats.pace, moreUrgentArrivals(stats, e.priority), stats.leaveRatePerWeek) });
  }
  return { states, stats };
};

export interface EstimateChange {
  entryId: string;
  reason: EstimateChangeReason;
  lowWeeks: number;
  highWeeks: number;
}

// Stores everyone's current estimate, and records (and returns) the changes worth telling patients about
export const refreshService = async (trx: Knex.Transaction, clinicId: string, serviceId: string, now = new Date()): Promise<EstimateChange[]> => {
  const { states } = await queueState(trx, serviceId, now);
  if (states.size === 0) return [];
  const stored: { id: string; estimate_low_weeks: number | null; estimate_high_weeks: number | null; estimate_more_urgent_ahead: number | null }[] =
    await trx('waitlist_entries').whereIn('id', [...states.keys()]).forUpdate()
      .select('id', 'estimate_low_weeks', 'estimate_high_weeks', 'estimate_more_urgent_ahead');

  const changes: EstimateChange[] = [];
  const updates: { id: string; low: number | null; high: number | null; ahead: number | null }[] = [];
  const events: Record<string, unknown>[] = [];
  for (const row of stored) {
    const state = states.get(row.id)!;
    const next = state.estimate;
    const before = row.estimate_high_weeks === null || row.estimate_low_weeks === null ? null
      : { lowWeeks: row.estimate_low_weeks, highWeeks: row.estimate_high_weeks, moreUrgentAhead: row.estimate_more_urgent_ahead ?? 0 };
    const unchanged = next && before && next.lowWeeks === before.lowWeeks && next.highWeeks === before.highWeeks
      && state.moreUrgentAhead === before.moreUrgentAhead;
    if (unchanged || (!next && !before)) continue;

    const reason = next ? describeChange(before, { ...next, moreUrgentAhead: state.moreUrgentAhead }) : null;
    // Only a change worth telling the patient replaces the estimate they were shown; small drifts are absorbed,
    // so a series of tiny moves can still add up to a reported change later
    if (before && next && !reason) continue;
    updates.push({ id: row.id, low: next?.lowWeeks ?? null, high: next?.highWeeks ?? null, ahead: next ? state.moreUrgentAhead : null });
    if (reason && next) {
      events.push({ entry_id: row.id, clinic_id: clinicId, type: 'estimate_changed', occurred_at: now,
        data: { reason, low: next.lowWeeks, high: next.highWeeks, previousLow: before!.lowWeeks, previousHigh: before!.highWeeks } });
      changes.push({ entryId: row.id, reason, lowWeeks: next.lowWeeks, highWeeks: next.highWeeks });
    }
  }

  // All in a few statements, not one per patient: a long list (or the demo, which estimates hundreds at once)
  // would otherwise cost a database round trip per patient
  for (let i = 0; i < updates.length; i += 500) {
    const chunk = updates.slice(i, i + 500);
    await trx.raw(
      `UPDATE waitlist_entries AS e
          SET estimate_low_weeks = v.low, estimate_high_weeks = v.high, estimate_more_urgent_ahead = v.ahead, estimated_at = ?
         FROM (VALUES ${chunk.map(() => '(?::uuid, ?::int, ?::int, ?::int)').join(', ')}) AS v(id, low, high, ahead)
        WHERE e.id = v.id`,
      [now, ...chunk.flatMap((u) => [u.id, u.low, u.high, u.ahead])],
    );
  }
  if (events.length > 0) await trx('waitlist_events').insert(events);
  await queueEstimateMessages(trx, changes, now);
  return changes;
};

// Every service of every clinic, e.g. from the daily job
export const refreshAllServices = async (now = new Date()) => {
  const services: { id: string; clinic_id: string }[] = await db('waitlist_services').where({ active: true }).select('id', 'clinic_id');
  let changed = 0;
  for (const s of services) changed += (await db.transaction((trx) => refreshService(trx, s.clinic_id, s.id, now))).length;
  return changed;
};
