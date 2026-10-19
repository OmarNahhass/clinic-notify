import { Router, Request, Response } from 'express';
import Joi from 'joi';
import { db } from '../services/database';
import { auditRequest } from '../services/audit';
import { authenticate } from '../middleware/auth';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errorHandler';

// ============================================
// CALL LOG ROUTES  (mounted at /api/v1/tests)
// ============================================
// Staff record the outcome of each callback to a patient.
//   POST /:testId/calls   { "outcome": "reached", "callTime"?: ISO date }
//   GET  /:testId/calls   call history for that test, newest first
//
// Outcome only, deliberately no free-text notes: notes invite medical details we must not hold.
// Dashboard (JWT) only: these are actions by clinic staff, not EHR systems.

const router = Router();

const OUTCOMES = ['reached', 'voicemail', 'no_answer', 'wrong_number', 'other'] as const;

const createSchema = Joi.object({
  outcome: Joi.string().valid(...OUTCOMES).required(),
  // Defaults to now; allows logging a call afterwards, but not a call in the future
  callTime: Joi.date().iso().max(Joi.ref('$maxCallTime')),
}).prefs({ abortEarly: false });

interface CallLogRow {
  id: string;
  clinic_id: string;
  test_id: string;
  call_time: Date;
  outcome: (typeof OUTCOMES)[number];
  created_at: Date;
}

const toCallLog = (row: CallLogRow) => ({
  id: row.id,
  testId: row.test_id,
  callTime: row.call_time,
  outcome: row.outcome,
  createdAt: row.created_at,
});

// Loads the test only if it belongs to the caller's clinic (404 otherwise, so IDs can't be probed)
const findOwnTest = async (req: Request) => {
  const { error } = Joi.string().uuid().validate(req.params.testId);
  if (error) throw NotFoundError('Test not found');
  const test = await db('tests_ordered').where({ id: req.params.testId, clinic_id: req.auth!.clinicId }).first('id');
  if (!test) throw NotFoundError('Test not found');
  return test as { id: string };
};

// "Future" means more than 5 minutes ahead, so small clock differences between devices are tolerated
const validateCreate = (body: unknown) => {
  const { error, value } = createSchema.validate(body, { context: { maxCallTime: new Date(Date.now() + 5 * 60_000) } });
  if (error) {
    throw ValidationError('Validation failed', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));
  }
  return value as { outcome: CallLogRow['outcome']; callTime?: Date };
};

// ============================================
// POST /:testId/calls
// ============================================

router.post(
  '/:testId/calls',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const { outcome, callTime } = validateCreate(req.body);
    const test = await findOwnTest(req);

    const row = await db.transaction(async (trx) => {
      const [created] = await trx<CallLogRow>('call_logs')
        .insert({ clinic_id: req.auth!.clinicId, test_id: test.id, outcome, call_time: callTime ?? new Date() })
        .returning('*');
      await auditRequest(req, { action: 'create', resource: 'call_log', resourceId: created.id,
        newValue: { test_id: test.id, outcome, call_time: created.call_time } }, trx);
      return created;
    });

    res.status(201).json({ call: toCallLog(row) });
  })
);

// ============================================
// GET /:testId/calls
// ============================================

router.get(
  '/:testId/calls',
  authenticate(['jwt']),
  asyncHandler(async (req: Request, res: Response) => {
    const test = await findOwnTest(req);
    const rows = await db<CallLogRow>('call_logs').where({ test_id: test.id }).orderBy('call_time', 'desc');

    await auditRequest(req, { action: 'read', resource: 'call_log', newValue: { test_id: test.id, returned: rows.length } });

    res.json({ calls: rows.map(toCallLog) });
  })
);

export default router;
