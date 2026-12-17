import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus, Settings2 } from 'lucide-react';
import { toApiError } from '../api/client';
import { EntryStatus, listEntries, listServices, Priority, PRIORITIES, WaitlistEntry } from '../api/waitlist';
import { useSession } from '../auth/session';
import { AddReferralDialog } from '../components/waitlist/AddReferralDialog';
import { EntryDialog, PriorityBadge } from '../components/waitlist/EntryDialog';
import { ServicesDialog } from '../components/waitlist/ServicesDialog';
import { Alert, Button, SelectField } from '../components/ui';
import { locale, useText } from '../i18n';
import { commonText } from '../i18n/common';
import { waitlistText } from '../i18n/waitlist';
import { formatDateTime } from '../utils/clinicTime';
import { estimateInSentence, priorityInfo, removeReasonLabel } from '../utils/waitlist';

// A specialist clinic's waiting list, in the order patients will be seen: most urgent priority first, then
// by referral date. Each patient sees the same position and estimate on their private status page.

const STATUSES: EntryStatus[] = ['waiting', 'booked', 'seen', 'removed'];

const EntryRow = ({ entry, timeZone, onOpen }: { entry: WaitlistEntry; timeZone: string; onOpen: () => void }) => {
  const t = useText(waitlistText);
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full flex-col gap-2 p-4 text-left hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <PriorityBadge priority={entry.priority} />
          <div className="min-w-0">
            {entry.position ? (
              <p className="text-sm font-semibold text-slate-900">
                {t.place(entry.position.inPriority, entry.position.priorityGroupSize, entry.priority)}
                {entry.position.moreUrgentAhead > 0 && <span className="font-normal text-slate-600">{t.moreUrgentAhead(entry.position.moreUrgentAhead)}</span>}
              </p>
            ) : (
              <p className="text-sm font-semibold text-slate-900">
                {entry.status === 'booked' && entry.bookedFor && t.bookedFor(formatDateTime(entry.bookedFor, timeZone))}
                {entry.status === 'seen' && entry.seenAt && t.seenOn(formatDateTime(entry.seenAt, timeZone))}
                {entry.status === 'removed' && t.removedBecause(removeReasonLabel(entry.removedReason))}
              </p>
            )}
            <p className="truncate text-sm text-slate-600">
              {[entry.patient.phoneMasked, entry.patient.emailMasked].filter(Boolean).join(' · ') || t.dataDeleted}
              {entry.referringProvider && t.from(entry.referringProvider)}
            </p>
          </div>
        </div>
        <div className="shrink-0 text-sm sm:text-right">
          <p className={entry.overTarget ? 'font-semibold text-red-700' : 'text-slate-800'}>
            {t.waitingDays(entry.daysWaiting)}{entry.overTarget && t.daysPastTarget(entry.daysWaiting - entry.targetDays)}
          </p>
          {entry.status === 'waiting' && <p className="text-xs text-slate-600">{t.estimateShort(estimateInSentence(entry.estimate))}</p>}
        </div>
      </button>
    </li>
  );
};

