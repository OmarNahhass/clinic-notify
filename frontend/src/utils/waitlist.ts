import type { Estimate, Priority, PriorityReason, RemoveReason, TimelineEvent, WaitlistMessage } from '../api/waitlist';
import { formatDateTime } from './clinicTime';

// Words for the waiting list, shared by the staff screens and the patient's status page

// Quebec's targets for a first specialist visit (CRDS priorities)
export const PRIORITY_INFO: Record<Priority, { target: string; short: string }> = {
  A: { target: 'within 3 days', short: 'Urgent' },
  B: { target: 'within 10 days', short: 'Very soon' },
  C: { target: 'within 28 days', short: 'Soon' },
  D: { target: 'within 3 months', short: 'Routine' },
  E: { target: 'within 1 year', short: 'Elective' },
};

export const PRIORITY_STYLES: Record<Priority, string> = {
  A: 'bg-red-100 text-red-900',
  B: 'bg-orange-100 text-orange-900',
  C: 'bg-amber-100 text-amber-900',
  D: 'bg-sky-100 text-sky-900',
  E: 'bg-slate-200 text-slate-800',
};

export const PRIORITY_REASON_LABELS: Record<PriorityReason, string> = {
  clinical_update: 'New clinical information',
  referral_corrected: 'Referral corrected',
  other: 'Other',
};

export const REMOVE_REASON_LABELS: Record<RemoveReason | 'patient_left' | 'patient_data_deleted', string> = {
  no_longer_needed: 'No longer needed',
  unreachable: 'Could not be reached',
  duplicate: 'Duplicate referral',
  seen_elsewhere: 'Seen elsewhere',
  other: 'Other',
  patient_left: 'Patient left the list',
  patient_data_deleted: 'Patient data deleted',
};

const CHANGE_REASONS: Record<string, string> = {
  moved_up: 'patients ahead were seen or left',
  more_urgent_patients: 'more urgent patients were added',
  clinic_pace: "the clinic's pace changed",
};

// Referral dates are calendar days (stored as midnight UTC), so show them as days, never shifted by a timezone
export const formatReferralDate = (iso: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso));

const weeks = (n: number) => `${n} week${n === 1 ? '' : 's'}`;

// "This week", "About 3 weeks", "5 to 8 weeks", "More than 2 years"; null when there's no honest basis
export const formatEstimate = (e: Estimate | null): string => {
  if (!e) return 'Not enough history yet';
  if (e.lowWeeks >= 104) return 'More than 2 years';
  if (e.highWeeks === 0) return 'This week';
  if (e.lowWeeks === e.highWeeks) return `About ${weeks(e.highWeeks)}`;
  return `${e.lowWeeks === 0 ? 'Within' : `${e.lowWeeks} to`} ${weeks(e.highWeeks)}${e.highWeeks >= 104 ? ' or more' : ''}`;
};

export const describeEvent = (event: TimelineEvent, timeZone: string): string => {
  const d = event.data ?? {};
  switch (event.type) {
    case 'joined': return `Added to the list (priority ${d.priority})`;
    case 'priority_changed': return `Priority changed from ${d.from} to ${d.to}: ${PRIORITY_REASON_LABELS[d.reason as PriorityReason] ?? d.reason}`;
    case 'estimate_changed': return `Estimate now ${formatEstimate({ lowWeeks: d.low, highWeeks: d.high, basis: 'history' }).toLowerCase()}, because ${CHANGE_REASONS[d.reason] ?? d.reason}`;
    case 'booked': return `Appointment booked for ${formatDateTime(d.bookedFor, timeZone)}`;
    case 'rebooked': return `Appointment moved to ${formatDateTime(d.bookedFor, timeZone)}`;
    case 'seen': return 'Seen by the clinic';
    case 'removed': return `Removed from the list: ${REMOVE_REASON_LABELS[d.reason as RemoveReason] ?? d.reason}`;
    case 'confirmed': return 'Patient confirmed they still need the appointment';
    case 'link_sent': return 'New private link created (the old one stopped working)';
    default: return event.type;
  }
};

export const MESSAGE_KIND_LABELS: Record<WaitlistMessage['kind'], string> = {
  joined: 'Welcome, with their link',
  new_link: 'New link',
  estimate_changed: 'Estimate changed',
  nearly_next: 'Nearly at the top',
  booked: 'Appointment booked',
  rebooked: 'Appointment moved',
  still_needed: 'Still need it?',
};
