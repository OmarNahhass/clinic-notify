import { api } from './client';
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
