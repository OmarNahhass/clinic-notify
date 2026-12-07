import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { login } from '../api/auth';
import { toApiError } from '../api/client';
import { IS_DEMO, SLOW_START_HINT_MS, startDemo, wakeDemoServer } from '../api/demo';
import { IDLE_TIMEOUT_MINUTES, useSession } from '../auth/session';
import { Alert, AuthCard, Button, TextField } from '../components/ui';

interface Form {
  email: string;
  password: string;
}

const LOGOUT_MESSAGES = {
  idle: `You were logged out after ${IDLE_TIMEOUT_MINUTES} minutes of inactivity.`,
  expired: 'Your session expired. Please log in again.',
  manual: null,
};

export const LoginPage = () => {
  const { signIn, lastLogoutReason } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const { register, handleSubmit, formState } = useForm<Form>();
  const [error, setError] = useState<string | null>(null);
  const [startingDemo, setStartingDemo] = useState<'en' | 'fr' | null>(null);
  const [slowStart, setSlowStart] = useState(false);

  // Wake the demo's sleeping server while the visitor reads the page
  useEffect(() => {
    if (IS_DEMO) wakeDemoServer();
  }, []);

  // If the clinic takes a while, say why instead of leaving a spinner
  useEffect(() => {
    if (!startingDemo) return setSlowStart(false);
    const timer = window.setTimeout(() => setSlowStart(true), SLOW_START_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [startingDemo]);

  const tryDemo = async (language: 'en' | 'fr') => {
    setError(null);
    setStartingDemo(language);
    try {
      const { token, clinic, user } = await startDemo(language);
      signIn(token, clinic, user);
      navigate('/waitlist', { replace: true }); // the headline feature
    } catch (err) {
      setError(toApiError(err).message);
      setStartingDemo(null);
    }
  };

  const onSubmit = handleSubmit(async ({ email, password }) => {
    setError(null);
    try {
      const { token, clinic, user } = await login(email, password);
      signIn(token, clinic, user);
      // Back to the page they were on before being logged out, if any
      navigate((location.state as { from?: string } | null)?.from ?? '/', { replace: true });
    } catch (err) {
      const apiError = toApiError(err);
      setError(apiError.status === 429 ? 'Too many failed attempts. Wait 15 minutes and try again.' : apiError.status === 401
        ? 'Incorrect email or password.' : apiError.message);
    }
  });

  const logoutMessage = lastLogoutReason ? LOGOUT_MESSAGES[lastLogoutReason] : null;

  return (
    <AuthCard title={IS_DEMO ? 'Try Clinic Notify' : 'Log in'}
      footer={IS_DEMO ? null : <>New clinic? <Link to="/register" className="font-medium text-teal-800 hover:underline">Create an account</Link></>}>
      {IS_DEMO && (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">
            Open your own copy of a fictional medical centre: three specialist waiting lists with six months of history, and two
            weeks of lab orders, messages and calls. Change anything you like: nobody else sees your copy, it's deleted after
            24 hours, and no real text or email is ever sent.
          </p>
          <p className="text-sm text-slate-600">
            To see what a patient sees, open anyone on the waiting list and choose <strong>New private link</strong>.
          </p>
          {error && <Alert>{error}</Alert>}
          {slowStart && (
            <Alert tone="info">
              Waking up the demo server. It runs on free hosting that sleeps when nobody's using it, so this can take up to a minute.
            </Alert>
          )}
          <Button className="w-full" disabled={!!startingDemo} onClick={() => tryDemo('en')}>
            {startingDemo === 'en' ? 'Setting up your clinic…' : 'Try the demo'}
          </Button>
          <Button variant="secondary" className="w-full" disabled={!!startingDemo} onClick={() => tryDemo('fr')}>
            {startingDemo === 'fr' ? 'Préparation de votre clinique…' : 'Essayer la clinique en français'}
          </Button>
        </div>
      )}
      {/* Demo copies have random passwords nobody sees: closing the tab ends that copy's session */}
      {!IS_DEMO && <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {logoutMessage && !error && <Alert tone="info">{logoutMessage}</Alert>}
        {error && <Alert>{error}</Alert>}
        <TextField label="Email" type="email" autoComplete="username" autoFocus
          {...register('email', { required: 'Enter your email' })} error={formState.errors.email?.message} />
        <TextField label="Password" type="password" autoComplete="current-password"
          {...register('password', { required: 'Enter your password' })} error={formState.errors.password?.message} />
        <div className="text-right text-sm">
          <Link to="/forgot-password" className="font-medium text-teal-800 hover:underline">Forgot password?</Link>
        </div>
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Logging in…' : 'Log in'}
        </Button>
      </form>}
    </AuthCard>
  );
};
