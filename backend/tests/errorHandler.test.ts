import { Router } from 'express';
import Joi from 'joi';
import { asyncHandler, scrubValidationMessage, ValidationError } from '../src/middleware/errorHandler';
import { serve } from './helpers';

describe('error handler', () => {
  const router = Router();
  const phoneSchema = Joi.object({ phone: Joi.string().pattern(/^\+\d+$/) });
  router.post('/validate', asyncHandler(async (req) => {
    const { error } = phoneSchema.validate(req.body);
    if (error) throw ValidationError('Validation failed', error.details.map((d) => ({ field: d.path.join('.'), message: d.message })));
  }));
  router.get('/crash', asyncHandler(async () => {
    throw new Error('duplicate key value (phone)=(+12025550142)'); // like a raw database error
  }));

  let api: ReturnType<typeof serve>;
  beforeAll(() => {
    api = serve('/t', router);
  });
  afterAll(() => api.close());

  it('returns field-level validation details outside development, without the submitted value', async () => {
    const res = await fetch(`${api.base}/validate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '202-555-0142' }),
    });
    const body: any = await res.json();
    expect(res.status).toBe(422);
    expect(body.details).toEqual([{ field: 'phone', message: '"phone" fails to match the required pattern: /^\\+\\d+$/' }]);
    expect(JSON.stringify(body)).not.toContain('0142');
    expect(body.stack).toBeUndefined();
  });

  it('hides internals of unexpected errors', async () => {
    const res = await fetch(`${api.base}/crash`);
    const body: any = await res.json();
    expect(res.status).toBe(500);
    expect(body).toMatchObject({ error: 'internal_error', message: 'Internal Server Error' });
    expect(JSON.stringify(body)).not.toContain('0142');
  });

  it.each([
    ['"phone" with value "202-555-0142" fails to match the required pattern: /x/', '"phone" fails to match the required pattern: /x/'],
    // A value containing the rule phrase itself must still be removed entirely
    ['"email" with value "a fails to match b@x.com" fails to match the email pattern', '"email" fails to match the email pattern'],
    ['"code" with value "abc" matches the inverted pattern: /a/', '"code" matches the inverted pattern: /a/'],
    ['"password" length must be at least 12 characters long', '"password" length must be at least 12 characters long'],
  ])('scrubs %s', (input, expected) => {
    expect(scrubValidationMessage(input)).toBe(expected);
  });
});
