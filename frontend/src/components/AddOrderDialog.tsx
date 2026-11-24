import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../api/client';
import { Language, LANGUAGE_LABELS } from '../api/auth';
import { createOrder, CreatedOrder, NewOrderInput } from '../api/orders';
import { formatDateTime, formatTime } from '../utils/clinicTime';
import { Alert, Button, SelectField, TextField } from './ui';

// For clinics without an EHR connection: staff type in an order, and the patient gets the same
// message an EHR order would send. The patient never sees the test name.

const TURNAROUND_DAYS = [1, 2, 3, 4, 5, 7, 10, 14, 21, 30];
const COMMON_TESTS = [
  'Blood work', 'CBC', 'Lipid panel', 'A1C', 'Thyroid (TSH)', 'Urine test', 'Pap test', 'Swab culture',
  'X-ray', 'Ultrasound', 'ECG', 'Biopsy',
];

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
      if (apiError.fields.length === 0) setFormError(`The order wasn't added. ${apiError.message}`);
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
          <h2 id="add-order-title" className="text-lg font-semibold">Order added</h2>
          {created.order && (
            <p className="text-sm text-slate-700">
              Order number <span className="font-mono text-base font-semibold text-slate-900">{created.order.orderNumber}</span>.
              Write it on the patient's chart, so you know who to call: the callback list shows this number, not the patient's name.
            </p>
          )}
          {created.outcome === 'created' && created.notification && (
            <Alert tone="info">
              The patient gets a message shortly (texts and emails wait for 8 AM if it's night) saying you'll call{' '}
              {formatDateTime(created.notification.callbackWindow.start, timeZone)} – {formatTime(created.notification.callbackWindow.end, timeZone)}.
            </Alert>
          )}
          {created.outcome === 'skipped_patient_deleted' && (
            <Alert tone="warning">
              No message sent: an admin deleted this patient's data before. To notify them, add the order again without the chart number.
            </Alert>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={addAnother}>Add another</Button>
            {created.notification && (
              <Button type="button" variant="secondary" onClick={() => {
                onShowDay(created.notification!.callbackWindow.start);
                onClose();
              }}>
                Show on callback list
              </Button>
            )}
            <Button type="button" onClick={onClose}>Done</Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={onSubmit} noValidate>
          <div>
            <h2 id="add-order-title" className="text-lg font-semibold">Add an order</h2>
            <p className="mt-1 text-sm text-slate-600">We'll tell the patient when to expect your call. The message never names the test.</p>
          </div>
          {formError && <Alert>{formError}</Alert>}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <TextField label="Test" list="common-tests" autoComplete="off" autoFocus
                {...register('testType', { required: 'Enter the test', maxLength: { value: 100, message: 'At most 100 characters' } })}
                error={formState.errors.testType?.message} />
              <datalist id="common-tests">{COMMON_TESTS.map((t) => <option key={t} value={t} />)}</datalist>
            </div>
            <SelectField label="Results expected in" {...register('turnaroundDays')} error={formState.errors.turnaroundDays?.message}>
              {TURNAROUND_DAYS.map((d) => <option key={d} value={d}>{d} {d === 1 ? 'day' : 'days'}</option>)}
            </SelectField>
          </div>

          <fieldset className="space-y-4">
            <legend className="text-sm font-semibold text-slate-800">Patient</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Name (optional)" autoComplete="off"
                {...register('patientName', { maxLength: { value: 200, message: 'At most 200 characters' } })}
                error={formState.errors.patientName?.message} />
              <TextField label="Chart number (optional)" autoComplete="off" hint="Recognizes the same patient next time"
                {...register('chartNumber', { maxLength: { value: 100, message: 'At most 100 characters' } })}
                error={formState.errors.chartNumber?.message} />
              <TextField label="Mobile phone" type="tel" autoComplete="off" placeholder="(416) 555-0123"
                {...register('phone')} error={formState.errors.phone?.message} />
              <TextField label="Email" type="email" autoComplete="off"
                {...register('email')} error={formState.errors.email?.message} />
            </div>
            <p className="text-xs text-slate-500">A phone, an email, or both. With both, the patient gets a text and an email.</p>
            <div className="sm:w-1/2 sm:pr-2">
              <SelectField label="Message language" {...register('language')} error={formState.errors.language?.message}>
                <option value="">Clinic default ({LANGUAGE_LABELS[clinicLanguage]})</option>
                {(Object.keys(LANGUAGE_LABELS) as Language[]).map((l) => <option key={l} value={l}>{LANGUAGE_LABELS[l]}</option>)}
              </SelectField>
            </div>
          </fieldset>

          <div>
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                aria-invalid={!!formState.errors.patientConsented}
                {...register('patientConsented', { required: 'Confirm the patient agreed to get messages' })} />
              The patient agreed to get a text or email from the clinic about this test.
            </label>
            {formState.errors.patientConsented && (
              <p className="mt-1 text-xs text-red-700">{formState.errors.patientConsented.message}</p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={formState.isSubmitting}>{formState.isSubmitting ? 'Adding…' : 'Add order'}</Button>
          </div>
        </form>
      )}
    </dialog>
  );
};
