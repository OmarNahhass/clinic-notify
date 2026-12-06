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
import { formatDateTime } from '../utils/clinicTime';
import { formatEstimate, PRIORITY_INFO, REMOVE_REASON_LABELS } from '../utils/waitlist';

// A specialist clinic's waiting list, in the order patients will be seen: most urgent priority first, then
// by referral date. Each patient sees the same position and estimate on their private status page.

const STATUS_TABS: { status: EntryStatus; label: string }[] = [
  { status: 'waiting', label: 'Waiting' },
  { status: 'booked', label: 'Booked' },
  { status: 'seen', label: 'Seen' },
  { status: 'removed', label: 'Removed' },
];

const EntryRow = ({ entry, timeZone, onOpen }: { entry: WaitlistEntry; timeZone: string; onOpen: () => void }) => (
  <li>
    <button type="button" onClick={onOpen} className="flex w-full flex-col gap-2 p-4 text-left hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <PriorityBadge priority={entry.priority} />
        <div className="min-w-0">
          {entry.position ? (
            <p className="text-sm font-semibold text-slate-900">
              #{entry.position.inPriority} of {entry.position.priorityGroupSize} in {entry.priority}
              {entry.position.moreUrgentAhead > 0 && <span className="font-normal text-slate-600"> · {entry.position.moreUrgentAhead} more urgent ahead</span>}
            </p>
          ) : (
            <p className="text-sm font-semibold text-slate-900">
              {entry.status === 'booked' && entry.bookedFor && `Booked for ${formatDateTime(entry.bookedFor, timeZone)}`}
              {entry.status === 'seen' && entry.seenAt && `Seen ${formatDateTime(entry.seenAt, timeZone)}`}
              {entry.status === 'removed' && `Removed: ${REMOVE_REASON_LABELS[entry.removedReason as keyof typeof REMOVE_REASON_LABELS] ?? entry.removedReason}`}
            </p>
          )}
          <p className="truncate text-sm text-slate-600">
            {[entry.patient.phoneMasked, entry.patient.emailMasked].filter(Boolean).join(' · ') || 'Patient data deleted'}
            {entry.referringProvider && <> · from {entry.referringProvider}</>}
          </p>
        </div>
      </div>
      <div className="shrink-0 text-sm sm:text-right">
        <p className={entry.overTarget ? 'font-semibold text-red-700' : 'text-slate-800'}>
          Waiting {entry.daysWaiting} d{entry.overTarget && <> · {entry.daysWaiting - entry.targetDays} d past target</>}
        </p>
        {entry.status === 'waiting' && <p className="text-xs text-slate-600">Estimate: {formatEstimate(entry.estimate).toLowerCase()}</p>}
      </div>
    </button>
  </li>
);

