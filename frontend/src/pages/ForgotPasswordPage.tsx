import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router-dom';
import { requestPasswordReset } from '../api/auth';
import { toApiError } from '../api/client';
import { Alert, AuthCard, Button, TextField } from '../components/ui';
import { useText } from '../i18n';
import { authText } from '../i18n/auth';

export const ForgotPasswordPage = () => {
  const { register, handleSubmit, formState } = useForm<{ email: string }>();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useText(authText);

  const onSubmit = handleSubmit(async ({ email }) => {
    setError(null);
    try {
      await requestPasswordReset(email);
      setSentTo(email.trim());
    } catch (err) {
      const apiError = toApiError(err);
      setError(apiError.status === 429 ? t.tooManyRequests : apiError.message);
    }
  });

  const back = <Link to="/login" className="font-medium text-teal-800 hover:underline">{t.backToLogIn}</Link>;

  if (sentTo) {
    return (
      <AuthCard title={t.checkEmail} footer={back}>
        {/* Same message whether or not the account exists: the server never says */}
        <p className="text-sm text-slate-700">{t.resetSent(sentTo)}</p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t.resetTitle} footer={back}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <p className="text-sm text-slate-600">{t.resetIntro}</p>
        {error && <Alert>{error}</Alert>}
        <TextField label={t.email} type="email" autoComplete="username" autoFocus
          {...register('email', { required: t.enterEmail })} error={formState.errors.email?.message} />
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? t.sending : t.sendResetLink}
        </Button>
      </form>
    </AuthCard>
  );
};
