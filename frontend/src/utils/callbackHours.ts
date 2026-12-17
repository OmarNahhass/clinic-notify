import type { CallbackHours } from '../api/auth';
import { pick } from '../i18n';
import { adminText } from '../i18n/admin';

// Display helpers for a clinic's callback hours (when its team calls patients back)

// Day names and hours in the screens' language: "Mon" / "lun", "9 AM" / "9 h"
export const dayName = (day: number) => pick(adminText).dayNames[day];
// Monday first, as Canadian clinics' schedules are usually written
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export const hourLabel = (hour: number) => pick(adminText).hour(hour);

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
    .map((run) => (run.length >= 3 ? `${dayName(run[0])}–${dayName(run[run.length - 1])}` : run.map((d) => dayName(d)).join(', ')))
    .join(', ');
};

// "Mon–Fri, 9 AM – 5 PM"
export const describeCallbackHours = (hours: CallbackHours) =>
  `${describeDays(hours.workDays)}, ${hourLabel(hours.openHour)} – ${hourLabel(hours.closeHour)}`;
