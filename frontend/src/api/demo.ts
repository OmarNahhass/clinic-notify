import { api } from './client';
import type { Clinic, User } from './auth';

// The public demo (backend DEMO_MODE): each visitor gets their own fictional clinic, deleted after a day.
// Built with VITE_DEMO_MODE=true, the dashboard offers it on the login page and says so on every page.

export const IS_DEMO = import.meta.env.VITE_DEMO_MODE === 'true';

export const startDemo = async (language: 'en' | 'fr') =>
  (await api.post<{ token: string; clinic: Clinic; user: User; expiresInHours: number }>('/demo/session', { language })).data;
