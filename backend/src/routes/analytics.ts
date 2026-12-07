import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { auditRequest } from '../services/audit';
import { authenticate } from '../middleware/auth';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errorHandler';
import { PRIORITIES, Priority, TARGET_DAYS } from '../services/waitlist/estimate';

// ============================================
// ANALYTICS ROUTES  (mounted at /api/v1/analytics)
// ============================================
//   GET /dashboard?from=&to=   aggregate metrics for the clinic dashboard (default: last 30 days)
//   GET /waitlist?serviceId=&weeks=   waiting list: waits against targets, throughput, list growth
//
// Counts and rates only: no patient, contact or order identifiers ever leave this route.
// Notifications are counted by scheduled_for, callbacks by call_time, both within [from, to).
// Dashboard (JWT) only.

const router = Router();

const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 366;
const TOP_TEST_TYPES = 10;

const querySchema = Joi.object({
  from: Joi.date().iso(),
  to: Joi.date().iso().greater(Joi.ref('from')),
}).prefs({ abortEarly: false });

// Rates are null when there is nothing to divide by, so the dashboard shows "n/a" instead of 0%
const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 1000 : null);

const resolveRange = (query: unknown) => {
  const { error, value } = querySchema.validate(query);
  if (error) {
    throw ValidationError('Invalid query parameters',
      error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));
  }
  const to: Date = value.to ?? new Date();
  const from: Date = value.from ?? new Date(to.getTime() - DEFAULT_RANGE_DAYS * 86_400_000);
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) {
    throw ValidationError('Invalid query parameters', [{ field: 'from', message: `Range cannot exceed ${MAX_RANGE_DAYS} days` }]);
  }
  return { from, to };
};

router.get(
  '/dashboard',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const { from, to } = resolveRange(req.query);
    const clinicId = req.auth!.clinicId; // every query below is scoped to the caller's clinic

    const notifications = () =>
      db('notifications as n').where('n.clinic_id', clinicId).where('n.scheduled_for', '>=', from).where('n.scheduled_for', '<', to);

    const clinic = await db('clinics').where({ id: clinicId }).first('timezone');

    const [statusRows, deliveryTime, testTypeRows, hourRows, outcomeRows, callbackCoverage] = await Promise.all([
      notifications().select('n.status').count<{ status: string; count: string }[]>('* as count').groupBy('n.status'),

      // Only SMS gets delivery receipts (routes/webhooks.ts), so this is SMS delivery time
      notifications()
        .whereNotNull('n.delivered_at')
        .whereNotNull('n.sent_at')
        .first(db.raw('avg(extract(epoch from (n.delivered_at - n.sent_at))) / 60 as minutes')),

      notifications()
        .join('tests_ordered as t', 't.id', 'n.test_id')
        .select('t.test_type')
        .count<{ test_type: string; count: string }[]>('* as count')
        .groupBy('t.test_type')
        .orderBy('count', 'desc')
        .orderBy('t.test_type', 'asc')
        .limit(TOP_TEST_TYPES),

      // Hour of day in the clinic's own timezone, so "9:00" means 9 a.m. at the clinic
      notifications()
        .whereNotNull('n.sent_at')
        .select(db.raw('extract(hour from n.sent_at at time zone ?)::int as hour', [clinic?.timezone ?? 'UTC']))
        .count<{ hour: number; count: string }[]>('* as count')
        .groupByRaw('1')
        .orderBy('hour', 'asc'),

      db('call_logs')
        .where({ clinic_id: clinicId })
        .where('call_time', '>=', from)
        .where('call_time', '<', to)
        .select('outcome')
        .count<{ outcome: string; count: string }[]>('* as count')
        .groupBy('outcome'),

      // Of the tests we notified about, how many got at least one callback logged
      notifications()
        .whereIn('n.status', ['sent', 'delivered'])
        .first(
          db.raw('count(distinct n.test_id) as notified'),
          db.raw('count(distinct n.test_id) filter (where exists (select 1 from call_logs c where c.test_id = n.test_id)) as called')
        ),
    ]);

    const byStatus: Record<string, number> = { pending: 0, sent: 0, delivered: 0, failed: 0, cancelled: 0 };
    for (const row of statusRows) byStatus[row.status] = Number(row.count);
    // Everything we actually tried to send; pending and cancelled never left the building
    const attempted = byStatus.sent + byStatus.delivered + byStatus.failed;

    const byOutcome: Record<string, number> = { reached: 0, voicemail: 0, no_answer: 0, wrong_number: 0, other: 0 };
    for (const row of outcomeRows) byOutcome[row.outcome] = Number(row.count);
    const totalCalls = Object.values(byOutcome).reduce((sum, n) => sum + n, 0);

    const notified = Number(callbackCoverage?.notified ?? 0);
    const called = Number(callbackCoverage?.called ?? 0);
    const avgMinutes = deliveryTime?.minutes == null ? null : Math.round(Number(deliveryTime.minutes) * 10) / 10;

    await auditRequest(req, {
      action: 'read',
      resource: 'notification',
      newValue: { analytics: 'dashboard', from, to },
    });

    res.json({
      range: { from, to, timezone: clinic?.timezone ?? 'UTC' },
      notifications: {
        byStatus,
        attempted,
        failedRate: rate(byStatus.failed, attempted),
        // Confirmed by the carrier; email-only notifications stay "sent", so this undercounts them
        deliveredRate: rate(byStatus.delivered, attempted),
        avgSmsDeliveryMinutes: avgMinutes,
        byHour: hourRows.map((r) => ({ hour: `${String(r.hour).padStart(2, '0')}:00`, count: Number(r.count) })),
      },
      callbacks: {
        byOutcome,
        total: totalCalls,
        reachedRate: rate(byOutcome.reached, totalCalls),
        // Notified tests where staff logged at least one call
        coverageRate: rate(called, notified),
      },
      topTestTypes: testTypeRows.map((r) => ({ testType: r.test_type, count: Number(r.count) })),
    });
  })
);

