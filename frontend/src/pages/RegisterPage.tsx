import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { Clinic, Province, PROVINCE_LABELS, register as registerClinic, RegisterInput, User } from '../api/auth';
import { toApiError } from '../api/client';
import { useSession } from '../auth/session';
import { ApiKeyReveal } from '../components/ApiKeyReveal';
import { Alert, AuthCard, Button, SelectField, TextField } from '../components/ui';

const browserTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'America/New_York';
  }
};

const allTimezones = (): string[] => {
  const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  const zones = supported ? supported('timeZone') : ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'];
  // The browser's own zone must be selectable, or the form starts with an empty, unsubmittable choice.
  // It may be missing: "UTC" or an older alias like "Asia/Calcutta" aren't in the browser's canonical list.
  const own = browserTimezone();
  return zones.includes(own) ? zones : [own, ...zones];
};

export const RegisterPage = () => {
  const { signIn } = useSession();
  const navigate = useNavigate();
  const timezones = useMemo(allTimezones, []);
  const { register, handleSubmit, formState, setError } = useForm<RegisterInput>({
    defaultValues: { timezone: browserTimezone(), ehrSystem: 'none' },
  });
  const [formError, setFormError] = useState<string | null>(null);
  // Shown once after signing up; the server never returns it again
  const [created, setCreated] = useState<{ token: string; apiKey: string; clinic: Clinic; user: User } | null>(null);

  const onSubmit = handleSubmit(async (input) => {
    setFormError(null);
    try {
      setCreated(await registerClinic(input));
    } catch (err) {
      const apiError = toApiError(err);
      if (apiError.status === 409) return setError('email', { message: 'An account with this email already exists' });
      if (apiError.status === 429) return setFormError('Too many sign-up attempts. Try again in an hour.');
      apiError.fields.forEach((f) => setError(f.field as keyof RegisterInput, { message: f.message }));
      if (apiError.fields.length === 0) setFormError(apiError.message);
    }
  });

  if (created) {
    return (
      <AuthCard title="Save your API key">
        <div className="space-y-4">
          <ApiKeyReveal apiKey={created.apiKey} />
          <Button className="w-full" onClick={() => {
            signIn(created.token, created.clinic, created.user);
            navigate('/', { replace: true });
          }}>
            I've saved it, continue
          </Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Create your clinic account" footer={<>Already have an account? <Link to="/login" className="font-medium text-teal-800 hover:underline">Log in</Link></>}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError && <Alert>{formError}</Alert>}
        <TextField label="Clinic name" autoComplete="organization" autoFocus
          {...register('name', { required: 'Enter the clinic name', maxLength: { value: 255, message: 'At most 255 characters' } })}
          error={formState.errors.name?.message} />
        <TextField label="Your name" autoComplete="name" hint="You'll be the clinic's first admin, and can invite your colleagues"
          {...register('adminName', { required: 'Enter your name', maxLength: { value: 255, message: 'At most 255 characters' } })}
          error={formState.errors.adminName?.message} />
        <TextField label="Your email" type="email" autoComplete="username"
          {...register('email', { required: 'Enter an email' })} error={formState.errors.email?.message} />
        <TextField label="Password" type="password" autoComplete="new-password" hint="12 to 72 characters"
          {...register('password', {
            required: 'Choose a password',
            minLength: { value: 12, message: 'At least 12 characters' },
            maxLength: { value: 72, message: 'At most 72 characters' },
          })}
          error={formState.errors.password?.message} />
        <SelectField label="Clinic timezone" hint="Sets quiet hours and callback times for patient messages"
          {...register('timezone', { required: true })} error={formState.errors.timezone?.message}>
          {timezones.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, ' ')}</option>)}
        </SelectField>
        <SelectField label="Province" hint="No callbacks are scheduled on its statutory holidays" {...register('province')} error={formState.errors.province?.message}>
          <option value="">Not set (national holidays only)</option>
          {(Object.keys(PROVINCE_LABELS) as Province[]).map((p) => <option key={p} value={p}>{PROVINCE_LABELS[p]}</option>)}
        </SelectField>
        <TextField label="Clinic phone (optional)" type="tel" autoComplete="tel" hint="Shown in patient messages as the number to call, and the one you call from"
          {...register('phone')} error={formState.errors.phone?.message} />
        <SelectField label="EHR system" {...register('ehrSystem')} error={formState.errors.ehrSystem?.message}>
          <option value="none">None yet</option>
          <option value="epic">Epic</option>
          <option value="cerner">Cerner / Oracle Health</option>
        </SelectField>
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthCard>
  );
};
