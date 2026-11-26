import { ReactNode, useState } from 'react';
import { useForm } from 'react-hook-form';
import { downloadExport, updateClinic } from '../api/admin';
import { changePassword, Clinic, Language, LANGUAGE_LABELS, Province, PROVINCE_LABELS, replaceApiKey } from '../api/auth';
import { DAY_NAMES, describeCallbackHours, hourLabel, WEEK_ORDER } from '../utils/callbackHours';
import { toApiError } from '../api/client';
import { useSession } from '../auth/session';
import { ApiKeyReveal } from '../components/ApiKeyReveal';
import { ClosedDays } from '../components/ClosedDays';
import { Alert, Button, SelectField, TextField } from '../components/ui';

const EHR_LABELS = { epic: 'Epic', cerner: 'Cerner / Oracle Health', none: 'None yet' };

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

  const onSubmit = handleSubmit(async ({ currentPassword, newPassword }) => {
    setMessage(null);
    try {
      const token = await changePassword(currentPassword, newPassword);
      signIn(token, clinic!, user!); // the old token stopped working with the change
      reset();
      setMessage({ tone: 'info', text: 'Password changed. Every other device that was logged in has been logged out.' });
    } catch (err) {
      const apiError = toApiError(err);
      apiError.fields.forEach((f) => setError(f.field as 'currentPassword' | 'newPassword', { message: f.message.replace(/^currentPassword /, '') }));
      if (apiError.fields.length === 0) {
        setMessage({ tone: 'error', text: apiError.status === 429 ? 'Too many attempts. Try again in 15 minutes.' : apiError.message });
      }
    }
  });

  return (
    <form onSubmit={onSubmit} className="max-w-md space-y-4" noValidate>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
      <TextField label="Current password" type="password" autoComplete="current-password"
        {...register('currentPassword', { required: 'Enter your current password' })} error={formState.errors.currentPassword?.message} />
      <TextField label="New password" type="password" autoComplete="new-password" hint="12 to 72 characters"
        {...register('newPassword', {
          required: 'Choose a new password',
          minLength: { value: 12, message: 'At least 12 characters' },
          maxLength: { value: 72, message: 'At most 72 characters' },
        })}
        error={formState.errors.newPassword?.message} />
      <TextField label="Confirm new password" type="password" autoComplete="new-password"
        {...register('confirm', { validate: (v) => v === getValues('newPassword') || 'Passwords do not match' })}
        error={formState.errors.confirm?.message} />
      <Button type="submit" disabled={formState.isSubmitting}>{formState.isSubmitting ? 'Saving…' : 'Change password'}</Button>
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
      <p className="text-sm text-slate-600">Patients see these in their text and email.</p>
      {saved && <Alert tone="info">Saved. New messages use these details.</Alert>}
      <TextField label="Clinic name" {...register('name', { required: 'Enter the clinic name' })} error={formState.errors.name?.message} />
      <TextField label="Phone" type="tel" hint="The number patients can call, and the one your callbacks come from"
        {...register('phone')} error={formState.errors.phone?.message} />
      <TextField label="Reply-to email" type="email" hint="Where patients' email replies go. Leave empty if replies aren't monitored."
        {...register('replyToEmail')} error={formState.errors.replyToEmail?.message} />
      <SelectField label="Message language" hint="For patients without a language of their own. Staff can pick one per patient when adding an order."
        {...register('language')}>
        {(Object.keys(LANGUAGE_LABELS) as Language[]).map((l) => <option key={l} value={l}>{LANGUAGE_LABELS[l]}</option>)}
      </SelectField>
      <SelectField label="Province" hint="No callbacks are scheduled on its statutory holidays, so patients are never promised a call on a day you're closed."
        {...register('province')}>
        <option value="">Not set (national holidays only)</option>
        {(Object.keys(PROVINCE_LABELS) as Province[]).map((p) => <option key={p} value={p}>{PROVINCE_LABELS[p]}</option>)}
      </SelectField>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-slate-700">Callback hours</legend>
        <p className="text-xs text-slate-500">When your team calls patients back. Patients get a two-hour window inside these hours.</p>
        <div className="grid grid-cols-2 gap-3">
          <SelectField label="From" {...register('openHour')} error={formState.errors.openHour?.message}>
            {Array.from({ length: 15 }, (_, i) => i + 6).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </SelectField>
          <SelectField label="Until" {...register('closeHour')} error={formState.errors.closeHour?.message}>
            {Array.from({ length: 15 }, (_, i) => i + 8).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
          </SelectField>
        </div>
        <div>
          <div className="flex flex-wrap gap-x-4 gap-y-2" role="group" aria-label="Callback days">
            {WEEK_ORDER.map((d) => (
              <label key={d} className="flex items-center gap-1.5 text-sm text-slate-700">
                <input type="checkbox" value={d} className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                  {...register('workDays', { validate: (v) => v.length > 0 || 'Pick at least one day' })} />
                {DAY_NAMES[d]}
              </label>
            ))}
          </div>
          {formState.errors.workDays && <p className="mt-1 text-xs text-red-700">{formState.errors.workDays.message}</p>}
        </div>
      </fieldset>

      <Button type="submit" disabled={formState.isSubmitting || !formState.isDirty}>{formState.isSubmitting ? 'Saving…' : 'Save'}</Button>
    </form>
  );
};

const ExportData = () => {
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false });
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        Download everything for this clinic as spreadsheet files (CSV) in a ZIP: lab orders, messages, logged calls, staff and the
        audit log. Patient names and contact details are not included; look patients up in your EHR by order number.
      </p>
      <p className="text-sm text-slate-600">The file contains clinic records. Store it as carefully as anything else from your EHR.</p>
      {state.done && <Alert tone="info">Downloaded {state.done}.</Alert>}
      {state.error && <Alert>The export failed. {state.error}</Alert>}
      <Button variant="secondary" disabled={state.busy} onClick={async () => {
        setState({ busy: true });
        try {
          setState({ busy: false, done: await downloadExport() });
        } catch (err) {
          setState({ busy: false, error: toApiError(err).message });
        }
      }}>
        {state.busy ? 'Preparing…' : 'Download all data'}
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
      if (apiError.fields.length > 0) setError('password', { message: 'Password is incorrect' });
      else setFormError(apiError.status === 429 ? 'Too many attempts. Try again in 15 minutes.' : apiError.message);
    }
  });

  if (newKey) {
    return (
      <div className="max-w-xl space-y-4">
        <ApiKeyReveal apiKey={newKey} replaced />
        <Button variant="secondary" onClick={() => setNewKey(null)}>I've saved it</Button>
      </div>
    );
  }

  if (!confirming) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-slate-600">
          Replace the key if it was lost or may have been seen by someone else. The current key stops working immediately,
          so orders from your EHR are rejected until the integration uses the new one.
        </p>
        <Button variant="secondary" onClick={() => setConfirming(true)}>Replace API key…</Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="max-w-md space-y-4" noValidate>
      <Alert tone="warning">The current key will stop working as soon as you confirm.</Alert>
      {error && <Alert>{error}</Alert>}
      <TextField label="Your password" type="password" autoComplete="current-password" autoFocus
        {...register('password', { required: 'Enter your password to confirm' })} error={formState.errors.password?.message} />
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={() => {
          setConfirming(false);
          reset();
        }}>Cancel</Button>
        <Button type="submit" variant="danger" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? 'Replacing…' : 'Replace key'}
        </Button>
      </div>
    </form>
  );
};

