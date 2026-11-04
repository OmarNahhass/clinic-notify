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
