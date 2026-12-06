import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { toApiError } from '../api/client';
import {
  CALL_OUTCOME_LABELS, CALL_OUTCOMES, CallOutcome, listCalls, listNotifications, logCall,
  Notification, NOTIFICATION_STATUSES, NotificationStatus,
} from '../api/notifications';
import { cancelOrder } from '../api/orders';
import { describeClosure, listClosures } from '../api/closures';
import { useSession } from '../auth/session';
import { AddOrderDialog } from '../components/AddOrderDialog';
import { DeletePatientDialog } from '../components/DeletePatientDialog';
import { Alert, Button, SelectField } from '../components/ui';
import { addDays, dayRange, formatDateTime, formatDayLabel, formatTime, todayIn } from '../utils/clinicTime';

// The main staff screen: who needs a callback on a given day, whether their message went out,
// and a place to record how each call went.

const STATUS_STYLES: Record<NotificationStatus, { label: string; className: string }> = {
  pending: { label: 'Waiting to send', className: 'bg-slate-100 text-slate-700' },
  sent: { label: 'Sent', className: 'bg-sky-100 text-sky-800' },
  delivered: { label: 'Delivered', className: 'bg-teal-100 text-teal-800' },
  failed: { label: 'Failed', className: 'bg-red-100 text-red-800' },
  cancelled: { label: 'Cancelled', className: 'bg-slate-200 text-slate-600' },
};