export const SettingsPage = () => {
  const { clinic, user, isAdmin } = useSession();
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      <Section title="Your account">
        <dl className="divide-y divide-slate-100">
          <Fact label="Name" value={user!.name} />
          <Fact label="Login email" value={user!.email} />
          <Fact label="Role" value={user!.role === 'admin' ? 'Admin' : 'Staff'} />
        </dl>
      </Section>
      <Section title="Password">
        <ChangePassword />
      </Section>
      <Section title="Clinic">
        <dl className="divide-y divide-slate-100">
          {!isAdmin && <Fact label="Name" value={clinic!.name} />}
          {!isAdmin && <Fact label="Phone" value={clinic!.phone ? formatPhone(clinic!.phone) : 'Not set'} />}
          {!isAdmin && <Fact label="Message language" value={LANGUAGE_LABELS[clinic!.language]} />}
          {!isAdmin && <Fact label="Province" value={clinic!.province ? PROVINCE_LABELS[clinic!.province] : 'Not set'} />}
          {!isAdmin && <Fact label="Callback hours" value={describeCallbackHours(clinic!.callbackHours)} />}
          <Fact label="Contact email" value={clinic!.email} />
          <Fact label="Timezone" value={clinic!.timezone.replace(/_/g, ' ')} />
          <Fact label="EHR system" value={EHR_LABELS[clinic!.ehrSystem]} />
        </dl>
        {isAdmin && <ClinicDetails />}
      </Section>
      <Section title="Closed days">
        <ClosedDays />
      </Section>
      {isAdmin && (
        <Section title="EHR API key">
          <div className="space-y-3">
            <p className="text-sm text-slate-600">
              Current key starts with <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono">{clinic!.apiKeyPrefix ?? '(none)'}</code>
            </p>
            <ReplaceApiKey />
          </div>
        </Section>
      )}
      {isAdmin && (
        <Section title="Export your data">
          <ExportData />
        </Section>
      )}
    </div>
  );
};
