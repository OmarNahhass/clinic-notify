import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { login } from '../api/auth';
import { toApiError } from '../api/client';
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
    <AuthCard title="Log in" footer={<>New clinic? <Link to="/register" className="font-medium text-teal-800 hover:underline">Create an account</Link></>}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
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
      </form>
    </AuthCard>
  );
};
