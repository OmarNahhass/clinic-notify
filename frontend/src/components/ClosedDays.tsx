import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../api/client';
import { addClosure, CreatedClosure, describeClosure, listClosures, removeClosure } from '../api/closures';
import { useSession } from '../auth/session';
import { todayIn } from '../utils/clinicTime';
import { Alert, Button, TextField } from './ui';

// The clinic's own closed days (vacation, renovation...): no callbacks are promised on them.
// Everyone sees the list; admins add and remove.

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const ClosedDays = () => {
  const { clinic, isAdmin } = useSession();
  const queryClient = useQueryClient();
  const closures = useQuery({ queryKey: ['closures'], queryFn: listClosures });
  const today = todayIn(clinic!.timezone);
  const { register, handleSubmit, formState, setError, reset, watch } = useForm<{ startDate: string; endDate: string }>();
  const [added, setAdded] = useState<CreatedClosure | null>(null);

  const remove = useMutation({
    mutationFn: removeClosure,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['closures'] }),
  });

  const onSubmit = handleSubmit(async ({ startDate, endDate }) => {
    setAdded(null);
    try {
      const result = await addClosure(startDate, endDate || startDate);
      setAdded(result);
      reset();
      queryClient.invalidateQueries({ queryKey: ['closures'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch (err) {
      const apiError = toApiError(err);
      apiError.fields.forEach((f) => setError(f.field as 'startDate' | 'endDate', { message: f.message.replace(/^(startDate|endDate) /, '') }));
      if (apiError.fields.length === 0) setError('startDate', { message: apiError.message });
    }
  });

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        Days your clinic is closed beyond statutory holidays, such as a vacation week. Patients are never promised a call on them.
      </p>

      {closures.isError && <Alert>Couldn't load closed days. {toApiError(closures.error).message}</Alert>}
      {closures.data && closures.data.length === 0 && <p className="text-sm text-slate-500">No upcoming closures.</p>}
      {closures.data && closures.data.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-md ring-1 ring-slate-200">
          {closures.data.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <div>
                <span className="font-medium text-slate-900">{describeClosure(c)}</span>
                {c.promisedCallbacks > 0 && (
                  <p className="text-xs text-amber-800">
                    {plural(c.promisedCallbacks, 'patient was', 'patients were')} told before this was added to expect a call then. Call them to rearrange.
                  </p>
                )}
              </div>
              {isAdmin && (
                <button type="button" className="text-xs text-slate-500 hover:text-red-700 hover:underline" disabled={remove.isPending}
                  onClick={() => remove.mutate(c.id)} aria-label={`Remove closure ${describeClosure(c)}`}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.isError && <Alert>The closure wasn't removed. {toApiError(remove.error).message}</Alert>}

      {isAdmin && (
        <form onSubmit={onSubmit} className="max-w-md space-y-3" noValidate>
          {added && (
            <Alert tone={added.alreadyPromised > 0 ? 'warning' : 'info'}>
              Closed {describeClosure(added.closure)}.
              {added.rescheduled > 0 && ` ${plural(added.rescheduled, 'message', 'messages')} not sent yet now ${added.rescheduled === 1 ? 'offers' : 'offer'} a later time.`}
              {added.alreadyPromised > 0 && ` ${plural(added.alreadyPromised, 'patient was', 'patients were')} already told to expect a call during this closure: find them on the Callbacks list for the closed days and call them to rearrange.`}
            </Alert>
          )}
          <div className="grid grid-cols-2 gap-3">
            <TextField label="First closed day" type="date" min={today}
              {...register('startDate', { required: 'Pick the first day' })} error={formState.errors.startDate?.message} />
            <TextField label="Last closed day" type="date" min={watch('startDate') || today} hint="Leave empty for one day"
              {...register('endDate')} error={formState.errors.endDate?.message} />
          </div>
          <Button type="submit" variant="secondary" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? 'Adding…' : 'Add closed days'}
          </Button>
        </form>
      )}
    </div>
  );
};
