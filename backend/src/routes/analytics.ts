import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { auditRequest } from '../services/audit';
import { authenticate } from '../middleware/auth';
import { asyncHandler, ValidationError } from '../middleware/errorHandler';

// ============================================
// ANALYTICS ROUTES  (mounted at /api/v1/analytics)
// ============================================
//   GET /dashboard?from=&to=   aggregate metrics for the clinic dashboard (default: last 30 days)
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

export default router;
