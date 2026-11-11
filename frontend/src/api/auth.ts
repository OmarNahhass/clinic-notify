import { api } from './client';

// Shapes from docs/API.md#auth

export interface Clinic {
  id: string;
  name: string;
  email: string;
  apiKeyPrefix: string | null;
  ehrSystem: 'epic' | 'cerner' | 'none';
  timezone: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  timezone: string;
  ehrSystem: Clinic['ehrSystem'];
}

export const login = async (email: string, password: string) =>
  (await api.post<{ token: string; clinic: Clinic }>('/auth/login', { email, password })).data;

export const register = async (input: RegisterInput) =>
  (await api.post<{ token: string; apiKey: string; clinic: Clinic }>('/auth/register', input)).data;

export const fetchMe = async () => (await api.get<{ clinic: Clinic }>('/auth/me')).data.clinic;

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
