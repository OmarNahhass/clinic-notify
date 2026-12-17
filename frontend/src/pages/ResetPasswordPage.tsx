import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { resetPassword } from '../api/auth';
import { toApiError } from '../api/client';
import { useSession } from '../auth/session';
import { Alert, AuthCard, Button, TextField } from '../components/ui';
import { useText } from '../i18n';
import { authText } from '../i18n/auth';
import { commonText } from '../i18n/common';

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
  const t = useText(authText);
  const c = useText(commonText);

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
      else setFormError(apiError.status === 429 ? t.tooManyAttempts : apiError.message);
    }
  });

  const requestNew = invite
    ? <span>{t.askAdminAgain}</span>
    : <Link to="/forgot-password" className="font-medium text-teal-800 hover:underline">{t.askNewLink}</Link>;

  if (!token) {
    return (
      <AuthCard title={invite ? t.inviteMissing : t.resetMissing} footer={requestNew}>
        <p className="text-sm text-slate-700">{t.openLinkAgain}</p>
      </AuthCard>
    );
  }

  if (done) {
    return (
      <AuthCard title={invite ? t.allSet : t.passwordChanged}>
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {invite ? t.inviteDone : t.resetDone}
          </p>
          <Button className="w-full" onClick={() => navigate('/login', { replace: true })}>{t.logIn}</Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={invite ? t.setUpAccount : t.chooseNewPassword} footer={formError ? requestNew : undefined}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError && <Alert>{formError}</Alert>}
        <TextField label={t.newPassword} type="password" autoComplete="new-password" autoFocus hint={c.passwordHint}
          {...register('password', {
            required: c.chooseAPassword,
            minLength: { value: 12, message: c.atLeast(12) },
            maxLength: { value: 72, message: c.atMost(72) },
          })}
          error={formState.errors.password?.message} />
        <TextField label={t.confirmNewPassword} type="password" autoComplete="new-password"
          {...register('confirm', { validate: (v) => v === getValues('password') || c.passwordsDiffer })}
          error={formState.errors.confirm?.message} />
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? c.saving : invite ? t.setPassword : t.setNewPassword}
        </Button>
      </form>
    </AuthCard>
  );
};
