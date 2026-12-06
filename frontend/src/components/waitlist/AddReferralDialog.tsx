import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { Language, LANGUAGE_LABELS } from '../../api/auth';
import { toApiError } from '../../api/client';
import { addReferral, NewReferral, Priority, PRIORITIES, WaitlistEntry, WaitlistService } from '../../api/waitlist';
import { useSession } from '../../auth/session';
import { todayIn } from '../../utils/clinicTime';
import { formatEstimate, PRIORITY_INFO } from '../../utils/waitlist';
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
      <Modal title="Added to the waiting list" onClose={onClose}>
        <div className="space-y-4 text-sm text-slate-700">
          {entry.position && (
            <p>
              The patient is <strong>#{entry.position.inPriority} of {entry.position.priorityGroupSize}</strong> in priority {entry.priority}
              {entry.position.moreUrgentAhead > 0 && <>, with {entry.position.moreUrgentAhead} more urgent ahead</>}.
              Estimated wait: <strong>{formatEstimate(entry.estimate).toLowerCase()}</strong>.
            </p>
          )}
          <div className="space-y-2">
            <p>Their private status link. Send it to them; it shows their place, the estimate and every change, without any personal details:</p>
            <CopyLink url={added.statusUrl} />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => { reset(); setAdded(null); }}>Add another</Button>
            <Button type="button" onClick={onClose}>Done</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Add a referral" onClose={onClose} wide>
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        {formError && <Alert>{formError}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Service" {...register('serviceId')} error={formState.errors.serviceId?.message}>
            {services.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <SelectField label="Priority" hint="From the referral" {...register('priority')} error={formState.errors.priority?.message}>
            {PRIORITIES.map((p: Priority) => <option key={p} value={p}>{p}: {PRIORITY_INFO[p].short.toLowerCase()} ({PRIORITY_INFO[p].target})</option>)}
          </SelectField>
          <TextField label="Referral date" type="date" max={today} hint="The wait counts from this day"
            {...register('referredAt', { required: 'Enter the referral date' })} error={formState.errors.referredAt?.message} />
          <TextField label="Referred by (optional)" placeholder="Dr. Martin, GMF du Plateau"
            {...register('referringProvider')} error={formState.errors.referringProvider?.message} />
        </div>

        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold text-slate-800">Patient</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Name (optional)" autoComplete="off" {...register('patientName')} error={formState.errors.patientName?.message} />
            <TextField label="Chart number (optional)" autoComplete="off" hint="Recognizes the same patient next time"
              {...register('chartNumber')} error={formState.errors.chartNumber?.message} />
            <TextField label="Mobile phone" type="tel" autoComplete="off" placeholder="(514) 555-0123"
              {...register('phone')} error={formState.errors.phone?.message} />
            <TextField label="Email" type="email" autoComplete="off" {...register('email')} error={formState.errors.email?.message} />
          </div>
          <div className="sm:w-1/2 sm:pr-2">
            <SelectField label="Message language" {...register('language')}>
              <option value="">Clinic default ({LANGUAGE_LABELS[clinic!.language]})</option>
              {(Object.keys(LANGUAGE_LABELS) as Language[]).map((l) => <option key={l} value={l}>{LANGUAGE_LABELS[l]}</option>)}
            </SelectField>
          </div>
        </fieldset>

        <div>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
              {...register('patientConsented', { required: 'Confirm the patient agreed to get messages' })} />
            The patient agreed to get texts or emails from the clinic about their place on the list.
          </label>
          {formState.errors.patientConsented && <p className="mt-1 text-xs text-red-700">{formState.errors.patientConsented.message}</p>}
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={formState.isSubmitting}>{formState.isSubmitting ? 'Adding…' : 'Add to the list'}</Button>
        </div>
      </form>
    </Modal>
  );
};
