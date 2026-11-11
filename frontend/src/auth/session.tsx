import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { setAuthToken, setUnauthorizedHandler } from '../api/client';
import { Clinic, fetchMe, User } from '../api/auth';

// ============================================
// SESSION
// ============================================
// The login token lives in sessionStorage: it survives a page reload but ends when the tab closes,
// and it is never shared with other tabs. Staff are logged out after IDLE_MINUTES without activity
// (HIPAA automatic logoff), on any 401 from the API, and when they click "Log out".
// Logging out also clears the query cache, so no patient data stays in memory.

const TOKEN_KEY = 'clinic-notify.token';
const IDLE_MINUTES = Number(import.meta.env.VITE_IDLE_TIMEOUT_MINUTES) || 15;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'scroll', 'touchstart'] as const;

export type LogoutReason = 'manual' | 'idle' | 'expired';

interface Session {
  clinic: Clinic | null;
  user: User | null; // the person signed in
  isAdmin: boolean;
  status: 'loading' | 'signed-out' | 'signed-in';
  lastLogoutReason: LogoutReason | null;
  signIn: (token: string, clinic: Clinic, user: User) => void;
  updateClinic: (clinic: Clinic) => void; // after account changes, e.g. a new API key prefix
  updateUser: (user: User) => void; // e.g. after an admin changes their own role
  signOut: (reason?: LogoutReason) => void;
}

const SessionContext = createContext<Session | null>(null);

const readToken = () => {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null; // storage blocked: the session just won't survive a reload
  }
};
const writeToken = (token: string | null) => {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
};

export const SessionProvider = ({ children }: { children: ReactNode }) => {
  const queryClient = useQueryClient();
  const [clinic, setClinic] = useState<Clinic | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<Session['status']>(() => (readToken() ? 'loading' : 'signed-out'));
  const [lastLogoutReason, setLastLogoutReason] = useState<LogoutReason | null>(null);

  const signOut = useCallback((reason: LogoutReason = 'manual') => {
    writeToken(null);
    setAuthToken(null);
    queryClient.clear();
    setClinic(null);
    setUser(null);
    setStatus('signed-out');
    setLastLogoutReason(reason);
  }, [queryClient]);

  const signIn = useCallback((token: string, signedIn: Clinic, person: User) => {
    writeToken(token);
    setAuthToken(token);
    setClinic(signedIn);
    setUser(person);
    setStatus('signed-in');
    setLastLogoutReason(null);
  }, []);

  // Restore a session after a page reload: the token may have expired meanwhile, so ask the API
  useEffect(() => {
    setUnauthorizedHandler(() => signOut('expired'));
    const token = readToken();
    if (!token) return;
    setAuthToken(token);
    fetchMe()
      .then((me) => {
        setClinic(me.clinic);
        setUser(me.user);
        setStatus('signed-in');
      })
      .catch(() => signOut('expired'));
  }, [signOut]);

  // Idle logout
  const idleTimer = useRef<number>();
  useEffect(() => {
    if (status !== 'signed-in') return;
    const reset = () => {
      window.clearTimeout(idleTimer.current);
      idleTimer.current = window.setTimeout(() => signOut('idle'), IDLE_MINUTES * 60_000);
    };
    reset();
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      window.clearTimeout(idleTimer.current);
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [status, signOut]);

  const value = useMemo(
    () => ({ clinic, user, isAdmin: user?.role === 'admin', status, lastLogoutReason, signIn, signOut, updateClinic: setClinic, updateUser: setUser }),
    [clinic, user, status, lastLogoutReason, signIn, signOut]
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
};

export const useSession = () => {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
};

export const IDLE_TIMEOUT_MINUTES = IDLE_MINUTES;
