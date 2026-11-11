import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { resetPassword } from '../api/auth';
import { toApiError } from '../api/client';
import { useSession } from '../auth/session';
import { Alert, AuthCard, Button, TextField } from '../components/ui';

interface Form {
  password: string;
  confirm: string;
}

// Also the screen an invited staff member lands on (/accept-invite): same token, same API call, friendlier words
export const ResetPasswordPage = ({ invite = false }: { invite?: boolean }) => {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token'));
  // Then take it out of the address bar, so it doesn't linger in browser history
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('token')) return;
    url.searchParams.delete('token');
    window.history.replaceState(window.history.state, '', url.pathname + url.search);
  }, []);
  const { status, signOut } = useSession();
  const navigate = useNavigate();
  const { register, handleSubmit, formState, getValues, setError } = useForm<Form>();
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const onSubmit = handleSubmit(async ({ password }) => {
    setFormError(null);
    try {
      await resetPassword(token!, password);
      // A reset logs out every session, including one open in this tab. Accepting an invite is someone
      // new, so an admin trying the link in their own tab stays signed in.
      if (status === 'signed-in' && !invite) signOut('manual');
      setDone(true);
    } catch (err) {
      const apiError = toApiError(err);
      if (apiError.fields.length > 0) setError('password', { message: apiError.fields[0].message });
      else setFormError(apiError.status === 429 ? 'Too many attempts. Try again in an hour.' : apiError.message);
    }
  });

  const requestNew = invite
    ? <span>Ask your clinic's admin to send the invitation again.</span>
    : <Link to="/forgot-password" className="font-medium text-teal-800 hover:underline">Ask for a new link</Link>;

  if (!token) {
    return (
      <AuthCard title={invite ? 'Invitation link missing' : 'Reset link missing'} footer={requestNew}>
        <p className="text-sm text-slate-700">Open the link from your email again, or ask for a new one.</p>
      </AuthCard>
    );
  }

  if (done) {
    return (
      <AuthCard title={invite ? "You're all set" : 'Password changed'}>
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {invite ? 'Your password is set. Log in with your email and new password.' : 'Your new password is set. For safety, every device that was logged in has been logged out.'}
          </p>
          <Button className="w-full" onClick={() => navigate('/login', { replace: true })}>Log in</Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={invite ? 'Set up your account' : 'Choose a new password'} footer={formError ? requestNew : undefined}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError && <Alert>{formError}</Alert>}
        <TextField label="New password" type="password" autoComplete="new-password" autoFocus hint="12 to 72 characters"
          {...register('password', {
            required: 'Choose a password',
            minLength: { value: 12, message: 'At least 12 characters' },
            maxLength: { value: 72, message: 'At most 72 characters' },
          })}
          error={formState.errors.password?.message} />
        <TextField label="Confirm new password" type="password" autoComplete="new-password"
          {...register('confirm', { validate: (v) => v === getValues('password') || 'Passwords do not match' })}
          error={formState.errors.confirm?.message} />
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Saving…' : invite ? 'Set password' : 'Set new password'}
        </Button>
      </form>
    </AuthCard>
  );
};
