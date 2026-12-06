import { api } from './client';
import type { Estimate, EntryStatus, Priority, TimelineEvent } from './waitlist';

// The patient's own status page (docs/API.md#patient-status-page). The token in the link is the only credential.

export interface PatientStatus {
  clinic: { name: string; phone: string | null; timezone: string };
  service: string;
  language: 'en' | 'fr';
  priority: Priority;
  targetDays: number;
  status: EntryStatus;
  referredAt: string;
  daysWaiting: number;
  overTarget: boolean;
  bookedFor: string | null;
  lastConfirmedAt: string | null;
  position: { inPriority: number; priorityGroupSize: number; moreUrgentAhead: number } | null;
  estimate: Estimate | null;
  timeline: TimelineEvent[];
}

// The token never goes in a query string or a header that could be logged elsewhere: only the path, to our own API
export const getStatus = async (token: string) => (await api.get<PatientStatus>(`/status/${encodeURIComponent(token)}`)).data;
export const confirmStillNeeded = async (token: string) => { await api.post(`/status/${encodeURIComponent(token)}/confirm`); };
export const leaveList = async (token: string) => { await api.post(`/status/${encodeURIComponent(token)}/leave`); };
