import { lazy, ReactNode, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useSession } from './auth/session';
import { Layout } from './components/Layout';
import { AuditLogPage } from './pages/AuditLogPage';
import { CallbacksPage } from './pages/CallbacksPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { SettingsPage } from './pages/SettingsPage';

// The charting library is large, so it only loads for the page that uses it
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })));

const Loading = () => <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">Loading…</div>;

// Signed-out visitors go to /login, remembering where they were headed
const RequireSession = ({ children }: { children: ReactNode }) => {
  const { status } = useSession();
  const location = useLocation();
  if (status === 'loading') return <Loading />;
  if (status === 'signed-out') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
};

const SignedOutOnly = ({ children }: { children: ReactNode }) => {
  const { status } = useSession();
  if (status === 'loading') return <Loading />;
  return status === 'signed-in' ? <Navigate to="/" replace /> : <>{children}</>;
};

export const App = () => (
  <BrowserRouter>
    <Routes>
      <Route path="/login" element={<SignedOutOnly><LoginPage /></SignedOutOnly>} />
      <Route path="/register" element={<SignedOutOnly><RegisterPage /></SignedOutOnly>} />
      <Route path="/forgot-password" element={<SignedOutOnly><ForgotPasswordPage /></SignedOutOnly>} />
      {/* Works signed in or out: a reset link can be opened in a tab that is still logged in */}
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<RequireSession><Layout /></RequireSession>}>
        <Route index element={<CallbacksPage />} />
        <Route path="analytics" element={<Suspense fallback={<Loading />}><AnalyticsPage /></Suspense>} />
        <Route path="audit-log" element={<AuditLogPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </BrowserRouter>
);
