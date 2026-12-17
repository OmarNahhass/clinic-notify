import { ReactNode, useState } from 'react';
import { useForm } from 'react-hook-form';
import { downloadExport, updateClinic } from '../api/admin';
import { changePassword, Clinic, Language, LANGUAGE_LABELS, Province, PROVINCE_LABELS, replaceApiKey } from '../api/auth';
import { dayName, describeCallbackHours, hourLabel, WEEK_ORDER } from '../utils/callbackHours';
import { toApiError } from '../api/client';
import { useSession } from '../auth/session';
import { ApiKeyReveal } from '../components/ApiKeyReveal';
import { ClosedDays } from '../components/ClosedDays';
import { Alert, Button, SelectField, TextField } from '../components/ui';
import { labels } from '../i18n/labels';
import { pick, useText } from '../i18n';
import { adminText } from '../i18n/admin';
import { commonText } from '../i18n/common';


const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="rounded-lg bg-white p-6 ring-1 ring-slate-200">
    <h2 className="mb-4 text-base font-semibold">{title}</h2>
    {children}
  </section>
);

const Fact = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="flex flex-wrap justify-between gap-2 py-2 text-sm">
    <dt className="text-slate-600">{label}</dt>
    <dd className="font-medium text-slate-900">{value}</dd>
  </div>
);

