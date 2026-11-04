import { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useSession } from './auth/session';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';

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

// Placeholder until the callbacks screen is built
const Home = () => {
  const { clinic } = useSession();
  return <h1 className="text-xl font-semibold">Welcome, {clinic?.name}</h1>;
};

export const App = () => (
  <BrowserRouter>
    <Routes>
      <Route path="/login" element={<SignedOutOnly><LoginPage /></SignedOutOnly>} />
      <Route path="/register" element={<SignedOutOnly><RegisterPage /></SignedOutOnly>} />
      <Route element={<RequireSession><Layout /></RequireSession>}>
        <Route index element={<Home />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </BrowserRouter>
);
