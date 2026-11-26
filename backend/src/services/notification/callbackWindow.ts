import { isHoliday, Province } from './holidays';

// ============================================
// CALLBACK WINDOW CALCULATION
// ============================================
// Turns "results expected at <time>" into the promise we make to the patient:
//   "We'll call you Wed, Oct 7, 10 AM – 12 PM"
//
// Rules:
//   - Staff get a review buffer after results arrive before calling (default 60 min)
//   - Windows start on a whole hour, in the CLINIC's local time
//   - The whole window must fit inside business hours (default Mon–Fri, 9 AM – 5 PM)
//   - Otherwise it moves to the next business morning
//   - Never on a statutory holiday in the clinic's province (holidays.ts), or a day the clinic closed (closures.ts)

export interface BusinessHours {
  openHour: number; // 0-23, local time
  closeHour: number; // 1-24, local time
  workDays: number[]; // 0 = Sunday ... 6 = Saturday
}

export const DEFAULT_BUSINESS_HOURS: BusinessHours = {
  openHour: 9,
  closeHour: 17,
  workDays: [1, 2, 3, 4, 5],
};

export interface CallbackWindowOptions {
  businessHours?: BusinessHours;
  windowHours?: number; // default 2
  reviewBufferMinutes?: number; // default 60
  province?: Province | null; // whose statutory holidays to skip; none set: the national ones
  isClosed?: (isoDate: string) => boolean; // the clinic's own closed days, 'YYYY-MM-DD' in clinic time
}

export interface CallbackWindow {
  start: Date; // UTC instants; format with formatCallbackWindow for display
  end: Date;
}

// ============================================
// TIMEZONE HELPERS (built on Intl, no dependencies)
// ============================================

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

const getLocalParts = (date: Date, timeZone: string): LocalParts => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: WEEKDAYS[get('weekday')],
  };
};

// How far the timezone is ahead of UTC at a given instant (changes with daylight saving)
const getOffsetMs = (date: Date, timeZone: string): number => {
  const p = getLocalParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
};

// "Oct 7, 10:00 in America/Chicago" -> the UTC instant
const localTimeToUtc = (year: number, month: number, day: number, hour: number, timeZone: string): Date => {
  const guess = Date.UTC(year, month - 1, day, hour);
  const offset = getOffsetMs(new Date(guess), timeZone);
  let utc = guess - offset;
  // Re-check in case the guess and the answer fall on different sides of a DST change
  const correctedOffset = getOffsetMs(new Date(utc), timeZone);
  if (correctedOffset !== offset) utc = guess - correctedOffset;
  return new Date(utc);
};

// Calendar day arithmetic (independent of timezone and DST)
const addDays = (year: number, month: number, day: number, days: number) => {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
};

// ============================================
// CALCULATION
// ============================================

export const calculateCallbackWindow = (
  resultsReadyAt: Date,
  timeZone: string,
  options: CallbackWindowOptions = {}
): CallbackWindow => {
  const { openHour, closeHour, workDays } = options.businessHours ?? DEFAULT_BUSINESS_HOURS;
  const windowHours = options.windowHours ?? 2;
  const reviewBufferMinutes = options.reviewBufferMinutes ?? 60;

  if (workDays.length === 0) throw new Error('businessHours.workDays must include at least one day');
  if (windowHours < 1 || windowHours > closeHour - openHour) {
    throw new Error(`windowHours must be between 1 and ${closeHour - openHour} (the length of the business day)`);
  }

  const earliest = new Date(resultsReadyAt.getTime() + reviewBufferMinutes * 60 * 1000);
  const local = getLocalParts(earliest, timeZone);

  let { year, month, day, weekday } = local;
  // Round up to the next whole hour (10:20 -> 11:00)
  let hour = local.minute > 0 || local.second > 0 ? local.hour + 1 : local.hour;

  const latestStartHour = closeHour - windowHours;
  const nextDay = () => {
    ({ year, month, day, weekday } = addDays(year, month, day, 1));
    hour = openHour;
  };

  if (hour > latestStartHour) nextDay(); // too late today for a full window
  else if (hour < openHour) hour = openHour; // before opening -> first thing today
  // Weekend, holiday or closed -> next working day. Closures are at most a few months long, so a year is plenty;
  // the limit only guards against an endless loop.
  const isoDay = () => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  for (let tries = 0; !workDays.includes(weekday) || isHoliday(year, month, day, options.province) || options.isClosed?.(isoDay()); tries++) {
    if (tries > 366) throw new Error('No open day for a callback within a year');
    nextDay();
  }

  const start = localTimeToUtc(year, month, day, hour, timeZone);
  const end = localTimeToUtc(year, month, day, hour + windowHours, timeZone);
  return { start, end };
};

// ============================================
// DISPLAY
// ============================================

// "Wed, Oct 7, 10 AM – 12 PM" in the clinic's timezone (used in SMS/email text)
export type Language = 'en' | 'fr';

// English: "Wed, Sep 30, 10 AM – 12 PM"; French: "mer. 30 sept., de 10 h à 12 h"
export const formatCallbackWindow = (window: CallbackWindow, timeZone: string, language: Language = 'en'): string => {
  const locale = language === 'fr' ? 'fr-CA' : 'en-US';
  const date = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(window.start);
  const time = (d: Date) => new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric' }).format(d);
  return language === 'fr'
    ? `${date}, de ${time(window.start)} à ${time(window.end)}`
    : `${date}, ${time(window.start)} – ${time(window.end)}`;
};
