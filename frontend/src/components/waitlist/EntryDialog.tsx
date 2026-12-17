import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../../api/client';
import {
  bookEntry, changePriority, getEntry, markSeen, newStatusLink, Priority, PRIORITIES, PRIORITY_REASONS, PriorityReason,
  REMOVE_REASONS, RemoveReason, removeEntry,
} from '../../api/waitlist';
import { useSession } from '../../auth/session';
import { pick, useText } from '../../i18n';
import { commonText } from '../../i18n/common';
import { waitlistText } from '../../i18n/waitlist';
import { clinicTimeToIso, formatDateTime } from '../../utils/clinicTime';
import {
  describeEvent, estimateInSentence, formatReferralDate, messageKindLabel, priorityInfo, priorityReasonLabel, PRIORITY_STYLES, removeReasonLabel,
} from '../../utils/waitlist';
import { CopyLink, Modal } from '../Modal';
import { Alert, Button, SelectField, TextField } from '../ui';

// One patient on the list: where they stand, their timeline, and what staff can do. Every action asks for the
// information it needs right there, and nothing irreversible happens on a single click.

type Action = 'priority' | 'book' | 'seen' | 'remove' | null;

export const PriorityBadge = ({ priority }: { priority: Priority }) => (
  <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded px-1.5 text-xs font-bold ${PRIORITY_STYLES[priority]}`}
    title={pick(waitlistText).priorityTitle(priority, priorityInfo(priority).target)}>
    {priority}
  </span>
);

export const EntryDialog = ({ entryId, onClose }: { entryId: string; onClose: () => void }) => {
  const { clinic } = useSession();
  const t = useText(waitlistText);
  const c = useText(commonText);
  const timeZone = clinic!.timezone;
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: ['waitlist', 'entry', entryId], queryFn: () => getEntry(entryId) });
  const [action, setAction] = useState<Action>(null);
  const [link, setLink] = useState<string | null>(null);
  const [priority, setPriority] = useState<Priority>('D');
  const [priorityReason, setPriorityReason] = useState<PriorityReason>('clinical_update');
  const [bookedFor, setBookedFor] = useState('');
  const [removeReason, setRemoveReason] = useState<RemoveReason>('no_longer_needed');

  const run = useMutation({
    mutationFn: async (fn: () => Promise<{ statusUrl?: string }>) => fn(),
    onSuccess: (result) => {
      if (result.statusUrl) setLink(result.statusUrl);
      setAction(null);
      queryClient.invalidateQueries({ queryKey: ['waitlist'] });
    },
  });

  if (detail.isPending) return <Modal title={t.patientOnList} onClose={onClose}><p className="text-sm text-slate-500">{c.loading}</p></Modal>;
  if (detail.isError) return <Modal title={t.patientOnList} onClose={onClose}><Alert>{toApiError(detail.error).message}</Alert></Modal>;

  const { entry, timeline, messages } = detail.data;
  const open = entry.status === 'waiting' || entry.status === 'booked';

  return (
    <Modal title={t.patientOnList} onClose={onClose} wide>
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="flex items-center gap-2 font-medium text-slate-900">
              <PriorityBadge priority={entry.priority} /> {t.priorityLine(entry.priority, priorityInfo(entry.priority).target)}
            </p>
            <p className="text-slate-600">
              {t.referred(formatReferralDate(entry.referredAt))}{entry.referringProvider && t.referredByWho(entry.referringProvider)}
            </p>
            <p className="text-slate-600">
              {[entry.patient.phoneMasked, entry.patient.emailMasked].filter(Boolean).join(' · ') || t.noContact}
            </p>
          </div>
          <div className="text-right">
            <p className={`font-semibold ${entry.overTarget ? 'text-red-700' : 'text-slate-900'}`}>{t.waitingDaysLong(entry.daysWaiting)}</p>
            {entry.overTarget && <p className="text-xs text-red-700">{t.daysPastTargetLong(entry.daysWaiting - entry.targetDays)}</p>}
          </div>
        </div>

        {entry.status === 'waiting' && entry.position && (
          <div className="rounded-md bg-slate-50 p-3 ring-1 ring-slate-200">
            <p>
              <strong>{t.addedPlace(entry.position.inPriority, entry.position.priorityGroupSize)}</strong>{t.inPriority(entry.priority)}
              {entry.position.moreUrgentAhead > 0 && t.moreUrgentFirst(entry.position.moreUrgentAhead)}
            </p>
            <p className="text-slate-600">{t.estimatedWait}{estimateInSentence(entry.estimate)}
              {entry.estimate?.basis === 'capacity' && t.basedOnCapacity}</p>
          </div>
        )}
        {entry.status === 'booked' && entry.bookedFor && <Alert tone="info">{t.appointmentBooked(formatDateTime(entry.bookedFor, timeZone))}</Alert>}
        {entry.status === 'seen' && <Alert tone="info">{t.seenAt(entry.seenAt ? formatDateTime(entry.seenAt, timeZone) : '')}</Alert>}
        {entry.status === 'removed' && <Alert tone="warning">{t.removedFromList(removeReasonLabel(entry.removedReason))}</Alert>}

        {run.isError && <Alert>{toApiError(run.error).message}</Alert>}
        {link && (
          <div className="space-y-2">
            <p className="text-slate-700">{t.newLinkNote}</p>
            <CopyLink url={link} />
          </div>
        )}

        {open && action === null && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => { setPriority(entry.priority); setAction('priority'); }}>{t.changePriority}</Button>
            <Button variant="secondary" onClick={() => setAction('book')}>{entry.status === 'booked' ? t.moveAppointment : t.bookAppointment}</Button>
            <Button variant="secondary" onClick={() => setAction('seen')}>{t.markSeen}</Button>
            <Button variant="secondary" onClick={() => setAction('remove')}>{t.removeFromList}</Button>
            <Button variant="secondary" disabled={run.isPending} onClick={() => run.mutate(() => newStatusLink(entry.id))}>{t.newPrivateLink}</Button>
          </div>
        )}

        {action === 'priority' && (
          <div className="grid gap-3 rounded-md p-3 ring-1 ring-slate-200 sm:grid-cols-2">
            <SelectField label={t.newPriority} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{p}: {priorityInfo(p).target}</option>)}
            </SelectField>
            <SelectField label={t.reasonShown} value={priorityReason} onChange={(e) => setPriorityReason(e.target.value as PriorityReason)}>
              {PRIORITY_REASONS.map((r) => <option key={r} value={r}>{priorityReasonLabel(r)}</option>)}
            </SelectField>
            <div className="flex gap-2 sm:col-span-2">
              <Button disabled={run.isPending || priority === entry.priority}
                onClick={() => run.mutate(() => changePriority(entry.id, priority, priorityReason))}>{t.savePriority}</Button>
              <Button variant="secondary" onClick={() => setAction(null)}>{c.cancel}</Button>
            </div>
          </div>
        )}

        {action === 'book' && (
          <div className="space-y-3 rounded-md p-3 ring-1 ring-slate-200">
            <TextField label={t.appointment} hint={t.clinicTime(timeZone.replace(/_/g, ' '))} type="datetime-local" value={bookedFor} onChange={(e) => setBookedFor(e.target.value)} />
            <div className="flex gap-2">
              <Button disabled={run.isPending || !bookedFor}
                onClick={() => run.mutate(() => bookEntry(entry.id, clinicTimeToIso(bookedFor, timeZone)))}>{t.book}</Button>
              <Button variant="secondary" onClick={() => setAction(null)}>{c.cancel}</Button>
            </div>
          </div>
        )}

        {action === 'seen' && (
          <div className="flex flex-wrap items-center gap-2 rounded-md p-3 ring-1 ring-slate-200">
            <span>{t.seenToday}</span>
            <Button disabled={run.isPending} onClick={() => run.mutate(() => markSeen(entry.id))}>{t.yesSeen}</Button>
            <Button variant="secondary" onClick={() => setAction(null)}>{c.cancel}</Button>
          </div>
        )}

        {action === 'remove' && (
          <div className="space-y-3 rounded-md p-3 ring-1 ring-slate-200">
            <SelectField label={t.reasonShown} value={removeReason} onChange={(e) => setRemoveReason(e.target.value as RemoveReason)}>
              {REMOVE_REASONS.map((r) => <option key={r} value={r}>{removeReasonLabel(r)}</option>)}
            </SelectField>
            <div className="flex gap-2">
              <Button variant="danger" disabled={run.isPending} onClick={() => run.mutate(() => removeEntry(entry.id, removeReason))}>{t.removeFromList}</Button>
              <Button variant="secondary" onClick={() => setAction(null)}>{c.cancel}</Button>
            </div>
          </div>
        )}

        <div>
          <h3 className="mb-2 font-semibold text-slate-800">{t.timeline}</h3>
          <ol className="space-y-2 border-l-2 border-slate-200 pl-4">
            {timeline.map((event, i) => (
              <li key={i}>
                <p className="text-slate-800">{describeEvent(event, timeZone)}</p>
                <p className="text-xs text-slate-500">{formatDateTime(event.at, timeZone)}</p>
              </li>
            ))}
          </ol>
        </div>

        <div>
          <h3 className="mb-2 font-semibold text-slate-800">{t.messages}</h3>
          {messages.length === 0 ? <p className="text-slate-600">{t.noneYet}</p> : (
            <ul className="divide-y divide-slate-100 rounded-md ring-1 ring-slate-200">
              {messages.map((m) => (
                <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                  <span className="text-slate-800">{messageKindLabel(m.kind)} <span className="text-xs text-slate-500">· {m.channels.map((ch) => t.channel[ch]).join(' + ')}</span></span>
                  <span className={`text-xs ${m.status === 'failed' ? 'font-medium text-red-700' : 'text-slate-600'}`} title={m.lastError ?? undefined}>
                    {m.status === 'sent' && m.sentAt && t.sentAt(formatDateTime(m.sentAt, timeZone))}
                    {m.status === 'pending' && t.sendingAt(new Date(m.scheduledFor) <= new Date() ? null : formatDateTime(m.scheduledFor, timeZone))}
                    {m.status === 'failed' && t.failed(m.lastError)}
                    {m.status === 'cancelled' && t.notSent(m.lastError)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex justify-end">
          <Button variant="secondary" onClick={onClose}>{c.close}</Button>
        </div>
      </div>
    </Modal>
  );
};