const ChangePassword = () => {
  const { clinic, user, signIn } = useSession();
  const { register, handleSubmit, formState, getValues, setError, reset } = useForm<{ currentPassword: string; newPassword: string; confirm: string }>();
  const [message, setMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const t = useText(adminText).settings;
  const c = useText(commonText);

  const onSubmit = handleSubmit(async ({ currentPassword, newPassword }) => {
    setMessage(null);
    try {
      const token = await changePassword(currentPassword, newPassword);
      signIn(token, clinic!, user!); // the old token stopped working with the change
      reset();
      setMessage({ tone: 'info', text: t.passwordChanged });
    } catch (err) {
      const apiError = toApiError(err);
      apiError.fields.forEach((f) => setError(f.field as 'currentPassword' | 'newPassword', { message: f.message.replace(/^currentPassword /, '') }));
      if (apiError.fields.length === 0) {
        setMessage({ tone: 'error', text: apiError.status === 429 ? t.tooManyAttempts : apiError.message });
      }
    }
  });

  return (
    <form onSubmit={onSubmit} className="max-w-md space-y-4" noValidate>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <TextField label={t.currentPassword} type="password" autoComplete="current-password"
        {...register('currentPassword', { required: t.enterCurrent })} error={formState.errors.currentPassword?.message} />
      <TextField label={t.newPassword} type="password" autoComplete="new-password" hint={c.passwordHint}
        {...register('newPassword', {
          required: t.chooseNew,
          minLength: { value: 12, message: c.atLeast(12) },
          maxLength: { value: 72, message: c.atMost(72) },
        })}
        error={formState.errors.newPassword?.message} />
      <TextField label={t.confirmNew} type="password" autoComplete="new-password"
        {...register('confirm', { validate: (v) => v === getValues('newPassword') || c.passwordsDiffer })}
        error={formState.errors.confirm?.message} />
      <Button type="submit" disabled={formState.isSubmitting}>{formState.isSubmitting ? c.saving : t.changePassword}</Button>
    </form>
  );
};

// North American numbers as "(416) 555-0123", others as stored (matches the backend's patient messages)
const formatPhone = (e164: string) => {
  const nanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return nanp ? `(${nanp[1]}) ${nanp[2]}-${nanp[3]}` : e164;
};

// What patients see: the clinic's name, the number to call (and that calls come from), and where email replies go
interface ClinicForm {
  name: string;
  phone: string;
  replyToEmail: string;
  language: Language;
  province: Province | '';
  openHour: string;
  closeHour: string;
  workDays: string[];
}

const toForm = (c: Clinic): ClinicForm => ({
  name: c.name,
  phone: c.phone ? formatPhone(c.phone) : '',
  replyToEmail: c.replyToEmail ?? '',
  language: c.language,
  province: c.province ?? '',
  openHour: String(c.callbackHours.openHour),
  closeHour: String(c.callbackHours.closeHour),
  workDays: c.callbackHours.workDays.map(String),
});

const FIELD_OF: Record<string, keyof ClinicForm> = {
  'callbackHours.openHour': 'openHour', 'callbackHours.closeHour': 'closeHour', 'callbackHours.workDays': 'workDays',
};

const ClinicDetails = () => {
  const { clinic, updateClinic: setClinic } = useSession();
  const { register, handleSubmit, formState, setError, reset } = useForm<ClinicForm>({ defaultValues: toForm(clinic!) });
  const [saved, setSaved] = useState(false);
  const t = useText(adminText).settings;
  const c = useText(commonText);

  const onSubmit = handleSubmit(async ({ openHour, closeHour, workDays, ...details }) => {
    setSaved(false);
    try {
      const updated = await updateClinic({
        ...details,
        callbackHours: { openHour: Number(openHour), closeHour: Number(closeHour), workDays: workDays.map(Number) },
      });
      setClinic(updated);
      reset(toForm(updated));
      setSaved(true);
    } catch (err) {
      // "phone must be a phone number" -> "must be a phone number" (the field name is already the label)
      toApiError(err).fields.forEach((f) => {
        const name = f.field.split('.').pop()!;
        const message = f.message.startsWith(`${name} `) ? f.message.slice(name.length + 1) : f.message;
        setError(FIELD_OF[f.field] ?? (f.field as keyof ClinicForm), { message });
      });
    }
  });

  return (
    <form onSubmit={onSubmit} className="mt-4 max-w-md space-y-4 border-t border-slate-100 pt-4" noValidate>
      <p className="text-sm text-slate-600">{t.patientsSee}</p>
      {saved && <Alert tone="info">{t.saved}</Alert>}
      <TextField label={t.clinicName} {...register('name', { required: t.enterClinicName })} error={formState.errors.name?.message} />
      <TextField label={t.phone} type="tel" hint={t.phoneHint}
        {...register('phone')} error={formState.errors.phone?.message} />
      <TextField label={t.replyTo} type="email" hint={t.replyToHint}
        {...register('replyToEmail')} error={formState.errors.replyToEmail?.message} />
      <SelectField label={t.messageLanguage} hint={t.languageHint}
        {...register('language')}>
        {(Object.keys(LANGUAGE_LABELS) as Language[]).map((l) => <option key={l} value={l}>{labels().language[l]}</option>)}
      </SelectField>
      <SelectField label={t.province} hint={t.provinceHint}
        {...register('province')}>
        <option value="">{t.noProvince}</option>
        {(Object.keys(PROVINCE_LABELS) as Province[]).map((p) => <option key={p} value={p}>{labels().province[p]}</option>)}
      </SelectField>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-slate-700">{t.callbackHours}</legend>
        <p className="text-xs text-slate-500">{t.hoursIntro}</p>
        <div className="grid grid-cols-2 gap-3">
          <SelectField label={t.from} {...register('openHour')} error={formState.errors.openHour?.message}>
            {Array.from({ length: 15 }, (_, i) => i + 6).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </SelectField>
          <SelectField label={t.until} {...register('closeHour')} error={formState.errors.closeHour?.message}>
            {Array.from({ length: 15 }, (_, i) => i + 8).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </SelectField>
        </div>
        <div>
          <div className="flex flex-wrap gap-x-4 gap-y-2" role="group" aria-label={t.callbackDays}>
            {WEEK_ORDER.map((d) => (
              <label key={d} className="flex items-center gap-1.5 text-sm text-slate-700">
                <input type="checkbox" value={d} className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                  {...register('workDays', { validate: (v) => v.length > 0 || t.pickADay })} />
                {dayName(d)}
              </label>
            ))}
          </div>
          {formState.errors.workDays && <p className="mt-1 text-xs text-red-700">{formState.errors.workDays.message}</p>}
        </div>
      </fieldset>

      <Button type="submit" disabled={formState.isSubmitting || !formState.isDirty}>{formState.isSubmitting ? c.saving : c.save}</Button>
    </form>
  );
};

const ExportData = () => {
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  const t = useText(adminText).settings;
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">{t.exportIntro}</p>
      <p className="text-sm text-slate-600">{t.exportCare}</p>
      {state.done && <Alert tone="info">{t.downloaded(state.done)}</Alert>}
      {state.error && <Alert>{t.exportFailed} {state.error}</Alert>}
      <Button variant="secondary" disabled={state.busy} onClick={async () => {
        setState({ busy: true });
        try {
          setState({ busy: false, done: await downloadExport() });
        } catch (err) {
          setState({ busy: false, error: toApiError(err).message });
        }
      }}>
        {state.busy ? t.preparing : t.downloadAll}
      </Button>
    </div>
  );
};

const ReplaceApiKey = () => {
  const { updateClinic } = useSession();
  const [confirming, setConfirming] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const { register, handleSubmit, formState, setError, reset } = useForm<{ password: string }>();
  const [error, setFormError] = useState<string | null>(null);
  const t = useText(adminText).settings;
  const c = useText(commonText);

  const onSubmit = handleSubmit(async ({ password }) => {
    setFormError(null);
    try {
      const result = await replaceApiKey(password);
      updateClinic(result.clinic);
      setNewKey(result.apiKey);
      setConfirming(false);
      reset();
    } catch (err) {
      const apiError = toApiError(err);
      if (apiError.fields.length > 0) setError('password', { message: t.wrongPassword });
      else setFormError(apiError.status === 429 ? t.tooManyAttempts : apiError.message);
    }
  });

  if (newKey) {
    return (
      <div className="max-w-xl space-y-4">
        <ApiKeyReveal apiKey={newKey} replaced />
        <Button variant="secondary" onClick={() => setNewKey(null)}>{t.savedIt}</Button>
      </div>
    );
  }

  if (!confirming) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-600">{t.replaceIntro}</p>
        <Button variant="secondary" onClick={() => setConfirming(true)}>{t.replaceKey}</Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="max-w-md space-y-4" noValidate>
      <Alert tone="warning">{t.stopsWorking}</Alert>
      {error && <Alert>{error}</Alert>}
      <TextField label={t.yourPassword} type="password" autoComplete="current-password" autoFocus
        {...register('password', { required: t.enterToConfirm })} error={formState.errors.password?.message} />
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={() => {
          setConfirming(false);
          reset();
        }}>{c.cancel}</Button>
        <Button type="submit" variant="danger" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? t.replacing : t.replace}
        </Button>
      </div>
    </form>
  );
};