export const WaitlistPage = () => {
  const { clinic, isAdmin } = useSession();
  const t = useText(waitlistText);
  const c = useText(commonText);
  const timeZone = clinic!.timezone;
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState<EntryStatus>('waiting');
  const [priority, setPriority] = useState<Priority | ''>('');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<'add' | 'services' | { entryId: string } | null>(null);

  const services = useQuery({ queryKey: ['waitlist', 'services'], queryFn: listServices });
  const serviceId = params.get('service') ?? services.data?.find((s) => s.active)?.id ?? services.data?.[0]?.id ?? '';
  const service = services.data?.find((s) => s.id === serviceId);

  const filters = { serviceId, status, priority: priority || undefined, page };
  const list = useQuery({
    queryKey: ['waitlist', 'list', filters],
    queryFn: () => listEntries(filters),
    enabled: !!serviceId,
    // Keep the old rows on screen only while paging the same list; another tab's rows would mislead
    placeholderData: (previous, previousQuery) => {
      const before = previousQuery?.queryKey[2] as typeof filters | undefined;
      return before && before.serviceId === filters.serviceId && before.status === filters.status && before.priority === filters.priority
        ? keepPreviousData(previous) : undefined;
    },
  });

  const chooseService = (id: string) => {
    setParams({ service: id });
    setPage(1);
  };
  const totalWaiting = service ? PRIORITIES.reduce((n, p) => n + service.waiting[p], 0) : 0;
  const pace = list.data?.pace;
  const decimal = (n: number) => n.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  // A sentence with one number in bold: [before, number, after]
  const withBold = ([before, bold, after]: readonly [string, string, string]) => <>{before}<strong>{bold}</strong>{after}</>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">{t.title}</h1>
          <p className="text-sm text-slate-600">{t.intro}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {services.data && services.data.length > 1 && (
            <div className="w-64">
              <SelectField label={t.service} value={serviceId} onChange={(e) => chooseService(e.target.value)}>
                {services.data.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : t.closed}</option>)}
              </SelectField>
            </div>
          )}
          {isAdmin && <Button variant="secondary" onClick={() => setDialog('services')}><Settings2 size={16} /> {t.services}</Button>}
          {services.data && services.data.some((s) => s.active) && (
            <Button onClick={() => setDialog('add')}><Plus size={16} /> {t.addReferral}</Button>
          )}
        </div>
      </div>

      {services.isError && <Alert>{t.couldNotLoad} {toApiError(services.error).message}</Alert>}

      {services.data && services.data.length === 0 && (
        <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">
          <p className="font-medium text-slate-800">{t.noListYet}</p>
          <p className="mt-1">{isAdmin ? t.addServicesAdmin : t.addServicesStaff}</p>
          {isAdmin && <Button className="mt-4" onClick={() => setDialog('services')}>{t.addAService}</Button>}
        </div>
      )}

      {service && (
        <>
          <section aria-label={t.byPriority} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            <div className="rounded-lg bg-white p-3 ring-1 ring-slate-200">
              <p className="text-xs text-slate-600">{service.name}</p>
              <p className="text-2xl font-semibold">{totalWaiting}</p>
              <p className="text-xs text-slate-600">{t.waitingCount}</p>
            </div>
            {PRIORITIES.map((p) => (
              <button key={p} type="button" onClick={() => { setStatus('waiting'); setPriority(priority === p ? '' : p); setPage(1); }}
                aria-pressed={priority === p}
                className={`rounded-lg bg-white p-3 text-left ring-1 hover:bg-slate-50 ${priority === p ? 'ring-2 ring-teal-700' : 'ring-slate-200'}`}>
                <p className="flex items-center gap-2 text-xs text-slate-600"><PriorityBadge priority={p} /> {priorityInfo(p).short}</p>
                <p className="text-2xl font-semibold">{service.waiting[p]}</p>
                <p className="text-xs text-slate-600">{t.target(priorityInfo(p).target)}</p>
              </button>
            ))}
          </section>

          <p className="text-sm text-slate-600">
            {pace?.basis === 'history' && withBold(t.paceHistory(decimal(pace.typicalWeek), decimal(pace.slowWeek), decimal(pace.fastWeek)))}
            {pace?.basis === 'capacity' && withBold(t.paceCapacity(pace.typicalWeek.toLocaleString(locale())))}
            {pace === null && status === 'waiting' && t.paceNone(isAdmin)}
          </p>

          <div className="flex flex-wrap items-end justify-between gap-2">
            <div role="tablist" aria-label={t.status} className="flex flex-wrap gap-1 rounded-md bg-slate-100 p-1">
              {STATUSES.map((s) => (
                <button key={s} role="tab" aria-selected={status === s} type="button"
                  onClick={() => { setStatus(s); setPage(1); }}
                  className={`rounded px-3 py-1.5 text-sm font-medium ${status === s ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                  {t.statusTab[s]}
                </button>
              ))}
            </div>
            <div className="w-44">
              <SelectField label={t.priorityLabel} value={priority} onChange={(e) => { setPriority(e.target.value as Priority | ''); setPage(1); }}>
                <option value="">{c.all}</option>
                {PRIORITIES.map((p) => <option key={p} value={p}>{p}: {priorityInfo(p).short}</option>)}
              </SelectField>
            </div>
          </div>

          {list.isError && <Alert>{t.couldNotLoadList} {toApiError(list.error).message}</Alert>}
          {list.isPending && <p className="text-sm text-slate-500">{c.loading}</p>}
          {list.data && list.data.items.length === 0 && (
            <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">
              {t.nobody(status, priority)}
            </div>
          )}
          {list.data && list.data.items.length > 0 && (
            <>
              <ul className="divide-y divide-slate-200 rounded-lg bg-white ring-1 ring-slate-200">
                {list.data.items.map((e) => <EntryRow key={e.id} entry={e} timeZone={timeZone} onOpen={() => setDialog({ entryId: e.id })} />)}
              </ul>
              {list.data.totalPages > 1 && (
                <div className="flex items-center justify-between">
                  <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{c.previous}</Button>
                  <span className="text-sm text-slate-600">{t.pageInfo(list.data.page, list.data.totalPages, list.data.total)}</span>
                  <Button variant="secondary" disabled={page >= list.data.totalPages} onClick={() => setPage(page + 1)}>{c.next}</Button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {dialog === 'add' && services.data && <AddReferralDialog services={services.data} serviceId={serviceId} onClose={() => setDialog(null)} />}
      {dialog === 'services' && services.data && <ServicesDialog services={services.data} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && <EntryDialog entryId={dialog.entryId} onClose={() => setDialog(null)} />}
    </div>
  );
};