// ============================================
// WAITING LIST INSIGHT  (docs/WAITLIST.md, phase 5)
// ============================================
//   GET /waitlist?serviceId=&weeks=26
// How long patients wait against the provincial targets for their priority, how many are past them, how many
// the clinic sees each week, and whether the list is growing. Counts and durations only, like the dashboard.
// "On the list" means not yet seen: waiting or booked. A wait is referral to seen, in whole days.

const WEEK_MS = 7 * 86_400_000;
const waitlistQuery = Joi.object({
  serviceId: Joi.string().uuid(),
  weeks: Joi.number().integer().valid(12, 26, 52).default(26),
});

const days = (from: Date, to: Date) => Math.max(0, Math.floor((to.getTime() - from.getTime()) / 86_400_000));
// Nearest-rank percentile of a sorted list; null when empty
const percentile = (sorted: number[], p: number) => (sorted.length === 0 ? null : sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]);
const sortNumbers = (values: number[]) => [...values].sort((a, b) => a - b);

router.get(
  '/waitlist',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const { error, value } = waitlistQuery.validate(req.query, { abortEarly: false });
    if (error) throw ValidationError('Invalid query parameters', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));
    const clinicId = req.auth!.clinicId;
    const now = new Date();
    const start = new Date(now.getTime() - value.weeks * WEEK_MS);

    if (value.serviceId) {
      const service = await db('waitlist_services').where({ id: value.serviceId, clinic_id: clinicId }).first('id');
      if (!service) throw NotFoundError('Service not found');
    }
    // Everyone still on the list, or who left it during the period (they count toward the weekly numbers)
    const rows: { priority: Priority; status: string; referred_at: Date; created_at: Date; seen_at: Date | null; removed_at: Date | null }[] =
      await db('waitlist_entries')
        .where({ clinic_id: clinicId })
        .modify((q) => { if (value.serviceId) q.where({ service_id: value.serviceId }); })
        .where((q) => q.whereIn('status', ['waiting', 'booked']).orWhere('seen_at', '>=', start).orWhere('removed_at', '>=', start))
        .select('priority', 'status', 'referred_at', 'created_at', 'seen_at', 'removed_at');

    const open = rows.filter((r) => r.status === 'waiting' || r.status === 'booked');
    const seen = rows.filter((r) => r.seen_at && r.seen_at >= start);

    const byPriority = PRIORITIES.map((priority) => {
      const target = TARGET_DAYS[priority];
      const waits = sortNumbers(open.filter((r) => r.priority === priority).map((r) => days(r.referred_at, now)));
      const seenWaits = sortNumbers(seen.filter((r) => r.priority === priority).map((r) => days(r.referred_at, r.seen_at!)));
      const withinTarget = seenWaits.filter((d) => d <= target).length;
      return {
        priority,
        targetDays: target,
        onList: waits.length,
        overTarget: waits.filter((d) => d > target).length,
        medianDaysWaiting: percentile(waits, 0.5),
        longestDaysWaiting: waits.length > 0 ? waits[waits.length - 1] : null,
        seen: seenWaits.length,
        seenWithinTarget: withinTarget,
        seenWithinTargetRate: rate(withinTarget, seenWaits.length),
        medianWaitDays: percentile(seenWaits, 0.5),
        p90WaitDays: percentile(seenWaits, 0.9),
      };
    });

    // Week by week, oldest first: added to the list, seen, removed, and how many were on it at the week's end
    const closedAt = (r: (typeof rows)[number]) => r.seen_at ?? r.removed_at;
    const weeks = Array.from({ length: value.weeks }, (_, i) => {
      const from = new Date(start.getTime() + i * WEEK_MS);
      const to = new Date(from.getTime() + WEEK_MS);
      const inWeek = (d: Date | null) => d !== null && d >= from && d < to;
      return {
        weekStart: from,
        added: rows.filter((r) => inWeek(r.created_at)).length,
        seen: rows.filter((r) => inWeek(r.seen_at)).length,
        removed: rows.filter((r) => inWeek(r.removed_at)).length,
        onList: rows.filter((r) => r.created_at < to && !(closedAt(r) && closedAt(r)! < to)).length,
      };
    });

    const overTarget = byPriority.reduce((n, p) => n + p.overTarget, 0);
    const seenWithinTarget = byPriority.reduce((n, p) => n + p.seenWithinTarget, 0);
    const allSeenWaits = sortNumbers(seen.map((r) => days(r.referred_at, r.seen_at!)));

    await auditRequest(req, { action: 'read', resource: 'waitlist_entry',
      newValue: { analytics: 'waitlist', service_id: value.serviceId ?? 'all', weeks: value.weeks } });

    res.json({
      range: { from: start, to: now, weeks: value.weeks },
      onList: open.length,
      overTarget,
      overTargetRate: rate(overTarget, open.length),
      seen: seen.length,
      seenPerWeek: Math.round((seen.length / value.weeks) * 10) / 10,
      seenWithinTargetRate: rate(seenWithinTarget, seen.length),
      medianWaitDays: percentile(allSeenWaits, 0.5),
      // Net change over the period: positive means the list grew
      listChange: weeks[weeks.length - 1].onList - (rows.filter((r) => r.created_at < start && !(closedAt(r) && closedAt(r)! < start)).length),
      byPriority,
      weeks,
    });
  })
);

export default router;
