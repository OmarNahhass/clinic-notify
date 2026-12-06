import { api } from './client';

// The transparent waiting list (docs/WAITLIST.md, docs/API.md#waiting-list)

export const PRIORITIES = ['A', 'B', 'C', 'D', 'E'] as const;
export type Priority = (typeof PRIORITIES)[number];
export type EntryStatus = 'waiting' | 'booked' | 'seen' | 'removed';

export const PRIORITY_REASONS = ['clinical_update', 'referral_corrected', 'other'] as const;
export type PriorityReason = (typeof PRIORITY_REASONS)[number];
export const REMOVE_REASONS = ['no_longer_needed', 'unreachable', 'duplicate', 'seen_elsewhere', 'other'] as const;
export type RemoveReason = (typeof REMOVE_REASONS)[number];

export interface Estimate {
  lowWeeks: number;
  highWeeks: number;
  basis: 'history' | 'capacity';
}

export interface Pace {
  basis: 'history' | 'capacity';
  slowWeek: number;
  typicalWeek: number;
  fastWeek: number;
}

export interface WaitlistService {
  id: string;
  name: string;
  weeklyCapacity: number | null;
  active: boolean;
  waiting: Record<Priority, number>;
}

export interface WaitlistEntry {
  id: string;
  serviceId: string;
  priority: Priority;
  status: EntryStatus;
  referredAt: string;
  referringProvider: string | null;
  daysWaiting: number;
  targetDays: number;
  overTarget: boolean;
  bookedFor: string | null;
  seenAt: string | null;
  removedAt: string | null;
  removedReason: string | null;
  lastConfirmedAt: string | null;
  position: { inPriority: number; priorityGroupSize: number; moreUrgentAhead: number; totalAhead: number } | null;
  estimate: Estimate | null;
  patient: { id: string; phoneMasked: string | null; emailMasked: string | null };
}

export interface TimelineEvent {
  type: 'joined' | 'priority_changed' | 'estimate_changed' | 'booked' | 'rebooked' | 'seen' | 'removed' | 'confirmed' | 'link_sent';
  data: Record<string, any> | null;
  at: string;
}

// A text or email to the patient: what kind and how it went, never its text (it holds their private link)
export interface WaitlistMessage {
  id: string;
  kind: 'joined' | 'new_link' | 'estimate_changed' | 'nearly_next' | 'booked' | 'rebooked' | 'still_needed';
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  channels: ('sms' | 'email')[];
  scheduledFor: string;
  sentAt: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface WaitlistPage {
  items: WaitlistEntry[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  pace: Pace | null;
}

export interface NewReferral {
  serviceId: string;
  priority: Priority;
  referredAt: string;
  referringProvider?: string;
  patientName?: string;
  chartNumber?: string;
  phone?: string;
  email?: string;
  language?: 'en' | 'fr' | '';
  patientConsented: boolean;
}

export const listServices = async () => (await api.get<{ services: WaitlistService[] }>('/waitlist/services')).data.services;

export const createService = async (name: string, weeklyCapacity: number | null) =>
  (await api.post<{ service: WaitlistService }>('/waitlist/services', { name, weeklyCapacity })).data.service;

export const updateService = async (id: string, changes: Partial<Pick<WaitlistService, 'name' | 'weeklyCapacity' | 'active'>>) =>
  (await api.patch<{ service: WaitlistService }>(`/waitlist/services/${id}`, changes)).data.service;

export const listEntries = async (params: { serviceId: string; status: EntryStatus; priority?: Priority; page: number }) =>
  (await api.get<WaitlistPage>('/waitlist', { params })).data;

export const addReferral = async (input: NewReferral) =>
  (await api.post<{ entry: WaitlistEntry; statusUrl: string }>('/waitlist', input)).data;

type EntryResponse = { entry: WaitlistEntry; timeline: TimelineEvent[]; messages: WaitlistMessage[]; statusUrl?: string };

export const getEntry = async (id: string) => (await api.get<EntryResponse>(`/waitlist/${id}`)).data;

export const changePriority = async (id: string, priority: Priority, reason: PriorityReason) =>
  (await api.post<EntryResponse>(`/waitlist/${id}/priority`, { priority, reason })).data;

export const bookEntry = async (id: string, bookedFor: string) =>
  (await api.post<EntryResponse>(`/waitlist/${id}/book`, { bookedFor })).data;

export const markSeen = async (id: string) => (await api.post<EntryResponse>(`/waitlist/${id}/seen`, {})).data;

export const removeEntry = async (id: string, reason: RemoveReason) =>
  (await api.post<EntryResponse>(`/waitlist/${id}/remove`, { reason })).data;

export const newStatusLink = async (id: string) => (await api.post<EntryResponse>(`/waitlist/${id}/link`, {})).data;
