import { env } from '../config/env';

// ============================================
// TEST ORDER MODEL
// ============================================
// A lab test that was ordered for a patient. We track WHEN the result will be ready,
// never WHAT the result is.

export type TestStatus = 'ordered' | 'resulted' | 'cancelled';
export type OrderSource = 'ehr' | 'manual'; // sent by the EHR, or typed into the dashboard by staff

// Exactly what is stored in the `tests_ordered` table
export interface TestOrderRow {
  id: string;
  clinic_id: string;
  patient_id: string;
  ehr_order_id: string;
  test_type: string;
  ordered_at: Date;
  turnaround_hours: number;
  expected_ready_at: Date;
  status: TestStatus;
  source: OrderSource;
  resulted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface TestOrder {
  id: string;
  clinicId: string;
  patientId: string;
  ehrOrderId: string;
  testType: string;
  orderedAt: Date;
  turnaroundHours: number;
  expectedReadyAt: Date;
  status: TestStatus;
  source: OrderSource;
  resultedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// Input for recording a new order (as received from the EHR)
export interface NewTestOrder {
  clinicId: string;
  patientId: string;
  ehrOrderId: string;
  testType: string;
  orderedAt: Date;
  turnaroundHours?: number; // falls back to DEFAULT_TURNAROUND_HOURS
  source?: OrderSource; // defaults to 'ehr'
}

// ============================================
// CONVERSIONS
// ============================================

export const calculateExpectedReadyAt = (orderedAt: Date, turnaroundHours: number): Date =>
  new Date(orderedAt.getTime() + turnaroundHours * 60 * 60 * 1000);

export const toTestOrderInsert = (input: NewTestOrder) => {
  const turnaroundHours = input.turnaroundHours ?? env.DEFAULT_TURNAROUND_HOURS;
  if (!Number.isInteger(turnaroundHours) || turnaroundHours <= 0) {
    throw new Error(`turnaroundHours must be a positive whole number, got ${turnaroundHours}`);
  }

  return {
    clinic_id: input.clinicId,
    patient_id: input.patientId,
    ehr_order_id: input.ehrOrderId,
    test_type: input.testType,
    ordered_at: input.orderedAt,
    turnaround_hours: turnaroundHours,
    expected_ready_at: calculateExpectedReadyAt(input.orderedAt, turnaroundHours),
    source: input.source ?? 'ehr',
  };
};

export const toTestOrder = (row: TestOrderRow): TestOrder => ({
  id: row.id,
  clinicId: row.clinic_id,
  patientId: row.patient_id,
  ehrOrderId: row.ehr_order_id,
  testType: row.test_type,
  orderedAt: row.ordered_at,
  turnaroundHours: row.turnaround_hours,
  expectedReadyAt: row.expected_ready_at,
  status: row.status,
  source: row.source,
  resultedAt: row.resulted_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
