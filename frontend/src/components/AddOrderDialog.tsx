import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../api/client';
import { Language, LANGUAGE_LABELS } from '../api/auth';
import { createOrder, CreatedOrder, NewOrderInput } from '../api/orders';
import { formatDateTime, formatTime } from '../utils/clinicTime';
import { Alert, Button, SelectField, TextField } from './ui';
import { labels } from '../i18n/labels';
import { useText } from '../i18n';
import { callbacksText } from '../i18n/callbacks';
import { commonText } from '../i18n/common';
import { waitlistText } from '../i18n/waitlist';

// For clinics without an EHR connection: staff type in an order, and the patient gets the same
// message an EHR order would send. The patient never sees the test name.

const TURNAROUND_DAYS = [1, 2, 3, 4, 5, 7, 10, 14, 21, 30];

type FormValues = Omit<NewOrderInput, 'turnaroundDays'> & { turnaroundDays: string };

export const AddOrderDialog = ({ timeZone, clinicLanguage, onClose, onShowDay }: {
  timeZone: string;
  clinicLanguage: Language;
  onClose: () => void;
  onShowDay: (isoDate: string) => void; // jump the callbacks list to the new order's callback day
}) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const { register, handleSubmit, formState, setError, reset } = useForm<FormValues>({ defaultValues: { turnaroundDays: '3', language: '' } });
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder | null>(null);
  const t = useText(callbacksText);
  const c = useText(commonText);
  const w = useText(waitlistText); // the same patient fields as a referral

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const onSubmit = handleSubmit(async ({ turnaroundDays, ...rest }) => {
    setFormError(null);
    try {
      const result = await createOrder({ ...rest, turnaroundDays: Number(turnaroundDays) });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      setCreated(result);
    } catch (err) {
      const apiError = toApiError(err);
      apiError.fields.forEach((f) => setError(f.field as keyof FormValues, { message: f.message }));
      if (apiError.fields.length === 0) setFormError(`${t.notAdded} ${apiError.message}`);
    }
  });

  const addAnother = () => {
    reset();
    setCreated(null);
  };

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="add-order-title"
      className="w-full max-w-lg rounded-lg p-6 shadow-xl backdrop:bg-slate-900/50">
      {created ? (
        <div className="space-y-4">
          <h2 id="add-order-title" className="text-lg font-semibold">{t.orderAdded}</h2>
          {created.order && (
            <p className="text-sm text-slate-700">
              {t.orderNumber[0]}<span className="font-mono text-base font-semibold text-slate-900">{created.order.orderNumber}</span>{t.orderNumber[1]}
            </p>
          )}
          {created.outcome === 'created' && created.notification && (
            <Alert tone="info">
              {t.willBeTold(formatDateTime(created.notification.callbackWindow.start, timeZone), formatTime(created.notification.callbackWindow.end, timeZone))}
            </Alert>
          )}
          {created.outcome === 'skipped_patient_deleted' && (
            <Alert tone="warning">{t.deletedBefore}</Alert>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={addAnother}>{t.addAnother}</Button>
            {created.notification && (
              <Button type="button" variant="secondary" onClick={() => {
                onShowDay(created.notification!.callbackWindow.start);
                onClose();
              }}>
                {t.showOnList}
              </Button>
            )}
            <Button type="button" onClick={onClose}>{c.done}</Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={onSubmit} noValidate>
          <div>
            <h2 id="add-order-title" className="text-lg font-semibold">{t.addTitle}</h2>
            <p className="mt-1 text-sm text-slate-600">{t.addIntro}</p>
          </div>
          {formError && <Alert>{formError}</Alert>}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <TextField label={t.test} list="common-tests" autoComplete="off" autoFocus
                {...register('testType', { required: t.enterTest, maxLength: { value: 100, message: c.atMost(100) } })}
                error={formState.errors.testType?.message} />
              <datalist id="common-tests">{t.commonTests.map((name) => <option key={name} value={name} />)}</datalist>
            </div>
            <SelectField label={t.resultsIn} {...register('turnaroundDays')} error={formState.errors.turnaroundDays?.message}>
              {TURNAROUND_DAYS.map((d) => <option key={d} value={d}>{t.days(d)}</option>)}
            </SelectField>
          </div>

          <fieldset className="space-y-4">
            <legend className="text-sm font-semibold text-slate-800">{w.patient}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label={w.nameOptional} autoComplete="off"
                {...register('patientName', { maxLength: { value: 200, message: c.atMost(200) } })}
                error={formState.errors.patientName?.message} />
              <TextField label={w.chartNumber} autoComplete="off" hint={w.chartNumberHint}
                {...register('chartNumber', { maxLength: { value: 100, message: c.atMost(100) } })}
                error={formState.errors.chartNumber?.message} />
              <TextField label={w.mobilePhone} type="tel" autoComplete="off" placeholder="(416) 555-0123"
                {...register('phone')} error={formState.errors.phone?.message} />
              <TextField label={w.email} type="email" autoComplete="off"
                {...register('email')} error={formState.errors.email?.message} />
            </div>
            <p className="text-xs text-slate-500">{t.phoneOrEmail}</p>
            <div className="sm:w-1/2 sm:pr-2">
              <SelectField label={w.messageLanguage} {...register('language')} error={formState.errors.language?.message}>
                <option value="">{w.clinicDefault(labels().language[clinicLanguage])}</option>
                {(Object.keys(LANGUAGE_LABELS) as Language[]).map((l) => <option key={l} value={l}>{labels().language[l]}</option>)}
              </SelectField>
            </div>
          </fieldset>

          <div>
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                aria-invalid={!!formState.errors.patientConsented}
                {...register('patientConsented', { required: w.confirmConsent })} />
              {t.consent}
            </label>
            {formState.errors.patientConsented && (
              <p className="mt-1 text-xs text-red-700">{formState.errors.patientConsented.message}</p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{c.cancel}</Button>
            <Button type="submit" disabled={formState.isSubmitting}>{formState.isSubmitting ? w.adding : t.addOrder}</Button>
          </div>
        </form>
      )}
    </dialog>
  );
};
