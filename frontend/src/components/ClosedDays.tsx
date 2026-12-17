import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../api/client';
import { addClosure, CreatedClosure, describeClosure, listClosures, removeClosure } from '../api/closures';
import { useSession } from '../auth/session';
import { todayIn } from '../utils/clinicTime';
import { Alert, Button, TextField } from './ui';
import { useText } from '../i18n';
import { callbacksText } from '../i18n/callbacks';
import { commonText } from '../i18n/common';

// The clinic's own closed days (vacation, renovation...): no callbacks are promised on them.
// Everyone sees the list; admins add and remove.

export const ClosedDays = () => {
  const { clinic, isAdmin } = useSession();
  const queryClient = useQueryClient();
  const closures = useQuery({ queryKey: ['closures'], queryFn: listClosures });
  const today = todayIn(clinic!.timezone);
  const { register, handleSubmit, formState, setError, reset, watch } = useForm<{ startDate: string; endDate: string }>();
  const [added, setAdded] = useState<CreatedClosure | null>(null);
  const t = useText(callbacksText);
  const c = useText(commonText);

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
      <p className="text-sm text-slate-600">{t.closedIntro}</p>

      {closures.isError && <Alert>{t.couldNotLoadClosed} {toApiError(closures.error).message}</Alert>}
      {closures.data && closures.data.length === 0 && <p className="text-sm text-slate-500">{t.noClosures}</p>}
      {closures.data && closures.data.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-md ring-1 ring-slate-200">
          {closures.data.map((closure) => (
            <li key={closure.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <div>
                <span className="font-medium text-slate-900">{describeClosure(closure)}</span>
                {closure.promisedCallbacks > 0 && (
                  <p className="text-xs text-amber-800">{t.promised(closure.promisedCallbacks)}</p>
                )}
              </div>
              {isAdmin && (
                <button type="button" className="text-xs text-slate-500 hover:text-red-700 hover:underline" disabled={remove.isPending}
                  onClick={() => remove.mutate(closure.id)} aria-label={t.removeClosure(describeClosure(closure))}>
                  {c.remove}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.isError && <Alert>{t.notRemoved} {toApiError(remove.error).message}</Alert>}

      {isAdmin && (
        <form onSubmit={onSubmit} className="max-w-md space-y-3" noValidate>
          {added && (
            <Alert tone={added.alreadyPromised > 0 ? 'warning' : 'info'}>
              {t.closed(describeClosure(added.closure))}
              {added.rescheduled > 0 && t.rescheduled(added.rescheduled)}
              {added.alreadyPromised > 0 && t.alreadyPromised(added.alreadyPromised)}
            </Alert>
          )}
          <div className="grid grid-cols-2 gap-3">
            <TextField label={t.firstDay} type="date" min={today}
              {...register('startDate', { required: t.pickFirstDay })} error={formState.errors.startDate?.message} />
            <TextField label={t.lastDay} type="date" min={watch('startDate') || today} hint={t.oneDayHint}
              {...register('endDate')} error={formState.errors.endDate?.message} />
          </div>
          <Button type="submit" variant="secondary" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? c.saving : t.addClosed}
          </Button>
        </form>
      )}
    </div>
  );
};
