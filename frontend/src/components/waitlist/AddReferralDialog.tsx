import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { Language, LANGUAGE_LABELS } from '../../api/auth';
import { toApiError } from '../../api/client';
import { addReferral, NewReferral, Priority, PRIORITIES, WaitlistEntry, WaitlistService } from '../../api/waitlist';
import { useSession } from '../../auth/session';
import { useText } from '../../i18n';
import { commonText } from '../../i18n/common';
import { labels } from '../../i18n/labels';
import { waitlistText } from '../../i18n/waitlist';
import { todayIn } from '../../utils/clinicTime';
import { estimateInSentence, priorityInfo } from '../../utils/waitlist';
import { CopyLink, Modal } from '../Modal';
import { Alert, Button, SelectField, TextField } from '../ui';

// A referral arrives (from a family doctor, usually by fax or the EMR): staff put the patient on the list.
// The patient then follows their place through the private link shown at the end.

type Form = Omit<NewReferral, 'patientConsented'> & { patientConsented: boolean };

export const AddReferralDialog = ({ services, serviceId, onClose }: {
  services: WaitlistService[];
  serviceId: string;
  onClose: () => void;
}) => {
  const { clinic } = useSession();
  const t = useText(waitlistText);
  const c = useText(commonText);
  const queryClient = useQueryClient();
  const today = todayIn(clinic!.timezone);
  const { register, handleSubmit, formState, setError, reset } = useForm<Form>({
    defaultValues: { serviceId, priority: 'D', referredAt: today, language: '' },
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [added, setAdded] = useState<{ entry: WaitlistEntry; statusUrl: string } | null>(null);

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      const result = await addReferral(values);
      queryClient.invalidateQueries({ queryKey: ['waitlist'] });
      setAdded(result);
    } catch (err) {
      const apiError = toApiError(err);
      apiError.fields.forEach((f) => setError(f.field as keyof Form, { message: f.message.replace(/^"?\w+"? /, '') }));
      if (apiError.fields.length === 0) setFormError(apiError.message);
    }
  });

  if (added) {
    const { entry } = added;
    return (
      <Modal title={t.addedTitle} onClose={onClose}>
        <div className="space-y-4 text-sm text-slate-700">
          {entry.position && (
            <p>
              {t.addedLine[0]}<strong>{t.addedPlace(entry.position.inPriority, entry.position.priorityGroupSize)}</strong>{t.addedLine[1]}{entry.priority}
              {entry.position.moreUrgentAhead > 0 && t.addedMoreUrgent(entry.position.moreUrgentAhead)}.{' '}
              {t.estimatedWait}<strong>{estimateInSentence(entry.estimate)}</strong>.
            </p>
          )}
          <div className="space-y-2">
            <p>{t.linkIntro}</p>
            <CopyLink url={added.statusUrl} />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => { reset(); setAdded(null); }}>{t.addAnother}</Button>
            <Button type="button" onClick={onClose}>{c.done}</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t.addTitle} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        {formError && <Alert>{formError}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t.service} {...register('serviceId')} error={formState.errors.serviceId?.message}>
            {services.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <SelectField label={t.priorityLabel} hint={t.fromReferral} {...register('priority')} error={formState.errors.priority?.message}>
            {PRIORITIES.map((p: Priority) => <option key={p} value={p}>{p}: {priorityInfo(p).short.toLowerCase()} ({priorityInfo(p).target})</option>)}
          </SelectField>
          <TextField label={t.referralDate} type="date" max={today} hint={t.referralDateHint}
            {...register('referredAt', { required: t.enterReferralDate })} error={formState.errors.referredAt?.message} />
          <TextField label={t.referredBy} placeholder="Dr. Martin, GMF du Plateau"
            {...register('referringProvider')} error={formState.errors.referringProvider?.message} />
        </div>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-slate-800">{t.patient}</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label={t.nameOptional} autoComplete="off" {...register('patientName')} error={formState.errors.patientName?.message} />
            <TextField label={t.chartNumber} autoComplete="off" hint={t.chartNumberHint}
              {...register('chartNumber')} error={formState.errors.chartNumber?.message} />
            <TextField label={t.mobilePhone} type="tel" autoComplete="off" placeholder="(514) 555-0123"
              {...register('phone')} error={formState.errors.phone?.message} />
            <TextField label={t.email} type="email" autoComplete="off" {...register('email')} error={formState.errors.email?.message} />
          </div>
          <div className="sm:w-1/2 sm:pr-2">
            <SelectField label={t.messageLanguage} {...register('language')}>
              <option value="">{t.clinicDefault(labels().language[clinic!.language])}</option>
              {(Object.keys(LANGUAGE_LABELS) as Language[]).map((l) => <option key={l} value={l}>{labels().language[l]}</option>)}
            </SelectField>
          </div>
        </fieldset>

        <div>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
              {...register('patientConsented', { required: t.confirmConsent })} />
            {t.consent}
          </label>
          {formState.errors.patientConsented && <p className="mt-1 text-xs text-red-700">{formState.errors.patientConsented.message}</p>}
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{c.cancel}</Button>
          <Button type="submit" disabled={formState.isSubmitting}>{formState.isSubmitting ? t.adding : t.addToList}</Button>
        </div>
      </form>
    </Modal>
  );
};
