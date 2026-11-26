import { api } from './client';

// Shapes from docs/API.md#auth

export type Language = 'en' | 'fr';
export const LANGUAGE_LABELS: Record<Language, string> = { en: 'English', fr: 'French (Français)' };

// Callback windows skip the province's statutory holidays (Ontario and Quebec in full; elsewhere the national ones)
export const PROVINCE_LABELS = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island',
  QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
} as const;
export type Province = keyof typeof PROVINCE_LABELS;

// When the clinic's team makes callbacks: whole hours in clinic time, days 0 = Sunday ... 6 = Saturday
export interface CallbackHours {
  openHour: number;
  closeHour: number;
  workDays: number[];
}

export interface Clinic {
  id: string;
  name: string;
  email: string;
  apiKeyPrefix: string | null;
  ehrSystem: 'epic' | 'cerner' | 'none';
  timezone: string;
  phone: string | null; // E.164, shown to patients
  replyToEmail: string | null;
  language: Language; // patient messages, unless a patient has their own
  province: Province | null;
  callbackHours: CallbackHours;
  createdAt: string;
  updatedAt: string;
}

// One staff member's login (docs/API.md#staff-admins-only)
export interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'staff';
  status: 'active' | 'invited' | 'deactivated';
  lastLoginAt: string | null;
  createdAt: string;
}

export interface RegisterInput {
  name: string;
  adminName: string;
  email: string;
  password: string;
  timezone: string;
  ehrSystem: Clinic['ehrSystem'];
  province?: Province | '';
  phone?: string;
}

export const login = async (email: string, password: string) =>
  (await api.post<{ token: string; clinic: Clinic; user: User }>('/auth/login', { email, password })).data;

export const register = async (input: RegisterInput) =>
  (await api.post<{ token: string; apiKey: string; clinic: Clinic; user: User }>('/auth/register', input)).data;

export const fetchMe = async () => (await api.get<{ clinic: Clinic; user: User }>('/auth/me')).data;

export const requestPasswordReset = async (email: string) => {
  await api.post('/auth/forgot-password', { email });
};

export const resetPassword = async (token: string, password: string) => {
  await api.post('/auth/reset-password', { token, password });
};

// Every older login token stops working; the response carries the new one
export const changePassword = async (currentPassword: string, newPassword: string) =>
  (await api.put<{ token: string }>('/auth/password', { currentPassword, newPassword })).data.token;

export const replaceApiKey = async (password: string) =>
  (await api.post<{ apiKey: string; clinic: Clinic }>('/auth/api-key', { password })).data;
