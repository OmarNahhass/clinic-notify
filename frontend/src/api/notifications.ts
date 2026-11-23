import { api } from './client';

// Shapes from docs/API.md#notifications

export const NOTIFICATION_STATUSES = ['pending', 'sent', 'delivered', 'failed', 'cancelled'] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export const CALL_OUTCOMES = ['reached', 'voicemail', 'no_answer', 'wrong_number', 'other'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export const CALL_OUTCOME_LABELS: Record<CallOutcome, string> = {
  reached: 'Reached',
  voicemail: 'Voicemail',
  no_answer: 'No answer',
  wrong_number: 'Wrong number',
  other: 'Other',
};

export interface Notification {
  id: string;
  status: NotificationStatus;
  channels: ('sms' | 'email')[];
  attempts: number;
  lastError: string | null;
  scheduledFor: string;
  sentAt: string | null;
  deliveredAt: string | null;
  callbackWindow: { start: string; end: string };
  createdAt: string;
  lastCall: { outcome: CallOutcome; callTime: string } | null;
  test: {
    id: string;
    ehrOrderId: string;
    testType: string;
    orderedAt: string;
    expectedReadyAt: string;
    status: 'ordered' | 'resulted' | 'cancelled';
    source: 'ehr' | 'manual'; // manual = typed into the dashboard
  };
  patient: {
    id: string;
    phoneMasked: string | null;
    emailMasked: string | null;
    preferredChannel: 'sms' | 'email' | 'both';
    smsOptedOut: boolean; // replied STOP: no more texts to this number
  };
}

export interface NotificationPage {
  items: Notification[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface NotificationFilters {
  from: string;
  to: string;
  status?: NotificationStatus;
  page: number;
}

export const listNotifications = async (filters: NotificationFilters) =>
  (await api.get<NotificationPage>('/notifications', { params: filters })).data;

export interface CallLog {
  id: string;
  testId: string;
  callTime: string;
  outcome: CallOutcome;
  createdAt: string;
}

export const listCalls = async (testId: string) =>
  (await api.get<{ calls: CallLog[] }>(`/tests/${testId}/calls`)).data.calls;

export const logCall = async (testId: string, outcome: CallOutcome) =>
  (await api.post<{ call: CallLog }>(`/tests/${testId}/calls`, { outcome })).data.call;
