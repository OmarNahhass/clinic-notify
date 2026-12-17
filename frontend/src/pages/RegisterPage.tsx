import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { Clinic, Province, PROVINCE_LABELS, register as registerClinic, RegisterInput, User } from '../api/auth';
import { toApiError } from '../api/client';
import { useSession } from '../auth/session';
import { ApiKeyReveal } from '../components/ApiKeyReveal';
import { Alert, AuthCard, Button, SelectField, TextField } from '../components/ui';
import { useText } from '../i18n';
import { authText } from '../i18n/auth';
import { commonText } from '../i18n/common';
import { labels } from '../i18n/labels';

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
  const t = useText(authText);
  const c = useText(commonText);
  // Shown once after signing up; the server never returns it again
  const [created, setCreated] = useState<{ token: string; apiKey: string; clinic: Clinic; user: User } | null>(null);

  const onSubmit = handleSubmit(async (input) => {
    setFormError(null);
    try {
      setCreated(await registerClinic(input));
    } catch (err) {
      const apiError = toApiError(err);
      if (apiError.status === 409) return setError('email', { message: t.emailTaken });
      if (apiError.status === 429) return setFormError(t.tooManySignups);
      apiError.fields.forEach((f) => setError(f.field as keyof RegisterInput, { message: f.message }));
      if (apiError.fields.length === 0) setFormError(apiError.message);
    }
  });

  if (created) {
    return (
      <AuthCard title={t.saveApiKey}>
        <div className="space-y-4">
          <ApiKeyReveal apiKey={created.apiKey} />
          <Button className="w-full" onClick={() => {
            signIn(created.token, created.clinic, created.user);
            navigate('/', { replace: true });
          }}>
            {t.savedContinue}
          </Button>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t.createTitle} footer={<>{t.haveAccount} <Link to="/login" className="font-medium text-teal-800 hover:underline">{t.logIn}</Link></>}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {formError && <Alert>{formError}</Alert>}
        <TextField label={t.clinicName} autoComplete="organization" autoFocus
          {...register('name', { required: t.enterClinicName, maxLength: { value: 255, message: c.atMost(255) } })}
          error={formState.errors.name?.message} />
        <TextField label={t.yourName} autoComplete="name" hint={t.yourNameHint}
          {...register('adminName', { required: t.enterYourName, maxLength: { value: 255, message: c.atMost(255) } })}
          error={formState.errors.adminName?.message} />
        <TextField label={t.yourEmail} type="email" autoComplete="username"
          {...register('email', { required: t.enterAnEmail })} error={formState.errors.email?.message} />
        <TextField label={t.password} type="password" autoComplete="new-password" hint={c.passwordHint}
          {...register('password', {
            required: c.chooseAPassword,
            minLength: { value: 12, message: c.atLeast(12) },
            maxLength: { value: 72, message: c.atMost(72) },
          })}
          error={formState.errors.password?.message} />
        <SelectField label={t.timezone} hint={t.timezoneHint}
          {...register('timezone', { required: true })} error={formState.errors.timezone?.message}>
          {timezones.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, ' ')}</option>)}
        </SelectField>
        <SelectField label={t.province} hint={t.provinceHint} {...register('province')} error={formState.errors.province?.message}>
          <option value="">{t.noProvince}</option>
          {(Object.keys(PROVINCE_LABELS) as Province[]).map((p) => <option key={p} value={p}>{labels().province[p]}</option>)}
        </SelectField>
        <TextField label={t.clinicPhone} type="tel" autoComplete="tel" hint={t.clinicPhoneHint}
          {...register('phone')} error={formState.errors.phone?.message} />
        <SelectField label={t.ehrSystem} {...register('ehrSystem')} error={formState.errors.ehrSystem?.message}>
          <option value="none">{t.noEhr}</option>
          <option value="epic">Epic</option>
          <option value="cerner">Cerner / Oracle Health</option>
        </SelectField>
        <Button type="submit" className="w-full" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? t.creating : t.createAccount}
        </Button>
      </form>
    </AuthCard>
  );
};