const StatusBadge = ({ status }: { status: NotificationStatus }) => (
  <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status].className}`}>
    {STATUS_STYLES[status].label}
  </span>
);

const CallHistory = ({ testId, timeZone }: { testId: string; timeZone: string }) => {
  const calls = useQuery({ queryKey: ['calls', testId], queryFn: () => listCalls(testId) });
  if (calls.isPending) return <p className="text-xs text-slate-500">Loading calls…</p>;
  if (calls.isError) return <p className="text-xs text-red-700">{toApiError(calls.error).message}</p>;
  return (
    <ul className="space-y-1 text-xs text-slate-600">
      {calls.data.map((call) => (
        <li key={call.id}>{formatDateTime(call.callTime, timeZone)}: {CALL_OUTCOME_LABELS[call.outcome]}</li>
      ))}
    </ul>
  );
};

const CallbackRow = ({ item, timeZone }: { item: Notification; timeZone: string }) => {
  const queryClient = useQueryClient();
  // Two steps on purpose: call logs can't be edited, so a stray click must not record anything
  const [outcome, setOutcome] = useState<CallOutcome | ''>('');
  const [showHistory, setShowHistory] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const { isAdmin } = useSession();
  const manual = item.test.source === 'manual';
  const hasContactInfo = !!item.patient.phoneMasked || !!item.patient.emailMasked; // none = already deleted

  const save = useMutation({
    mutationFn: (value: CallOutcome) => logCall(item.test.id, value),
    onSuccess: () => {
      setOutcome('');
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['calls', item.test.id] });
    },
  });

  const cancel = useMutation({
    mutationFn: () => cancelOrder(item.test.id),
    onSuccess: () => {
      setConfirmingCancel(false);
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  return (
    <li className="p-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-semibold">
            {formatTime(item.callbackWindow.start, timeZone)} – {formatTime(item.callbackWindow.end, timeZone)}
            <span className="ml-2 align-middle"><StatusBadge status={item.status} /></span>
          </p>
          <p className="text-sm text-slate-800">{item.test.testType}</p>
          <p className="text-sm text-slate-600">
            Order <span className="font-mono text-slate-800">{item.test.ehrOrderId}</span>
            {manual && <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 align-middle text-xs font-medium text-slate-700">Added by hand</span>}
            {item.patient.phoneMasked && <> · {item.patient.phoneMasked}</>}
            {item.patient.smsOptedOut && (
              <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 align-middle text-xs font-medium text-amber-900">Opted out of texts</span>
            )}
            {item.patient.emailMasked && <> · {item.patient.emailMasked}</>}
          </p>
          {item.status === 'failed' && (
            <p className="text-xs text-red-700">The patient did not get this message{item.lastError ? ` (${item.lastError})` : ''}.</p>
          )}
          {item.status === 'cancelled' && item.patient.smsOptedOut && !item.patient.emailMasked && (
            <p className="text-xs text-amber-900">No message sent: the patient replied STOP to texts. Call them directly.</p>
          )}
          {item.lastCall ? (
            <p className="text-xs text-slate-600">
              Last call: {CALL_OUTCOME_LABELS[item.lastCall.outcome]}, {formatDateTime(item.lastCall.callTime, timeZone)}{' '}
              <button type="button" className="font-medium text-teal-800 hover:underline" onClick={() => setShowHistory((v) => !v)}>
                {showHistory ? 'Hide calls' : 'All calls'}
              </button>
            </p>
          ) : item.test.status === 'cancelled' ? (
            <p className="text-xs text-slate-600">Order cancelled{manual ? '' : ' in the EHR'}: no callback needed</p>
          ) : (
            <p className="text-xs font-medium text-amber-800">Not called yet</p>
          )}
          {showHistory && <CallHistory testId={item.test.id} timeZone={timeZone} />}
        </div>

        <form
          className="flex shrink-0 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (outcome) save.mutate(outcome);
          }}
        >
          <label className="sr-only" htmlFor={`outcome-${item.id}`}>Call outcome for order {item.test.ehrOrderId}</label>
          <select
            id={`outcome-${item.id}`}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as CallOutcome | '')}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-700"
          >
            <option value="">Call outcome…</option>
            {CALL_OUTCOMES.map((o) => <option key={o} value={o}>{CALL_OUTCOME_LABELS[o]}</option>)}
          </select>
          <Button type="submit" variant="secondary" disabled={!outcome || save.isPending}>
            {save.isPending ? 'Saving…' : 'Log call'}
          </Button>
        </form>
      </div>
      {save.isError && <div className="mt-3"><Alert>The call wasn't saved. {toApiError(save.error).message}</Alert></div>}
      {cancel.isError && <div className="mt-3"><Alert>The order wasn't cancelled. {toApiError(cancel.error).message}</Alert></div>}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {manual && item.test.status === 'ordered' && (confirmingCancel ? (
          <span className="text-slate-700">
            Cancel order {item.test.ehrOrderId}? Unsent messages are stopped.{' '}
            <button type="button" className="font-medium text-red-700 hover:underline" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              {cancel.isPending ? 'Cancelling…' : 'Yes, cancel it'}
            </button>{' '}
            <button type="button" className="font-medium text-slate-600 hover:underline" onClick={() => setConfirmingCancel(false)}>Keep it</button>
          </span>
        ) : (
          <button type="button" className="text-slate-500 hover:text-red-700 hover:underline" onClick={() => setConfirmingCancel(true)}>
            Cancel order
          </button>
        ))}
        {!hasContactInfo ? (
          <span className="text-slate-500">Patient data deleted</span>
        ) : isAdmin && (
          <button type="button" className="text-slate-500 hover:text-red-700 hover:underline" onClick={() => setConfirmingDelete(true)}>
            Delete patient data
          </button>
        )}
      </div>
      {confirmingDelete && <DeletePatientDialog item={item} onClose={() => setConfirmingDelete(false)} />}
    </li>
  );
};

export const CallbacksPage = () => {
  const { clinic } = useSession();
  const timeZone = clinic!.timezone;
  const today = todayIn(timeZone);
  const [day, setDay] = useState(today);
  const [status, setStatus] = useState<NotificationStatus | ''>('');
  const [page, setPage] = useState(1);
  const [addingOrder, setAddingOrder] = useState(false);
  // A day the clinic closed after some patients were already promised a call on it
  const closures = useQuery({ queryKey: ['closures'], queryFn: listClosures });
  const closure = closures.data?.find((c) => c.startDate <= day && day <= c.endDate);

  const filters = { ...dayRange(day, timeZone), status: status || undefined, page };
  const list = useQuery({
    queryKey: ['notifications', filters],
    queryFn: () => listNotifications(filters),
    placeholderData: keepPreviousData, // keep the old rows on screen while paging instead of flashing empty
  });

  // An empty day (a weekend, a holiday): find the next day that has callbacks, so nobody hunts day by day
  const isEmpty = !!list.data && list.data.items.length === 0 && !status;
  const upcoming = useQuery({
    queryKey: ['notifications', 'next-day', day],
    queryFn: () => listNotifications({ from: dayRange(addDays(day, 1), timeZone).from, to: dayRange(addDays(day, 366), timeZone).from, page: 1 }),
    enabled: isEmpty,
  });
  const nextDay = upcoming.data?.items[0] ? todayIn(timeZone, new Date(upcoming.data.items[0].callbackWindow.start)) : null;

  const changeDay = (next: string) => {
    setDay(next);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div>
            <h1 className="text-xl font-semibold">Callbacks</h1>
            <p className="text-sm text-slate-600">{formatDayLabel(day)}{day === today && ' (today)'} · times in {timeZone.replace(/_/g, ' ')}</p>
          </div>
          <Button onClick={() => setAddingOrder(true)}><Plus size={16} /> Add order</Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="secondary" aria-label="Previous day" onClick={() => changeDay(addDays(day, -1))}><ChevronLeft size={16} /></Button>
          <input
            type="date"
            aria-label="Day"
            value={day}
            onChange={(e) => e.target.value && changeDay(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-700"
          />
          <Button variant="secondary" aria-label="Next day" onClick={() => changeDay(addDays(day, 1))}><ChevronRight size={16} /></Button>
          {day !== today && <Button variant="secondary" onClick={() => changeDay(today)}>Today</Button>}
          <div className="w-44">
            <SelectField label="Message status" value={status} onChange={(e) => {
              setStatus(e.target.value as NotificationStatus | '');
              setPage(1);
            }}>
              <option value="">All</option>
              {NOTIFICATION_STATUSES.map((s) => <option key={s} value={s}>{STATUS_STYLES[s].label}</option>)}
            </SelectField>
          </div>
        </div>
      </div>

      {closure && (
        <Alert tone="warning">
          Your clinic is closed this day ({describeClosure(closure)}). Anyone listed below was told to expect a call before the
          closure was added: call them to rearrange.
        </Alert>
      )}

      {addingOrder && (
        <AddOrderDialog timeZone={timeZone} clinicLanguage={clinic!.language} onClose={() => setAddingOrder(false)}
          onShowDay={(iso) => {
            setStatus('');
            changeDay(todayIn(timeZone, new Date(iso)));
          }} />
      )}

      {list.isError && <Alert>Couldn't load callbacks. {toApiError(list.error).message}</Alert>}
      {list.isPending && <p className="text-sm text-slate-500">Loading…</p>}

      {list.data && list.data.items.length === 0 && (
        <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">
          <p>No callbacks {status ? 'with this status ' : ''}on this day.</p>
          {isEmpty && nextDay && (
            <Button variant="secondary" className="mt-3" onClick={() => changeDay(nextDay)}>
              Go to the next callbacks: {formatDayLabel(nextDay)}
            </Button>
          )}
        </div>
      )}

      {list.data && list.data.items.length > 0 && (
        <>
          <ul className="divide-y divide-slate-200 rounded-lg bg-white ring-1 ring-slate-200">
            {list.data.items.map((item) => <CallbackRow key={item.id} item={item} timeZone={timeZone} />)}
          </ul>
          <p className="text-xs text-slate-500">
            Patients are masked here. Look them up by order number: in your EHR, or on the chart for orders added by hand.
          </p>
          {list.data.totalPages > 1 && (
            <div className="flex items-center justify-between">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-sm text-slate-600">Page {list.data.page} of {list.data.totalPages} · {list.data.total} callbacks</span>
              <Button variant="secondary" disabled={page >= list.data.totalPages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
