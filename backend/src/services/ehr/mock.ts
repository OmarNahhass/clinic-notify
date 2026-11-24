import crypto from 'crypto';
import Joi from 'joi';
import { EhrAdapter, EhrEvent, EhrParseError } from './adapter';

// ============================================
// MOCK EHR ADAPTER (development only)
// ============================================
// Stands in for Epic/Cerner until we have sandbox access. Accepts simple JSON messages:
//
//   { "type": "order_placed", "orderId": "ORD-1", "testType": "Lipid Panel", "orderedAt": "2026-10-05T14:00:00Z",
//     "turnaroundHours": 44, "patient": { "id": "E1", "name": "Jane Doe", "phone": "+12025550142" } }
//   { "type": "order_resulted",  "orderId": "ORD-1", "resultedAt": "2026-10-07T09:30:00Z" }
//   { "type": "order_cancelled", "orderId": "ORD-1" }
//
// Unknown fields are rejected, so a message carrying result values (e.g. "result": "7.2") fails loudly.

const E164 = /^\+[1-9]\d{7,14}$/;

const patientSchema = Joi.object({
  id: Joi.string().trim().min(1).required(),
  name: Joi.string().trim().max(255),
  phone: Joi.string().trim().pattern(E164).message('"patient.phone" must be E.164, e.g. +12025550142'),
  email: Joi.string().trim().email({ tlds: { allow: false } }),
  language: Joi.string().valid('en', 'fr'),
});

const messageSchema = Joi.alternatives().conditional('.type', {
  switch: [
    {
      is: 'order_placed',
      then: Joi.object({
        type: Joi.valid('order_placed').required(),
        orderId: Joi.string().trim().min(1).required(),
        testType: Joi.string().trim().min(1).max(255).required(),
        testCode: Joi.string().trim().max(64),
        orderedAt: Joi.date().iso().required(),
        turnaroundHours: Joi.number().integer().min(1).max(24 * 60),
        patient: patientSchema.required(),
      }),
    },
    {
      is: 'order_resulted',
      then: Joi.object({
        type: Joi.valid('order_resulted').required(),
        orderId: Joi.string().trim().min(1).required(),
        resultedAt: Joi.date().iso(),
      }),
    },
    {
      is: 'order_cancelled',
      then: Joi.object({
        type: Joi.valid('order_cancelled').required(),
        orderId: Joi.string().trim().min(1).required(),
        cancelledAt: Joi.date().iso(),
      }),
    },
  ],
});

const KNOWN_TYPES = ['order_placed', 'order_resulted', 'order_cancelled'];

export const mockAdapter: EhrAdapter = {
  system: 'mock',

  parseMessage(message: unknown): EhrEvent[] {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new EhrParseError('Message must be a JSON object', 'mock');
    }

    // Like a real EHR feed, other message types are simply not our concern
    if (!KNOWN_TYPES.includes((message as { type?: unknown }).type as string)) return [];

    const { error, value } = messageSchema.validate(message, { abortEarly: false });
    if (error) {
      throw new EhrParseError(error.details.map((d) => d.message).join('; '), 'mock');
    }

    const now = new Date();
    switch (value.type) {
      case 'order_placed':
        return [
          {
            type: 'order_placed',
            ehrOrderId: value.orderId,
            testType: value.testType,
            testCode: value.testCode,
            orderedAt: value.orderedAt,
            expectedTurnaroundHours: value.turnaroundHours,
            patient: {
              ehrPatientId: value.patient.id,
              name: value.patient.name,
              phone: value.patient.phone,
              email: value.patient.email,
              language: value.patient.language,
            },
          },
        ];
      case 'order_resulted':
        return [{ type: 'order_resulted', ehrOrderId: value.orderId, resultedAt: value.resultedAt ?? now }];
      default:
        return [{ type: 'order_cancelled', ehrOrderId: value.orderId, cancelledAt: value.cancelledAt ?? now }];
    }
  },
};

// Builds a realistic order_placed message with fake data, for local testing and seeding.
// Phone numbers use the 555-01xx range, which is reserved for fiction and never reaches a real person.
export const buildMockOrderMessage = (overrides: Record<string, unknown> = {}) => ({
  type: 'order_placed',
  orderId: `MOCK-${crypto.randomUUID().slice(0, 8)}`,
  testType: 'Comprehensive Metabolic Panel',
  testCode: '24323-8',
  orderedAt: new Date().toISOString(),
  turnaroundHours: 48,
  patient: {
    id: `MOCK-PT-${crypto.randomUUID().slice(0, 8)}`,
    name: 'Test Patient',
    phone: '+12025550142',
    email: 'test.patient@example.com',
  },
  ...overrides,
});
