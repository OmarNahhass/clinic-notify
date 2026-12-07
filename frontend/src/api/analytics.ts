import { api } from './client';
import type { Priority } from './waitlist';
import { CallOutcome, NotificationStatus } from './notifications';

// Shape from docs/API.md#analytics. Rates are 0-1, or null when there is nothing to divide by.

export interface Dashboard {
  range: { from: string; to: string; timezone: string };
  notifications: {
    byStatus: Record<NotificationStatus, number>;
    attempted: number;
    failedRate: number | null;
    deliveredRate: number | null;
    avgSmsDeliveryMinutes: number | null;
    byHour: { hour: string; count: number }[];
  };
  callbacks: {
    byOutcome: Record<CallOutcome, number>;
    total: number;
    reachedRate: number | null;
    coverageRate: number | null;
  };
  topTestTypes: { testType: string; count: number }[];
}

export const fetchDashboard = async (from: string, to: string) =>
  (await api.get<Dashboard>('/analytics/dashboard', { params: { from, to } })).data;

// Waiting list insight (docs/API.md#waiting-list-insight). Days are whole days; null when there is nothing to measure.
export interface WaitlistPriorityInsight {
  priority: Priority;
  targetDays: number;
  onList: number;
  overTarget: number;
  medianDaysWaiting: number | null;
  longestDaysWaiting: number | null;
  seen: number;
  seenWithinTarget: number;
  seenWithinTargetRate: number | null;
  medianWaitDays: number | null;
  p90WaitDays: number | null;
}

export interface WaitlistInsightData {
  range: { from: string; to: string; weeks: number };
  onList: number;
  overTarget: number;
  overTargetRate: number | null;
  seen: number;
  seenPerWeek: number;
  seenWithinTargetRate: number | null;
  medianWaitDays: number | null;
  listChange: number;
  byPriority: WaitlistPriorityInsight[];
  weeks: { weekStart: string; added: number; seen: number; removed: number; onList: number }[];
}

export const fetchWaitlistInsight = async (weeks: number, serviceId?: string) =>
  (await api.get<WaitlistInsightData>('/analytics/waitlist', { params: { weeks, serviceId: serviceId || undefined } })).data;
