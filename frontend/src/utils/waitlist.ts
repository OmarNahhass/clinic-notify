import type { Estimate, Priority, PriorityReason, RemoveReason, TimelineEvent, WaitlistMessage } from '../api/waitlist';
import { locale, pick } from '../i18n';
import { waitlistText } from '../i18n/waitlist';
import { formatDateTime } from './clinicTime';

// Words for the waiting list's staff screens, in the screens' language (i18n/waitlist.ts). The patient's status
// page has its own wording (statusText.ts).

const words = () => pick(waitlistText);

// Quebec's targets for a first specialist visit (CRDS priorities): short name, "within 3 days", "3 days"
export const priorityInfo = (p: Priority) => words().priority[p];

export const PRIORITY_STYLES: Record<Priority, string> = {
  A: 'bg-red-100 text-red-900',
  B: 'bg-orange-100 text-orange-900',
  C: 'bg-amber-100 text-amber-900',
  D: 'bg-sky-100 text-sky-900',
  E: 'bg-slate-200 text-slate-800',
};

export const priorityReasonLabel = (r: PriorityReason) => words().priorityReason[r];

export const removeReasonLabel = (r: string | null) =>
  (r && words().removeReason[r as RemoveReason | 'patient_left' | 'patient_data_deleted']) ?? r ?? '';

export const messageKindLabel = (k: WaitlistMessage['kind']) => words().messageKind[k];

// Referral dates are calendar days (stored as midnight UTC), so show them as days, never shifted by a timezone
export const formatReferralDate = (iso: string) =>
  new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso));

// "This week", "About 3 weeks", "5 to 8 weeks", "More than 2 years"; when there's no honest basis, says so
export const formatEstimate = (e: Estimate | null): string => {
  const w = words();
  if (!e) return w.estimate.none;
  if (e.lowWeeks >= 104) return w.estimate.overTwoYears;
  if (e.highWeeks === 0) return w.estimate.thisWeek;
  if (e.lowWeeks === e.highWeeks) return w.estimate.about(w.weeks(e.highWeeks));
  const range = e.lowWeeks === 0 ? w.estimate.within(w.weeks(e.highWeeks)) : w.estimate.range(e.lowWeeks, w.weeks(e.highWeeks));
  return range + (e.highWeeks >= 104 ? w.estimate.orMore : '');
};

// The estimate inside a sentence: "Estimate: 5 to 8 weeks" reads "estimate: 5 to 8 weeks" mid-sentence
export const estimateInSentence = (e: Estimate | null) => formatEstimate(e).toLocaleLowerCase(locale());

export const describeEvent = (event: TimelineEvent, timeZone: string): string => {
  const d = event.data ?? {};
  const w = words();
  switch (event.type) {
    case 'joined': return w.events.joined(d.priority);
    case 'priority_changed': return w.events.priorityChanged(d.from, d.to, w.priorityReason[d.reason as PriorityReason] ?? d.reason);
    case 'estimate_changed': return w.events.estimateChanged(
      estimateInSentence({ lowWeeks: d.low, highWeeks: d.high, basis: 'history' }), w.changeReason[d.reason] ?? d.reason);
    case 'booked': return w.events.booked(formatDateTime(d.bookedFor, timeZone));
    case 'rebooked': return w.events.rebooked(formatDateTime(d.bookedFor, timeZone));
    case 'seen': return w.events.seen;
    case 'removed': return w.events.removed(removeReasonLabel(d.reason));
    case 'confirmed': return w.events.confirmed;
    case 'link_sent': return w.events.linkSent;
    default: return event.type;
  }
};
