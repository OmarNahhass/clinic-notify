import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { toApiError } from '../api/client';
import {
  CALL_OUTCOMES, CallOutcome, listCalls, listNotifications, logCall,
  Notification, NOTIFICATION_STATUSES, NotificationStatus,
} from '../api/notifications';
import { cancelOrder } from '../api/orders';
import { describeClosure, listClosures } from '../api/closures';
import { useSession } from '../auth/session';
import { AddOrderDialog } from '../components/AddOrderDialog';
import { DeletePatientDialog } from '../components/DeletePatientDialog';
import { Alert, Button, SelectField } from '../components/ui';
import { addDays, dayRange, formatDateTime, formatDayLabel, formatTime, todayIn } from '../utils/clinicTime';
import { labels } from '../i18n/labels';
import { pick, useText } from '../i18n';
import { callbacksText } from '../i18n/callbacks';
import { commonText } from '../i18n/common';

// The main staff screen: who needs a callback on a given day, whether their message went out,
// and a place to record how each call went.

const STATUS_STYLES: Record<NotificationStatus, string> = {
  pending: 'bg-slate-100 text-slate-700',
  sent: 'bg-sky-100 text-sky-800',
  delivered: 'bg-teal-100 text-teal-800',
  failed: 'bg-red-100 text-red-800',
  cancelled: 'bg-slate-200 text-slate-600',
};

const StatusBadge = ({ status }: { status: NotificationStatus }) => (
  <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>
    {pick(callbacksText).status[status]}
  </span>
);

