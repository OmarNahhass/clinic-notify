import { api } from './client';

// Orders typed in by staff (docs/API.md#orders), for clinics without an EHR connection

export interface NewOrderInput {
  testType: string;
  turnaroundDays: number;
  patientName?: string;
  chartNumber?: string;
  phone?: string;
  email?: string;
  language?: 'en' | 'fr' | ''; // '' = the clinic's
  patientConsented: boolean;
}

export interface CreatedOrder {
  outcome: 'created' | 'skipped_no_contact' | 'skipped_patient_deleted';
  order?: { id: string; orderNumber: string; testType: string; expectedReadyAt: string };
  notification?: { id: string; status: string; callbackWindow: { start: string; end: string } };
}

export const createOrder = async (input: NewOrderInput) => (await api.post<CreatedOrder>('/orders', input)).data;

export const cancelOrder = async (testId: string) => (await api.post(`/orders/${testId}/cancel`)).data;
