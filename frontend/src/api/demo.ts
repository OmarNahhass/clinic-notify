import { api } from './client';
import type { Clinic, User } from './auth';

// The public demo (backend DEMO_MODE): each visitor gets their own fictional clinic, deleted after a day.
// Built with VITE_DEMO_MODE=true, the dashboard offers it on the login page and says so on every page.

export const IS_DEMO = import.meta.env.VITE_DEMO_MODE === 'true';

// The demo's free hosting puts the server to sleep when nobody uses it, and waking it takes up to a minute.
// So the demo waits longer than the usual 15 seconds, and pings the server as soon as the page opens,
// so it's usually awake by the time the visitor clicks.
const WAKE_TIMEOUT_MS = 90_000;
export const SLOW_START_HINT_MS = 4_000;

export const wakeDemoServer = () => {
  try {
    const origin = new URL(api.defaults.baseURL ?? '').origin;
    // Fire and forget: only the request matters, not the answer
    void fetch(`${origin}/health`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
  } catch {
    // No valid API address: nothing to wake
  }
};

export const startDemo = async (language: 'en' | 'fr') =>
  (await api.post<{ token: string; clinic: Clinic; user: User; expiresInHours: number }>(
    '/demo/session', { language }, { timeout: WAKE_TIMEOUT_MS },
  )).data;