export const SettingsPage = () => {
  const { clinic, user, isAdmin } = useSession();
  const a = useText(adminText);
  const t = a.settings;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t.title}</h1>
      <Section title={t.yourAccount}>
        <dl className="divide-y divide-slate-100">
          <Fact label={t.name} value={user!.name} />
          <Fact label={t.loginEmail} value={user!.email} />
          <Fact label={t.role} value={a.roles[user!.role]} />
        </dl>
      </Section>
      <Section title={t.password}>
        <ChangePassword />
      </Section>
      <Section title={t.clinic}>
        <dl className="divide-y divide-slate-100">
          {!isAdmin && <Fact label={t.name} value={clinic!.name} />}
          {!isAdmin && <Fact label={t.phone} value={clinic!.phone ? formatPhone(clinic!.phone) : pick(commonText).notSet} />}
          {!isAdmin && <Fact label={t.messageLanguage} value={labels().language[clinic!.language]} />}
          {!isAdmin && <Fact label={t.province} value={clinic!.province ? labels().province[clinic!.province] : pick(commonText).notSet} />}
          {!isAdmin && <Fact label={t.callbackHours} value={describeCallbackHours(clinic!.callbackHours)} />}
          <Fact label={t.contactEmail} value={clinic!.email} />
          <Fact label={t.timezone} value={clinic!.timezone.replace(/_/g, ' ')} />
          <Fact label={t.ehrSystem} value={labels().ehr[clinic!.ehrSystem]} />
        </dl>
        {isAdmin && <ClinicDetails />}
      </Section>
      <Section title={t.closedDays}>
        <ClosedDays />
      </Section>
      {isAdmin && (
        <Section title={t.apiKey}>
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              {t.keyStarts}<code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{clinic!.apiKeyPrefix ?? t.noKey}</code>
            </p>
            <ReplaceApiKey />
          </div>
        </Section>
      )}
      {isAdmin && (
        <Section title={t.exportTitle}>
          <ExportData />
        </Section>
      )}
    </div>
  );
};