export const WaitlistPage = () => {
  const { clinic, isAdmin } = useSession();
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Waiting list</h1>
          <p className="text-sm text-slate-600">Most urgent first, then by referral date. Patients see their place and estimate on their own status page.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {services.data && services.data.length > 1 && (
            <div className="w-64">
              <SelectField label="Service" value={serviceId} onChange={(e) => chooseService(e.target.value)}>
                {services.data.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (closed)'}</option>)}
              </SelectField>
            </div>
          )}
          {isAdmin && <Button variant="secondary" onClick={() => setDialog('services')}><Settings2 size={16} /> Services</Button>}
          {services.data && services.data.some((s) => s.active) && (
            <Button onClick={() => setDialog('add')}><Plus size={16} /> Add referral</Button>
          )}
        </div>
      </div>

      {services.isError && <Alert>Couldn't load the waiting list. {toApiError(services.error).message}</Alert>}

      {services.data && services.data.length === 0 && (
        <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">
          <p className="font-medium text-slate-800">No waiting list yet</p>
          <p className="mt-1">{isAdmin
            ? 'Add the services patients wait for, such as "Rheumatology: new consultation".'
            : 'Ask a clinic admin to add the services patients wait for.'}</p>
          {isAdmin && <Button className="mt-4" onClick={() => setDialog('services')}>Add a service</Button>}
        </div>
      )}

      {service && (
        <>
          <section aria-label="Waiting by priority" className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            <div className="rounded-lg bg-white p-3 ring-1 ring-slate-200">
              <p className="text-xs text-slate-600">{service.name}</p>
              <p className="text-2xl font-semibold">{totalWaiting}</p>
              <p className="text-xs text-slate-600">waiting</p>
            </div>
            {PRIORITIES.map((p) => (
              <button key={p} type="button" onClick={() => { setStatus('waiting'); setPriority(priority === p ? '' : p); setPage(1); }}
                aria-pressed={priority === p}
                className={`rounded-lg bg-white p-3 text-left ring-1 hover:bg-slate-50 ${priority === p ? 'ring-2 ring-teal-700' : 'ring-slate-200'}`}>
                <p className="flex items-center gap-2 text-xs text-slate-600"><PriorityBadge priority={p} /> {PRIORITY_INFO[p].short}</p>
                <p className="text-2xl font-semibold">{service.waiting[p]}</p>
                <p className="text-xs text-slate-600">target {PRIORITY_INFO[p].target}</p>
              </button>
            ))}
          </section>

          <p className="text-sm text-slate-600">
            {pace?.basis === 'history' && <>Seeing about <strong>{pace.typicalWeek.toFixed(1)}</strong> patients a week (last 8 weeks, ranging {pace.slowWeek.toFixed(1)} to {pace.fastWeek.toFixed(1)}).</>}
            {pace?.basis === 'capacity' && <>Estimates use the stated capacity of <strong>{pace.typicalWeek}</strong> patients a week until there are 4 weeks of history.</>}
            {pace === null && status === 'waiting' && <>No estimates yet: {isAdmin ? 'set a weekly capacity in Services, or ' : ''}they start once the clinic has seen patients for 4 weeks.</>}
          </p>

          <div className="flex flex-wrap items-end justify-between gap-2">
            <div role="tablist" aria-label="Status" className="flex gap-1 rounded-md bg-slate-100 p-1">
              {STATUS_TABS.map((t) => (
                <button key={t.status} role="tab" aria-selected={status === t.status} type="button"
                  onClick={() => { setStatus(t.status); setPage(1); }}
                  className={`rounded px-3 py-1.5 text-sm font-medium ${status === t.status ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="w-44">
              <SelectField label="Priority" value={priority} onChange={(e) => { setPriority(e.target.value as Priority | ''); setPage(1); }}>
                <option value="">All</option>
                {PRIORITIES.map((p) => <option key={p} value={p}>{p}: {PRIORITY_INFO[p].short}</option>)}
              </SelectField>
            </div>
          </div>

          {list.isError && <Alert>Couldn't load the list. {toApiError(list.error).message}</Alert>}
          {list.isPending && <p className="text-sm text-slate-500">Loading…</p>}
          {list.data && list.data.items.length === 0 && (
            <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">
              Nobody {status === 'waiting' ? 'waiting' : status}{priority ? ` with priority ${priority}` : ''} for this service.
            </div>
          )}
          {list.data && list.data.items.length > 0 && (
            <>
              <ul className="divide-y divide-slate-200 rounded-lg bg-white ring-1 ring-slate-200">
                {list.data.items.map((e) => <EntryRow key={e.id} entry={e} timeZone={timeZone} onOpen={() => setDialog({ entryId: e.id })} />)}
              </ul>
              {list.data.totalPages > 1 && (
                <div className="flex items-center justify-between">
                  <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                  <span className="text-sm text-slate-600">Page {list.data.page} of {list.data.totalPages} · {list.data.total} patients</span>
                  <Button variant="secondary" disabled={page >= list.data.totalPages} onClick={() => setPage(page + 1)}>Next</Button>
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
