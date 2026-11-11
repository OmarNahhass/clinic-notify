import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { requestPasswordReset } from '../api/auth';
import { toApiError } from '../api/client';
import { Alert, AuthCard, Button, TextField } from '../components/ui';

export const ForgotPasswordPage = () => {
  const { register, handleSubmit, formState } = useForm<{ email: string }>();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = handleSubmit(async ({ email }) => {
    setError(null);
    try {
      await requestPasswordReset(email);
      setSentTo(email.trim());
    } catch (err) {
      const apiError = toApiError(err);
      setError(apiError.status === 429 ? 'Too many requests. Try again in an hour.' : apiError.message);
    }
  });

  const back = <Link to="/login" className="font-medium text-teal-800 hover:underline">Back to log in</Link>;

  if (sentTo) {
    return (
      <AuthCard title="Check your email" footer={back}>
        {/* Same message whether or not the account exists: the server never says */}
        <p className="text-sm text-slate-700">
          If an account uses <span className="font-medium">{sentTo}</span>, we've sent it a link to choose a new password.
          The link works once, for 60 minutes. Check spam if it doesn't arrive in a few minutes.
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Reset your password" footer={back}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <p className="text-sm text-slate-600">Enter your clinic's login email and we'll send you a link to choose a new password.</p>
        {error && <Alert>{error}</Alert>}
        <TextField label="Email" type="email" autoComplete="username" autoFocus
          {...register('email', { required: 'Enter your email' })} error={formState.errors.email?.message} />
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Sending…' : 'Send reset link'}
        </Button>
      </form>
    </AuthCard>
  );
};
