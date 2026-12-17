import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { login } from '../api/auth';
import { toApiError } from '../api/client';
import { IS_DEMO, SLOW_START_HINT_MS, startDemo, wakeDemoServer } from '../api/demo';
import { IDLE_TIMEOUT_MINUTES, useSession } from '../auth/session';
import { Alert, AuthCard, Button, TextField } from '../components/ui';
import { useLang, useText } from '../i18n';
import { authText } from '../i18n/auth';

interface Form {
  email: string;
  password: string;
}

export const LoginPage = () => {
  const { signIn, lastLogoutReason } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const { register, handleSubmit, formState } = useForm<Form>();
  const [error, setError] = useState<string | null>(null);
  const [startingDemo, setStartingDemo] = useState<'en' | 'fr' | null>(null);
  const [slowStart, setSlowStart] = useState(false);
  const t = useText(authText);
  const { setLang } = useLang();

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
    setLang(language); // the French demo shows the screens in French too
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
      setError(apiError.status === 429 ? t.tooManyLogins : apiError.status === 401 ? t.wrongPassword : apiError.message);
    }
  });

  const logoutMessage = lastLogoutReason === 'idle' ? t.loggedOutIdle(IDLE_TIMEOUT_MINUTES) : lastLogoutReason === 'expired' ? t.sessionExpired : null;

  return (
    <AuthCard title={IS_DEMO ? t.tryTitle : t.logIn}
      footer={IS_DEMO ? null : <>{t.newClinic} <Link to="/register" className="font-medium text-teal-800 hover:underline">{t.createAccountLink}</Link></>}>
      {IS_DEMO && (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">{t.demoIntro}</p>
          <p className="text-sm text-slate-600">
            {t.demoPatientTip[0]}<strong>{t.newPrivateLink}</strong>{t.demoPatientTip[1]}
          </p>
          {error && <Alert>{error}</Alert>}
          {slowStart && (
            <Alert tone="info">{t.wakingDemo}</Alert>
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
        <TextField label={t.email} type="email" autoComplete="username" autoFocus
          {...register('email', { required: t.enterEmail })} error={formState.errors.email?.message} />
        <TextField label={t.password} type="password" autoComplete="current-password"
          {...register('password', { required: t.enterPassword })} error={formState.errors.password?.message} />
        <div className="text-right text-sm">
          <Link to="/forgot-password" className="font-medium text-teal-800 hover:underline">{t.forgotPassword}</Link>
        </div>
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? t.loggingIn : t.logIn}
        </Button>
      </form>}
    </AuthCard>
  );
};
