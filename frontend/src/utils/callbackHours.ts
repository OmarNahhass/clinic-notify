import type { CallbackHours } from '../api/auth';

// Display helpers for a clinic's callback hours (when its team calls patients back)

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Monday first, as Canadian clinics' schedules are usually written
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export const hourLabel = (hour: number) =>
  hour === 0 || hour === 24 ? '12 AM' : hour === 12 ? '12 PM' : hour < 12 ? `${hour} AM` : `${hour - 12} PM`;

// [1,2,3,4,5] -> "Mon–Fri"; [1,3,5] -> "Mon, Wed, Fri"; [1,2,3,4,5,6] -> "Mon–Sat"
export const describeDays = (days: number[]) => {
  const ordered = WEEK_ORDER.filter((d) => days.includes(d));
  const runs: number[][] = [];
  for (const day of ordered) {
    const run = runs[runs.length - 1];
    if (run && WEEK_ORDER.indexOf(day) === WEEK_ORDER.indexOf(run[run.length - 1]) + 1) run.push(day);
    else runs.push([day]);
  }
  return runs
    .map((run) => (run.length >= 3 ? `${DAY_NAMES[run[0]]}–${DAY_NAMES[run[run.length - 1]]}` : run.map((d) => DAY_NAMES[d]).join(', ')))
    .join(', ');
};

// "Mon–Fri, 9 AM – 5 PM"
export const describeCallbackHours = (hours: CallbackHours) =>
  `${describeDays(hours.workDays)}, ${hourLabel(hours.openHour)} – ${hourLabel(hours.closeHour)}`;