const CallHistory = ({ testId, timeZone }: { testId: string; timeZone: string }) => {
  const calls = useQuery({ queryKey: ['calls', testId], queryFn: () => listCalls(testId) });
  const t = useText(callbacksText);
  if (calls.isPending) return <p className="text-xs text-slate-500">{t.loadingCalls}</p>;
  if (calls.isError) return <p className="text-xs text-red-700">{toApiError(calls.error).message}</p>;
  return (
    <ul className="space-y-1 text-xs text-slate-600">
      {calls.data.map((call) => (
        <li key={call.id}>{formatDateTime(call.callTime, timeZone)}: {labels().callOutcome[call.outcome]}</li>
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
  const t = useText(callbacksText);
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
            {t.order} <span className="font-mono text-slate-800">{item.test.ehrOrderId}</span>
            {manual && <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 align-middle text-xs font-medium text-slate-700">{t.addedByHand}</span>}
            {item.patient.phoneMasked && <> · {item.patient.phoneMasked}</>}
            {item.patient.smsOptedOut && (
              <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 align-middle text-xs font-medium text-amber-900">{t.optedOut}</span>
            )}
            {item.patient.emailMasked && <> · {item.patient.emailMasked}</>}
          </p>
          {item.status === 'failed' && (
            <p className="text-xs text-red-700">{t.didNotGet(item.lastError)}</p>
          )}
          {item.status === 'cancelled' && item.patient.smsOptedOut && !item.patient.emailMasked && (
            <p className="text-xs text-amber-900">{t.stopNoMessage}</p>
          )}
          {item.lastCall ? (
            <p className="text-xs text-slate-600">
              {t.lastCall(labels().callOutcome[item.lastCall.outcome], formatDateTime(item.lastCall.callTime, timeZone))}{' '}
              <button type="button" className="font-medium text-teal-800 hover:underline" onClick={() => setShowHistory((v) => !v)}>
                {showHistory ? t.hideCalls : t.allCalls}
              </button>
            </p>
          ) : item.test.status === 'cancelled' ? (
            <p className="text-xs text-slate-600">{t.orderCancelled(manual)}</p>
          ) : (
            <p className="text-xs font-medium text-amber-800">{t.notCalled}</p>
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
          <label className="sr-only" htmlFor={`outcome-${item.id}`}>{t.outcomeFor(item.test.ehrOrderId)}</label>
          <select
            id={`outcome-${item.id}`}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value as CallOutcome | '')}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-700"
          >
            <option value="">{t.callOutcome}</option>
            {CALL_OUTCOMES.map((o) => <option key={o} value={o}>{labels().callOutcome[o]}</option>)}
          </select>
          <Button type="submit" variant="secondary" disabled={!outcome || save.isPending}>
            {save.isPending ? pick(commonText).saving : t.logCall}
          </Button>
        </form>
      </div>
      {save.isError && <div className="mt-3"><Alert>{t.callNotSaved} {toApiError(save.error).message}</Alert></div>}
      {cancel.isError && <div className="mt-3"><Alert>{t.orderNotCancelled} {toApiError(cancel.error).message}</Alert></div>}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        {manual && item.test.status === 'ordered' && (confirmingCancel ? (
          <span className="text-slate-700">
            {t.cancelOrderQuestion(item.test.ehrOrderId)}{' '}
            <button type="button" className="font-medium text-red-700 hover:underline" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              {cancel.isPending ? t.cancelling : t.yesCancel}
            </button>{' '}
            <button type="button" className="font-medium text-slate-600 hover:underline" onClick={() => setConfirmingCancel(false)}>{t.keepIt}</button>
          </span>
        ) : (
          <button type="button" className="text-slate-500 hover:text-red-700 hover:underline" onClick={() => setConfirmingCancel(true)}>
            {t.cancelOrder}
          </button>
        ))}
        {!hasContactInfo ? (
          <span className="text-slate-500">{t.dataDeleted}</span>
        ) : isAdmin && (
          <button type="button" className="text-slate-500 hover:text-red-700 hover:underline" onClick={() => setConfirmingDelete(true)}>
            {t.deleteData}
          </button>
        )}
      </div>
      {confirmingDelete && <DeletePatientDialog item={item} onClose={() => setConfirmingDelete(false)} />}
    </li>
  );
};

export const CallbacksPage = () => {
  const { clinic } = useSession();
  const t = useText(callbacksText);
  const c = useText(commonText);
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
            <h1 className="text-xl font-semibold">{t.title}</h1>
            <p className="text-sm text-slate-600">{formatDayLabel(day)}{day === today && t.today} · {t.timesIn(timeZone.replace(/_/g, ' '))}</p>
          </div>
          <Button onClick={() => setAddingOrder(true)}><Plus size={16} /> {t.addOrder}</Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="secondary" aria-label={t.previousDay} onClick={() => changeDay(addDays(day, -1))}><ChevronLeft size={16} /></Button>
          <input
            type="date"
            aria-label={t.day}
            value={day}
            onChange={(e) => e.target.value && changeDay(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-700"
          />
          <Button variant="secondary" aria-label={t.nextDay} onClick={() => changeDay(addDays(day, 1))}><ChevronRight size={16} /></Button>
          {day !== today && <Button variant="secondary" onClick={() => changeDay(today)}>{t.todayButton}</Button>}
          <div className="w-44">
            <SelectField label={t.messageStatus} value={status} onChange={(e) => {
              setStatus(e.target.value as NotificationStatus | '');
              setPage(1);
            }}>
              <option value="">{c.all}</option>
              {NOTIFICATION_STATUSES.map((s) => <option key={s} value={s}>{t.status[s]}</option>)}
            </SelectField>
          </div>
        </div>
      </div>

      {closure && (
        <Alert tone="warning">{t.closedThisDay(describeClosure(closure))}</Alert>
      )}

      {addingOrder && (
        <AddOrderDialog timeZone={timeZone} clinicLanguage={clinic!.language} onClose={() => setAddingOrder(false)}
          onShowDay={(iso) => {
            setStatus('');
            changeDay(todayIn(timeZone, new Date(iso)));
          }} />
      )}

      {list.isError && <Alert>{t.couldNotLoad} {toApiError(list.error).message}</Alert>}
      {list.isPending && <p className="text-sm text-slate-500">{c.loading}</p>}

      {list.data && list.data.items.length === 0 && (
        <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">
          <p>{t.noCallbacks(!!status)}</p>
          {isEmpty && nextDay && (
            <Button variant="secondary" className="mt-3" onClick={() => changeDay(nextDay)}>
              {t.goToNext(formatDayLabel(nextDay))}
            </Button>
          )}
        </div>
      )}

      {list.data && list.data.items.length > 0 && (
        <>
          <ul className="divide-y divide-slate-200 rounded-lg bg-white ring-1 ring-slate-200">
            {list.data.items.map((item) => <CallbackRow key={item.id} item={item} timeZone={timeZone} />)}
          </ul>
          <p className="text-xs text-slate-500">{t.masked}</p>
          {list.data.totalPages > 1 && (
            <div className="flex items-center justify-between">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{c.previous}</Button>
              <span className="text-sm text-slate-600">{t.pageInfo(list.data.page, list.data.totalPages, list.data.total)}</span>
              <Button variant="secondary" disabled={page >= list.data.totalPages} onClick={() => setPage(page + 1)}>{c.next}</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
